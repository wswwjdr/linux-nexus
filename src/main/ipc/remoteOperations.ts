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
  listFileTasks,
  retryFailedFileTasks,
  retryFileTask,
  retryFileTaskChild,
  setExpandedFileTasks,
} from '../file-tasks'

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
  ipcMain.handle('files:task-retry', (_event, taskId: unknown) => {
    if (typeof taskId !== 'string' || !taskId) throw new LocalizedError(msg('errors.invalidRemoteOperationId'))
    return retryFileTask(taskId)
  })
  ipcMain.handle('files:task-child-retry', (_event, taskId: unknown, childId: unknown) => {
    if (typeof taskId !== 'string' || !taskId || typeof childId !== 'string' || !childId) {
      throw new LocalizedError(msg('errors.invalidRemoteOperationId'))
    }
    return retryFileTaskChild(taskId, childId)
  })
  ipcMain.handle('files:tasks-retry-failed', (_event, profileId: unknown) => {
    if (typeof profileId !== 'string' || !profileId) throw new LocalizedError(msg('errors.invalidRemoteOperationParameters'))
    return retryFailedFileTasks(profileId)
  })
  ipcMain.handle('files:task-dismiss', (_event, taskId: unknown) => {
    if (typeof taskId !== 'string' || !taskId) throw new LocalizedError(msg('errors.invalidRemoteOperationId'))
    return dismissFileTask(taskId)
  })
  ipcMain.handle('files:tasks-clear-finished', (_event, profileId: unknown) => {
    if (typeof profileId !== 'string' || !profileId) throw new LocalizedError(msg('errors.invalidRemoteOperationParameters'))
    clearFinishedFileTasks(profileId)
  })
}
