import type { MessageValue } from '../../shared/i18n/messages'
import type { FileIdentity, TransferChildPhase, TransferEntryShape } from '@shared/types'
import type { RemoteCommandTarget } from '../ssh-commands'

export type TransferDirection = 'upload' | 'download'

export interface TransferAuthContext {
  profileId: string
  sessionId: string
  identity: FileIdentity
  hostFingerprint?: string
  /** In-memory sudo password buffer (reference owned by FileIdentity; never serialized). */
  sudoPassword?: Buffer
  /** Direct command target fallback (used by tests or synthetic sessions without stored profiles). */
  fallbackTarget?: RemoteCommandTarget
}

export interface TransferUnitSpec {
  id?: string
  relativePath: string
  name: string
  sourcePath: string
  destinationPath: string
  size: number
  modifiedAtMs?: number
  lockKeys: string[]
  /** Executes the atomic file stream using a pooled transport target and reports byte deltas. */
  execute: (context: {
    target: RemoteCommandTarget
    signal: AbortSignal
    onProgress: (bytes: number) => void
    setTotalBytes: (totalBytes: number) => void
    setDestinationPath: (destinationPath: string) => void
  }) => Promise<void>
}

export interface FolderScanResult {
  units: TransferUnitSpec[]
  /** Immediate item-level failures discovered during scanning (e.g. symlinks, unreadable files, name collisions). */
  initialFailures?: Array<{ relativePath: string; name: string; sourcePath: string; destinationPath: string; message: MessageValue }>
  /** Directories touched during empty-folder creation that should trigger UI refresh. */
  mutatedDirectories?: string[]
  /** Resolved final root destination path of the folder (e.g. reserved unique download folder or remote root). */
  destinationPath?: string
}

export interface EnqueueFileTransferOptions {
  id?: string
  direction: TransferDirection
  profileId: string
  sessionId: string
  identity: FileIdentity
  title: MessageValue
  sourceDirectory?: string
  targetDirectory: string
  unit: TransferUnitSpec
  /** Resolves a live auth context when executing this transfer. */
  resolveAuth: () => TransferAuthContext
  /** Optional directory to notify on successful upload commit. */
  mutatedDirectory?: string
}

export interface EnqueueFolderTransferOptions {
  id?: string
  direction: TransferDirection
  profileId: string
  sessionId: string
  identity: FileIdentity
  title: MessageValue
  sourceDirectory?: string
  sourcePaths: string[]
  targetDirectory: string
  resolveAuth: () => TransferAuthContext
  /** Scans the folder and prepares remote/local directory structure before child files enter the FIFO queue. */
  scan: (context: {
    acquireTransport: (signal: AbortSignal) => Promise<{ target: RemoteCommandTarget; release: () => void }>
    signal: AbortSignal
    onScannedItems: (count: number) => void
  }) => Promise<FolderScanResult>
  /** Optional remote directory to notify when files inside this folder finish uploading. */
  mutatedDirectoryForUnit?: (unit: TransferUnitSpec) => string | undefined
}

export interface ManagedTransferChildState {
  id: string
  parentId: string
  relativePath: string
  name: string
  sourcePath: string
  destinationPath: string
  phase: TransferChildPhase
  transferredBytes: number
  totalBytes: number
  error?: MessageValue
  enqueueSeq: number
  unitIndex: number
  concurrencyLimit: number
  lockKeys: string[]
  spec?: TransferUnitSpec
  controller?: AbortController
  settled?: Promise<void>
}

export type TransferEntryKind = TransferEntryShape
