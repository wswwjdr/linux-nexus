import { msg, type MessageValue } from '@shared/i18n/messages'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FileTaskSnapshot, TransferChildSnapshot } from '@shared/types'
import { errorMessage } from '@/app-utils'

interface UseFileTasksOptions {
  activeProfileId: string | null
  showToast: (kind: 'info' | 'error', message: MessageValue) => void
}

export function isFileTaskActive(task: Pick<FileTaskSnapshot, 'phase'>): boolean {
  return task.phase === 'queued' || task.phase === 'scanning' || task.phase === 'running' || task.phase === 'cancelling'
}

export function isFileTaskIssue(task: Pick<FileTaskSnapshot, 'phase'>): boolean {
  return task.phase === 'failed' || task.phase === 'completed-with-errors' || task.phase === 'cancelled'
}

export function taskProcessedCount(task: Pick<FileTaskSnapshot, 'completedItems' | 'skippedItems' | 'failedItems' | 'cancelledItems'>): number {
  return task.completedItems + task.skippedItems + task.failedItems + (task.cancelledItems ?? 0)
}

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

export function formatTransferSpeed(bytesPerSecond: number): string {
  return `${formatTransferBytes(bytesPerSecond)}/s`
}

/**
 * Subscribes to the main-process unified file task center, manages per-server visibility,
 * floating panel state, and on-demand child-file subscriptions for expanded folders.
 */
export function useFileTasks({ activeProfileId, showToast }: UseFileTasksOptions) {
  const [allTasks, setAllTasks] = useState<FileTaskSnapshot[]>([])
  const [panelOpen, setPanelOpen] = useState(false)
  const [expandedFolderIds, setExpandedFolderIds] = useState<string[]>([])
  const [childrenByTaskId, setChildrenByTaskId] = useState<Record<string, TransferChildSnapshot[]>>({})
  const seenTaskIdsRef = useRef(new Set<string>())
  const activeProfileRef = useRef(activeProfileId)
  activeProfileRef.current = activeProfileId

  useEffect(() => {
    let mounted = true
    let receivedStream = false

    const applyTasks = (nextTasks: FileTaskSnapshot[]) => {
      setAllTasks(nextTasks)
      const currentProfile = activeProfileRef.current
      let hasNewTaskForActiveProfile = false
      const liveIds = new Set<string>()
      for (const task of nextTasks) {
        liveIds.add(task.id)
        if (!seenTaskIdsRef.current.has(task.id)) {
          seenTaskIdsRef.current.add(task.id)
          if (currentProfile && task.profileId === currentProfile) {
            hasNewTaskForActiveProfile = true
          }
        }
      }
      if (hasNewTaskForActiveProfile) setPanelOpen(true)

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
      applyTasks(update.tasks)
    })

    const unsubscribeChildren = typeof window.remoteFiles.onFileTaskChildrenUpdate === 'function'
      ? window.remoteFiles.onFileTaskChildrenUpdate((update) => {
          setChildrenByTaskId((current) => ({ ...current, [update.taskId]: update.children }))
        })
      : () => {}

    void window.remoteFiles.listFileTasks().then((snapshot) => {
      if (mounted && !receivedStream) applyTasks(snapshot)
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

  const serverTasks = useMemo(
    () => activeProfileId ? allTasks.filter((task) => task.profileId === activeProfileId) : [],
    [allTasks, activeProfileId],
  )

  useEffect(() => {
    if (!activeProfileId) setPanelOpen(false)
  }, [activeProfileId])

  const activeTasks = useMemo(() => serverTasks.filter(isFileTaskActive), [serverTasks])
  const issueTasks = useMemo(() => serverTasks.filter(isFileTaskIssue), [serverTasks])
  const completedTasks = useMemo(() => serverTasks.filter((task) => task.phase === 'completed'), [serverTasks])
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

  const retryTask = useCallback((taskId: string) => {
    void window.remoteFiles.retryFileTask(taskId).catch((error) => {
      showToast('error', msg('tasks.couldNotRetryTask', { value1: errorMessage(error) }))
    })
  }, [showToast])

  const retryChild = useCallback((taskId: string, childId: string) => {
    void window.remoteFiles.retryFileTaskChild(taskId, childId).catch((error) => {
      showToast('error', msg('tasks.couldNotRetryTask', { value1: errorMessage(error) }))
    })
  }, [showToast])

  const retryFailedTasks = useCallback(() => {
    if (!activeProfileId) return
    void window.remoteFiles.retryFailedFileTasks(activeProfileId).catch((error) => {
      showToast('error', msg('tasks.couldNotRetryTask', { value1: errorMessage(error) }))
    })
  }, [activeProfileId, showToast])

  const dismissTask = useCallback((taskId: string) => {
    void window.remoteFiles.dismissFileTask(taskId).catch(() => undefined)
  }, [])

  const clearFinishedTasks = useCallback(() => {
    if (!activeProfileId) return
    void window.remoteFiles.clearFinishedFileTasks(activeProfileId).catch(() => undefined)
  }, [activeProfileId])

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
    panelOpen,
    setPanelOpen,
    togglePanel: () => setPanelOpen((current) => !current),
    expandedFolderIds,
    childrenByTaskId,
    toggleFolderChildren,
    cancelTask,
    cancelChild,
    cancelAllTasks,
    retryTask,
    retryChild,
    retryFailedTasks,
    dismissTask,
    clearFinishedTasks,
  }
}
