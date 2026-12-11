import { useCallback, useEffect, useId, useRef } from 'react'
import { Gauge, RefreshCw, X } from 'lucide-react'
import { renderMessage, tr } from '@shared/i18n/messages'
import type { PerformanceMonitorState, PerformanceThresholds } from '@shared/types'
import { PerformanceOverview } from '@/features/performance/PerformanceOverview'
import { PerformanceResources } from '@/features/performance/PerformanceResources'
import { MetricNotice } from '@/features/performance/PerformanceReadings'
import { current, percent, severity, uptime } from '@/features/performance/presentation'
import { useLanguage } from '@/i18n'

interface PerformanceMonitorProps {
  state: PerformanceMonitorState | null
  thresholds: PerformanceThresholds
  open: boolean
  onOpenChange: (open: boolean) => void
  onEnabledChange: (enabled: boolean) => void
  onRefresh: () => void
}

/**
 * Connects the toolbar trigger and dashboard to the selected server's monitor.
 * @param props Server state, thresholds and panel and sampling actions.
 * @returns Toolbar summary and, when open, the monitoring dashboard.
 */
export default function PerformanceMonitor({ state, thresholds, open, onOpenChange, onEnabledChange, onRefresh }: PerformanceMonitorProps) {
  useLanguage()
  const rootRef = useRef<HTMLDivElement>(null)
  const summaryRef = useRef<HTMLButtonElement>(null)
  const switchRef = useRef<HTMLInputElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const tooltipId = useId()
  const enabled = state?.enabled ?? false
  const summary = state?.summary ?? {}
  const details = state?.details ?? {}
  const cpu = current(summary.cpu)
  const memory = current(summary.memory)?.percent
  const root = current(summary.root)?.percent
  const uptimeSeconds = current(details.uptime)
  const statuses = [
    severity(cpu, thresholds.cpu), severity(memory, thresholds.memory), severity(root, thresholds.disk),
  ]
  const level = (['critical', 'warning', 'normal'] as const).find((status) => statuses.includes(status)) ?? 'unavailable'
  const readings = [
    { label: 'CPU', value: cpu, error: summary.cpu?.error },
    { label: tr('common.memory'), value: memory, error: summary.memory?.error },
    { label: tr('common.disk'), value: root, error: summary.root?.error },
  ]
  const errors = readings.flatMap(({ label, error }) => error ? [{ label, message: renderMessage(error) }] : [])
  let statusText: string
  if (!state) statusText = tr('performance.waiting')
  else if (!state.connected) statusText = tr('performance.disconnected')
  else if (errors.length === readings.length) statusText = tr('common.samplingFailedRetryingAutomatically')
  else if (errors.length) statusText = tr('performance.partialFailure')
  else if (level !== 'unavailable') statusText = tr('performance.live')
  else statusText = tr(state.sampling ? 'common.readingServerMetrics' : 'performance.waiting')
  const summaryLabel = level === 'critical' ? tr('common.serverPerformanceMetricsAreCriticallyHigh')
    : level === 'warning' ? tr('common.serverPerformanceMetricsAreElevated') : statusText
  const hasTooltip = errors.length > 0 && 'interestForElement' in window.HTMLButtonElement.prototype

  /**
   * Closes the dashboard and restores focus to its toolbar entry.
   */
  const close = useCallback(() => {
    onOpenChange(false)
    summaryRef.current?.focus()
  }, [onOpenChange])

  useEffect(() => {
    if (!open) return
    const focusTarget = switchRef.current?.disabled ? closeRef.current : switchRef.current
    focusTarget?.focus()

    /**
     * Dismisses the panel when the pointer acts outside it.
     * @param event Pointer press from the workspace.
     */
    function dismissOutside(event: PointerEvent) {
      if (rootRef.current?.contains(event.target as Node)) return
      // The selected tab's profile determines whether the panel stays open.
      if (event.target instanceof Element && event.target.closest('.session-tabbar .session-tab-select') && event.button === 0) return
      onOpenChange(false)
    }

    /**
     * Dismisses the panel with Escape and restores toolbar focus.
     * @param event Keyboard event dispatched inside the window.
     */
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      close()
    }

    /**
     * Keeps the workspace still when the wheel is used outside the monitor.
     * @param event Wheel event dispatched inside the document.
     */
    function blockBackgroundWheel(event: WheelEvent) {
      if (rootRef.current?.contains(event.target as Node)) return
      event.preventDefault()
      event.stopPropagation()
    }

    document.addEventListener('pointerdown', dismissOutside, true)
    document.addEventListener('wheel', blockBackgroundWheel, { capture: true, passive: false })
    window.addEventListener('keydown', dismissOnEscape)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true)
      document.removeEventListener('wheel', blockBackgroundWheel, true)
      window.removeEventListener('keydown', dismissOnEscape)
    }
  }, [open, onOpenChange, close])

  return <div className="performance-monitor" ref={rootRef}>
    <button ref={summaryRef} type="button" className={`performance-summary-button ${level}`}
      aria-label={tr('common.cpuMemoryDisk', { summaryLabel, value2: percent(cpu), value3: percent(memory), value4: percent(root) })}
      aria-expanded={open} aria-haspopup="dialog" aria-describedby={errors.length ? tooltipId : undefined}
      {...(hasTooltip ? { interestfor: tooltipId } : {})}
      title={hasTooltip ? undefined : errors.length ? errors.map(({ label, message }) => `${label} · ${message}`).join('\n') : summaryLabel}
      onClick={() => onOpenChange(!open)}>
      <Gauge size={15} aria-hidden="true" />
      {readings.map(({ label, value }) => <span key={label} className="performance-summary-item"><small>{label}</small>{percent(value)}</span>)}
    </button>
    {!!errors.length && <div id={tooltipId} className="performance-summary-tooltip" role="tooltip" popover="hint">
      {errors.map(({ label, message }) => <div key={label}><strong>{label}</strong> · {message}</div>)}
    </div>}
    {open && <section className="performance-popover" role="dialog" aria-label={tr('common.serverPerformanceMonitoring')}>
      <header className="performance-popover-header">
        <div className="performance-title">
          <span className="performance-title-icon"><Gauge size={22} aria-hidden="true" /></span>
          <div>
            <h2>{tr('common.serverPerformance')}</h2>
            <div className="performance-meta">
              {enabled && uptimeSeconds !== undefined && <span>{tr('common.uptime')} <strong>{uptime(uptimeSeconds)}</strong></span>}
            </div>
          </div>
        </div>
        <div className="performance-popover-actions">
          <label className="performance-switch">
            <input ref={switchRef} type="checkbox" role="switch" checked={enabled} disabled={!state?.connected}
              onChange={(event) => onEnabledChange(event.currentTarget.checked)} />
            {tr('performance.monitorSwitch')}
          </label>
          <button type="button" className="icon-button subtle" title={tr('common.refreshNow')} aria-label={tr('common.refreshPerformanceMetricsNow')}
            disabled={!state?.connected} onClick={onRefresh}>
            <RefreshCw className={state?.sampling ? 'spin' : ''} size={16} aria-hidden="true" />
          </button>
          <button ref={closeRef} type="button" className="icon-button subtle" title={tr('performance.closePanel')}
            aria-label={tr('performance.closePanel')} onClick={close}>
            <X size={17} aria-hidden="true" />
          </button>
        </div>
      </header>
      <div className="performance-body">
        {state?.connected ? <>
          {enabled && details.uptime?.error && <MetricNotice metric={details.uptime} />}
          <PerformanceOverview summary={summary} details={enabled ? details : undefined} thresholds={thresholds} />
          {enabled && <PerformanceResources details={details} thresholds={thresholds} />}
        </> : <div className="performance-empty">
          <Gauge size={28} aria-hidden="true" />
          <p>{statusText}</p>
        </div>}
      </div>
    </section>}
  </div>
}
