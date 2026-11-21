import { useSyncExternalStore } from 'react'
import type { AssistantMessage, AssistantReference } from '@shared/assistant-message'

const emptyMessage: AssistantMessage = { text: '', references: [] }
const emptySession: DraftSession = { drafts: new Map(), pending: [] }

interface DraftSession {
  serverKey?: string
  conversationId?: string
  drafts: ReadonlyMap<string, AssistantMessage>
  pending: AssistantReference[]
  submitting?: { conversationId: string; message: AssistantMessage }
}

/**
 * Combines references while retaining the first occurrence of each remote path.
 * @param current References already in the draft.
 * @param added References supplied by one add action.
 * @returns Ordered references for the updated draft.
 */
function mergeReferences(current: AssistantReference[], added: AssistantReference[]): AssistantReference[] {
  const paths = new Set(current.filter(({ kind }) => kind !== 'selection').map(({ path }) => path))
  return [...current, ...added.filter((reference) => {
    if (reference.kind === 'selection') return true
    if (paths.has(reference.path)) return false
    paths.add(reference.path)
    return true
  })]
}

/**
 * Owns in-memory assistant drafts for the lifetime of the file workspace.
 * @returns A store shared by the panel and every reference entry point.
 */
export function createAssistantDrafts() {
  const sessions = new Map<string, DraftSession>()
  const listeners = new Set<() => void>()

  /** Notifies mounted consumers after the workspace state changes. */
  function notify(): void {
    for (const listener of listeners) listener()
  }

  /**
   * Updates one connection's draft state.
   * @param sessionId Owning connection.
   * @param update Transformation of the existing state.
   */
  function change(sessionId: string, update: (state: DraftSession) => DraftSession): void {
    const previous = sessions.get(sessionId) ?? emptySession
    const next = update(previous)
    if (next === previous) return
    sessions.set(sessionId, next)
    notify()
  }

  return {
    /** Subscribes to draft changes. @param listener Store change callback. @returns Unsubscribe callback. */
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    /** Reads a stable snapshot. @param sessionId Owning connection. @returns Current draft state. */
    read(sessionId: string): DraftSession {
      return sessions.get(sessionId) ?? emptySession
    },
    /**
     * Resolves an initial chat and attaches references collected while loading.
     * @param sessionId Owning connection.
     * @param serverKey Verified server scope of the history.
     * @param preferredId Initial chat, or an empty ID for a new chat.
     * @param availableIds IDs present in the loaded history.
     */
    initialize(sessionId: string, serverKey: string, preferredId: string, availableIds: ReadonlySet<string>): void {
      change(sessionId, (previous) => {
        const state = previous.serverKey && previous.serverKey !== serverKey ? emptySession : previous
        const selected = state.conversationId
        if (selected !== undefined && (selected === '' || availableIds.has(selected) || state.submitting)) return state
        const drafts = new Map(state.drafts)
        const message = drafts.get(preferredId) ?? emptyMessage
        if (state.pending.length) drafts.set(preferredId, { ...message, references: mergeReferences(message.references, state.pending) })
        return { ...state, serverKey, conversationId: preferredId, drafts, pending: [] }
      })
    },
    /** Selects a chat. @param sessionId Owning connection. @param conversationId Chat ID or empty ID for a new chat. */
    select(sessionId: string, conversationId: string): void {
      change(sessionId, (state) => ({ ...state, conversationId }))
    },
    /** Drops the deleted chat's draft. @param sessionId Owning connection. @param id Deleted chat. @param nextId Fallback chat. */
    removeConversation(sessionId: string, id: string, nextId: string): void {
      change(sessionId, (state) => {
        if (!state.drafts.has(id) && state.conversationId !== id) return state
        const drafts = new Map(state.drafts)
        drafts.delete(id)
        return { ...state, drafts, conversationId: state.conversationId === id ? nextId : state.conversationId }
      })
    },
    /** Adds references to the active draft. @param sessionId Source connection. @param references Captured references. */
    add(sessionId: string, references: AssistantReference[]): void {
      if (!references.length) return
      change(sessionId, (state) => {
        const id = state.conversationId
        if (id === undefined) return { ...state, pending: mergeReferences(state.pending, references) }
        const message = state.drafts.get(id) ?? emptyMessage
        const drafts = new Map(state.drafts)
        drafts.set(id, { ...message, references: mergeReferences(message.references, references) })
        return { ...state, drafts }
      })
    },
    /** Edits the active draft. @param sessionId Owning connection. @param update Transformation of the latest draft. */
    edit(sessionId: string, update: (message: AssistantMessage) => AssistantMessage): void {
      change(sessionId, (state) => {
        if (state.conversationId === undefined) return state
        const drafts = new Map(state.drafts)
        drafts.set(state.conversationId, update(drafts.get(state.conversationId) ?? emptyMessage))
        return { ...state, drafts }
      })
    },
    /**
     * Captures a draft and prevents concurrent submissions from this connection.
     * @param sessionId Owning connection.
     * @param conversationId The chat being submitted.
     * @returns The submission token, or undefined if another send is pending.
     */
    begin(sessionId: string, conversationId: string): DraftSession['submitting'] {
      const state = sessions.get(sessionId)
      if (!state || state.submitting || state.conversationId !== conversationId) return
      const message = state.drafts.get(conversationId) ?? emptyMessage
      const submitting = { conversationId, message }
      change(sessionId, (current) => ({ ...current, submitting }))
      return submitting
    },
    /**
     * Releases a submission and consumes only the content it successfully sent.
     * @param sessionId Owning connection.
     * @param submitting Token captured at the start of the send.
     * @param acceptedId Target chat ID on success, or undefined on failure.
     */
    finish(sessionId: string, submitting: NonNullable<DraftSession['submitting']>, acceptedId?: string): void {
      change(sessionId, (state) => {
        if (state.submitting !== submitting) return state
        if (acceptedId === undefined) return { ...state, submitting: undefined }
        const { conversationId, message } = submitting
        const current = state.drafts.get(conversationId) ?? emptyMessage
        const sent = new Set(message.references)
        const remaining = {
          text: current.text === message.text ? '' : current.text,
          references: current.references.filter((reference) => !sent.has(reference)),
        }
        const drafts = new Map(state.drafts)
        drafts.delete(conversationId)
        if (remaining.text || remaining.references.length) drafts.set(acceptedId, remaining)
        return {
          ...state, drafts, submitting: undefined,
          conversationId: state.conversationId === conversationId ? acceptedId : state.conversationId,
        }
      })
    },
    /** Releases drafts for closed tabs. @param sessionIds IDs of tabs still open. */
    retain(sessionIds: ReadonlySet<string>): void {
      let removed = false
      for (const id of sessions.keys()) {
        if (!sessionIds.has(id)) removed = sessions.delete(id) || removed
      }
      if (removed) notify()
    },
  }
}

export type AssistantDrafts = ReturnType<typeof createAssistantDrafts>

/**
 * Reads the active chat and draft for a mounted panel.
 * @param store Workspace draft store.
 * @param sessionId Owning connection.
 * @returns Current selection, draft, and submission status.
 */
export function useAssistantDraft(store: AssistantDrafts, sessionId: string) {
  const state = useSyncExternalStore(store.subscribe, () => store.read(sessionId))
  return { conversationId: state.conversationId, message: state.drafts.get(state.conversationId ?? '') ?? emptyMessage,
    submitting: Boolean(state.submitting) }
}
