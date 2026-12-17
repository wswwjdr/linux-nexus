import { access } from 'node:fs/promises'
import { shell } from 'electron'
import { msg, LocalizedError } from '../../shared/i18n/messages'
import { ipcMain } from './trusted-ipc'
import type { OperationExecutionRequest } from '@shared/types'
import { executeRemoteOperation } from '../remote-operations'
import {
  cancelAllFileTasks,
  cancelFileTask,
  cancelFileTaskChild,
  clearFinishedFileTasks,
  dismissFileTask,
  getFileTaskChildren,
  getFileTaskLocalTarget,
  listFileTasks,
  setExpandedFileTasks,
} from '../file-tasks'

/**
 * Checks whether a local filesystem path currently exists and is accessible.
 * @param targetPath Local filesystem path to check.
 * @returns True if accessible, otherwise false.
 */
async function localPathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath)
    return true
  } catch {
    return false
  }
}

/**
 * Reveals a download task's local output in the OS file explorer, falling back to its target directory.
 * @param taskId Download task identifier.
 * @returns True if the file or directory was opened, false if unavailable.
 */
async function revealLocalTaskTarget(taskId: string): Promise<boolean> {
  const target = getFileTaskLocalTarget(taskId)
  if (!target) return false
  if (target.path && await localPathExists(target.path)) {
    shell.showItemInFolder(target.path)
    return true
  }
  if (target.directory && await localPathExists(target.directory)) {
    const errorMessage = await shell.openPath(target.directory)
    return errorMessage === ''
  }
  return false
}

export function registerRemoteOperationsIpc(): void {
  ipcMain.handle('files:operation-execute', (_event, request: OperationExecutionRequest) => {
    return executeRemoteOperation(request)
  })
  ipcMain.handle('files:tasks-list', () => listFileTasks())
  ipcMain.handle('files:task-children', (_event, taskId: unknown) => {
    if (typeof taskId !== 'string' || !taskId) throw new LocalizedError(msg('errors.invalidRemoteOperationId'))
    return getFileTaskChildren(taskId)
  })
  ipcMain.handle('files:tasks-set-expanded', (_event, taskIds: unknown) => {
    if (!Array.isArray(taskIds) || taskIds.some((id) => typeof id !== 'string')) {
      throw new LocalizedError(msg('errors.invalidRemoteOperationParameters'))
    }
    setExpandedFileTasks(taskIds as string[])
  })
  ipcMain.handle('files:task-cancel', (_event, taskId: unknown) => {
    if (typeof taskId !== 'string' || !taskId) throw new LocalizedError(msg('errors.invalidRemoteOperationId'))
    return cancelFileTask(taskId)
  })
  ipcMain.handle('files:task-child-cancel', (_event, taskId: unknown, childId: unknown) => {
    if (typeof taskId !== 'string' || !taskId || typeof childId !== 'string' || !childId) {
      throw new LocalizedError(msg('errors.invalidRemoteOperationId'))
    }
    return cancelFileTaskChild(taskId, childId)
  })
  ipcMain.handle('files:tasks-cancel-all', (_event, profileId: unknown) => {
    if (typeof profileId !== 'string' || !profileId) throw new LocalizedError(msg('errors.invalidRemoteOperationParameters'))
    return cancelAllFileTasks(profileId)
  })
  ipcMain.handle('files:task-dismiss', (_event, taskId: unknown) => {
    if (typeof taskId !== 'string' || !taskId) throw new LocalizedError(msg('errors.invalidRemoteOperationId'))
    return dismissFileTask(taskId)
  })
  ipcMain.handle('files:tasks-clear-finished', (_event, profileId: unknown) => {
    if (typeof profileId !== 'string' || !profileId) throw new LocalizedError(msg('errors.invalidRemoteOperationParameters'))
    clearFinishedFileTasks(profileId)
  })
  ipcMain.handle('files:task-reveal-local', (_event, taskId: unknown) => {
    if (typeof taskId !== 'string' || !taskId) throw new LocalizedError(msg('errors.invalidRemoteOperationId'))
    return revealLocalTaskTarget(taskId)
  })
}
