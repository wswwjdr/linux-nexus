import { msg, type MessageValue } from '@shared/i18n/messages'
import { useMemo, useRef, useState, type Dispatch, type FormEvent, type MutableRefObject, type SetStateAction } from 'react'
import type {
  OperationExecutionRequest,
  OperationExecutionStrategy,
  PasteStrategy,
  RemoteOperationKind,
  RemoteEntry,
  ServerProfile,
} from '@shared/types'
import type { BrowserContextMenu, SessionTab } from '@/app-types'
import { errorMessage, getParentPath } from '@/app-utils'
import { DependencyCancelledError, useFileDependencyAction } from '@/features/dependencies/DependencyProvider'
import type { RemoteClipboardItem, RemoteClipboardState } from '@/features/files/FileClipboardBar'

export interface RemoteClipboard {
  mode: 'copy' | 'cut'
  profile: Pick<ServerProfile, 'id' | 'host' | 'port' | 'username'>
  items: RemoteClipboardItem[]
}

interface RemoteEntryDeleteDialog {
  entries: RemoteEntry[]
  sessionId: string
  directory: string
}

export interface RemoteEntryRenameDialogState {
  entry: RemoteEntry
  sessionId: string
  profileId: string
}

export interface ArchiveDestinationDialogState {
  sessionId: string
  entry: Pick<RemoteEntry, 'name' | 'path'>
  directory: string
  strategy: OperationExecutionStrategy
}

interface UseRemoteOperationsOptions {
  activeSession: SessionTab | null
  connectedProfile: ServerProfile | null
  connectedSessionId: string | null
  currentPath: string
  sessionsRef: MutableRefObject<SessionTab[]>
  updateSession: (sessionId: string, update: (session: SessionTab) => SessionTab) => void
  loadDirectory: (sessionId: string, remotePath: string) => Promise<boolean>
  showToast: (kind: 'info' | 'error', message: MessageValue, action?: { label: string; onClick: () => void }) => void
  setBrowserContextMenu: Dispatch<SetStateAction<BrowserContextMenu | null>>
}

export function useRemoteOperations({
  activeSession,
  connectedProfile,
  connectedSessionId,
  currentPath,
  sessionsRef,
  updateSession,
  loadDirectory,
  showToast,
  setBrowserContextMenu,
}: UseRemoteOperationsOptions) {
  const [remoteEntryDeleteDialog, setRemoteEntryDeleteDialog] = useState<RemoteEntryDeleteDialog | null>(null)
  const [remoteEntryDeleteError, setRemoteEntryDeleteError] = useState<MessageValue | null>(null)
  const [remoteEntryDeleting, setRemoteEntryDeleting] = useState(false)
  const [remoteClipboard, setRemoteClipboard] = useState<RemoteClipboard | null>(null)
  const withDependencies = useFileDependencyAction()
  const dependencyWaits = useRef(new Map<string, AbortController>())
  const [createDirectoryDialog, setCreateDirectoryDialog] = useState<{ name: string } | null>(null)
  const [creatingDirectory, setCreatingDirectory] = useState(false)
  const [renameEntryDialog, setRenameEntryDialog] = useState<RemoteEntryRenameDialogState | null>(null)
  const [archiveDestinationDialog, setArchiveDestinationDialog] = useState<ArchiveDestinationDialogState | null>(null)

  const clipboardMatchesProfile = Boolean(remoteClipboard && connectedProfile
    && remoteClipboard.items.length > 0
    && remoteClipboard.profile.id === connectedProfile.id
    && remoteClipboard.profile.host === connectedProfile.host
    && remoteClipboard.profile.port === connectedProfile.port
    && remoteClipboard.profile.username === connectedProfile.username)

  const activeClipboard: RemoteClipboardState | null = useMemo(
    () => clipboardMatchesProfile && remoteClipboard
      ? { mode: remoteClipboard.mode, items: remoteClipboard.items }
      : null,
    [clipboardMatchesProfile, remoteClipboard],
  )

  const cutPaths: ReadonlySet<string> = useMemo(() => {
    if (!activeClipboard || activeClipboard.mode !== 'cut') return new Set<string>()
    return new Set(activeClipboard.items.map((item) => item.path))
  }, [activeClipboard])

  const canPasteRemote = Boolean(clipboardMatchesProfile && activeSession?.kind === 'files'
    && activeSession.status === 'connected')

  const setRemoteSelectionClipboard = (selectedEntries: RemoteEntry[], mode: RemoteClipboard['mode']) => {
    if (!connectedProfile || !connectedSessionId) return
    const items: RemoteClipboardItem[] = selectedEntries
      .filter((entry): entry is RemoteEntry & { type: 'file' | 'directory' } => entry.type === 'file' || entry.type === 'directory')
      .map((entry) => ({ path: entry.path, name: entry.name, type: entry.type }))
    if (items.length === 0) return
    setRemoteClipboard({
      mode,
      profile: {
        id: connectedProfile.id,
        host: connectedProfile.host,
        port: connectedProfile.port,
        username: connectedProfile.username,
      },
      items,
    })
    setBrowserContextMenu(null)
  }

  const copyRemoteSelection = (selectedEntries: RemoteEntry[]) => setRemoteSelectionClipboard(selectedEntries, 'copy')
  const cutRemoteSelection = (selectedEntries: RemoteEntry[]) => setRemoteSelectionClipboard(selectedEntries, 'cut')

  const removeClipboardItem = (path: string) => {
    setRemoteClipboard((current) => {
      if (!current) return null
      const remaining = current.items.filter((item) => item.path !== path)
      return remaining.length > 0 ? { ...current, items: remaining } : null
    })
  }

  const clearRemoteClipboard = () => setRemoteClipboard(null)

  const submitCreateDirectory = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!connectedSessionId || !createDirectoryDialog) return
    const sessionId = connectedSessionId
    const directory = currentPath
    const { name } = createDirectoryDialog
    setCreatingDirectory(true)
    try {
      await withDependencies(() => window.remoteFiles.createRemoteDirectory(sessionId, directory, name), sessionId, directory)
      setCreateDirectoryDialog(null)
      if (await loadDirectory(sessionId, directory)) showToast('info', msg('files.folderCreated'))
    } catch (error) {
      showToast('error', msg('files.couldNotCreateFolder', { "value1": errorMessage(error) }))
    } finally {
      setCreatingDirectory(false)
    }
  }

  const requestRemoteEntryRename = (entry: RemoteEntry, sessionId: string) => {
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (!session || session.kind !== 'files' || session.status !== 'connected') return
    setBrowserContextMenu(null)
    setRenameEntryDialog({ entry, sessionId, profileId: session.profileId })
  }

  const cancelRemoteEntryRename = () => setRenameEntryDialog(null)

  const submitRemoteEntryRename = async (name: string) => {
    if (!renameEntryDialog) return
    const { entry, sessionId, profileId } = renameEntryDialog
    if (name === entry.name) {
      setRenameEntryDialog(null)
      return
    }
    const targetPath = await withDependencies(() => window.remoteFiles.renameRemoteEntry(sessionId, entry.path, name), sessionId, entry.path)
    const remapPath = (path: string) => path === entry.path
      || (entry.type === 'directory' && path.startsWith(entry.path + '/'))
      ? targetPath + path.slice(entry.path.length) : path

    // Keep other tabs inside a renamed folder and recorded clipboard sources usable.
    const relatedSessions = sessionsRef.current.filter((session) => session.profileId === profileId && session.kind === 'files')
    for (const session of relatedSessions) {
      updateSession(session.id, (current) => ({
        ...current,
        currentPath: remapPath(current.currentPath),
        startPath: remapPath(current.startPath),
        history: current.history.map(remapPath),
        entries: current.entries.map((item) => ({
          ...item,
          path: remapPath(item.path),
          name: item.path === entry.path ? name : item.name,
        })),
        selectedPaths: current.selectedPaths.map(remapPath),
        highlightedPath: current.highlightedPath === null ? null : remapPath(current.highlightedPath),
      }))
    }
    setRemoteClipboard((current) => current?.profile.id === profileId
      ? {
          ...current,
          items: current.items.map((item) => ({
            ...item,
            path: remapPath(item.path),
            name: item.path === entry.path ? name : item.name,
          })),
        }
      : current)
    setRenameEntryDialog(null)
    showToast('info', msg('files.renamed'))

    const directory = getParentPath(entry.path)
    try {
      await Promise.all(relatedSessions
        .filter((session) => session.status === 'connected'
          && (session.currentPath === directory || remapPath(session.currentPath) !== session.currentPath))
        .map((session) => loadDirectory(session.id, remapPath(session.currentPath))))
    } catch (error) {
      showToast('error', msg('files.couldNotRefreshDirectory', { "value1": errorMessage(error) }))
    }
  }

  const startArchiveExtraction = (
    entry: Pick<RemoteEntry, 'name' | 'path'>,
    sessionId: string,
    targetDirectory: string,
    wrapInDirectory: boolean,
    strategy: OperationExecutionStrategy,
  ) => {
    setArchiveDestinationDialog(null)
    void startRemoteOperation('extract', [], targetDirectory, strategy, {
      archivePath: entry.path,
      wrapInDirectory,
      sessionId,
    })
  }

  const extractRemoteArchive = (
    entry: Pick<RemoteEntry, 'name' | 'path'>,
    target: 'current-directory' | 'archive-directory' | 'choose-directory',
    activeDirectory: string,
    strategy: OperationExecutionStrategy,
  ) => {
    const session = activeSession
    if (!session || session.kind !== 'files' || session.status !== 'connected') return
    setBrowserContextMenu(null)
    if (target === 'choose-directory') {
      setArchiveDestinationDialog({ sessionId: session.id, entry, directory: activeDirectory, strategy })
      return
    }
    startArchiveExtraction(entry, session.id, activeDirectory, target === 'archive-directory', strategy)
  }

  const beginArchiveExtractionAt = (targetDirectory: string) => {
    const dialog = archiveDestinationDialog
    if (!dialog) return
    startArchiveExtraction(dialog.entry, dialog.sessionId, targetDirectory, false, dialog.strategy)
  }

  const createArchiveDestinationDirectory = async (directory: string, name: string) => {
    const dialog = archiveDestinationDialog
    if (!dialog) return
    await withDependencies(() => window.remoteFiles.createRemoteDirectory(dialog.sessionId, directory, name), dialog.sessionId, directory)
  }

  const requestRemoteEntriesDeletion = (entries: RemoteEntry[]) => {
    if (entries.length === 0 || !connectedSessionId) return
    setBrowserContextMenu(null)
    setRemoteEntryDeleteError(null)
    setRemoteEntryDeleteDialog({ entries, sessionId: connectedSessionId, directory: currentPath })
  }

  const cancelRemoteEntryDeletion = () => {
    if (remoteEntryDeleting) return
    setRemoteEntryDeleteDialog(null)
    setRemoteEntryDeleteError(null)
  }

  const confirmRemoteEntryDeletion = async () => {
    if (!remoteEntryDeleteDialog || remoteEntryDeleting) return
    const { entries, sessionId, directory } = remoteEntryDeleteDialog
    setRemoteEntryDeleting(true)
    setRemoteEntryDeleteError(null)
    try {
      await withDependencies(() => window.remoteFiles.deleteRemoteEntries(sessionId, entries.map((entry) => entry.path)), sessionId, directory)
    } catch (error) {
      setRemoteEntryDeleteError(errorMessage(error))
      setRemoteEntryDeleting(false)
      return
    } finally {
      setRemoteEntryDeleting(false)
    }

    const deletedPaths = new Set(entries.map((entry) => entry.path))
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (session) {
      setRemoteClipboard((current) => {
        if (!current || current.profile.id !== session.profileId) return current
        const remaining = current.items.filter((item) => !deletedPaths.has(item.path)
          && !entries.some((deleted) => deleted.type === 'directory' && item.path.startsWith(deleted.path + '/')))
        return remaining.length > 0 ? { ...current, items: remaining } : null
      })
    }

    updateSession(sessionId, (current) => ({
      ...current,
      entries: current.entries.filter((item) => !deletedPaths.has(item.path)),
    }))
    await loadDirectory(sessionId, directory)

    setRemoteEntryDeleteDialog(null)
    setRemoteEntryDeleteError(null)
    showToast('info', msg('files.deletedItems', { "count": entries.length }))
  }

  /**
   * Queues and runs a remote file operation in the server task queue, refreshing affected tabs when finished.
   */
  const startRemoteOperation = async (
    operation: RemoteOperationKind,
    sourcePaths: string[],
    targetDirectory: string,
    strategy: OperationExecutionStrategy,
    extra?: { archivePath?: string; wrapInDirectory?: boolean; sessionId?: string },
  ) => {
    const sessionId = extra?.sessionId ?? activeSession?.id
    const session = sessionId ? sessionsRef.current.find((candidate) => candidate.id === sessionId) : null
    if (!session || session.kind !== 'files' || session.status !== 'connected') return
    setBrowserContextMenu(null)

    if (operation !== 'extract') {
      if (sourcePaths.some((sourcePath) => targetDirectory === sourcePath || targetDirectory.startsWith(sourcePath + '/'))) {
        showToast('error', msg('errors.cannotCopyOrMoveAFolderIntoItselfOrA'))
        return
      }
    }

    const request: OperationExecutionRequest = {
      requestId: window.crypto.randomUUID(),
      sessionId: session.id,
      operation,
      sourcePaths: [...sourcePaths],
      targetDirectory,
      strategy,
      ...(extra?.archivePath ? { archivePath: extra.archivePath, wrapInDirectory: extra.wrapInDirectory } : {}),
    }
    const controller = new AbortController()
    dependencyWaits.current.set(request.requestId, controller)
    const clipboardAtStart = remoteClipboard

    try {
      const result = await withDependencies(
        () => window.remoteFiles.executeOperation(request),
        session.id,
        request.archivePath ?? targetDirectory,
        controller.signal,
      )
      if (result.status === 'completed' && result.skippedItems === 0 && operation === 'move' && strategy === 'force') {
        setRemoteClipboard((current) => current === clipboardAtStart && current?.mode === 'cut'
          && current.profile.id === session.profileId
          && current.items.length === request.sourcePaths.length
          && current.items.every((item, index) => item.path === request.sourcePaths[index]) ? null : current)
      }
    } catch (error) {
      if (error instanceof DependencyCancelledError) return
      // Execution errors inside a queued task are displayed in the Task Center; pre-task validation errors surface here if needed.
    } finally {
      dependencyWaits.current.delete(request.requestId)
      const affectedDirectories = new Set([
        ...request.sourcePaths.map(getParentPath),
        request.targetDirectory,
      ])
      const refreshSessions = sessionsRef.current.filter((candidate) => candidate.profileId === session.profileId
        && candidate.kind === 'files' && candidate.status === 'connected'
        && [...affectedDirectories].some((directory) => candidate.currentPath === directory
          || candidate.currentPath.startsWith(directory === '/' ? '/' : directory + '/')))
      try {
        await Promise.all(refreshSessions.map((candidate) => loadDirectory(candidate.id, candidate.currentPath)))
      } catch (error) {
        showToast('error', msg('files.couldNotRefreshDirectory', { "value1": errorMessage(error) }))
      }
    }
  }

  const beginRemoteMove = (sourcePaths: string[], targetDirectory: string) => {
    void startRemoteOperation('move', sourcePaths, targetDirectory, 'force')
  }

  const pasteRemoteEntries = (targetDirectory: string, strategy: PasteStrategy = 'force') => {
    if (!remoteClipboard || !canPasteRemote) return
    const operation = remoteClipboard.mode === 'cut' ? 'move' : 'copy'
    void startRemoteOperation(operation, remoteClipboard.items.map((item) => item.path), targetDirectory, strategy)
  }

  return {
    canPasteRemote,
    remoteClipboard,
    activeClipboard,
    cutPaths,
    remoteEntryDeleteDialog,
    remoteEntryDeleteError,
    remoteEntryDeleting,
    createDirectoryDialog,
    setCreateDirectoryDialog,
    creatingDirectory,
    renameEntryDialog,
    requestRemoteEntryRename,
    cancelRemoteEntryRename,
    submitRemoteEntryRename,
    archiveDestinationDialog,
    submitCreateDirectory,
    extractRemoteArchive,
    beginArchiveExtractionAt,
    createArchiveDestinationDirectory,
    setArchiveDestinationDialog,
    requestRemoteEntriesDeletion,
    cancelRemoteEntryDeletion,
    confirmRemoteEntryDeletion,
    copyRemoteSelection,
    cutRemoteSelection,
    removeClipboardItem,
    clearRemoteClipboard,
    beginRemoteMove,
    pasteRemoteEntries,
  }
}
