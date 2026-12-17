import { forwardRef } from 'react'
import { tr } from '@shared/i18n/messages'
import { useLanguage } from '@/i18n'
import { AlertTriangle, ArrowUpDown, LoaderCircle } from 'lucide-react'
import type { FileTaskKind, FileTaskSnapshot } from '@shared/types'
import {
  formatTransferSpeed,
  isFileTaskActive,
  isFileTaskError,
  taskPercent,
  taskProcessedCount,
} from '@/hooks/useFileTasks'

export interface FileTaskCenterButtonProps {
  tasks: FileTaskSnapshot[]
  overallPercent: number | null
  totalBytesPerSecond?: number
  hasUnseenCompletion?: boolean
  open: boolean
  onToggle: () => void
}

/**
 * Returns the localized action verb for a task kind.
 * @param kind File task kind.
 * @returns Localized label.
 */
function kindLabel(kind: FileTaskKind): string {
  if (kind === 'copy') return tr('tasks.kindCopy')
  if (kind === 'move') return tr('tasks.kindMove')
  if (kind === 'extract') return tr('tasks.kindExtract')
  if (kind === 'upload') return tr('tasks.kindUpload')
  return tr('tasks.kindDownload')
}

/**
 * Renders the topbar entry point for the unified File Task Center.
 * Stays quiet and neutral when idle or completed, morphing into a live telemetry pill
 * only while tasks are active or when an error requires attention.
 */
const FileTaskCenterButton = forwardRef<HTMLButtonElement, FileTaskCenterButtonProps>(function FileTaskCenterButton(
  {
    tasks,
    overallPercent,
    totalBytesPerSecond = 0,
    hasUnseenCompletion = false,
    open,
    onToggle,
  },
  ref,
) {
  useLanguage()
  const activeTasks = tasks.filter(isFileTaskActive)
  const errorTasks = tasks.filter(isFileTaskError)

  if (tasks.length === 0) {
    return (
      <button
        ref={ref}
        type="button"
        className={'icon-button toolbar-button ftc-trigger' + (open ? ' active' : '')}
        title={tr('tasks.title')}
        aria-label={tr('tasks.title')}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={onToggle}
      >
        <ArrowUpDown size={15} aria-hidden="true" />
      </button>
    )
  }

  if (activeTasks.length > 0) {
    const primary = activeTasks.find((task) => task.phase !== 'queued') ?? activeTasks[0]
    const primaryPercent = taskPercent(primary)
    let summary: string
    if (activeTasks.length === 1) {
      const label = kindLabel(primary.kind)
      const done = taskProcessedCount(primary)
      if (primary.phase === 'scanning') summary = tr('tasks.topbarSingleScanning', { kind: label })
      else if (primary.totalBytes !== undefined && primary.totalBytes > 0 && primaryPercent !== null) {
        summary = tr('tasks.topbarSinglePercent', { kind: label, percent: primaryPercent })
      } else if (primary.totalItems !== null && primary.totalItems > 0) {
        summary = tr('tasks.topbarSingleCount', { kind: label, done, total: primary.totalItems })
      } else if (done > 0) {
        summary = tr('tasks.topbarSingleDone', { kind: label, done })
      } else {
        summary = tr('tasks.topbarSingleRunning', { kind: label })
      }
    } else if (overallPercent !== null) {
      summary = tr('tasks.topbarActive', { count: activeTasks.length, percent: overallPercent })
    } else {
      summary = tr('tasks.topbarActiveNoPercent', { count: activeTasks.length })
    }

    const speedText = totalBytesPerSecond > 0 ? formatTransferSpeed(totalBytesPerSecond) : ''
    const displayText = speedText ? `${summary} · ${speedText}` : summary
    const barWidth = activeTasks.length === 1 ? primaryPercent : overallPercent

    return (
      <button
        ref={ref}
        type="button"
        className={'ftc-pill running' + (open ? ' active' : '')}
        title={tr('tasks.title')}
        aria-label={`${tr('tasks.title')} · ${displayText}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={onToggle}
      >
        <LoaderCircle className="spin ftc-pill-spinner" size={13} aria-hidden="true" />
        <span className="ftc-pill-text">{displayText}</span>
        {errorTasks.length > 0 && (
          <span className="ftc-pill-alert" title={tr('tasks.topbarIssues', { count: errorTasks.length })}>
            <AlertTriangle size={11} aria-hidden="true" />
            {errorTasks.length}
          </span>
        )}
        <span className="ftc-pill-track" aria-hidden="true">
          <span
            className={'ftc-pill-fill' + (barWidth === null ? ' indeterminate' : '')}
            style={barWidth !== null ? { width: `${barWidth}%` } : undefined}
          />
        </span>
      </button>
    )
  }

  if (errorTasks.length > 0) {
    const summary = tr('tasks.issueCount', { count: errorTasks.length })
    return (
      <button
        ref={ref}
        type="button"
        className={'ftc-pill issue' + (open ? ' active' : '')}
        title={tr('tasks.topbarIssues', { count: errorTasks.length })}
        aria-label={`${tr('tasks.title')} · ${summary}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={onToggle}
      >
        <AlertTriangle size={13} aria-hidden="true" />
        <span className="ftc-pill-text">{summary}</span>
      </button>
    )
  }

  return (
    <button
      ref={ref}
      type="button"
      className={'ftc-pill idle' + (open ? ' active' : '')}
      title={`${tr('tasks.title')} (${tasks.length})`}
      aria-label={`${tr('tasks.title')} · ${tasks.length}`}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={onToggle}
    >
      <ArrowUpDown size={14} aria-hidden="true" />
      <span className="ftc-pill-count">{tasks.length}</span>
      {hasUnseenCompletion && <span className="ftc-pill-dot" aria-hidden="true" />}
    </button>
  )
})

export default FileTaskCenterButton
