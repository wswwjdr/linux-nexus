import { msg, LocalizedError } from '../../shared/i18n/messages'
import { readAppSettings } from '../settings-store'
import { ipcMain } from './trusted-ipc'
import type { TextEncoding, TextSaveOptions, ContentSearchRequest, NameSearchRequest, ScriptExecutionRequest } from '@shared/types'
import { copyRemotePath, createRemoteDirectory, deleteRemoteEntries, listDirectory } from '../connections'
import { downloadEntries, uploadDroppedItems, uploadPickedFiles, uploadPickedFolder } from '../transfers'
import { previewFile, readLogPreview, releasePreview, saveTextFile } from '../previews'
import { cancelNameSearch, startNameSearch } from '../name-search'
import { cancelContentSearch, startContentSearch } from '../content-search'
import { cancelScriptExecution, startScriptExecution } from '../script-execution-runtime'
import { filesSession, renameRemoteEntry, resolveRemoteNavigationTarget } from '../remote-fs'
import { getRemoteDirectoryStats, getRemoteEntryProperties } from '../file-properties'
import { cancelRemoteDirectoryUsageTree, getRemoteDirectoryUsageTree } from '../directory-usage-tree'
import { cancelFileRootEntry, enterFileRoot, leaveFileRoot } from '../file-identity'
import { withFileCapabilities } from '../file-dependencies'
import { discardLocalEdit, exportLocalEdit, listLocalEdits, openLocalEdit, restoreLocalEditPrompt, uploadLocalEdit } from '../local-edits'

/** Registers trusted file, transfer, preview and local editing requests. */
export function registerFilesIpc(): void {
  ipcMain.handle('files:local-edit-open', (_event, sessionId: unknown, path: unknown) => openLocalEdit(sessionId, path))
  ipcMain.handle('files:local-edits-list', () => listLocalEdits())
  ipcMain.handle('files:local-edit-upload', (_event, id: unknown) => uploadLocalEdit(id))
  ipcMain.handle('files:local-edit-restore-prompt', (_event, id: unknown) => restoreLocalEditPrompt(id))
  ipcMain.handle('files:local-edit-export', (_event, id: unknown) => exportLocalEdit(id))
  ipcMain.handle('files:local-edit-discard', (_event, id: unknown) => discardLocalEdit(id))
  ipcMain.handle('files:root-enter', (_event, sessionId: unknown, password?: unknown) => enterFileRoot(sessionId, password))
  ipcMain.handle('files:root-cancel', (_event, sessionId: unknown) => cancelFileRootEntry(sessionId))
  ipcMain.handle('files:root-leave', (_event, sessionId: unknown) => leaveFileRoot(sessionId))
  ipcMain.handle('files:properties', (_event, sessionId: string, remotePath: string) =>
    withFileCapabilities(sessionId, 'properties', () => getRemoteEntryProperties(sessionId, remotePath)))
  ipcMain.handle('files:directory-stats', (_event, sessionId: string, remotePath: string) =>
    withFileCapabilities(sessionId, 'directory-stats', () => getRemoteDirectoryStats(sessionId, remotePath)))
  ipcMain.handle('files:directory-usage-tree', (_event, sessionId: string, remotePath: string, requestId: unknown) =>
    getRemoteDirectoryUsageTree(sessionId, remotePath, requestId, readAppSettings().files.directoryUsageEntryLimit))
  ipcMain.handle('files:directory-usage-tree-cancel', (_event, requestId: unknown) =>
    cancelRemoteDirectoryUsageTree(requestId))
  ipcMain.handle('files:list', (_event, sessionId: string, remotePath: string) =>
    listDirectory(sessionId, remotePath))
  ipcMain.handle('files:resolve-navigation-target', (_event, sessionId: string, remotePath: string) =>
    resolveRemoteNavigationTarget(sessionId, remotePath))
  ipcMain.handle('files:name-search', (_event, request: NameSearchRequest) => startNameSearch(request))
  ipcMain.handle('files:name-search-cancel', (_event, requestId: string) => cancelNameSearch(requestId))
  ipcMain.handle('files:content-search', (_event, request: ContentSearchRequest) => startContentSearch(request))
  ipcMain.handle('files:content-search-cancel', (_event, requestId: string) => cancelContentSearch(requestId))
  ipcMain.handle('files:script-execution-start', (_event, request: ScriptExecutionRequest) => {
    return startScriptExecution(request)
  })
  ipcMain.handle('files:script-execution-cancel', (_event, requestId: unknown) => {
    if (typeof requestId !== 'string' || !requestId) throw new LocalizedError(msg('errors.invalidScriptExecutionRequestId'))
    return cancelScriptExecution(requestId)
  })
  ipcMain.handle('files:upload-files', (_event, sessionId: unknown, remoteDirectory: unknown) => {
    if (typeof sessionId !== 'string' || !sessionId || typeof remoteDirectory !== 'string') {
      throw new LocalizedError(msg('errors.invalidUploadSourceParameters'))
    }
    return uploadPickedFiles(sessionId, remoteDirectory)
  })
  ipcMain.handle('files:upload-folder', (_event, sessionId: unknown, remoteDirectory: unknown) => {
    if (typeof sessionId !== 'string' || !sessionId || typeof remoteDirectory !== 'string') {
      throw new LocalizedError(msg('errors.invalidUploadSourceParameters'))
    }
    return uploadPickedFolder(sessionId, remoteDirectory)
  })
  ipcMain.handle('files:upload-dropped', (_event, sessionId: unknown, remoteDirectory: unknown, entries: unknown) => {
    if (typeof sessionId !== 'string' || !sessionId || typeof remoteDirectory !== 'string') {
      throw new LocalizedError(msg('errors.invalidUploadSourceParameters'))
    }
    return uploadDroppedItems(sessionId, remoteDirectory, entries)
  })
  ipcMain.handle('files:download', (_event, sessionId: unknown, remotePaths: unknown) => {
    if (typeof sessionId !== 'string' || !sessionId) {
      throw new LocalizedError(msg('errors.fileSessionIsNotConnected'))
    }
    return downloadEntries(sessionId, remotePaths)
  })
  ipcMain.handle('files:create-directory', (_event, sessionId: string, remoteDirectory: string, name: string) => {
    return withFileCapabilities(sessionId, 'create-directory', () => createRemoteDirectory(sessionId, remoteDirectory, name))
  })
  ipcMain.handle('files:rename', (_event, sessionId: string, remotePath: string, name: string) => {
    return withFileCapabilities(sessionId, 'rename', () => renameRemoteEntry(sessionId, remotePath, name))
  })
  ipcMain.handle('files:path-copy', (_event, sessionId: string, remotePath: string) => copyRemotePath(sessionId, remotePath))
  ipcMain.handle('files:delete', (_event, sessionId: string, remotePaths: unknown) => {
    if (!Array.isArray(remotePaths) || remotePaths.some((remotePath) => typeof remotePath !== 'string')) {
      throw new LocalizedError(msg('errors.invalidDeletionPath'))
    }
    return withFileCapabilities(sessionId, 'delete', () => deleteRemoteEntries(sessionId, remotePaths as string[]))
  })
  ipcMain.handle('files:preview', (_event, sessionId: string, remotePath: string, type: Parameters<typeof previewFile>[2], encoding?: TextEncoding) =>
    previewFile(sessionId, remotePath, type, encoding))
  ipcMain.handle('files:text-save', (_event, sessionId: string, remotePath: string, content: string, lineEnding: unknown, options: TextSaveOptions) => {
    return saveTextFile(sessionId, remotePath, content, lineEnding, options)
  })
  ipcMain.handle('files:preview-log', (_event, sessionId: string, remotePath: string, beforeOffset?: number, snapshotSize?: number) =>
    readLogPreview(sessionId, remotePath, beforeOffset, snapshotSize))
  ipcMain.handle('files:preview-release', (_event, token: string) => releasePreview(token))
}
