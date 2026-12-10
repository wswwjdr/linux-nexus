import { randomUUID } from 'node:crypto'
import { type MessageValue, messageFromUnknown, msg } from '../../shared/i18n/messages'
import type {
  FileIdentity,
  FileTaskCurrentItem,
  FileTaskFailure,
  FileTaskPhase,
  FileTaskSnapshot,
  TransferChildSnapshot,
} from '@shared/types'
import { readAppSettings } from '../settings-store'
import { TransferTransportPoolManager, transferTransportPool } from './transport-pool'
import type {
  EnqueueFileTransferOptions,
  EnqueueFolderTransferOptions,
  ManagedTransferChildState,
  TransferAuthContext,
  TransferDirection,
  TransferUnitSpec,
} from './types'

const SPEED_WINDOW_MS = 2000
const SPEED_TICK_MS = 500
const MAX_FINISHED_ENTRIES_PER_PROFILE = 500

class RollingSpeedMeter {
  private readonly samples: Array<{ at: number; bytes: number }> = []
  private startedAt = 0

  start(now = Date.now()): void {
    this.samples.length = 0
    this.startedAt = now
  }

  record(bytes: number, now = Date.now()): void {
    if (bytes <= 0) return
    if (this.startedAt === 0) this.startedAt = now
    this.samples.push({ at: now, bytes })
    this.prune(now)
  }

  rate(now = Date.now()): number {
    this.prune(now)
    if (this.samples.length === 0) return 0
    let total = 0
    for (const sample of this.samples) total += sample.bytes
    const elapsedMs = Math.max(250, Math.min(SPEED_WINDOW_MS, now - this.startedAt))
    return Math.round((total * 1000) / elapsedMs)
  }

  reset(): void {
    this.samples.length = 0
    this.startedAt = 0
  }

  private prune(now: number): void {
    const cutoff = now - SPEED_WINDOW_MS
    while (this.samples.length > 0 && this.samples[0].at < cutoff) {
      this.samples.shift()
    }
  }
}

class TargetPathLockTable {
  private readonly owners = new Map<string, string>()

  canAcquire(keys: readonly string[]): boolean {
    for (const key of keys) {
      if (this.owners.has(key)) return false
    }
    return true
  }

  acquire(keys: readonly string[], unitId: string): void {
    for (const key of keys) this.owners.set(key, unitId)
  }

  release(keys: readonly string[], unitId: string): void {
    for (const key of keys) {
      if (this.owners.get(key) === unitId) this.owners.delete(key)
    }
  }

  clear(): void {
    this.owners.clear()
  }
}

interface InternalUnit extends ManagedTransferChildState {
  entry: ManagedTransferEntry
  speed: RollingSpeedMeter
  mutatedDirectory?: string
}

interface ManagedTransferEntry {
  id: string
  direction: TransferDirection
  shape: 'file' | 'folder'
  profileId: string
  sessionId: string
  identity: FileIdentity
  title: MessageValue
  sourceDirectory?: string
  sourcePaths: string[]
  targetDirectory: string
  resolveAuth: () => TransferAuthContext
  enqueueSeq: number
  concurrencyLimit: number
  /** Folder scan phase state */
  scanPhase: 'idle' | 'scanning' | 'done' | 'failed' | 'cancelled'
  scannedItems: number
  scanError?: MessageValue
  scanController?: AbortController
  scanSettled?: Promise<void>
  scanFn?: EnqueueFolderTransferOptions['scan']
  mutatedDirectoryForUnit?: EnqueueFolderTransferOptions['mutatedDirectoryForUnit']
  /** All child units (for 'file': exactly 1 unit; for 'folder': 0..M units). */
  units: InternalUnit[]
  /** Static failures discovered before transfer (e.g. symlinks or collisions during folder scan). */
  staticFailures: Array<{ path: string; message: MessageValue }>
}

function isAbortError(error: unknown): boolean {
  if (error instanceof Error) return error.name === 'AbortError' || (error as NodeJS.ErrnoException).code === 'ABORT_ERR'
  if (typeof error !== 'object' || error === null) return false
  return ('name' in error && error.name === 'AbortError') || ('code' in error && error.code === 'ABORT_ERR')
}

function isEntryActivePhase(phase: FileTaskPhase): boolean {
  return phase === 'queued' || phase === 'scanning' || phase === 'running' || phase === 'cancelling'
}

function deriveEntryPhase(entry: ManagedTransferEntry): FileTaskPhase {
  if (entry.shape === 'folder') {
    if (entry.scanPhase === 'scanning') {
      return entry.scanController?.signal.aborted ? 'cancelling' : 'scanning'
    }
    if (entry.scanPhase === 'failed') return 'failed'
    if (entry.scanPhase === 'cancelled') return 'cancelled'
  }

  const units = entry.units
  if (units.length === 0) {
    return entry.staticFailures.length > 0 ? 'failed' : 'completed'
  }

  let running = 0
  let cancelling = 0
  let queued = 0
  let completed = 0
  let failed = 0
  let cancelled = 0

  for (const unit of units) {
    if (unit.phase === 'running') running += 1
    else if (unit.phase === 'cancelling') cancelling += 1
    else if (unit.phase === 'queued') queued += 1
    else if (unit.phase === 'completed') completed += 1
    else if (unit.phase === 'failed') failed += 1
    else if (unit.phase === 'cancelled') cancelled += 1
  }

  if (cancelling > 0) return 'cancelling'
  if (running > 0) return 'running'
  if (queued > 0) return 'queued'

  const totalFailed = failed + entry.staticFailures.length
  if (totalFailed === 0 && cancelled === 0) return 'completed'
  if (cancelled > 0 && totalFailed === 0) return 'cancelled'
  if (completed > 0) return 'completed-with-errors'
  return totalFailed > 0 ? 'failed' : 'cancelled'
}

export interface TransferSchedulerHooks {
  onChange?: (immediate: boolean, touchedFolderIds?: Iterable<string>) => void
  onDirectoryMutated?: (profileId: string, directory: string) => void
  getConcurrencyLimit?: () => number
  transportPool?: TransferTransportPoolManager
}

class ServerTransferQueue {
  readonly entries: ManagedTransferEntry[] = []
  readonly entriesById = new Map<string, ManagedTransferEntry>()
  readonly runningUnits = new Set<InternalUnit>()
  readonly pathLocks = new TargetPathLockTable()

  constructor(readonly profileId: string) {}
}

/**
 * Per-server file-level FIFO transfer scheduler.
 * - Upload and download on the same server share N concurrent file slots.
 * - Different servers execute completely independently.
 * - Each enqueued/retried entry captures the concurrency setting at enqueue time.
 * - Same target/source paths serialize via TargetPathLockTable without blocking unrelated paths.
 */
export class TransferQueueEngine {
  private readonly queues = new Map<string, ServerTransferQueue>()
  private readonly entryToProfile = new Map<string, string>()
  private nextSeq = 1
  private speedTickTimer?: NodeJS.Timeout
  private hooks: TransferSchedulerHooks

  constructor(hooks: TransferSchedulerHooks = {}) {
    this.hooks = hooks
  }

  configure(hooks: TransferSchedulerHooks): void {
    this.hooks = { ...this.hooks, ...hooks }
  }

  private get pool(): TransferTransportPoolManager {
    return this.hooks.transportPool ?? transferTransportPool
  }

  private currentConcurrencyLimit(): number {
    const raw = this.hooks.getConcurrencyLimit
      ? this.hooks.getConcurrencyLimit()
      : readAppSettings().transfers.fileConcurrency
    return Math.max(1, Math.min(16, Math.trunc(raw) || 1))
  }

  private getOrCreateQueue(profileId: string): ServerTransferQueue {
    let queue = this.queues.get(profileId)
    if (!queue) {
      queue = new ServerTransferQueue(profileId)
      this.queues.set(profileId, queue)
    }
    return queue
  }

  private notify(immediate: boolean, touchedFolderIds?: Iterable<string>): void {
    this.hooks.onChange?.(immediate, touchedFolderIds)
  }

  private ensureSpeedTicker(): void {
    let anyRunning = false
    for (const queue of this.queues.values()) {
      if (queue.runningUnits.size > 0) {
        anyRunning = true
        break
      }
    }
    if (anyRunning && !this.speedTickTimer) {
      this.speedTickTimer = setInterval(() => {
        const activeFolders = new Set<string>()
        for (const queue of this.queues.values()) {
          for (const unit of queue.runningUnits) {
            if (unit.entry.shape === 'folder') activeFolders.add(unit.entry.id)
          }
        }
        this.notify(false, activeFolders)
      }, SPEED_TICK_MS)
      this.speedTickTimer.unref?.()
    } else if (!anyRunning && this.speedTickTimer) {
      clearInterval(this.speedTickTimer)
      this.speedTickTimer = undefined
    }
  }

  /** Enqueues a standalone file upload or download. */
  enqueueFile(options: EnqueueFileTransferOptions): string {
    const queue = this.getOrCreateQueue(options.profileId)
    const id = options.id ?? randomUUID()
    if (this.entryToProfile.has(id)) {
      throw new Error(`Duplicate transfer task id: ${id}`)
    }
    const seq = this.nextSeq++
    const concurrencyLimit = this.currentConcurrencyLimit()

    const entry: ManagedTransferEntry = {
      id,
      direction: options.direction,
      shape: 'file',
      profileId: options.profileId,
      sessionId: options.sessionId,
      identity: options.identity,
      title: options.title,
      sourceDirectory: options.sourceDirectory,
      sourcePaths: [options.unit.sourcePath],
      targetDirectory: options.targetDirectory,
      resolveAuth: options.resolveAuth,
      enqueueSeq: seq,
      concurrencyLimit,
      scanPhase: 'done',
      scannedItems: 1,
      units: [],
      staticFailures: [],
    }

    const unit: InternalUnit = {
      id: options.unit.id ?? `${id}:0`,
      parentId: id,
      entry,
      relativePath: options.unit.relativePath,
      name: options.unit.name,
      sourcePath: options.unit.sourcePath,
      destinationPath: options.unit.destinationPath,
      phase: 'queued',
      transferredBytes: 0,
      totalBytes: Math.max(0, options.unit.size),
      enqueueSeq: seq,
      unitIndex: 0,
      concurrencyLimit,
      lockKeys: [...options.unit.lockKeys],
      spec: options.unit,
      speed: new RollingSpeedMeter(),
      mutatedDirectory: options.mutatedDirectory,
    }
    entry.units.push(unit)

    queue.entries.push(entry)
    queue.entriesById.set(id, entry)
    this.entryToProfile.set(id, options.profileId)

    this.schedule(queue)
    this.notify(true)
    return id
  }

  /** Enqueues an expandable folder upload or download. Scanning starts immediately in the background. */
  enqueueFolder(options: EnqueueFolderTransferOptions): string {
    const queue = this.getOrCreateQueue(options.profileId)
    const id = options.id ?? randomUUID()
    if (this.entryToProfile.has(id)) {
      throw new Error(`Duplicate transfer task id: ${id}`)
    }
    const seq = this.nextSeq++
    const concurrencyLimit = this.currentConcurrencyLimit()

    const entry: ManagedTransferEntry = {
      id,
      direction: options.direction,
      shape: 'folder',
      profileId: options.profileId,
      sessionId: options.sessionId,
      identity: options.identity,
      title: options.title,
      sourceDirectory: options.sourceDirectory,
      sourcePaths: [...options.sourcePaths],
      targetDirectory: options.targetDirectory,
      resolveAuth: options.resolveAuth,
      enqueueSeq: seq,
      concurrencyLimit,
      scanPhase: 'scanning',
      scannedItems: 0,
      scanFn: options.scan,
      mutatedDirectoryForUnit: options.mutatedDirectoryForUnit,
      units: [],
      staticFailures: [],
    }

    queue.entries.push(entry)
    queue.entriesById.set(id, entry)
    this.entryToProfile.set(id, options.profileId)

    this.startFolderScan(queue, entry)
    this.notify(true, [entry.id])
    return id
  }

  private startFolderScan(queue: ServerTransferQueue, entry: ManagedTransferEntry): void {
    const scanFn = entry.scanFn
    if (!scanFn) return
    const controller = new AbortController()
    entry.scanController = controller
    entry.scanPhase = 'scanning'
    entry.scannedItems = 0
    entry.scanError = undefined

    const run = (async () => {
      try {
        const result = await scanFn({
          acquireTransport: async (signal) => {
            const auth = entry.resolveAuth()
            return this.pool.acquire(auth, signal)
          },
          signal: controller.signal,
          onScannedItems: (count) => {
            if (entry.scanController !== controller) return
            entry.scannedItems = count
            this.notify(false, [entry.id])
          },
        })
        if (controller.signal.aborted) {
          entry.scanPhase = 'cancelled'
          this.notify(true, [entry.id])
          return
        }
        entry.scanPhase = 'done'
        entry.staticFailures = []
        entry.units = []

        const staticFailures = result.initialFailures ?? []
        for (const failure of staticFailures) {
          entry.staticFailures.push({ path: failure.sourcePath, message: failure.message })
        }

        result.units.forEach((spec, index) => {
          const unit: InternalUnit = {
            id: spec.id ?? `${entry.id}:${index}`,
            parentId: entry.id,
            entry,
            relativePath: spec.relativePath,
            name: spec.name,
            sourcePath: spec.sourcePath,
            destinationPath: spec.destinationPath,
            phase: 'queued',
            transferredBytes: 0,
            totalBytes: Math.max(0, spec.size),
            enqueueSeq: entry.enqueueSeq,
            unitIndex: index,
            concurrencyLimit: entry.concurrencyLimit,
            lockKeys: [...spec.lockKeys],
            spec,
            speed: new RollingSpeedMeter(),
            mutatedDirectory: entry.mutatedDirectoryForUnit?.(spec),
          }
          entry.units.push(unit)
        })

        entry.scannedItems = entry.units.length + entry.staticFailures.length
        if (result.mutatedDirectories) {
          for (const dir of result.mutatedDirectories) {
            this.hooks.onDirectoryMutated?.(entry.profileId, dir)
          }
        }
        this.schedule(queue)
        this.pruneFinished(queue)
        this.notify(true, [entry.id])
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) {
          entry.scanPhase = 'cancelled'
        } else {
          entry.scanPhase = 'failed'
          entry.scanError = messageFromUnknown(error)
        }
        this.notify(true, [entry.id])
      } finally {
        if (entry.scanController === controller) entry.scanController = undefined
      }
    })()

    entry.scanSettled = run.then(() => undefined, () => undefined)
  }

  /** Strict FIFO work-conserving dispatch loop with per-item concurrency snapshot and target path lock. */
  private schedule(queue: ServerTransferQueue): void {
    const queuedUnits: InternalUnit[] = []
    for (const entry of queue.entries) {
      if (entry.scanPhase !== 'done') continue
      for (const unit of entry.units) {
        if (unit.phase === 'queued') queuedUnits.push(unit)
      }
    }
    if (queuedUnits.length === 0) {
      this.ensureSpeedTicker()
      return
    }

    queuedUnits.sort((left, right) => {
      if (left.enqueueSeq !== right.enqueueSeq) return left.enqueueSeq - right.enqueueSeq
      return left.unitIndex - right.unitIndex
    })

    for (const unit of queuedUnits) {
      if (!queue.pathLocks.canAcquire(unit.lockKeys)) {
        // Same destination/source path is busy: skip so unrelated files still saturate concurrency slots.
        continue
      }
      if (queue.runningUnits.size >= unit.concurrencyLimit) {
        // Strict FIFO concurrency gate: head-of-line unlocked unit keeps its enqueued concurrency limit.
        break
      }
      this.startUnit(queue, unit)
    }

    this.ensureSpeedTicker()
  }

  private startUnit(queue: ServerTransferQueue, unit: InternalUnit): void {
    const spec = unit.spec
    if (!spec) return

    const controller = new AbortController()
    unit.controller = controller
    unit.phase = 'running'
    unit.transferredBytes = 0
    unit.error = undefined
    unit.speed.start()

    queue.pathLocks.acquire(unit.lockKeys, unit.id)
    queue.runningUnits.add(unit)

    const touchedFolders = unit.entry.shape === 'folder' ? [unit.entry.id] : undefined
    this.notify(true, touchedFolders)

    const execution = (async () => {
      try {
        const auth = unit.entry.resolveAuth()
        await this.pool.withTransport(auth, controller.signal, async (target) => {
          await spec.execute({
            target,
            signal: controller.signal,
            onProgress: (deltaBytes) => {
              if (deltaBytes <= 0 || unit.phase !== 'running') return
              unit.transferredBytes = unit.totalBytes > 0
                ? Math.min(unit.totalBytes, unit.transferredBytes + deltaBytes)
                : unit.transferredBytes + deltaBytes
              unit.speed.record(deltaBytes)
              this.notify(false, touchedFolders)
            },
            setTotalBytes: (totalBytes) => {
              unit.totalBytes = Math.max(0, totalBytes)
              this.notify(false, touchedFolders)
            },
          })
        })
        if (controller.signal.aborted) {
          unit.phase = 'cancelled'
        } else {
          unit.transferredBytes = unit.totalBytes
          unit.phase = 'completed'
          if (unit.mutatedDirectory) {
            this.hooks.onDirectoryMutated?.(unit.entry.profileId, unit.mutatedDirectory)
          }
        }
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) {
          unit.phase = 'cancelled'
        } else {
          unit.phase = 'failed'
          unit.error = messageFromUnknown(error)
        }
      } finally {
        unit.speed.reset()
        unit.controller = undefined
        queue.runningUnits.delete(unit)
        queue.pathLocks.release(unit.lockKeys, unit.id)
        this.schedule(queue)
        this.pruneFinished(queue)
        this.notify(true, touchedFolders)
      }
    })()

    unit.settled = execution.then(() => undefined, () => undefined)
  }

  /** Cancels a top-level file or folder transfer entry. */
  cancelEntry(taskId: string): boolean {
    const profileId = this.entryToProfile.get(taskId)
    if (!profileId) return false
    const queue = this.queues.get(profileId)
    const entry = queue?.entriesById.get(taskId)
    if (!queue || !entry) return false

    let changed = false
    if (entry.scanPhase === 'scanning' && entry.scanController) {
      entry.scanController.abort()
      changed = true
    }

    for (const unit of entry.units) {
      if (unit.phase === 'queued') {
        unit.phase = 'cancelled'
        changed = true
      } else if (unit.phase === 'running') {
        unit.phase = 'cancelling'
        unit.controller?.abort()
        changed = true
      }
    }

    if (changed) {
      this.schedule(queue)
      this.notify(true, entry.shape === 'folder' ? [entry.id] : undefined)
    }
    return changed
  }

  /** Cancels a single child file inside a folder transfer entry. */
  cancelChild(taskId: string, childId: string): boolean {
    const profileId = this.entryToProfile.get(taskId)
    if (!profileId) return false
    const queue = this.queues.get(profileId)
    const entry = queue?.entriesById.get(taskId)
    if (!queue || !entry) return false
    const unit = entry.units.find((candidate) => candidate.id === childId)
    if (!unit) return false

    if (unit.phase === 'queued') {
      unit.phase = 'cancelled'
      this.schedule(queue)
      this.notify(true, [entry.id])
      return true
    }
    if (unit.phase === 'running') {
      unit.phase = 'cancelling'
      unit.controller?.abort()
      this.notify(true, [entry.id])
      return true
    }
    return false
  }

  /** Cancels all active/queued/scanning transfer entries for one server profile. */
  cancelAllForProfile(profileId: string): number {
    const queue = this.queues.get(profileId)
    if (!queue) return 0
    let count = 0
    for (const entry of queue.entries) {
      if (this.cancelEntry(entry.id)) count += 1
    }
    return count
  }

  /** Retries a failed or cancelled top-level file or folder (folders retry only failed/cancelled children). */
  retryEntry(taskId: string): boolean {
    const profileId = this.entryToProfile.get(taskId)
    if (!profileId) return false
    const queue = this.queues.get(profileId)
    const entry = queue?.entriesById.get(taskId)
    if (!queue || !entry) return false

    // Verify a live auth context is still available before re-enqueueing.
    entry.resolveAuth()

    const seq = this.nextSeq++
    const concurrencyLimit = this.currentConcurrencyLimit()

    if (entry.shape === 'folder' && (entry.scanPhase === 'failed' || entry.scanPhase === 'cancelled')) {
      entry.enqueueSeq = seq
      entry.concurrencyLimit = concurrencyLimit
      this.startFolderScan(queue, entry)
      this.notify(true, [entry.id])
      return true
    }

    let retried = 0
    for (const unit of entry.units) {
      if (unit.phase === 'failed' || unit.phase === 'cancelled') {
        unit.phase = 'queued'
        unit.transferredBytes = 0
        unit.error = undefined
        unit.enqueueSeq = seq
        unit.concurrencyLimit = concurrencyLimit
        unit.speed.reset()
        retried += 1
      }
    }

    if (retried === 0) return false
    entry.enqueueSeq = seq
    entry.concurrencyLimit = concurrencyLimit
    this.schedule(queue)
    this.notify(true, entry.shape === 'folder' ? [entry.id] : undefined)
    return true
  }

  /** Retries a single failed or cancelled child file inside a folder. */
  retryChild(taskId: string, childId: string): boolean {
    const profileId = this.entryToProfile.get(taskId)
    if (!profileId) return false
    const queue = this.queues.get(profileId)
    const entry = queue?.entriesById.get(taskId)
    if (!queue || !entry) return false
    const unit = entry.units.find((candidate) => candidate.id === childId)
    if (!unit || (unit.phase !== 'failed' && unit.phase !== 'cancelled')) return false

    entry.resolveAuth()

    unit.phase = 'queued'
    unit.transferredBytes = 0
    unit.error = undefined
    unit.enqueueSeq = this.nextSeq++
    unit.concurrencyLimit = this.currentConcurrencyLimit()
    unit.speed.reset()

    this.schedule(queue)
    this.notify(true, [entry.id])
    return true
  }

  /** Retries all failed or cancelled transfer entries for one server profile. */
  retryFailedForProfile(profileId: string): number {
    const queue = this.queues.get(profileId)
    if (!queue) return 0
    let count = 0
    for (const entry of queue.entries) {
      const phase = deriveEntryPhase(entry)
      if (phase === 'failed' || phase === 'completed-with-errors' || phase === 'cancelled') {
        if (this.canRetryEntry(entry) && this.retryEntry(entry.id)) {
          count += 1
        }
      }
    }
    return count
  }

  /** Removes a finished transfer entry from the list. */
  dismissEntry(taskId: string): boolean {
    const profileId = this.entryToProfile.get(taskId)
    if (!profileId) return false
    const queue = this.queues.get(profileId)
    const entry = queue?.entriesById.get(taskId)
    if (!queue || !entry) return false
    if (isEntryActivePhase(deriveEntryPhase(entry))) return false

    const idx = queue.entries.indexOf(entry)
    if (idx >= 0) queue.entries.splice(idx, 1)
    queue.entriesById.delete(taskId)
    this.entryToProfile.delete(taskId)
    this.notify(true)
    return true
  }

  /** Clears all non-active transfer entries (completed, failed, cancelled) for a profile. */
  clearFinishedForProfile(profileId: string): boolean {
    const queue = this.queues.get(profileId)
    if (!queue) return false
    let changed = false
    for (let i = queue.entries.length - 1; i >= 0; i -= 1) {
      const entry = queue.entries[i]
      if (isEntryActivePhase(deriveEntryPhase(entry))) continue
      queue.entries.splice(i, 1)
      queue.entriesById.delete(entry.id)
      this.entryToProfile.delete(entry.id)
      changed = true
    }
    if (changed) this.notify(true)
    return changed
  }

  /** Cancels active sudo-root transfers tied to a specific session and awaits cleanup. */
  async cancelSudoSessionTransfers(profileId: string, sessionId: string): Promise<void> {
    const queue = this.queues.get(profileId)
    const pending: Promise<void>[] = []
    if (queue) {
      for (const entry of queue.entries) {
        if (entry.identity !== 'sudo-root' || entry.sessionId !== sessionId) continue
        if (!isEntryActivePhase(deriveEntryPhase(entry))) continue
        this.cancelEntry(entry.id)
        if (entry.scanSettled) pending.push(entry.scanSettled)
        for (const unit of entry.units) {
          if (unit.settled) pending.push(unit.settled)
        }
      }
    }
    await Promise.allSettled(pending)
    await this.pool.disposeForSudoSession(profileId, sessionId)
  }

  /** Cancels all active transfers for a profile, awaits cleanup, and disposes its transport pool. */
  async cancelAndDisposeProfile(profileId: string): Promise<void> {
    const queue = this.queues.get(profileId)
    const pending: Promise<void>[] = []
    if (queue) {
      for (const entry of queue.entries) {
        if (!isEntryActivePhase(deriveEntryPhase(entry))) continue
        this.cancelEntry(entry.id)
        if (entry.scanSettled) pending.push(entry.scanSettled)
        for (const unit of entry.units) {
          if (unit.settled) pending.push(unit.settled)
        }
      }
    }
    await Promise.allSettled(pending)
    await this.pool.disposeForProfile(profileId)
  }

  /** Cancels all active transfers across every server and disposes all transport pools. */
  async cancelAndDisposeAll(): Promise<void> {
    const profileIds = [...this.queues.keys()]
    await Promise.allSettled(profileIds.map((profileId) => this.cancelAndDisposeProfile(profileId)))
    await this.pool.disposeAll()
  }

  countActiveForProfile(profileId: string): number {
    const queue = this.queues.get(profileId)
    if (!queue) return 0
    let count = 0
    for (const entry of queue.entries) {
      if (isEntryActivePhase(deriveEntryPhase(entry))) count += 1
    }
    return count
  }

  countActiveSudoForSession(profileId: string, sessionId: string): number {
    const queue = this.queues.get(profileId)
    if (!queue) return 0
    let count = 0
    for (const entry of queue.entries) {
      if (entry.identity === 'sudo-root' && entry.sessionId === sessionId && isEntryActivePhase(deriveEntryPhase(entry))) {
        count += 1
      }
    }
    return count
  }

  countActiveGlobal(): number {
    let total = 0
    for (const profileId of this.queues.keys()) {
      total += this.countActiveForProfile(profileId)
    }
    return total
  }

  hasEntry(taskId: string): boolean {
    return this.entryToProfile.has(taskId)
  }

  listSnapshots(now = Date.now()): FileTaskSnapshot[] {
    const result: FileTaskSnapshot[] = []
    for (const queue of this.queues.values()) {
      for (const entry of queue.entries) {
        result.push(this.toSnapshot(entry, now))
      }
    }
    return result
  }

  listChildren(taskId: string, now = Date.now()): TransferChildSnapshot[] {
    const profileId = this.entryToProfile.get(taskId)
    if (!profileId) return []
    const entry = this.queues.get(profileId)?.entriesById.get(taskId)
    if (!entry || entry.shape !== 'folder') return []

    const children: TransferChildSnapshot[] = entry.units.map((unit) => ({
      id: unit.id,
      parentId: entry.id,
      relativePath: unit.relativePath,
      name: unit.name,
      sourcePath: unit.sourcePath,
      destinationPath: unit.destinationPath,
      phase: unit.phase,
      transferredBytes: unit.transferredBytes,
      totalBytes: unit.totalBytes,
      bytesPerSecond: unit.phase === 'running' ? unit.speed.rate(now) : 0,
      ...(unit.error !== undefined ? { error: unit.error } : {}),
      canRetry: unit.phase === 'failed' || unit.phase === 'cancelled',
    }))

    for (let i = 0; i < entry.staticFailures.length; i += 1) {
      const failure = entry.staticFailures[i]
      children.push({
        id: `${entry.id}:static-fail:${i}`,
        parentId: entry.id,
        relativePath: failure.path,
        name: failure.path.split(/[\\/]/).pop() || failure.path,
        sourcePath: failure.path,
        destinationPath: '',
        phase: 'failed',
        transferredBytes: 0,
        totalBytes: 0,
        bytesPerSecond: 0,
        error: failure.message,
        canRetry: false,
      })
    }

    return children
  }

  private canRetryEntry(entry: ManagedTransferEntry): boolean {
    if (entry.shape === 'folder' && (entry.scanPhase === 'failed' || entry.scanPhase === 'cancelled')) {
      return true
    }
    return entry.units.some((unit) => unit.phase === 'failed' || unit.phase === 'cancelled')
  }

  private toSnapshot(entry: ManagedTransferEntry, now: number): FileTaskSnapshot {
    const phase = deriveEntryPhase(entry)
    let completedItems = 0
    let failedItems = entry.staticFailures.length
    let cancelledItems = 0
    let transferredBytes = 0
    let totalBytes = 0
    let bytesPerSecond = 0
    const currentItems: FileTaskCurrentItem[] = []
    const failures: FileTaskFailure[] = [...entry.staticFailures]

    for (const unit of entry.units) {
      totalBytes += unit.totalBytes
      transferredBytes += unit.phase === 'completed' ? unit.totalBytes : unit.transferredBytes
      if (unit.phase === 'completed') completedItems += 1
      else if (unit.phase === 'failed') {
        failedItems += 1
        failures.push({
          path: entry.direction === 'upload' ? unit.destinationPath : unit.sourcePath,
          message: unit.error ?? msg('tasks.phaseFailed'),
        })
      } else if (unit.phase === 'cancelled') {
        cancelledItems += 1
      } else if (unit.phase === 'running' || unit.phase === 'cancelling') {
        currentItems.push({
          path: entry.direction === 'upload' ? unit.destinationPath : unit.sourcePath,
          name: unit.relativePath || unit.name,
        })
        if (unit.phase === 'running') {
          bytesPerSecond += unit.speed.rate(now)
        }
      }
    }

    const totalItems = entry.scanPhase === 'scanning'
      ? null
      : entry.units.length + entry.staticFailures.length
    const hasBytes = entry.scanPhase === 'done'
    const singleFileError = entry.shape === 'file' ? entry.units[0]?.error : entry.scanError

    return {
      id: entry.id,
      kind: entry.direction,
      queue: 'transfer',
      entryShape: entry.shape,
      profileId: entry.profileId,
      sessionId: entry.sessionId,
      title: entry.title,
      phase,
      ...(entry.sourceDirectory !== undefined ? { sourceDirectory: entry.sourceDirectory } : {}),
      sourcePaths: [...entry.sourcePaths],
      targetDirectory: entry.targetDirectory,
      completedItems,
      skippedItems: 0,
      failedItems,
      cancelledItems,
      totalItems,
      scannedItems: entry.scannedItems,
      ...(hasBytes ? { transferredBytes, totalBytes, bytesPerSecond } : {}),
      currentItems,
      failures,
      ...(singleFileError !== undefined ? { error: singleFileError } : {}),
      canRetry: !isEntryActivePhase(phase) && this.canRetryEntry(entry),
      ...(entry.shape === 'folder' ? { childCount: entry.units.length + entry.staticFailures.length } : {}),
    }
  }

  private pruneFinished(queue: ServerTransferQueue): void {
    let finishedCount = 0
    for (const entry of queue.entries) {
      if (!isEntryActivePhase(deriveEntryPhase(entry))) finishedCount += 1
    }
    if (finishedCount <= MAX_FINISHED_ENTRIES_PER_PROFILE) return

    let toRemove = finishedCount - MAX_FINISHED_ENTRIES_PER_PROFILE
    // Prune oldest completed entries first; keep errors/cancelled unless still over cap.
    for (let i = 0; i < queue.entries.length && toRemove > 0; ) {
      const entry = queue.entries[i]
      if (deriveEntryPhase(entry) === 'completed') {
        queue.entries.splice(i, 1)
        queue.entriesById.delete(entry.id)
        this.entryToProfile.delete(entry.id)
        toRemove -= 1
      } else {
        i += 1
      }
    }
  }

  async resetForTests(): Promise<void> {
    if (this.speedTickTimer) {
      clearInterval(this.speedTickTimer)
      this.speedTickTimer = undefined
    }
    await this.cancelAndDisposeAll()
    this.queues.clear()
    this.entryToProfile.clear()
    this.nextSeq = 1
  }
}

export const transferQueueEngine = new TransferQueueEngine()
