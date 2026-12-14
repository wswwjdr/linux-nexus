import { type MessageValue, msg, tr } from '@shared/i18n/messages'
import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { FileIdentity, ServerProfile, SessionCloseGuard, SessionKind, SplitTerminalOrientation, StartupConnection, TrustHostKeyInput } from '@shared/types'
import type { PendingHostKey, RecentConnection, SessionTab, BrowserContextMenu, DirectoryLoadOptions } from '@/app-types'
import type { SessionFileWorkspaceActions } from '@/features/files/FileSessionWorkspace'
import type { ToastNotice } from '@/GlobalToast'
import { connectFailureText, errorMessage, getParentPath } from '@/app-utils'
import { useDependencyConfirmation } from '@/features/dependencies/DependencyProvider'

export interface SessionCloseConfirmation {
  sessionId: string
  profileName: string
  guard: SessionCloseGuard
}

interface SessionContextMenuState {
  sessionId: string
  x: number
  y: number
}

interface UseSessionOperationsOptions {
  sessions: SessionTab[]
  sessionsRef: MutableRefObject<SessionTab[]>
  profiles: ServerProfile[]
  activeSessionId: string | null
  activeSession: SessionTab | null
  viewModeDefault: SessionTab['viewMode']
  splitTerminalDefaultOrientation: SplitTerminalOrientation
  pendingHostKey: PendingHostKey | null
  startupConnection: StartupConnection | null
  profileDataLoaded: boolean
  setSessions: Dispatch<SetStateAction<SessionTab[]>>
  setActiveSessionId: Dispatch<SetStateAction<string | null>>
  setPendingHostKeys: Dispatch<SetStateAction<PendingHostKey[]>>
  setRecentConnections: Dispatch<SetStateAction<RecentConnection[]>>
  setBrowserContextMenu: Dispatch<SetStateAction<BrowserContextMenu | null>>
  setSessionContextMenu: Dispatch<SetStateAction<SessionContextMenuState | null>>
  setSessionChooserOpen: Dispatch<SetStateAction<boolean>>
  setCreateDirectoryDialog: Dispatch<SetStateAction<{ name: string } | null>>
  patchSession: (sessionId: string, patch: Partial<SessionTab>) => void
  updateSession: (sessionId: string, update: (session: SessionTab) => SessionTab) => void
  loadDirectory: (sessionId: string, remotePath: string, options?: DirectoryLoadOptions) => Promise<boolean>
  removeSessionWorkspaceState: (sessionIds: string[]) => void
  removeSessionScriptStates: (sessionIds: string[]) => void
  workspaceActionsRef: MutableRefObject<Map<string, SessionFileWorkspaceActions>>
  directoryLoadIdsRef: MutableRefObject<Map<string, number>>
  connectingSessionsRef: MutableRefObject<Set<string>>
  setSearchOpen: (sessionId: string, open: boolean) => void
  showToast: (kind: ToastNotice['kind'], message: MessageValue, action?: ToastNotice['action']) => void
}

/** Provides connection, tab and workspace operations using the supplied application state and callbacks. */
export function useSessionOperations({
  sessions,
  sessionsRef,
  profiles,
  activeSessionId,
  activeSession,
  viewModeDefault,
  splitTerminalDefaultOrientation,
  pendingHostKey,
  startupConnection,
  profileDataLoaded,
  setSessions,
  setActiveSessionId,
  setPendingHostKeys,
  setRecentConnections,
  setBrowserContextMenu,
  setSessionContextMenu,
  setSessionChooserOpen,
  setCreateDirectoryDialog,
  patchSession,
  updateSession,
  loadDirectory,
  removeSessionWorkspaceState,
  removeSessionScriptStates,
  workspaceActionsRef,
  directoryLoadIdsRef,
  connectingSessionsRef,
  setSearchOpen,
  showToast,
}: UseSessionOperationsOptions) {
  const confirmDependencies = useDependencyConfirmation()
  const connectionAttempts = useRef(new Map<string, AbortController>())
  const startupConnectionAttemptedRef = useRef(false)
  const [closeSessionConfirmation, setCloseSessionConfirmation] = useState<SessionCloseConfirmation | null>(null)

  useEffect(() => {
    if (!profileDataLoaded || startupConnectionAttemptedRef.current) return
    startupConnectionAttemptedRef.current = true
    if (!startupConnection || sessionsRef.current.length > 0) return
    const profile = profiles.find((candidate) => candidate.id === startupConnection.profileId)
    if (!profile) {
      showToast('error', msg('connections.theStartupServerDoesNotExistSelectAnotherServerIn'))
      return
    }
    openSession(profile, startupConnection.kind)
  }, [profileDataLoaded, startupConnection, profiles, showToast])

  /** Opens the given `session` using `profile` and waits for host trust or dependency preparation when requested. */
  const connectSession = async (session: SessionTab, profile: ServerProfile) => {
    if (connectingSessionsRef.current.has(session.id)) return
    connectingSessionsRef.current.add(session.id)
    const controller = new AbortController()
    connectionAttempts.current.set(session.id, controller)
    patchSession(session.id, { status: 'connecting', error: null })
    try {
      let result = await window.remoteFiles.connect(
        session.id,
        profile.id,
        session.kind,
        100,
        30,
        session.kind === 'terminal' ? session.startPath : '',
        session.rootSourceSessionId,
      )
      if (!sessionsRef.current.some((candidate) => candidate.id === session.id)) {
        if (result.ok || result.reason === 'dependencies') await window.remoteFiles.disconnect(session.id)
        return
      }
      if (!result.ok && result.reason === 'dependencies') {
        const ready = await confirmDependencies(result.issue, session.id, profile.name, controller.signal)
        if (controller.signal.aborted) return
        if (!ready) {
          patchSession(session.id, { status: 'disconnected' })
          return
        }
        result = { ok: true, path: '/', fileIdentity: ready.fileIdentity }
      }
      if (!result.ok) {
        const latestSession = sessionsRef.current.find((candidate) => candidate.id === session.id)
        if (result.reason === 'other' && result.message === tr('errors.connectionCancelled')
          && latestSession?.status !== 'connecting') return
        if (result.reason === 'host-key-unknown') {
          patchSession(session.id, { status: 'awaiting-trust' })
          setPendingHostKeys((current) => [...current, {
            sessionId: session.id,
            profile,
            kind: session.kind,
            startPath: session.startPath,
            fingerprint: result.fingerprint,
          }])
        } else if (result.reason === 'host-key-changed') {
          patchSession(session.id, { status: 'awaiting-trust' })
          setPendingHostKeys((current) => [...current, {
            sessionId: session.id,
            profile,
            kind: session.kind,
            startPath: session.startPath,
            fingerprint: result.fingerprint,
            previousFingerprint: result.previousFingerprint,
          }])
        } else {
          const message = connectFailureText(result)
          patchSession(session.id, { status: 'disconnected', error: message })
          if (activeSessionId === session.id) showToast('error', message)
        }
        return
      }
      patchSession(session.id, { status: 'connected', error: null, fileIdentity: result.fileIdentity })
      setRecentConnections((current) => [
        { profileId: profile.id, connectedAt: Date.now() },
        ...current.filter((connection) => connection.profileId !== profile.id),
      ])
      if (session.kind === 'files') {
        const path = session.currentPath || result.path
        const fileIdentity: FileIdentity = result.fileIdentity ?? 'login'
        patchSession(session.id, {
          currentPath: path,
          history: session.history.length ? session.history : [path],
          historyIndex: session.history.length ? session.historyIndex : 0,
        })
        const embeddedTerminal = sessionsRef.current.find(
          (candidate) => candidate.kind === 'terminal'
            && candidate.hostSessionId === session.id
            && candidate.status === 'disconnected',
        )
        if (embeddedTerminal) {
          const rootSourceSessionId = fileIdentity === 'sudo-root' ? session.id : undefined
          const nextEmbedded: SessionTab = {
            ...embeddedTerminal,
            startPath: path || '/',
            rootSourceSessionId,
            terminalIdentity: fileIdentity,
          }
          patchSession(embeddedTerminal.id, {
            startPath: nextEmbedded.startPath,
            rootSourceSessionId,
            terminalIdentity: fileIdentity,
          })
          void connectSession(nextEmbedded, profile)
        }
        await loadDirectory(session.id, path)
      }
    } catch (error) {
      const message = errorMessage(error)
      patchSession(session.id, { status: 'disconnected', error: message })
      if (activeSessionId === session.id) showToast('error', message)
    } finally {
      connectionAttempts.current.delete(session.id)
      connectingSessionsRef.current.delete(session.id)
    }
  }

  /**
   * Creates and connects a new session with its assistant closed.
   * @param profile Server profile to connect to.
   * @param kind Type of session to open.
   * @param startPath Initial working directory for a terminal session.
   * @param source Existing session that supplies the file view or terminal elevation context.
   */
  const openSession = (profile: ServerProfile, kind: SessionKind, startPath = '', source?: SessionTab) => {
    const id = crypto.randomUUID()
    const currentPath = kind === 'files' ? source?.currentPath || '/' : ''
    let rootSourceSessionId: string | undefined
    let terminalIdentity: FileIdentity | undefined
    if (kind === 'terminal') {
      rootSourceSessionId = source?.fileIdentity === 'sudo-root' ? source.id : source?.rootSourceSessionId
      terminalIdentity = rootSourceSessionId
        ? 'sudo-root'
        : source?.fileIdentity === 'root-login'
          ? 'root-login'
          : 'login'
    }
    const session: SessionTab = {
      id,
      profileId: profile.id,
      kind,
      terminalIdentity,
      assistantOpen: false,
      status: 'connecting',
      currentPath,
      startPath,
      rootSourceSessionId,
      entries: [],
      selectedPaths: [],
      loading: kind === 'files',
      viewMode: source?.viewMode ?? viewModeDefault,
      sort: source?.sort ?? { column: 'name', direction: 'ascending' },
      highlightedPath: null,
      history: kind === 'files' ? [currentPath] : [],
      historyIndex: kind === 'files' ? 0 : -1,
      error: null,
    }
    setBrowserContextMenu(null)
    setSessionContextMenu(null)
    setActiveSessionId(id)
    const nextSessions = [...sessionsRef.current, session]
    sessionsRef.current = nextSessions
    setSessions(nextSessions)
    setSessionChooserOpen(false)
    void connectSession(session, profile)
  }

  const createChosenSession = (profileId: string, kind: SessionKind) => {
    const profile = profiles.find((candidate) => candidate.id === profileId)
    if (profile) openSession(profile, kind)
  }

  const duplicateSession = (sessionId: string) => {
    const source = sessionsRef.current.find((session) => session.id === sessionId)
    const profile = profiles.find((candidate) => candidate.id === source?.profileId)
    if (source && profile) openSession(profile, source.kind, source.startPath, source)
  }

  const reorderSession = (sessionId: string, targetId: string, placement: 'before' | 'after') => {
    if (sessionId === targetId) return
    const current = sessionsRef.current
    const source = current.find((session) => session.id === sessionId)
    // A tab may close while a drag is in progress.
    if (!source || !current.some((session) => session.id === targetId)) return
    const next = current.filter((session) => session.id !== sessionId)
    const targetIndex = next.findIndex((session) => session.id === targetId)
    next.splice(targetIndex + (placement === 'after' ? 1 : 0), 0, source)
    sessionsRef.current = next
    setSessions(next)
  }

  const openSessionContextMenu = (sessionId: string, x: number, y: number) => {
    const menuWidth = 204
    const menuHeight = 48
    const inset = 8
    setBrowserContextMenu(null)
    setSessionContextMenu({
      sessionId,
      x: Math.max(inset, Math.min(x, window.innerWidth - menuWidth - inset)),
      y: Math.max(inset, Math.min(y, window.innerHeight - menuHeight - inset)),
    })
  }

  const handleSessionTabContextMenuKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, sessionId: string) => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
    event.preventDefault()
    const bounds = event.currentTarget.getBoundingClientRect()
    openSessionContextMenu(sessionId, bounds.left + 12, bounds.bottom)
  }

  /**
   * Opens an embedded SSH terminal belonging to `fileSessionId`, initialized to the file
   * session's current directory and effective login identity.
   * @param fileSessionId Owning file session tab identifier.
   */
  const openSplitTerminal = (fileSessionId: string) => {
    const host = sessionsRef.current.find((candidate) => candidate.id === fileSessionId)
    if (!host || host.kind !== 'files' || host.status !== 'connected') return
    if (sessionsRef.current.some((candidate) => candidate.hostSessionId === fileSessionId)) return
    const profile = profiles.find((candidate) => candidate.id === host.profileId)
    if (!profile) return
    const terminalIdentity: FileIdentity = host.fileIdentity ?? 'login'
    const rootSourceSessionId = host.fileIdentity === 'sudo-root' ? host.id : undefined
    const terminalSession: SessionTab = {
      id: crypto.randomUUID(),
      profileId: profile.id,
      kind: 'terminal',
      hostSessionId: host.id,
      terminalIdentity,
      splitTerminalOrientation: splitTerminalDefaultOrientation,
      status: 'connecting',
      currentPath: '',
      startPath: host.currentPath || '/',
      rootSourceSessionId,
      entries: [],
      selectedPaths: [],
      loading: false,
      viewMode: viewModeDefault,
      sort: { column: 'name', direction: 'ascending' },
      highlightedPath: null,
      history: [],
      historyIndex: -1,
      error: null,
    }
    const nextSessions = [...sessionsRef.current, terminalSession]
    sessionsRef.current = nextSessions
    setSessions(nextSessions)
    void connectSession(terminalSession, profile)
  }

  /** Closes and disconnects the embedded SSH terminal owned by `fileSessionId`, if open. */
  const closeSplitTerminal = (fileSessionId: string) => {
    const embedded = sessionsRef.current.find((candidate) => candidate.hostSessionId === fileSessionId)
    if (embedded) performCloseSession(embedded.id)
  }

  /** Toggles the embedded SSH terminal for `fileSessionId`; closing immediately disconnects it. */
  const toggleSplitTerminal = (fileSessionId: string) => {
    if (sessionsRef.current.some((candidate) => candidate.hostSessionId === fileSessionId)) {
      closeSplitTerminal(fileSessionId)
    } else {
      openSplitTerminal(fileSessionId)
    }
  }

  const reconnectSession = (sessionId: string) => {
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    const profile = profiles.find((candidate) => candidate.id === session?.profileId)
    if (!session || !profile) return
    if (session.hostSessionId) {
      const host = sessionsRef.current.find((candidate) => candidate.id === session.hostSessionId)
      const startPath = host?.currentPath || session.startPath || '/'
      const terminalIdentity: FileIdentity = host?.fileIdentity ?? 'login'
      const rootSourceSessionId = host?.fileIdentity === 'sudo-root' ? host.id : undefined
      const updated: SessionTab = { ...session, startPath, rootSourceSessionId, terminalIdentity }
      patchSession(session.id, { startPath, rootSourceSessionId, terminalIdentity })
      void connectSession(updated, profile)
      return
    }
    setActiveSessionId(session.id)
    void connectSession(session, profile)
  }

  /** Closes the session (and any embedded split terminals it owns) immediately and disconnects SSH. */
  const performCloseSession = (sessionId: string) => {
    const previousSessions = sessionsRef.current
    const closing = previousSessions.find((session) => session.id === sessionId)
    if (!closing) return
    const ownedEmbedded = previousSessions.filter((session) => session.hostSessionId === sessionId)
    const closingIds = new Set([sessionId, ...ownedEmbedded.map((session) => session.id)])
    for (const id of closingIds) {
      connectionAttempts.current.get(id)?.abort()
      directoryLoadIdsRef.current.delete(id)
      workspaceActionsRef.current.delete(id)
    }
    const previousTopLevel = previousSessions.filter((session) => !session.hostSessionId)
    const previousIndex = previousTopLevel.findIndex((session) => session.id === sessionId)
    const remaining = previousSessions.filter((session) => !closingIds.has(session.id))
    sessionsRef.current = remaining
    setSessions(remaining)
    setPendingHostKeys((current) => current.filter((pending) => !closingIds.has(pending.sessionId)))
    removeSessionWorkspaceState([...closingIds])
    removeSessionScriptStates([...closingIds])
    if (activeSessionId === sessionId) {
      const remainingTopLevel = remaining.filter((session) => !session.hostSessionId)
      const next = remainingTopLevel[previousIndex] ?? remainingTopLevel[previousIndex - 1]
      setActiveSessionId(next?.id ?? null)
    }
    if (!closing.hostSessionId) {
      setBrowserContextMenu(null)
      setSessionContextMenu(null)
    }
    for (const id of closingIds) {
      void window.remoteFiles.disconnect(id).catch((error) => showToast('error', errorMessage(error)))
    }
  }

  /** Checks whether closing `sessionId` would interrupt active server transfers or remote ops before closing. */
  const closeSession = (sessionId: string) => {
    const closing = sessionsRef.current.find((session) => session.id === sessionId)
    if (!closing) return
    if (closing.status !== 'connected' || typeof window.remoteFiles?.checkSessionCloseGuard !== 'function') {
      performCloseSession(sessionId)
      return
    }
    const profileName = profiles.find((candidate) => candidate.id === closing.profileId)?.name ?? ''
    void window.remoteFiles.checkSessionCloseGuard(sessionId).then((guard) => {
      if (!sessionsRef.current.some((candidate) => candidate.id === sessionId)) return
      if (guard.requiresConfirmation) {
        setCloseSessionConfirmation({ sessionId, profileName, guard })
      } else {
        performCloseSession(sessionId)
      }
    }).catch(() => {
      performCloseSession(sessionId)
    })
  }

  const confirmCloseSession = () => {
    if (!closeSessionConfirmation) return
    const { sessionId } = closeSessionConfirmation
    setCloseSessionConfirmation(null)
    performCloseSession(sessionId)
  }

  const cancelCloseSession = () => {
    setCloseSessionConfirmation(null)
  }

  const activateSession = (sessionId: string) => {
    if (activeSessionId === sessionId) return
    setBrowserContextMenu(null)
    setCreateDirectoryDialog(null)
    setActiveSessionId(sessionId)
  }

  const goHome = () => {
    setBrowserContextMenu(null)
    setCreateDirectoryDialog(null)
    setActiveSessionId(null)
  }

  const navigateSession = async (sessionId: string, remotePath: string, reveal?: DirectoryLoadOptions['reveal']): Promise<boolean> => {
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (session?.kind !== 'files' || session.status !== 'connected') return false
    if (!await loadDirectory(sessionId, remotePath, { reveal })) return false
    updateSession(sessionId, (current) => {
      if (current.history[current.historyIndex] === remotePath) return current
      const history = [...current.history.slice(0, current.historyIndex + 1), remotePath]
      return { ...current, history, historyIndex: history.length - 1 }
    })
    return true
  }

  const navigate = (remotePath: string, reveal?: DirectoryLoadOptions['reveal']): Promise<boolean> => activeSession
    ? navigateSession(activeSession.id, remotePath, reveal)
    : Promise.resolve(false)

  const locateSearchResult = async (result: { path: string }, sessionId: string) => {
    setSearchOpen(sessionId, false)
    activateSession(sessionId)
    await navigateSession(sessionId, getParentPath(result.path), { path: result.path })
  }

  const movePathHistory = (offset: -1 | 1) => {
    if (!activeSession || activeSession.kind !== 'files' || activeSession.status !== 'connected') return
    const nextIndex = activeSession.historyIndex + offset
    const remotePath = activeSession.history[nextIndex]
    if (remotePath === undefined) return
    void loadDirectory(activeSession.id, remotePath).then((loaded) => {
      if (loaded) patchSession(activeSession.id, { historyIndex: nextIndex })
    })
  }

  const trustAndReconnect = async () => {
    if (!pendingHostKey) return
    const trust: TrustHostKeyInput = {
      profileId: pendingHostKey.profile.id,
      fingerprint: pendingHostKey.fingerprint,
      previousFingerprint: pendingHostKey.previousFingerprint,
    }
    try {
      await window.remoteFiles.trustHostKey(trust)
      setPendingHostKeys((current) => current.filter((pending) => pending.sessionId !== pendingHostKey.sessionId))
      const session = sessionsRef.current.find((candidate) => candidate.id === pendingHostKey.sessionId)
      if (session) void connectSession(session, pendingHostKey.profile)
    } catch (error) {
      setPendingHostKeys((current) => current.filter((pending) => pending.sessionId !== pendingHostKey.sessionId))
      patchSession(pendingHostKey.sessionId, { status: 'disconnected', error: errorMessage(error) })
      showToast('error', errorMessage(error))
    }
  }

  const dismissHostKey = () => {
    if (!pendingHostKey) return
    setPendingHostKeys((current) => current.filter((pending) => pending.sessionId !== pendingHostKey.sessionId))
    patchSession(pendingHostKey.sessionId, { status: 'disconnected', error: msg('connections.serverFingerprintHasNotBeenVerified') })
  }

  return {
    startupConnectionAttempted: startupConnectionAttemptedRef.current,
    openSession,
    createChosenSession,
    duplicateSession,
    reorderSession,
    openSessionContextMenu,
    handleSessionTabContextMenuKeyDown,
    reconnectSession,
    openSplitTerminal,
    closeSplitTerminal,
    toggleSplitTerminal,
    closeSession,
    closeSessionConfirmation,
    confirmCloseSession,
    cancelCloseSession,
    activateSession,
    goHome,
    navigateSession,
    navigate,
    locateSearchResult,
    movePathHistory,
    trustAndReconnect,
    dismissHostKey,
  }
}
