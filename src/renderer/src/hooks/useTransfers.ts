import { type MessageValue, msg } from '@shared/i18n/messages'
import { useEffect, useRef, type MutableRefObject } from 'react'
import type { DroppedUploadEntry, RemoteEntry } from '@shared/types'
import type { SessionTab } from '@/app-types'
import type { ToastNotice } from '@/GlobalToast'
import { errorMessage } from '@/app-utils'
import { DependencyCancelledError, useFileDependencyAction } from '@/features/dependencies/DependencyProvider'

interface UseTransfersOptions {
  sessionIds: ReadonlySet<string>
  sessionId: string | null
  currentPath: string
  sessionsRef: MutableRefObject<SessionTab[]>
  loadDirectory: (sessionId: string, remotePath: string) => Promise<boolean>
  showToast: (kind: ToastNotice['kind'], message: MessageValue) => void
}

export function useTransfers({
  sessionIds,
  sessionId,
  currentPath,
  sessionsRef,
  loadDirectory,
  showToast,
}: UseTransfersOptions) {
  const withDependencies = useFileDependencyAction()
  const dependencyRuns = useRef(new Map<string, { sessionId: string; controller: AbortController }>())
  const sessionIdsRef = useRef(sessionIds)
  sessionIdsRef.current = sessionIds
  const loadDirectoryRef = useRef(loadDirectory)
  loadDirectoryRef.current = loadDirectory

  useEffect(() => {
    for (const run of dependencyRuns.current.values()) {
      if (!sessionIds.has(run.sessionId)) run.controller.abort()
    }
  }, [sessionIds])

  useEffect(() => () => {
    for (const run of dependencyRuns.current.values()) run.controller.abort()
  }, [])

  // Automatically refresh any connected file tab viewing a directory mutated by completed uploads.
  useEffect(() => {
    if (typeof window.remoteFiles?.onDirectoriesChanged !== 'function') return
    return window.remoteFiles.onDirectoriesChanged(({ profileId, directories }) => {
      if (directories.length === 0) return
      const targets = sessionsRef.current.filter((candidate) => candidate.profileId === profileId
        && candidate.kind === 'files'
        && candidate.status === 'connected'
        && directories.some((directory) => candidate.currentPath === directory
          || candidate.currentPath.startsWith(directory === '/' ? '/' : directory + '/')))
      for (const target of targets) {
        void loadDirectoryRef.current(target.id, target.currentPath)
      }
    })
  }, [sessionsRef])

  const runTransferStart = (
    activeSessionId: string,
    remoteDirectory: string,
    errorPrefix: 'upload' | 'download',
    action: () => Promise<unknown>,
  ) => {
    const runId = crypto.randomUUID()
    const controller = new AbortController()
    dependencyRuns.current.set(runId, { sessionId: activeSessionId, controller })
    void withDependencies(action, activeSessionId, remoteDirectory, controller.signal)
      .catch((error) => {
        if (!sessionIdsRef.current.has(activeSessionId) || error instanceof DependencyCancelledError || controller.signal.aborted) return
        const message = errorMessage(error)
        if (!message) return
        if (errorPrefix === 'upload') {
          showToast('error', msg('transfers.couldNotSelectUploadContent', { value1: message }))
        } else {
          showToast('error', msg('transfers.failed', { value1: msg('transfers.download'), value2: message }))
        }
      })
      .finally(() => {
        dependencyRuns.current.delete(runId)
      })
  }

  const uploadFiles = () => {
    if (!sessionId) return
    const activeSessionId = sessionId
    const remoteDirectory = currentPath
    runTransferStart(activeSessionId, remoteDirectory, 'upload', () =>
      window.remoteFiles.uploadFiles(activeSessionId, remoteDirectory))
  }

  const uploadFolder = () => {
    if (!sessionId) return
    const activeSessionId = sessionId
    const remoteDirectory = currentPath
    runTransferStart(activeSessionId, remoteDirectory, 'upload', () =>
      window.remoteFiles.uploadFolder(activeSessionId, remoteDirectory))
  }

  const uploadDroppedEntries = (entries: DroppedUploadEntry[]) => {
    if (!sessionId) return
    if (entries.length === 0) {
      showToast('info', msg('errors.droppedContentHasNoUploadableFilesOrFolders'))
      return
    }
    const activeSessionId = sessionId
    const remoteDirectory = currentPath
    runTransferStart(activeSessionId, remoteDirectory, 'upload', () =>
      window.remoteFiles.uploadDroppedEntries(activeSessionId, remoteDirectory, entries))
  }

  const download = (entries: RemoteEntry[]) => {
    if (!sessionId || entries.length === 0) return
    const activeSessionId = sessionId
    const remoteDirectory = currentPath
    const paths = entries.map((entry) => entry.path)
    runTransferStart(activeSessionId, remoteDirectory, 'download', () =>
      window.remoteFiles.downloadEntries(activeSessionId, paths))
  }

  return {
    uploadFiles,
    uploadFolder,
    uploadDroppedEntries,
    download,
  }
}
