import { msg, tr, type MessageValue } from '@shared/i18n/messages'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FileTaskSnapshot, TransferChildSnapshot } from '@shared/types'
import { errorMessage } from '@/app-utils'

interface UseFileTasksOptions {
  activeProfileId: string | null
  showToast: (kind: 'info' | 'error', message: MessageValue) => void
}

/**
 * Returns whether a task is currently queued, scanning, running, or cancelling.
 * @param task Task snapshot or phase wrapper.
 * @returns True if the task has not reached a terminal phase.
 */
export function isFileTaskActive(task: Pick<FileTaskSnapshot, 'phase'>): boolean {
  return task.phase === 'queued' || task.phase === 'scanning' || task.phase === 'running' || task.phase === 'cancelling'
}

/**
 * Returns whether a task ended with a genuine failure that requires user attention.
 * Deliberate cancellations are excluded so they do not trigger unexpected popups.
 * @param task Task snapshot or phase wrapper.
 * @returns True if the task failed or completed with errors.
 */
export function isFileTaskError(task: Pick<FileTaskSnapshot, 'phase'>): boolean {
  return task.phase === 'failed' || task.phase === 'completed-with-errors'
}

/**
 * Returns whether a task ended in a non-success terminal state (failed, partial failure, or cancelled).
 * @param task Task snapshot or phase wrapper.
 * @returns True if the task is an issue or cancelled entry.
 */
export function isFileTaskIssue(task: Pick<FileTaskSnapshot, 'phase'>): boolean {
  return task.phase === 'failed' || task.phase === 'completed-with-errors' || task.phase === 'cancelled'
}

/**
 * Computes the total number of items already settled for a task.
 * @param task Task counters.
 * @returns Sum of completed, skipped, failed, and cancelled items.
 */
export function taskProcessedCount(
  task: Pick<FileTaskSnapshot, 'completedItems' | 'skippedItems' | 'failedItems' | 'cancelledItems'>,
): number {
  return task.completedItems + task.skippedItems + task.failedItems + (task.cancelledItems ?? 0)
}

/**
 * Computes the integer percentage progress (0..100) for a task, or null when indeterminate.
 * @param task Task snapshot.
 * @returns Progress percentage or null.
 */
export function taskPercent(task: FileTaskSnapshot): number | null {
  if (task.phase === 'completed' || task.phase === 'completed-with-errors') return 100
  if (task.phase === 'queued' || task.phase === 'scanning') return null
  if (task.totalBytes !== undefined && task.totalBytes > 0) {
    return Math.min(100, Math.round(((task.transferredBytes ?? 0) * 100) / task.totalBytes))
  }
  if (task.totalItems !== null && task.totalItems > 0) {
    return Math.min(100, Math.round((taskProcessedCount(task) * 100) / task.totalItems))
  }
  return null
}

/**
 * Formats a byte count into a compact human-readable string (e.g. "71.7 MB").
 * @param bytes Non-negative byte count.
 * @returns Formatted byte string.
 */
export function formatTransferBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[unitIndex]}`
}

/**
 * Formats a transfer throughput value in bytes per second.
 * @param bytesPerSecond Transfer rate in B/s.
 * @returns Formatted rate string (e.g. "12.4 MB/s").
 */
export function formatTransferSpeed(bytesPerSecond: number): string {
  return `${formatTransferBytes(bytesPerSecond)}/s`
}

/**
 * Estimates remaining seconds for a single active byte-tracked task.
 * @param task Task snapshot.
 * @returns Remaining whole seconds, or null if throughput/size is unavailable.
 */
export function estimateTaskRemainingSeconds(task: FileTaskSnapshot): number | null {
  if (task.phase !== 'running') return null
  if (!task.bytesPerSecond || task.bytesPerSecond <= 0) return null
  if (task.totalBytes === undefined || task.totalBytes <= 0) return null
  const remaining = Math.max(0, task.totalBytes - (task.transferredBytes ?? 0))
  if (remaining <= 0) return null
  return Math.max(1, Math.ceil(remaining / task.bytesPerSecond))
}

/**
 * Formats a remaining duration in seconds into a concise localized ETA label.
 * @param seconds Positive remaining seconds.
 * @returns Localized compact ETA text.
 */
export function formatTaskEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  const total = Math.max(1, Math.ceil(seconds))
  if (total < 60) return tr('tasks.etaSeconds', { seconds: total })
  const minutes = Math.floor(total / 60)
  const remSeconds = total % 60
  if (minutes < 60) {
    return remSeconds > 0
      ? tr('tasks.etaMinutesSeconds', { minutes, seconds: remSeconds })
      : tr('tasks.etaMinutes', { minutes })
  }
  const hours = Math.floor(minutes / 60)
  const remMinutes = minutes % 60
  return remMinutes > 0
    ? tr('tasks.etaHoursMinutes', { hours, minutes: remMinutes })
    : tr('tasks.etaHours', { hours })
}

/**
 * Formats a Unix epoch timestamp into a compact 24-hour clock string (HH:mm).
 * @param timestampMs Epoch milliseconds.
 * @returns Formatted clock string or empty string when invalid.
 */
export function formatTaskClock(timestampMs?: number): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return ''
  const date = new Date(timestampMs)
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${hours}:${minutes}`
}

/**
 * Returns the sorting priority of an active task phase so live execution precedes queued entries.
 * @param phase Task phase.
 * @returns Numeric sort weight (lower appears first).
 */
function activePhaseWeight(phase: FileTaskSnapshot['phase']): number {
  if (phase === 'cancelling') return 0
  if (phase === 'running') return 1
  if (phase === 'scanning') return 2
  return 3
}

/**
 * Groups and orders tasks into lightweight display buckets:
 * active tasks (live first, FIFO within tier), issues (newest first), and completed history (newest first).
 * @param tasks Unsorted server task snapshots.
 * @returns Ordered active, issue, and completed task arrays.
 */
export function partitionFileTasks(tasks: readonly FileTaskSnapshot[]): {
  active: FileTaskSnapshot[]
  issues: FileTaskSnapshot[]
  completed: FileTaskSnapshot[]
} {
  const active: FileTaskSnapshot[] = []
  const issues: FileTaskSnapshot[] = []
  const completed: FileTaskSnapshot[] = []

  for (const task of tasks) {
    if (isFileTaskActive(task)) active.push(task)
    else if (isFileTaskIssue(task)) issues.push(task)
    else completed.push(task)
  }

  active.sort((left, right) => {
    const weightDiff = activePhaseWeight(left.phase) - activePhaseWeight(right.phase)
    if (weightDiff !== 0) return weightDiff
    return (left.createdAt ?? 0) - (right.createdAt ?? 0)
  })

  const byRecentTerminal = (left: FileTaskSnapshot, right: FileTaskSnapshot) => {
    const leftAt = left.completedAt ?? left.createdAt ?? 0
    const rightAt = right.completedAt ?? right.createdAt ?? 0
    return rightAt - leftAt
  }
  issues.sort(byRecentTerminal)
  completed.sort(byRecentTerminal)

  return { active, issues, completed }
}

/**
 * Subscribes to the main-process unified file task center, manages per-server visibility,
 * non-intrusive topbar telemetry, error-only auto-open, pin state, and on-demand folder child subscriptions.
 * @param options Active server profile ID and toast notification callback.
 * @returns Reactive task collections, telemetry metrics, popover state, and task actions.
 */
export function useFileTasks({ activeProfileId, showToast }: UseFileTasksOptions) {
  const [allTasks, setAllTasks] = useState<FileTaskSnapshot[]>([])
  const [panelOpen, setPanelOpen] = useState(false)
  const [unseenProfiles, setUnseenProfiles] = useState<Record<string, boolean>>({})
  const [expandedFolderIds, setExpandedFolderIds] = useState<string[]>([])
  const [childrenByTaskId, setChildrenByTaskId] = useState<Record<string, TransferChildSnapshot[]>>({})

  const knownErrorIdsRef = useRef(new Set<string>())
  const knownCompletedIdsRef = useRef(new Set<string>())
  const activeProfileRef = useRef(activeProfileId)
  activeProfileRef.current = activeProfileId
  const panelOpenRef = useRef(panelOpen)
  panelOpenRef.current = panelOpen

  useEffect(() => {
    let mounted = true
    let receivedStream = false

    const applyTasks = (nextTasks: FileTaskSnapshot[], isLiveUpdate: boolean) => {
      setAllTasks(nextTasks)
      const currentProfile = activeProfileRef.current
      const liveIds = new Set<string>()
      let shouldOpenForError = false
      const newlyCompletedProfiles: string[] = []

      for (const task of nextTasks) {
        liveIds.add(task.id)
        if (isFileTaskError(task) && !knownErrorIdsRef.current.has(task.id)) {
          knownErrorIdsRef.current.add(task.id)
          if (isLiveUpdate && currentProfile && task.profileId === currentProfile) {
            shouldOpenForError = true
          }
        }
        if (task.phase === 'completed' && !knownCompletedIdsRef.current.has(task.id)) {
          knownCompletedIdsRef.current.add(task.id)
          if (isLiveUpdate && !(panelOpenRef.current && currentProfile === task.profileId)) {
            newlyCompletedProfiles.push(task.profileId)
          }
        }
      }

      // Prune dismissed IDs so memory never grows unbounded across long sessions.
      for (const id of [...knownErrorIdsRef.current]) {
        if (!liveIds.has(id)) knownErrorIdsRef.current.delete(id)
      }
      for (const id of [...knownCompletedIdsRef.current]) {
        if (!liveIds.has(id)) knownCompletedIdsRef.current.delete(id)
      }

      if (shouldOpenForError) setPanelOpen(true)
      if (newlyCompletedProfiles.length > 0) {
        setUnseenProfiles((current) => {
          const next = { ...current }
          for (const profileId of newlyCompletedProfiles) next[profileId] = true
          return next
        })
      }

      setExpandedFolderIds((current) => {
        const filtered = current.filter((id) => liveIds.has(id))
        return filtered.length === current.length ? current : filtered
      })
      setChildrenByTaskId((current) => {
        let changed = false
        const next: Record<string, TransferChildSnapshot[]> = {}
        for (const [id, list] of Object.entries(current)) {
          if (liveIds.has(id)) next[id] = list
          else changed = true
        }
        return changed ? next : current
      })
    }

    const unsubscribeTasks = window.remoteFiles.onFileTasksUpdate((update) => {
      receivedStream = true
      applyTasks(update.tasks, true)
    })

    const unsubscribeChildren = typeof window.remoteFiles.onFileTaskChildrenUpdate === 'function'
      ? window.remoteFiles.onFileTaskChildrenUpdate((update) => {
          setChildrenByTaskId((current) => ({ ...current, [update.taskId]: update.children }))
        })
      : () => {}

    void window.remoteFiles.listFileTasks().then((snapshot) => {
      if (mounted && !receivedStream) applyTasks(snapshot, false)
    }).catch(() => undefined)

    return () => {
      mounted = false
      unsubscribeTasks()
      unsubscribeChildren()
    }
  }, [])

  // Sync expanded folder IDs to main process so child updates are only pushed for expanded folders.
  useEffect(() => {
    if (typeof window.remoteFiles?.setExpandedFileTasks !== 'function') return
    void window.remoteFiles.setExpandedFileTasks(expandedFolderIds).catch(() => undefined)
  }, [expandedFolderIds])

  useEffect(() => {
    if (!activeProfileId) setPanelOpen(false)
  }, [activeProfileId])

  useEffect(() => {
    if (!panelOpen || !activeProfileId) return
    setUnseenProfiles((current) => {
      if (!current[activeProfileId]) return current
      const next = { ...current }
      delete next[activeProfileId]
      return next
    })
  }, [panelOpen, activeProfileId])

  const serverTasks = useMemo(
    () => (activeProfileId ? allTasks.filter((task) => task.profileId === activeProfileId) : []),
    [allTasks, activeProfileId],
  )

  const { active: activeTasks, issues: issueTasks, completed: completedTasks } = useMemo(
    () => partitionFileTasks(serverTasks),
    [serverTasks],
  )

  const runningTasks = useMemo(
    () => activeTasks.filter((task) => task.phase === 'scanning' || task.phase === 'running' || task.phase === 'cancelling'),
    [activeTasks],
  )

  const hasActiveTransfers = useMemo(
    () => activeTasks.some((task) => task.queue === 'transfer'),
    [activeTasks],
  )

  const totalBytesPerSecond = useMemo(
    () => runningTasks.reduce((sum, task) => sum + (task.bytesPerSecond ?? 0), 0),
    [runningTasks],
  )

  const overallPercent = useMemo<number | null>(() => {
    let totalBytes = 0
    let transferredBytes = 0
    let hasByteTasks = false
    const nonBytePercents: number[] = []

    for (const task of runningTasks) {
      if (task.totalBytes !== undefined && task.totalBytes > 0) {
        hasByteTasks = true
        totalBytes += task.totalBytes
        transferredBytes += task.transferredBytes ?? 0
      } else {
        const pct = taskPercent(task)
        if (pct !== null) nonBytePercents.push(pct)
      }
    }

    if (hasByteTasks && nonBytePercents.length === 0) {
      return Math.min(100, Math.round((transferredBytes * 100) / totalBytes))
    }
    const parts: number[] = []
    if (hasByteTasks) parts.push(Math.min(100, Math.round((transferredBytes * 100) / totalBytes)))
    parts.push(...nonBytePercents)
    if (parts.length === 0) return null
    return Math.min(100, Math.round(parts.reduce((sum, value) => sum + value, 0) / parts.length))
  }, [runningTasks])

  const estimatedRemainingSeconds = useMemo<number | null>(() => {
    if (totalBytesPerSecond <= 0) return null
    let remainingBytes = 0
    for (const task of activeTasks) {
      if (task.queue === 'transfer' && task.totalBytes !== undefined && task.totalBytes > 0) {
        remainingBytes += Math.max(0, task.totalBytes - (task.transferredBytes ?? 0))
      }
    }
    if (remainingBytes <= 0) return null
    return Math.max(1, Math.ceil(remainingBytes / totalBytesPerSecond))
  }, [activeTasks, totalBytesPerSecond])

  const hasUnseenCompletion = Boolean(activeProfileId && unseenProfiles[activeProfileId] && completedTasks.length > 0)

  const toggleFolderChildren = useCallback((taskId: string) => {
    setExpandedFolderIds((current) => {
      if (current.includes(taskId)) {
        return current.filter((id) => id !== taskId)
      }
      if (typeof window.remoteFiles?.getFileTaskChildren === 'function') {
        void window.remoteFiles.getFileTaskChildren(taskId).then((children) => {
          setChildrenByTaskId((prev) => ({ ...prev, [taskId]: children }))
        }).catch(() => undefined)
      }
      return [...current, taskId]
    })
  }, [])

  const cancelTask = useCallback((taskId: string) => {
    void window.remoteFiles.cancelFileTask(taskId).catch((error) => {
      showToast('error', msg('tasks.couldNotCancelTask', { value1: errorMessage(error) }))
    })
  }, [showToast])

  const cancelChild = useCallback((taskId: string, childId: string) => {
    void window.remoteFiles.cancelFileTaskChild(taskId, childId).catch((error) => {
      showToast('error', msg('tasks.couldNotCancelTask', { value1: errorMessage(error) }))
    })
  }, [showToast])

  const cancelAllTasks = useCallback(() => {
    if (!activeProfileId) return
    void window.remoteFiles.cancelAllFileTasks(activeProfileId).catch((error) => {
      showToast('error', msg('tasks.couldNotCancelTask', { value1: errorMessage(error) }))
    })
  }, [activeProfileId, showToast])

  const dismissTask = useCallback((taskId: string) => {
    void window.remoteFiles.dismissFileTask(taskId).catch(() => undefined)
  }, [])

  const clearFinishedTasks = useCallback(() => {
    if (!activeProfileId) return
    setUnseenProfiles((current) => {
      if (!current[activeProfileId]) return current
      const next = { ...current }
      delete next[activeProfileId]
      return next
    })
    void window.remoteFiles.clearFinishedFileTasks(activeProfileId).catch(() => undefined)
  }, [activeProfileId])

  const togglePanel = useCallback(() => {
    setPanelOpen((current) => !current)
  }, [])

  const revealLocalTarget = useCallback((taskId: string) => {
    setPanelOpen(false)
    void window.remoteFiles.revealFileTaskLocalTarget(taskId).then((revealed) => {
      if (!revealed) showToast('error', msg('tasks.locateTargetUnavailable'))
    }).catch((error) => {
      showToast('error', errorMessage(error))
    })
  }, [showToast])

  return {
    allTasks,
    serverTasks,
    activeTasks,
    runningTasks,
    issueTasks,
    completedTasks,
    hasActiveTransfers,
    totalBytesPerSecond,
    overallPercent,
    estimatedRemainingSeconds,
    hasUnseenCompletion,
    panelOpen,
    setPanelOpen,
    togglePanel,
    expandedFolderIds,
    childrenByTaskId,
    toggleFolderChildren,
    cancelTask,
    cancelChild,
    cancelAllTasks,
    dismissTask,
    clearFinishedTasks,
    revealLocalTarget,
  }
}
