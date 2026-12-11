import { LocalizedError, messageFromUnknown, msg, type MessageValue } from '../shared/i18n/messages'
import { DEFAULT_APP_SETTINGS } from '../shared/app-settings'
import type { PerformanceMonitorState, PerformanceReadings } from '../shared/types/performance'
import { getMainWindow, type ActiveSession } from './runtime'
import { runRemoteCommand } from './ssh-commands'
import {
  calculatePerformanceMetrics, MOUNT_CAPACITY_COMMAND, parseMountCapacity, parsePerformanceSample,
  PERFORMANCE_COMMAND, ROOT_CAPACITY_COMMAND, SUMMARY_COMMAND, type SampleResult,
} from './performance-sampling'

const COMMAND_TIMEOUT_MS = 4_500
const MIN_MOUNT_INTERVAL_MS = 15_000
const MAX_STDOUT_BYTES = 1024 * 1024
const MAX_STDERR_BYTES = 4096
const kernelDetails = ['uptime', 'cores', 'load', 'swap', 'disks', 'network'] as const
type Summary = PerformanceMonitorState['summary']
type Details = PerformanceMonitorState['details']
type RawSample = ReturnType<typeof parsePerformanceSample>

interface SamplingAttempt {
  session: ActiveSession
  controller: AbortController
  collectDetails: boolean
}

interface SamplingLane {
  kind: 'kernel' | 'mounts'
  timer?: NodeJS.Timeout
  attempt?: SamplingAttempt
}

interface ServerMonitor {
  profileId: string
  connections: Set<ActiveSession>
  enabled: boolean
  previous: RawSample | null
  summary: Summary
  details: Details
  lanes: SamplingLane[]
}

const monitors = new Map<string, ServerMonitor>()
let version = 0
let intervalMs = 1000 * DEFAULT_APP_SETTINGS.monitoring.sampleIntervalSeconds

/**
 * Finds or creates the monitor for a server configuration.
 * @param profileId Server configuration ID.
 * @returns The monitor owned by the configuration.
 */
function monitorFor(profileId: string): ServerMonitor {
  const existing = monitors.get(profileId)
  if (existing) return existing
  const monitor: ServerMonitor = {
    profileId, connections: new Set(), enabled: false, previous: null, summary: {}, details: {},
    lanes: [{ kind: 'kernel' }, { kind: 'mounts' }],
  }
  monitors.set(profileId, monitor)
  return monitor
}

/**
 * Returns a snapshot of a server's monitoring state.
 * @param profileId Server configuration ID.
 * @returns The current snapshot, including the default state for an unused configuration.
 */
export function getPerformanceMonitorState(profileId: string): PerformanceMonitorState {
  const monitor = monitors.get(profileId)
  return {
    profileId,
    version,
    connected: Boolean(monitor?.connections.size),
    enabled: monitor?.enabled ?? false,
    sampling: monitor?.lanes.some((lane) => lane.attempt && !lane.attempt.controller.signal.aborted) ?? false,
    summary: monitor?.summary ?? {},
    details: monitor?.details ?? {},
  }
}

/**
 * Publishes a new version of the server snapshot.
 * @param profileId Server configuration ID.
 * @returns The same snapshot sent to the renderer.
 */
function publish(profileId: string): PerformanceMonitorState {
  version += 1
  const state = getPerformanceMonitorState(profileId)
  const window = getMainWindow()
  if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
    window.webContents.send('performance:update', state)
  }
  return state
}

/**
 * Checks whether an attempt can still update its server's readings.
 * @param monitor Server that started the attempt.
 * @param attempt Request to verify, with its own cancellation signal.
 * @returns Whether the server, connection, and request are still current.
 */
function isCurrent(monitor: ServerMonitor, attempt: SamplingAttempt): boolean {
  return !attempt.controller.signal.aborted
    && monitors.get(monitor.profileId) === monitor
    && monitor.connections.has(attempt.session)
}

/**
 * Cancels both sampling lanes and resets the counter baseline for the next connection.
 * @param monitor Server whose sampling is being stopped.
 */
function stopSampling(monitor: ServerMonitor): void {
  monitor.previous = null
  for (const lane of monitor.lanes) {
    clearTimeout(lane.timer)
    lane.timer = undefined
    lane.attempt?.controller.abort()
  }
}

/**
 * Schedules a lane's next sample at the configured interval.
 * @param monitor Server to sample.
 * @param lane Metric group and its timer.
 */
function schedule(monitor: ServerMonitor, lane: SamplingLane): void {
  clearTimeout(lane.timer)
  const delay = lane.kind === 'mounts' ? Math.max(MIN_MOUNT_INTERVAL_MS, intervalMs) : intervalMs
  lane.timer = setTimeout(() => {
    lane.timer = undefined
    if (start(monitor, lane)) publish(monitor.profileId)
  }, delay)
}

/**
 * Starts an idle lane using the oldest remaining connection.
 * @param monitor Server to sample.
 * @param lane Metric group and its current request.
 * @returns Whether a new request started.
 */
function start(monitor: ServerMonitor, lane: SamplingLane): boolean {
  if (lane.attempt) return false
  const session = monitor.connections.values().next().value
  if (!session) return false
  clearTimeout(lane.timer)
  lane.timer = undefined
  const attempt = { session, controller: new AbortController(), collectDetails: monitor.enabled }
  lane.attempt = attempt
  void collect(monitor, lane, attempt).finally(() => {
    // Each lane keeps one in-flight request, including during a mode change or connection handoff.
    lane.attempt = undefined
    if (monitors.get(monitor.profileId) !== monitor || !monitor.connections.size) return
    if (isCurrent(monitor, attempt) && attempt.collectDetails === monitor.enabled) schedule(monitor, lane)
    else start(monitor, lane)
    publish(monitor.profileId)
  })
  return true
}

/**
 * Merges a sample into existing readings, retaining each metric's last good value on failure.
 * @param readings Previously published readings.
 * @param results Outcomes for the sampled subset of metrics.
 * @param sampledAt Timestamp for successful results, in milliseconds since the Unix epoch.
 * @returns An updated snapshot of the readings.
 */
function mergeReadings<T>(readings: PerformanceReadings<T>, results: { [K in keyof T]?: SampleResult<T[K]> }, sampledAt: number): PerformanceReadings<T> {
  const next = { ...readings }
  for (const key of Object.keys(results) as (keyof T)[]) {
    const result = results[key]!
    next[key] = result.error === undefined
      ? { latest: { sampledAt, value: result.value }, error: null }
      : { latest: readings[key]?.latest ?? null, error: result.error }
  }
  return next
}

/**
 * Records a command failure for every metric served by that command.
 * @param readings Previously published readings.
 * @param keys Metrics served by the failed command.
 * @param error Localized diagnostic or raw SSH error.
 * @returns An updated snapshot retaining previous successful readings.
 */
function markFailure<T>(readings: PerformanceReadings<T>, keys: readonly (keyof T)[], error: MessageValue): PerformanceReadings<T> {
  const next = { ...readings }
  for (const key of keys) next[key] = { latest: readings[key]?.latest ?? null, error }
  return next
}

/**
 * Starts any idle lanes for the server.
 * @param monitor Server whose readings are due.
 * @returns Whether at least one request started.
 */
function startSampling(monitor: ServerMonitor): boolean {
  let started = false
  for (const lane of monitor.lanes) {
    if (start(monitor, lane)) started = true
  }
  return started
}

/**
 * Reads one SSH response and merges the results if the attempt still owns the connection.
 * @param monitor Server receiving the readings.
 * @param lane Metric group being sampled.
 * @param attempt Connection and cancellation state for the request.
 * @returns A promise that resolves after applying or discarding the result.
 */
async function collect(monitor: ServerMonitor, lane: SamplingLane, attempt: SamplingAttempt): Promise<void> {
  const { session, controller, collectDetails } = attempt
  const command = lane.kind === 'mounts'
    ? (collectDetails ? MOUNT_CAPACITY_COMMAND : ROOT_CAPACITY_COMMAND)
    : (collectDetails ? PERFORMANCE_COMMAND : SUMMARY_COMMAND)
  try {
    const result = await runRemoteCommand(session.client, command, [], {
      signal: controller.signal, timeoutMs: COMMAND_TIMEOUT_MS, maxStdoutBytes: MAX_STDOUT_BYTES, maxStderrBytes: MAX_STDERR_BYTES,
    })
    if (!isCurrent(monitor, attempt)) return
    const output = result.stdout.toString('utf8')
    const sampledAt = Date.now()
    if (lane.kind === 'mounts') {
      const mounts = parseMountCapacity(output)
      const root = mounts.find((mount) => mount.target === '/')
      monitor.summary = mergeReadings(monitor.summary, { root: root ? { value: root } : { error: msg('performance.rootUnavailable') } }, sampledAt)
      if (collectDetails) monitor.details = mergeReadings(monitor.details, { mounts: { value: mounts } }, sampledAt)
      return
    }
    const raw = parsePerformanceSample(output, collectDetails)
    const values = calculatePerformanceMetrics(raw, monitor.previous)
    monitor.summary = mergeReadings(monitor.summary, values.summary, sampledAt)
    if (values.details) monitor.details = mergeReadings(monitor.details, values.details, sampledAt)
    monitor.previous = raw
  } catch (error) {
    if (!isCurrent(monitor, attempt)) return
    if (!(error instanceof LocalizedError)) {
      console.error('Performance sampling failed', error)
    }
    const message = messageFromUnknown(error)
    if (lane.kind === 'mounts') {
      monitor.summary = markFailure(monitor.summary, ['root'], message)
      if (collectDetails) monitor.details = markFailure(monitor.details, ['mounts'], message)
    } else {
      monitor.previous = null
      monitor.summary = markFailure(monitor.summary, ['cpu', 'memory'], message)
      if (collectDetails) monitor.details = markFailure(monitor.details, kernelDetails, message)
    }
  }
}

/**
 * Registers a live connection and starts monitoring on the first connection.
 * @param session Connected SSH session to register.
 */
export function registerPerformanceConnection(session: ActiveSession): void {
  const monitor = monitorFor(session.profileId)
  if (monitor.connections.has(session)) return
  monitor.connections.add(session)
  if (monitor.connections.size !== 1) return
  startSampling(monitor)
  publish(monitor.profileId)
}

/**
 * Removes a live connection and transfers sampling when it was the oldest connection.
 * @param session Exact session object that is closing.
 */
export function unregisterPerformanceConnection(session: ActiveSession): void {
  const monitor = monitors.get(session.profileId)
  if (!monitor) return
  const samplingConnection = monitor.connections.values().next().value
  if (!monitor.connections.delete(session) || samplingConnection !== session) return
  stopSampling(monitor)
  if (monitor.connections.size) startSampling(monitor)
  else {
    monitor.summary = {}
    monitor.details = {}
  }
  publish(monitor.profileId)
}

/**
 * Sets a server's shared detail switch and switches its samplers to the requested mode.
 * @param profileId Server configuration ID.
 * @param enabled Whether to include detailed metrics in subsequent samples.
 * @returns The updated server snapshot.
 */
export function setPerformanceMonitorEnabled(profileId: string, enabled: boolean): PerformanceMonitorState {
  const monitor = monitorFor(profileId)
  if (monitor.enabled === enabled) return getPerformanceMonitorState(profileId)
  monitor.enabled = enabled
  if (!enabled) {
    monitor.details = {}
    if (monitor.previous) monitor.previous = { summary: monitor.previous.summary }
    for (const lane of monitor.lanes) {
      if (lane.attempt?.collectDetails) lane.attempt.controller.abort()
    }
  }
  startSampling(monitor)
  return publish(profileId)
}

/**
 * Requests fresh readings in the current mode, reusing pending work.
 * @param profileId Server configuration ID.
 */
export function refreshPerformanceMonitor(profileId: string): void {
  const monitor = monitors.get(profileId)
  if (monitor && startSampling(monitor)) publish(profileId)
}

/**
 * Applies the new interval to the scheduled lanes of all servers.
 * @param seconds Sampling interval, in seconds.
 */
export function configurePerformanceMonitorInterval(seconds: number): void {
  intervalMs = seconds * 1000
  for (const monitor of monitors.values()) {
    for (const lane of monitor.lanes) {
      if (lane.timer !== undefined) schedule(monitor, lane)
    }
  }
}

/**
 * Discards a deleted or reconfigured server's monitor before its old connections close.
 * @param profileId Server configuration ID.
 */
export function removePerformanceMonitor(profileId: string): void {
  const monitor = monitors.get(profileId)
  if (!monitor) return
  monitors.delete(profileId)
  stopSampling(monitor)
  publish(profileId)
}

/** Releases all monitor resources and switches on application exit. */
export function stopAllPerformanceMonitors(): void {
  for (const monitor of monitors.values()) stopSampling(monitor)
  monitors.clear()
  version += 1
}
