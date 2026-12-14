import { useCallback, useEffect, useId, useRef } from 'react'
import { Gauge, RefreshCw, X } from 'lucide-react'
import { renderMessage, tr } from '@shared/i18n/messages'
import type { PerformanceMonitorState, PerformanceThresholds } from '@shared/types'
import { PerformanceOverview } from '@/features/performance/PerformanceOverview'
import { PerformanceResources } from '@/features/performance/PerformanceResources'
import { MetricNotice } from '@/features/performance/PerformanceReadings'
import { current, percent, severity, uptime } from '@/features/performance/presentation'
import type { PerformanceSeriesHistory } from '@/features/performance/usePerformanceMonitoring'
import { useLanguage } from '@/i18n'

interface PerformanceMonitorProps {
  state: PerformanceMonitorState | null
  history?: PerformanceSeriesHistory
  thresholds: PerformanceThresholds
  open: boolean
  onOpenChange: (open: boolean) => void
  onEnabledChange: (enabled: boolean) => void
  onRefresh: () => void
}

/**
 * Connects the precision telemetry pill and slide-over dashboard drawer to the selected server's monitor.
 * @param props Server state, trend history, thresholds, and drawer/sampling actions.
 * @returns Telemetry summary pill and, when open, the slide-over monitoring drawer.
 */
export default function PerformanceMonitor({
  state,
  history,
  thresholds,
  open,
  onOpenChange,
  onEnabledChange,
  onRefresh,
}: PerformanceMonitorProps) {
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
  const cpuLevel = severity(cpu, thresholds.cpu)
  const memLevel = severity(memory, thresholds.memory)
  const diskLevel = severity(root, thresholds.disk)
  const statuses = [cpuLevel, memLevel, diskLevel]
  const level = (['critical', 'warning', 'normal'] as const).find((status) => statuses.includes(status)) ?? 'unavailable'
  const readings = [
    { key: 'cpu', label: 'CPU', value: cpu, level: cpuLevel, error: summary.cpu?.error },
    { key: 'mem', label: tr('common.memory'), value: memory, level: memLevel, error: summary.memory?.error },
    { key: 'disk', label: tr('common.disk'), value: root, level: diskLevel, error: summary.root?.error },
  ]
  const errors = readings.flatMap(({ label, error }) => (error ? [{ label, message: renderMessage(error) }] : []))
  let statusText: string
  if (!state) statusText = tr('performance.waiting')
  else if (!state.connected) statusText = tr('performance.disconnected')
  else if (errors.length === readings.length) statusText = tr('common.samplingFailedRetryingAutomatically')
  else if (errors.length) statusText = tr('performance.partialFailure')
  else if (level !== 'unavailable') statusText = tr('performance.live')
  else statusText = tr(state.sampling ? 'common.readingServerMetrics' : 'performance.waiting')
  const summaryLabel = level === 'critical'
    ? tr('common.serverPerformanceMetricsAreCriticallyHigh')
    : level === 'warning'
      ? tr('common.serverPerformanceMetricsAreElevated')
      : statusText
  const hasTooltip = errors.length > 0 && 'interestForElement' in window.HTMLButtonElement.prototype

  const close = useCallback(() => {
    onOpenChange(false)
    summaryRef.current?.focus()
  }, [onOpenChange])

  useEffect(() => {
    if (!open) return
    const focusTarget = switchRef.current?.disabled ? closeRef.current : switchRef.current
    focusTarget?.focus()

    function dismissOutside(event: PointerEvent) {
      if (rootRef.current?.contains(event.target as Node)) return
      if (event.target instanceof Element && event.target.closest('.session-tabbar .session-tab-select') && event.button === 0) return
      onOpenChange(false)
    }

    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      close()
    }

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

  return (
    <div className="performance-monitor" ref={rootRef}>
      <button
        ref={summaryRef}
        type="button"
        className={`performance-summary-button ${level}`}
        aria-label={tr('common.cpuMemoryDisk', { summaryLabel, value2: percent(cpu), value3: percent(memory), value4: percent(root) })}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-describedby={errors.length ? tooltipId : undefined}
        {...(hasTooltip ? { interestfor: tooltipId } : {})}
        title={hasTooltip ? undefined : errors.length ? errors.map(({ label, message }) => `${label} · ${message}`).join('\n') : summaryLabel}
        onClick={() => onOpenChange(!open)}
      >
        <Gauge size={14} aria-hidden="true" />
        {readings.map(({ key, label, value, level: itemLevel }) => (
          <span key={key} className={`performance-summary-item ${itemLevel}`}>
            <span className="performance-summary-copy">
              <small>{label}</small>
              <strong>{percent(value)}</strong>
            </span>
            <span className="performance-summary-microbar" aria-hidden="true">
              <span style={{ width: `${Math.max(0, Math.min(100, value ?? 0))}%` }} />
            </span>
          </span>
        ))}
      </button>
      {!!errors.length && (
        <div id={tooltipId} className="performance-summary-tooltip" role="tooltip" popover="hint">
          {errors.map(({ label, message }) => (
            <div key={label}><strong>{label}</strong> · {message}</div>
          ))}
        </div>
      )}
      {open && (
        <section className="performance-popover" role="dialog" aria-label={tr('common.serverPerformanceMonitoring')}>
          <header className="performance-popover-header">
            <div className="performance-title">
              <span className="performance-title-icon"><Gauge size={18} aria-hidden="true" /></span>
              <div>
                <h2>{tr('common.serverPerformance')}</h2>
                <div className="performance-meta">
                  {enabled && uptimeSeconds !== undefined && (
                    <span>{tr('common.uptime')} <strong>{uptime(uptimeSeconds)}</strong></span>
                  )}
                </div>
              </div>
            </div>
            <div className="performance-popover-actions">
              <label className="performance-switch">
                <input
                  ref={switchRef}
                  type="checkbox"
                  role="switch"
                  checked={enabled}
                  disabled={!state?.connected}
                  onChange={(event) => onEnabledChange(event.currentTarget.checked)}
                />
                {tr('performance.monitorSwitch')}
              </label>
              <button
                type="button"
                className="icon-button subtle"
                title={tr('common.refreshNow')}
                aria-label={tr('common.refreshPerformanceMetricsNow')}
                disabled={!state?.connected}
                onClick={onRefresh}
              >
                <RefreshCw className={state?.sampling ? 'spin' : ''} size={15} aria-hidden="true" />
              </button>
              <button
                ref={closeRef}
                type="button"
                className="icon-button subtle"
                title={tr('performance.closePanel')}
                aria-label={tr('performance.closePanel')}
                onClick={close}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          </header>
          <div className="performance-body">
            {state?.connected ? (
              <>
                {enabled && details.uptime?.error && <MetricNotice metric={details.uptime} />}
                <PerformanceOverview
                  summary={summary}
                  details={enabled ? details : undefined}
                  history={history}
                  thresholds={thresholds}
                />
                {enabled && <PerformanceResources details={details} thresholds={thresholds} />}
              </>
            ) : (
              <div className="performance-empty">
                <Gauge size={28} aria-hidden="true" />
                <p>{statusText}</p>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  )
}
