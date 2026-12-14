import { msg } from '@shared/i18n/messages'
import type { PerformanceMonitorState } from '@shared/types'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { ToastNotice } from '@/GlobalToast'
import { errorMessage } from '@/app-utils'
import { current } from './presentation'

type Notify = (kind: ToastNotice['kind'], message: ToastNotice['message']) => void

export interface PerformanceSeriesHistory {
  cpu: number[]
  memory: number[]
  disk: number[]
}

const MAX_HISTORY_POINTS = 30
const EMPTY_HISTORY: PerformanceSeriesHistory = { cpu: [], memory: [], disk: [] }

/** Appends a valid reading to a bounded history array. */
function appendSample(list: number[], value: number | null | undefined): number[] {
  if (value === null || value === undefined || !Number.isFinite(value)) return list
  const next = list.length >= MAX_HISTORY_POINTS ? list.slice(list.length - MAX_HISTORY_POINTS + 1) : list.slice()
  next.push(value)
  return next
}

/**
 * Exposes the current server's shared monitoring state, rolling trend history, and panel controls.
 * @param profileId Configuration ID of the selected connected server, or null.
 * @param showToast Displays monitor request errors.
 * @returns The active snapshot, sparkline history, panel visibility, and monitor actions.
 */
export function usePerformanceMonitoring(profileId: string | null, showToast: Notify) {
  const [store] = useState(() => ({
    states: new Map<string, PerformanceMonitorState>(),
    history: new Map<string, PerformanceSeriesHistory>(),
    listeners: new Set<() => void>(),
  }))
  const [openProfileId, setOpenProfileId] = useState<string | null>(null)

  const accept = useCallback((next: PerformanceMonitorState) => {
    const previous = store.states.get(next.profileId)
    if (previous && previous.version >= next.version) return
    store.states.set(next.profileId, next)
    const prevHist = store.history.get(next.profileId) ?? EMPTY_HISTORY
    const cpuVal = current(next.summary.cpu)
    const memVal = current(next.summary.memory)?.percent
    const diskVal = current(next.summary.root)?.percent
    const nextHist: PerformanceSeriesHistory = {
      cpu: appendSample(prevHist.cpu, cpuVal),
      memory: appendSample(prevHist.memory, memVal),
      disk: appendSample(prevHist.disk, diskVal),
    }
    store.history.set(next.profileId, nextHist)
    for (const listener of store.listeners) listener()
  }, [store])

  const subscribe = useCallback((listener: () => void) => {
    store.listeners.add(listener)
    return () => { store.listeners.delete(listener) }
  }, [store])

  const getSnapshot = useCallback(() => (profileId ? store.states.get(profileId) ?? null : null), [profileId, store])
  const getHistorySnapshot = useCallback(() => (profileId ? store.history.get(profileId) ?? EMPTY_HISTORY : EMPTY_HISTORY), [profileId, store])

  const state = useSyncExternalStore(subscribe, getSnapshot)
  const history = useSyncExternalStore(subscribe, getHistorySnapshot)

  useEffect(() => window.remoteFiles.onPerformanceUpdate(accept), [accept])

  useEffect(() => {
    setOpenProfileId(null)
  }, [profileId])

  useEffect(() => {
    if (!profileId) return
    let active = true
    void window.remoteFiles.getPerformanceMonitorState(profileId).then(accept).catch((error: unknown) => {
      if (active) showToast('error', msg('performance.snapshotFailed', { detail: errorMessage(error) }))
    })
    return () => { active = false }
  }, [accept, profileId, showToast])

  const setPanelOpen = useCallback((open: boolean) => {
    setOpenProfileId(open ? profileId : null)
  }, [profileId])

  const setEnabled = useCallback((enabled: boolean) => {
    if (!profileId) return
    void window.remoteFiles.setPerformanceMonitorEnabled(profileId, enabled).then(accept).catch((error: unknown) => {
      showToast('error', msg('performance.switchFailed', { detail: errorMessage(error) }))
    })
  }, [accept, profileId, showToast])

  const refresh = useCallback(() => {
    if (!profileId) return
    void window.remoteFiles.refreshPerformanceMonitor(profileId).catch((error: unknown) => {
      showToast('error', msg('common.couldNotRefreshPerformanceMonitoring', { value1: errorMessage(error) }))
    })
  }, [profileId, showToast])

  return {
    state,
    history,
    panelOpen: profileId !== null && openProfileId === profileId,
    setPanelOpen,
    setEnabled,
    refresh,
  }
}
