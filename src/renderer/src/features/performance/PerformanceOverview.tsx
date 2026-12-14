import { useState, type ReactNode } from 'react'
import { Activity, Cpu, HardDrive, MemoryStick, type LucideIcon } from 'lucide-react'
import { tr } from '@shared/i18n/messages'
import type { PerformanceMetric, PerformanceMonitorState, PerformanceThresholds, ResourceCapacity } from '@shared/types'
import { bytes, current, number, percent, severity, type Severity } from './presentation'
import { Meter, MetricNotice, ThresholdAlert } from './PerformanceReadings'
import { Sparkline } from './Sparkline'
import type { PerformanceSeriesHistory } from './usePerformanceMonitoring'

interface CardProps {
  label: string
  icon: LucideIcon
  value: string
  metric?: PerformanceMetric<unknown>
  level: Severity
  meter?: number | null
  sparkline?: number[]
  children?: ReactNode
}

/**
 * Presents one headline reading, optional trend sparkline, and its supporting details.
 * @param props Card label, icon, metric, threshold status, sparkline history, and optional details.
 * @returns A labeled metric card with any relevant notices.
 */
function MetricCard({ label, icon: Icon, value, metric, level, meter, sparkline, children }: CardProps) {
  return (
    <section className="performance-card">
      <div className="performance-card-heading">
        <h3>
          <span className={`performance-card-icon ${level}`}>
            <Icon size={15} aria-hidden="true" />
          </span>
          {label}
        </h3>
        <ThresholdAlert level={level} />
      </div>
      <div className="performance-value-row">
        <strong className={`performance-value ${level}`}>{value}</strong>
        {sparkline && sparkline.length >= 2 && <Sparkline values={sparkline} level={level} />}
      </div>
      {meter !== undefined && <Meter value={meter} level={level} />}
      {children}
      <MetricNotice metric={metric} />
    </section>
  )
}

/**
 * Summarizes used and available space for a capacity reading.
 * @param props Capacity value in bytes.
 * @returns Two localized lines of supporting information.
 */
function CapacityNotes({ value }: { value: ResourceCapacity }) {
  return (
    <div className="performance-capacity-notes">
      <span>{tr('performance.capacityUsed', { used: bytes(value.usedBytes), total: bytes(value.totalBytes) })}</span>
      <span>{tr('performance.capacityAvailable', { available: bytes(value.availableBytes) })}</span>
    </div>
  )
}

/**
 * Builds the headline cards and per-core breakdown from the latest metric snapshots.
 * @param props Shared summary, optional details, optional trend history, and configured thresholds.
 * @returns The dashboard overview.
 */
export function PerformanceOverview({
  summary,
  details,
  history,
  thresholds,
}: {
  summary: PerformanceMonitorState['summary']
  details?: PerformanceMonitorState['details']
  history?: PerformanceSeriesHistory
  thresholds: PerformanceThresholds
}) {
  const [allCores, setAllCores] = useState(false)
  const cpu = current(summary.cpu)
  const memory = current(summary.memory)
  const root = current(summary.root)
  const cores = details?.cores?.latest?.value
  const swap = details?.swap?.latest?.value
  const load = details?.load?.latest?.value
  const activeCores = current(details?.cores)?.length
  const currentLoad = current(details?.load)
  const hottest = cores?.reduce<typeof cores[number] | undefined>(
    (highest, core) => (core.percent !== null && core.percent > (highest?.percent ?? -1) ? core : highest),
    undefined,
  )

  return (
    <>
      <div className={`performance-overview${details ? '' : ' summary-only'}`}>
        <MetricCard
          label={tr('settings.cpuUsage')}
          icon={Cpu}
          value={percent(cpu)}
          metric={summary.cpu}
          level={severity(cpu, thresholds.cpu)}
          meter={cpu ?? null}
          sparkline={history?.cpu}
        >
          {cores && <span className="performance-note">{tr('common.logicalCpus')} · {number(cores.length, 0)}</span>}
          {cpu === null && <p className="performance-note">{tr('performance.waitingForCounters')}</p>}
        </MetricCard>
        <MetricCard
          label={tr('common.memory')}
          icon={MemoryStick}
          value={percent(memory?.percent)}
          metric={summary.memory}
          level={severity(memory?.percent, thresholds.memory)}
          meter={memory?.percent ?? null}
          sparkline={history?.memory}
        >
          {memory && <CapacityNotes value={memory} />}
          {swap && (
            <div className="performance-swap">
              {swap.totalBytes
                ? <><span>Swap <strong>{percent(swap.percent)}</strong></span><CapacityNotes value={swap} /></>
                : <span>{tr('performance.swapDisabled')}</span>}
            </div>
          )}
          {details && <MetricNotice metric={details.swap} />}
        </MetricCard>
        <MetricCard
          label={tr('performance.rootDisk')}
          icon={HardDrive}
          value={percent(root?.percent)}
          metric={summary.root}
          level={severity(root?.percent, thresholds.disk)}
          meter={root?.percent ?? null}
          sparkline={history?.disk}
        >
          {root && <CapacityNotes value={root} />}
        </MetricCard>
        {details && (
          <MetricCard
            label={tr('common.systemLoad')}
            icon={Activity}
            value={load ? number(load[0], 2) : '—'}
            metric={details.load}
            level={severity(activeCores && currentLoad ? currentLoad[0] / activeCores : null, thresholds.loadPerCore)}
          >
            <span className="performance-note">{tr('common.loadWindow', { minutes: 1 })}</span>
            <dl className="performance-load">
              {([5, 15] as const).map((minutes, index) => (
                <div key={minutes}>
                  <dt>{tr('common.loadWindow', { minutes })}</dt>
                  <dd>{load ? number(load[index + 1], 2) : '—'}</dd>
                </div>
              ))}
            </dl>
          </MetricCard>
        )}
      </div>
      {!!(cores?.length || details?.cores?.error) && (
        <section className="performance-card performance-core-card">
          <div className="performance-block-heading">
            <div>
              <h3>{tr('common.logicalCpus')}</h3>
              {hottest?.percent != null && (
                <p className="performance-note">
                  {tr('performance.busiestCpu', { cpu: hottest.id, usage: percent(hottest.percent) })}
                </p>
              )}
            </div>
            {cores && cores.length > 16 && (
              <button
                type="button"
                className="performance-control"
                aria-expanded={allCores}
                onClick={() => setAllCores(!allCores)}
              >
                {allCores ? tr('performance.fewerCores') : tr('performance.allCores', { count: cores.length })}
              </button>
            )}
          </div>
          <MetricNotice metric={details?.cores} />
          {cores && (
            <ul className="performance-cpu-list" aria-label={tr('common.logicalCpus')}>
              {(allCores ? cores : cores.slice(0, 16)).map(({ id, percent: usage }) => {
                const level = severity(details?.cores?.error ? null : usage, thresholds.cpu)
                return (
                  <li key={id}>
                    <span>CPU {id}</span>
                    <Meter value={usage} level={level} />
                    <strong className={level}>{percent(usage)}</strong>
                    <ThresholdAlert level={level} />
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      )}
    </>
  )
}
