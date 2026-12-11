import { type MessageValue, msg } from '@shared/i18n/messages'
import type { Dispatch, SetStateAction } from 'react'
import type { AssistantFileReference } from '@shared/assistant-message'
import { fileReferences } from './remote-file-drag'
import type { RemoteEntry } from '@shared/types'
import type { BrowserContextMenu, SessionTab } from '../../app-types'
import type { SessionFileWorkspaceActions } from './FileSessionWorkspace'
import type { FileContextMenuTarget, FileMenuAction } from './file-menu'
import type { ToastNotice } from '../../GlobalToast'
import type { useRemoteOperations } from '../remote-files/useRemoteOperations'
import type { useSessionOperations } from '../sessions/useSessionOperations'
import type { useTransfers } from '../../hooks/useTransfers'
import type { useScriptExecution } from './useScriptExecution'
import { errorMessage } from '../../app-utils'

type RemoteOperations = ReturnType<typeof useRemoteOperations>
type SessionOperations = ReturnType<typeof useSessionOperations>
type TransferOperations = ReturnType<typeof useTransfers>
type ScriptExecution = ReturnType<typeof useScriptExecution>

interface UseFileMenuActionsOptions {
  connectedSessionId: string | null
  currentPath: string
  canPasteRemote: boolean
  setBrowserContextMenu: Dispatch<SetStateAction<BrowserContextMenu | null>>
  setSessionContextMenu: Dispatch<SetStateAction<{ sessionId: string; x: number; y: number } | null>>
  contextMenuAnchorRef: { current: HTMLElement | null }
  setSearchOpen: (sessionId: string, open: boolean) => void
  workspaceActionsRef: { current: Map<string, SessionFileWorkspaceActions> }
  scriptExecution: Pick<ScriptExecution, 'runScript' | 'requestScriptCommandEdit'>
  transfers: Pick<TransferOperations, 'download' | 'uploadFiles' | 'uploadFolder'>
  remoteOperations: Pick<RemoteOperations,
    'copyRemoteSelection' | 'cutRemoteSelection' | 'pasteRemoteEntries' | 'requestRemoteEntriesDeletion' | 'requestRemoteEntryRename' | 'setCreateDirectoryDialog' | 'extractRemoteArchive'>
  addAssistantReferences: (sessionId: string, references: AssistantFileReference[]) => boolean
  locateSearchResult: SessionOperations['locateSearchResult']
  openEntryProperties: (sessionId: string, path: string) => void
  updateSession: (sessionId: string, update: (session: SessionTab) => SessionTab) => void
  showToast: (kind: ToastNotice['kind'], message: MessageValue, action?: ToastNotice['action']) => void
}

/**
 * Resolves browser menu targets and dispatches actions with their originating file session.
 * @param options Workspace state and the handlers for file menu actions.
 * @returns Handlers to open browser menus and execute file menu actions.
 */
export function useFileMenuActions({
  connectedSessionId,
  currentPath,
  canPasteRemote,
  setBrowserContextMenu,
  setSessionContextMenu,
  contextMenuAnchorRef,
  setSearchOpen,
  workspaceActionsRef,
  scriptExecution,
  transfers,
  remoteOperations,
  addAssistantReferences,
  locateSearchResult,
  openEntryProperties,
  updateSession,
  showToast,
}: UseFileMenuActionsOptions) {
  const openBrowserContextMenu = (menu: BrowserContextMenu) => {
    setSessionContextMenu(null)
    contextMenuAnchorRef.current = menu.anchor
    setBrowserContextMenu({ ...menu, x: Math.max(8, menu.x), y: Math.max(8, menu.y) })
  }

  const openEntryContextMenu = (entries: RemoteEntry[], x: number, y: number, anchor: HTMLElement) => {
    if (entries.length === 0) return
    openBrowserContextMenu(entries.length === 1
      ? { kind: 'single-entry', entry: entries[0], canPaste: canPasteRemote, x, y, anchor }
      : { kind: 'multiple-entries', entries: [...entries], canPaste: canPasteRemote, x, y, anchor })
  }

  /**
   * Opens the menu for the current directory.
   * @param x Horizontal menu position in the viewport.
   * @param y Vertical menu position in the viewport.
   * @param anchor Element to focus when the menu is dismissed by keyboard.
   */
  const openDirectoryContextMenu = (x: number, y: number, anchor: HTMLElement) => {
    openBrowserContextMenu({
      kind: 'directory-background',
      directory: currentPath,
      canPaste: canPasteRemote,
      x,
      y,
      anchor,
    })
  }

  /**
   * Copies a remote path to the clipboard and reports the result.
   * @param remotePath Path to copy.
   * @returns A promise that settles after the result is reported.
   */
  const copyPath = async (remotePath: string) => {
    if (!connectedSessionId) return
    try {
      await window.remoteFiles.copyRemotePath(connectedSessionId, remotePath)
      showToast('info', msg('files.pathCopied'))
    } catch (error) {
      showToast('error', msg('files.couldNotCopyPath', { "value1": errorMessage(error) }))
    }
  }

  /**
   * Applies the chosen menu action to the supplied target and file session.
   * @param action The selected command.
   * @param context The entries or directory targeted by the menu.
   * @param sessionId The source file connection.
   */
  const dispatchFileMenuAction = (action: FileMenuAction, context: FileContextMenuTarget, sessionId: string) => {
    if (context.kind === 'search-result'
      && (action.type === 'run-script' || action.type === 'adjust-script-command')) setSearchOpen(sessionId, false)
    const entry = context.kind === 'single-entry' ? context.entry
      : context.kind === 'search-result' ? context.result
        : null
    const entries = context.kind === 'single-entry' ? [context.entry]
      : context.kind === 'multiple-entries' ? context.entries
        : null
    switch (action.type) {
      case 'add-to-assistant': {
        const references = fileReferences(entries ?? (entry ? [entry] : []))
        if (addAssistantReferences(sessionId, references) && context.kind === 'search-result') showToast('info', msg('assistant.selectionAdded'))
        break
      }
      case 'properties':
        if (entry) openEntryProperties(sessionId, entry.path)
        break
      case 'preview':
        if (entry) void workspaceActionsRef.current.get(sessionId)?.previewFile(entry, action.previewType)
        break
      case 'preview-log':
        if (entry) void workspaceActionsRef.current.get(sessionId)?.previewLogFile(entry)
        break
      case 'extract-archive':
        if (entry) remoteOperations.extractRemoteArchive(entry, action.target, currentPath, action.strategy)
        break
      case 'run-script':
        if (entry) scriptExecution.runScript(entry, sessionId)
        break
      case 'adjust-script-command':
        if (entry) scriptExecution.requestScriptCommandEdit(entry, sessionId)
        break
      case 'download':
        if (entries) transfers.download(entries)
        break
      case 'open-local':
        if (entry?.type === 'file') {
          showToast('info', msg('localEdit.preparing', { name: entry.name }))
          void window.remoteFiles.openLocalEdit(sessionId, entry.path).catch(error => showToast('error', errorMessage(error)))
        }
        break
      case 'copy':
        if (entries) remoteOperations.copyRemoteSelection(entries)
        break
      case 'cut':
        if (entries) remoteOperations.cutRemoteSelection(entries)
        break
      case 'paste':
        if (context.kind === 'directory-background') remoteOperations.pasteRemoteEntries(context.directory, action.strategy)
        else if (context.kind === 'single-entry' && context.entry.type === 'directory') remoteOperations.pasteRemoteEntries(context.entry.path, action.strategy)
        else remoteOperations.pasteRemoteEntries(currentPath, action.strategy)
        break
      case 'copy-path':
        if (context.kind === 'single-entry') void copyPath(context.entry.path)
        else if (context.kind === 'directory-background') void copyPath(context.directory)
        break
      case 'delete':
        if (entries) remoteOperations.requestRemoteEntriesDeletion(entries)
        break
      case 'rename':
        if (context.kind === 'single-entry') remoteOperations.requestRemoteEntryRename(context.entry, sessionId)
        break
      case 'sort-column':
      case 'sort-direction':
        if (context.kind === 'directory-background') {
          updateSession(sessionId, (session) => session.kind !== 'files' ? session : {
            ...session,
            sort: action.type === 'sort-column'
              ? { ...session.sort, column: action.column }
              : { ...session.sort, direction: action.direction },
          })
        }
        break
      case 'create-directory':
        remoteOperations.setCreateDirectoryDialog({ name: '' })
        break
      case 'upload-files':
        transfers.uploadFiles()
        break
      case 'upload-folder':
        transfers.uploadFolder()
        break
      case 'open-location':
        if (context.kind === 'search-result') void locateSearchResult(context.result, sessionId)
        break
    }
  }

  return { openEntryContextMenu, openDirectoryContextMenu, dispatchFileMenuAction }
}
