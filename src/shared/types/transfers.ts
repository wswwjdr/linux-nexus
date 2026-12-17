import { type MessageValue } from '../i18n/messages'

export type FileTaskKind = 'copy' | 'move' | 'extract' | 'upload' | 'download'
export type FileTaskQueueLane = 'remote' | 'transfer'
export type FileTaskPhase =
  | 'queued'
  | 'scanning'
  | 'running'
  | 'cancelling'
  | 'completed'
  | 'completed-with-errors'
  | 'failed'
  | 'cancelled'

export type TransferEntryShape = 'file' | 'folder'

export type TransferChildPhase =
  | 'queued'
  | 'running'
  | 'cancelling'
  | 'completed'
  | 'failed'
  | 'cancelled'

export interface TransferChildSnapshot {
  id: string
  parentId: string
  relativePath: string
  name: string
  sourcePath: string
  destinationPath: string
  phase: TransferChildPhase
  transferredBytes: number
  totalBytes: number
  bytesPerSecond: number
  error?: MessageValue
}

export interface FileTaskCurrentItem {
  path: string
  name: string
}

export interface FileTaskFailure {
  path: string
  message: MessageValue
}

export interface FileTaskSnapshot {
  id: string
  kind: FileTaskKind
  queue: FileTaskQueueLane
  entryShape?: TransferEntryShape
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
  cancelledItems: number
  totalItems: number | null
  scannedItems: number
  transferredBytes?: number
  totalBytes?: number
  bytesPerSecond?: number
  currentItems: FileTaskCurrentItem[]
  failures: FileTaskFailure[]
  error?: MessageValue
  cancelUncertain?: boolean
  childCount?: number
}

export interface FileTasksUpdate {
  tasks: FileTaskSnapshot[]
}

export interface FileTaskChildrenUpdate {
  taskId: string
  children: TransferChildSnapshot[]
}

export interface DirectoriesChangedEvent {
  profileId: string
  directories: string[]
}

export interface SessionCloseGuard {
  activeTransferCount: number
  activeRemoteOpCount: number
  requiresConfirmation: boolean
  reason?: 'last-server-tab' | 'sudo-root-owner' | 'active-remote-ops'
}

export type RemoteOperationKind = 'copy' | 'move' | 'extract'
export type OperationExecutionStrategy = 'force' | 'skip' | 'update'
export type PasteStrategy = 'force' | 'skip'

export interface OperationExecutionRequest {
  requestId: string
  sessionId: string
  operation: RemoteOperationKind
  sourcePaths: string[]
  targetDirectory: string
  strategy: OperationExecutionStrategy
  archivePath?: string
  wrapInDirectory?: boolean
}

export type OperationExecutionResult =
  | { status: 'completed'; requestId: string; operation: RemoteOperationKind; skippedItems: number }
  | { status: 'completed-with-errors'; requestId: string; operation: RemoteOperationKind; skippedItems: number; failures: FileTaskFailure[] }
  | { status: 'cancelled'; requestId: string; operation: RemoteOperationKind; cancelUncertain: boolean }

export interface TransferEnqueueResult {
  started: boolean
  taskIds: string[]
}

export type DroppedUploadEntry =
  | { relativePath: string; type: 'directory' }
  | { relativePath: string; type: 'file'; localPath: string }
