import { tr } from '@shared/i18n/messages'
import { useLanguage } from '@/i18n'
import { AlertTriangle, ArrowLeftRight, Check, LoaderCircle } from 'lucide-react'
import type { FileTaskKind, FileTaskSnapshot } from '@shared/types'
import {
  formatTransferSpeed,
  isFileTaskActive,
  isFileTaskIssue,
  taskPercent,
  taskProcessedCount,
} from '@/hooks/useFileTasks'

interface FileTaskCenterButtonProps {
  tasks: FileTaskSnapshot[]
  overallPercent: number | null
  totalBytesPerSecond?: number
  open: boolean
  onToggle: () => void
}

function kindLabel(kind: FileTaskKind): string {
  if (kind === 'copy') return tr('tasks.kindCopy')
  if (kind === 'move') return tr('tasks.kindMove')
  if (kind === 'extract') return tr('tasks.kindExtract')
  if (kind === 'upload') return tr('tasks.kindUpload')
  return tr('tasks.kindDownload')
}

export default function FileTaskCenterButton({
  tasks,
  overallPercent,
  totalBytesPerSecond = 0,
  open,
  onToggle,
}: FileTaskCenterButtonProps) {
  useLanguage()
  const activeTasks = tasks.filter(isFileTaskActive)
  const issueTasks = tasks.filter(isFileTaskIssue)
  const completedTasks = tasks.filter((task) => task.phase === 'completed')

  if (tasks.length === 0) {
    return (
      <button
        type="button"
        className={'icon-button toolbar-button task-center-trigger' + (open ? ' active' : '')}
        title={tr('tasks.title')}
        aria-label={tr('tasks.title')}
        aria-expanded={open}
        onClick={onToggle}
      >
        <ArrowLeftRight size={16} />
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
        type="button"
        className={'task-center-pill running' + (open ? ' active' : '')}
        title={tr('tasks.title')}
        aria-label={`${tr('tasks.title')} · ${displayText}`}
        aria-expanded={open}
        onClick={onToggle}
      >
        <LoaderCircle className="spin" size={14} aria-hidden="true" />
        <span className="task-center-pill-text">{displayText}</span>
        {issueTasks.length > 0 && (
          <span className="task-center-pill-alert" title={tr('tasks.topbarIssues', { count: issueTasks.length })}>
            <AlertTriangle size={12} />
            {issueTasks.length}
          </span>
        )}
        <span className="task-center-pill-track" aria-hidden="true">
          <span
            className={'task-center-pill-fill' + (barWidth === null ? ' indeterminate' : '')}
            style={barWidth !== null ? { width: `${barWidth}%` } : undefined}
          />
        </span>
      </button>
    )
  }

  if (issueTasks.length > 0) {
    const summary = tr('tasks.issueCount', { count: issueTasks.length })
    return (
      <button
        type="button"
        className={'task-center-pill issue' + (open ? ' active' : '')}
        title={tr('tasks.topbarIssues', { count: issueTasks.length })}
        aria-label={`${tr('tasks.title')} · ${summary}`}
        aria-expanded={open}
        onClick={onToggle}
      >
        <AlertTriangle size={14} aria-hidden="true" />
        <span className="task-center-pill-text">{summary}</span>
      </button>
    )
  }

  return (
    <button
      type="button"
      className={'task-center-pill complete' + (open ? ' active' : '')}
      title={tr('tasks.title')}
      aria-label={`${tr('tasks.title')} · ${tr('tasks.phaseCompleted')}`}
      aria-expanded={open}
      onClick={onToggle}
    >
      <Check size={14} aria-hidden="true" />
      <span className="task-center-pill-text">
        {completedTasks.length === 1 ? tr('tasks.phaseCompleted') : `${tr('tasks.phaseCompleted')} ${completedTasks.length}`}
      </span>
    </button>
  )
}
