import { type MessageValue, messageFromUnknown, msg, LocalizedError } from '../shared/i18n/messages'
import type {
  DirectoriesChangedEvent,
  FileTaskChildrenUpdate,
  FileTaskCurrentItem,
  FileTaskFailure,
  FileTaskKind,
  FileTaskPhase,
  FileTaskQueueLane,
  FileTaskSnapshot,
  FileTasksUpdate,
  OperationExecutionStrategy,
  TransferChildSnapshot,
} from '@shared/types'
import { DependencyRequiredError } from '../shared/dependency-error'
import { getMainWindow } from './runtime'
import { waitWithSignal } from './stream-utils'
import { transferQueueEngine } from './transfers/scheduler'

const PROGRESS_THROTTLE_MS = 100
const DIRECTORY_CHANGE_DEBOUNCE_MS = 250
const MAX_FINISHED_REMOTE_TASKS_PER_PROFILE = 500

export interface FileTaskDescriptor {
  id: string
  kind: FileTaskKind
  queue: FileTaskQueueLane
  profileId: string
  sessionId: string
  title: MessageValue
  strategy?: OperationExecutionStrategy
  sourceDirectory?: string
  sourcePaths: string[]
  targetDirectory: string
}

export type FileTaskRunOutcome<T> =
  | { status: 'completed'; value: T }
  | { status: 'completed-with-errors'; value: T; failures?: FileTaskFailure[] }
  | { status: 'cancelled'; value: T; cancelUncertain?: boolean }
  | { status: 'discard'; value: T }

export interface FileTaskHandle {
  setScanning(scannedItems: number): void
  setTotalItems(totalItems: number | null): void
  setTotalBytes(totalBytes: number | null): void
  startItem(path: string, name: string, totalBytes?: number): void
  advanceItemBytes(path: string, bytes: number): void
  completeItem(path?: string, options?: { skipped?: boolean }): void
  failItem(path: string, message: MessageValue): void
  cancelItem(path: string): void
  addFailures(failures: FileTaskFailure[]): void
}

interface ManagedRemoteTask {
  id: string
  kind: FileTaskKind
  queue: FileTaskQueueLane
  profileId: string
  sessionId: string
  title: MessageValue
  phase: FileTaskPhase
  strategy?: OperationExecutionStrategy
  sourceDirectory?: string
  sourcePaths: string[]
  targetDirectory: string
  createdAt: number
  startedAt?: number
  completedAt?: number
  completedItems: number
  skippedItems: number
  failedItems: number
  totalItems: number | null
  scannedItems: number
  settledBytes: number
  totalBytes: number | null
  activeItemBytes: Map<string, { transferred: number; total: number }>
  currentItems: Map<string, FileTaskCurrentItem>
  failures: FileTaskFailure[]
  error?: MessageValue
  cancelUncertain?: boolean
  controller: AbortController
  settled: Promise<void>
}

type TaskListener = (update: FileTasksUpdate) => void
type ChildrenListener = (update: FileTaskChildrenUpdate) => void
type DirectoryListener = (event: DirectoriesChangedEvent) => void

const remoteTasks = new Map<string, ManagedRemoteTask>()
const remoteQueues = new Map<string, Promise<void>>()
const listeners = new Set<TaskListener>()
const childrenListeners = new Set<ChildrenListener>()
const directoryListeners = new Set<DirectoryListener>()
const expandedFolderIds = new Set<string>()
const dirtyFolderIds = new Set<string>()
const pendingDirectories = new Map<string, Set<string>>()

let broadcastTimer: NodeJS.Timeout | undefined
let lastBroadcastAt = 0
let directoryTimer: NodeJS.Timeout | undefined

function isActivePhase(phase: FileTaskPhase): boolean {
  return phase === 'queued' || phase === 'scanning' || phase === 'running' || phase === 'cancelling'
}

function currentTransferredBytes(task: ManagedRemoteTask): number {
  let active = 0
  for (const entry of task.activeItemBytes.values()) active += entry.transferred
  const total = task.settledBytes + active
  return task.totalBytes !== null ? Math.min(task.totalBytes, total) : total
}

function settleActiveItemBytes(task: ManagedRemoteTask, mode: 'complete' | 'preserve'): void {
  for (const entry of task.activeItemBytes.values()) {
    task.settledBytes += mode === 'complete' ? entry.total : entry.transferred
  }
  task.activeItemBytes.clear()
}

function remoteToSnapshot(task: ManagedRemoteTask): FileTaskSnapshot {
  return {
    id: task.id,
    kind: task.kind,
    queue: task.queue,
    profileId: task.profileId,
    sessionId: task.sessionId,
    title: task.title,
    phase: task.phase,
    ...(task.strategy ? { strategy: task.strategy } : {}),
    ...(task.sourceDirectory !== undefined ? { sourceDirectory: task.sourceDirectory } : {}),
    sourcePaths: [...task.sourcePaths],
    targetDirectory: task.targetDirectory,
    createdAt: task.createdAt,
    ...(task.startedAt !== undefined ? { startedAt: task.startedAt } : {}),
    ...(task.completedAt !== undefined ? { completedAt: task.completedAt } : {}),
    completedItems: task.completedItems,
    skippedItems: task.skippedItems,
    failedItems: task.failedItems,
    cancelledItems: 0,
    totalItems: task.totalItems,
    scannedItems: task.scannedItems,
    ...(task.totalBytes !== null ? { transferredBytes: currentTransferredBytes(task), totalBytes: task.totalBytes } : {}),
    currentItems: [...task.currentItems.values()].map((item) => ({ ...item })),
    failures: task.failures.map((failure) => ({ ...failure })),
    ...(task.error !== undefined ? { error: task.error } : {}),
    ...(task.cancelUncertain ? { cancelUncertain: true } : {}),
  }
}

function flushBroadcast(): void {
  if (broadcastTimer) {
    clearTimeout(broadcastTimer)
    broadcastTimer = undefined
  }
  lastBroadcastAt = Date.now()
  const now = lastBroadcastAt
  const update: FileTasksUpdate = { tasks: listFileTasks(now) }
  const window = getMainWindow()
  if (window && !window.isDestroyed()) {
    window.webContents.send('files:tasks-update', update)
  }
  for (const listener of [...listeners]) listener(update)

  if (dirtyFolderIds.size > 0) {
    const folders = [...dirtyFolderIds]
    dirtyFolderIds.clear()
    for (const folderId of folders) {
      if (!expandedFolderIds.has(folderId)) continue
      if (!transferQueueEngine.hasEntry(folderId)) {
        expandedFolderIds.delete(folderId)
        continue
      }
      const childUpdate: FileTaskChildrenUpdate = {
        taskId: folderId,
        children: transferQueueEngine.listChildren(folderId, now),
      }
      if (window && !window.isDestroyed()) {
        window.webContents.send('files:task-children-update', childUpdate)
      }
      for (const listener of [...childrenListeners]) listener(childUpdate)
    }
  }
}

function scheduleBroadcast(immediate = false, touchedFolders?: Iterable<string>): void {
  if (touchedFolders) {
    for (const id of touchedFolders) {
      if (expandedFolderIds.has(id)) dirtyFolderIds.add(id)
    }
  }
  if (immediate) {
    flushBroadcast()
    return
  }
  const delay = PROGRESS_THROTTLE_MS - (Date.now() - lastBroadcastAt)
  if (delay <= 0) {
    flushBroadcast()
  } else if (!broadcastTimer) {
    broadcastTimer = setTimeout(flushBroadcast, delay)
    broadcastTimer.unref?.()
  }
}

function notifyDirectoryMutated(profileId: string, directory: string): void {
  let set = pendingDirectories.get(profileId)
  if (!set) {
    set = new Set()
    pendingDirectories.set(profileId, set)
  }
  set.add(directory)
  if (!directoryTimer) {
    directoryTimer = setTimeout(() => {
      directoryTimer = undefined
      const window = getMainWindow()
      for (const [id, dirs] of [...pendingDirectories.entries()]) {
        pendingDirectories.delete(id)
        const event: DirectoriesChangedEvent = { profileId: id, directories: [...dirs] }
        if (window && !window.isDestroyed()) {
          window.webContents.send('files:directories-changed', event)
        }
        for (const listener of [...directoryListeners]) listener(event)
      }
    }, DIRECTORY_CHANGE_DEBOUNCE_MS)
    directoryTimer.unref?.()
  }
}

// Wire the file-level transfer scheduler into the unified task center broadcaster.
transferQueueEngine.configure({
  onChange: (immediate, touchedFolders) => scheduleBroadcast(immediate, touchedFolders),
  onDirectoryMutated: (profileId, directory) => notifyDirectoryMutated(profileId, directory),
})

function pruneFinishedRemoteTasks(profileId: string): void {
  const finishedCompleted: string[] = []
  let finishedTotal = 0
  for (const [id, task] of remoteTasks) {
    if (task.profileId !== profileId || isActivePhase(task.phase)) continue
    finishedTotal += 1
    if (task.phase === 'completed') finishedCompleted.push(id)
  }
  let excess = finishedTotal - MAX_FINISHED_REMOTE_TASKS_PER_PROFILE
  for (const id of finishedCompleted) {
    if (excess <= 0) break
    remoteTasks.delete(id)
    excess -= 1
  }
}

function createTaskHandle(task: ManagedRemoteTask): FileTaskHandle {
  const ensurePhase = (nextPhase: 'scanning' | 'running') => {
    if (task.phase !== 'cancelling') task.phase = nextPhase
  }

  return {
    setScanning(scannedItems) {
      ensurePhase('scanning')
      task.scannedItems = scannedItems
      scheduleBroadcast(false)
    },
    setTotalItems(totalItems) {
      ensurePhase('running')
      task.totalItems = totalItems
      scheduleBroadcast(true)
    },
    setTotalBytes(totalBytes) {
      ensurePhase('running')
      task.totalBytes = totalBytes
      scheduleBroadcast(true)
    },
    startItem(path, name, totalBytes) {
      ensurePhase('running')
      task.currentItems.set(path, { path, name })
      if (totalBytes !== undefined) {
        task.activeItemBytes.set(path, { transferred: 0, total: Math.max(0, totalBytes) })
      }
      scheduleBroadcast(true)
    },
    advanceItemBytes(path, bytes) {
      if (bytes <= 0) return
      const entry = task.activeItemBytes.get(path)
      if (entry) {
        entry.transferred = entry.total > 0
          ? Math.min(entry.total, entry.transferred + bytes)
          : entry.transferred + bytes
      } else {
        task.settledBytes += bytes
      }
      scheduleBroadcast(false)
    },
    completeItem(path, options) {
      ensurePhase('running')
      if (path !== undefined) {
        task.currentItems.delete(path)
        const entry = task.activeItemBytes.get(path)
        if (entry) {
          task.settledBytes += entry.total
          task.activeItemBytes.delete(path)
        }
      } else {
        task.currentItems.clear()
        settleActiveItemBytes(task, 'complete')
      }
      if (options?.skipped) task.skippedItems += 1
      else task.completedItems += 1
      scheduleBroadcast(false)
    },
    failItem(path, message) {
      ensurePhase('running')
      task.currentItems.delete(path)
      const entry = task.activeItemBytes.get(path)
      if (entry) {
        task.settledBytes += entry.total
        task.activeItemBytes.delete(path)
      }
      task.failedItems += 1
      task.failures.push({ path, message })
      scheduleBroadcast(true)
    },
    cancelItem(path) {
      task.currentItems.delete(path)
      const entry = task.activeItemBytes.get(path)
      if (entry) {
        task.settledBytes += entry.transferred
        task.activeItemBytes.delete(path)
      }
      scheduleBroadcast(true)
    },
    addFailures(failures) {
      if (failures.length === 0) return
      task.failures.push(...failures)
      task.failedItems = task.failures.length
      scheduleBroadcast(true)
    },
  }
}

function isAbortError(error: unknown): boolean {
  if (error instanceof Error) return error.name === 'AbortError' || (error as NodeJS.ErrnoException).code === 'ABORT_ERR'
  if (typeof error !== 'object' || error === null) return false
  return ('name' in error && error.name === 'AbortError') || ('code' in error && error.code === 'ABORT_ERR')
}

export function listFileTasks(now = Date.now()): FileTaskSnapshot[] {
  return [
    ...transferQueueEngine.listSnapshots(now),
    ...[...remoteTasks.values()].map(remoteToSnapshot),
  ]
}

export function getFileTaskChildren(taskId: string): TransferChildSnapshot[] {
  return transferQueueEngine.listChildren(taskId)
}

/**
 * Resolves the trusted local filesystem target for a download task.
 * @param taskId Task identifier to resolve.
 * @returns Local target path and directory, or null if not a download task.
 */
export function getFileTaskLocalTarget(taskId: string): { path?: string; directory: string } | null {
  return transferQueueEngine.getLocalTargetForTask(taskId)
}

export function setExpandedFileTasks(taskIds: string[]): void {
  expandedFolderIds.clear()
  for (const id of taskIds) {
    if (typeof id === 'string' && id) expandedFolderIds.add(id)
  }
}

export function subscribeFileTasks(listener: TaskListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function subscribeFileTaskChildren(listener: ChildrenListener): () => void {
  childrenListeners.add(listener)
  return () => childrenListeners.delete(listener)
}

export function subscribeDirectoriesChanged(listener: DirectoryListener): () => void {
  directoryListeners.add(listener)
  return () => directoryListeners.delete(listener)
}

export async function resetFileTasksForTests(): Promise<void> {
  for (const task of remoteTasks.values()) {
    task.controller.abort()
  }
  remoteTasks.clear()
  remoteQueues.clear()
  expandedFolderIds.clear()
  dirtyFolderIds.clear()
  pendingDirectories.clear()
  if (broadcastTimer) {
    clearTimeout(broadcastTimer)
    broadcastTimer = undefined
  }
  if (directoryTimer) {
    clearTimeout(directoryTimer)
    directoryTimer = undefined
  }
  await transferQueueEngine.resetForTests()
}

/**
 * Runs a serial per-server remote operation task (copy, move, extract) inside the unified Task Center.
 * Remote operations stay completely independent of upload/download transfer concurrency slots.
 */
export function runFileTask<T>(
  descriptor: FileTaskDescriptor,
  runner: (handle: FileTaskHandle, signal: AbortSignal) => Promise<FileTaskRunOutcome<T>>,
  onCancelledBeforeStart?: () => T,
): Promise<T> {
  if (remoteTasks.has(descriptor.id) || transferQueueEngine.hasEntry(descriptor.id)) {
    throw new LocalizedError(descriptor.queue === 'remote'
      ? msg('errors.duplicateRemoteOperationId')
      : msg('errors.duplicateTransferRequestId'))
  }

  const queueKey = `${descriptor.profileId}:${descriptor.queue}`
  const previous = remoteQueues.get(queueKey) ?? Promise.resolve()
  const wasQueued = remoteQueues.has(queueKey)

  let releaseTurn!: () => void
  const turn = new Promise<void>((resolve) => { releaseTurn = resolve })
  const queueTail = previous.then(() => turn)
  remoteQueues.set(queueKey, queueTail)

  const now = Date.now()
  const task: ManagedRemoteTask = {
    id: descriptor.id,
    kind: descriptor.kind,
    queue: descriptor.queue,
    profileId: descriptor.profileId,
    sessionId: descriptor.sessionId,
    title: descriptor.title,
    phase: wasQueued ? 'queued' : 'running',
    strategy: descriptor.strategy,
    sourceDirectory: descriptor.sourceDirectory,
    sourcePaths: [...descriptor.sourcePaths],
    targetDirectory: descriptor.targetDirectory,
    createdAt: now,
    ...(wasQueued ? {} : { startedAt: now }),
    completedItems: 0,
    skippedItems: 0,
    failedItems: 0,
    totalItems: null,
    scannedItems: 0,
    settledBytes: 0,
    totalBytes: null,
    activeItemBytes: new Map(),
    currentItems: new Map(),
    failures: [],
    controller: new AbortController(),
    settled: Promise.resolve(),
  }
  remoteTasks.set(task.id, task)
  scheduleBroadcast(true)

  const handle = createTaskHandle(task)

  const execution = (async (): Promise<T> => {
    try {
      if (wasQueued) {
        try {
          await waitWithSignal(previous, task.controller.signal)
        } catch (error) {
          if (task.controller.signal.aborted && isAbortError(error)) {
            task.phase = 'cancelled'
            task.cancelUncertain = false
            task.completedAt ??= Date.now()
            scheduleBroadcast(true)
            if (onCancelledBeforeStart) return onCancelledBeforeStart()
            throw error
          }
          throw error
        }
      }

      if (task.controller.signal.aborted) {
        task.phase = 'cancelled'
        task.cancelUncertain = false
        task.completedAt ??= Date.now()
        scheduleBroadcast(true)
        if (onCancelledBeforeStart) return onCancelledBeforeStart()
        throw new DOMException('Aborted', 'AbortError')
      }

      if (task.phase === 'queued') task.phase = 'running'
      task.startedAt ??= Date.now()
      scheduleBroadcast(true)

      const outcome = await runner(handle, task.controller.signal)

      if (outcome.status === 'discard') {
        remoteTasks.delete(task.id)
        scheduleBroadcast(true)
        return outcome.value
      }

      task.currentItems.clear()

      if (outcome.status === 'completed') {
        settleActiveItemBytes(task, 'complete')
        task.phase = 'completed'
        task.completedAt ??= Date.now()
        pruneFinishedRemoteTasks(task.profileId)
        scheduleBroadcast(true)
        return outcome.value
      }

      if (outcome.status === 'completed-with-errors') {
        settleActiveItemBytes(task, 'complete')
        if (outcome.failures && outcome.failures.length > task.failures.length) {
          task.failures = [...outcome.failures]
          task.failedItems = outcome.failures.length
        }
        task.phase = 'completed-with-errors'
        task.completedAt ??= Date.now()
        pruneFinishedRemoteTasks(task.profileId)
        scheduleBroadcast(true)
        return outcome.value
      }

      settleActiveItemBytes(task, 'preserve')
      task.phase = 'cancelled'
      task.cancelUncertain = outcome.cancelUncertain ?? false
      task.completedAt ??= Date.now()
      pruneFinishedRemoteTasks(task.profileId)
      scheduleBroadcast(true)
      return outcome.value
    } catch (error) {
      if (error instanceof DependencyRequiredError) {
        remoteTasks.delete(task.id)
        scheduleBroadcast(true)
        throw error
      }
      if (task.controller.signal.aborted && isAbortError(error)) {
        task.currentItems.clear()
        settleActiveItemBytes(task, 'preserve')
        task.phase = 'cancelled'
        task.completedAt ??= Date.now()
        pruneFinishedRemoteTasks(task.profileId)
        scheduleBroadcast(true)
        if (onCancelledBeforeStart) return onCancelledBeforeStart()
        throw error
      }
      task.currentItems.clear()
      settleActiveItemBytes(task, 'preserve')
      task.phase = 'failed'
      task.error = messageFromUnknown(error)
      task.completedAt ??= Date.now()
      pruneFinishedRemoteTasks(task.profileId)
      scheduleBroadcast(true)
      throw error
    } finally {
      releaseTurn()
      void queueTail.then(() => {
        if (remoteQueues.get(queueKey) === queueTail) remoteQueues.delete(queueKey)
      })
    }
  })()

  task.settled = execution.then(() => undefined, () => undefined)
  return execution
}

export function cancelFileTask(taskId: string): boolean {
  if (transferQueueEngine.hasEntry(taskId)) {
    return transferQueueEngine.cancelEntry(taskId)
  }
  const task = remoteTasks.get(taskId)
  if (!task || !isActivePhase(task.phase)) return false
  if (task.phase === 'scanning' || task.phase === 'running') {
    task.phase = 'cancelling'
    scheduleBroadcast(true)
  }
  task.controller.abort()
  return true
}

export function cancelFileTaskChild(taskId: string, childId: string): boolean {
  return transferQueueEngine.cancelChild(taskId, childId)
}

export function cancelAllFileTasks(profileId: string): number {
  let count = transferQueueEngine.cancelAllForProfile(profileId)
  let remoteChanged = false
  for (const task of remoteTasks.values()) {
    if (task.profileId !== profileId || !isActivePhase(task.phase)) continue
    if (task.phase === 'scanning' || task.phase === 'running') task.phase = 'cancelling'
    task.controller.abort()
    count += 1
    remoteChanged = true
  }
  if (remoteChanged) scheduleBroadcast(true)
  return count
}

export function dismissFileTask(taskId: string): boolean {
  if (transferQueueEngine.hasEntry(taskId)) {
    expandedFolderIds.delete(taskId)
    return transferQueueEngine.dismissEntry(taskId)
  }
  const task = remoteTasks.get(taskId)
  if (!task || isActivePhase(task.phase)) return false
  remoteTasks.delete(taskId)
  scheduleBroadcast(true)
  return true
}

export function clearFinishedFileTasks(profileId: string): void {
  const transferChanged = transferQueueEngine.clearFinishedForProfile(profileId)
  let remoteChanged = false
  for (const [id, task] of remoteTasks) {
    if (task.profileId !== profileId || isActivePhase(task.phase)) continue
    remoteTasks.delete(id)
    remoteChanged = true
  }
  if (remoteChanged && !transferChanged) scheduleBroadcast(true)
}

export function hasActiveTransfersForProfile(profileId: string): boolean {
  return transferQueueEngine.countActiveForProfile(profileId) > 0
}

export function countActiveTransfersForProfile(profileId: string): number {
  return transferQueueEngine.countActiveForProfile(profileId)
}

export function countActiveSudoTransfersForSession(profileId: string, sessionId: string): number {
  return transferQueueEngine.countActiveSudoForSession(profileId, sessionId)
}

export function countActiveRemoteOpsForSession(sessionId: string): number {
  let count = 0
  for (const task of remoteTasks.values()) {
    if (task.sessionId === sessionId && isActivePhase(task.phase)) count += 1
  }
  return count
}

export function countActiveTransfersGlobal(): number {
  return transferQueueEngine.countActiveGlobal()
}

export async function cancelRemoteTasksForSession(sessionId: string): Promise<void> {
  const matching = [...remoteTasks.values()].filter((task) => task.sessionId === sessionId)
  for (const task of matching) {
    if (isActivePhase(task.phase)) {
      if (task.phase === 'scanning' || task.phase === 'running') task.phase = 'cancelling'
      task.controller.abort()
    }
  }
  if (matching.length) scheduleBroadcast(true)
  await Promise.all(matching.map((task) => task.settled))
}

export async function cancelSudoTransfersForSession(profileId: string, sessionId: string): Promise<void> {
  await transferQueueEngine.cancelSudoSessionTransfers(profileId, sessionId)
}

export async function cancelAllTransfersForProfile(profileId: string): Promise<void> {
  await transferQueueEngine.cancelAndDisposeProfile(profileId)
}

export async function cancelAllTransfersAndPools(): Promise<void> {
  await transferQueueEngine.cancelAndDisposeAll()
}

/** Backwards-friendly helper used when revoking a session's remote ops + sudo transfers. */
export async function cancelFileTasksForSession(sessionId: string, profileId?: string): Promise<void> {
  await Promise.all([
    cancelRemoteTasksForSession(sessionId),
    profileId ? cancelSudoTransfersForSession(profileId, sessionId) : Promise.resolve(),
  ])
}
