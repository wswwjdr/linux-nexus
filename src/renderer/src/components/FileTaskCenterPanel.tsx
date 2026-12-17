import { renderMessage, tr } from '@shared/i18n/messages'
import { useLanguage } from '@/i18n'
import { useRef, useState, type CSSProperties } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  AlertTriangle,
  Archive,
  ArrowDownToLine,
  ArrowUpDown,
  Ban,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FolderDown,
  FolderOpen,
  FolderUp,
  LoaderCircle,
  Scissors,
  Upload,
  X,
} from 'lucide-react'
import type {
  FileTaskKind,
  FileTaskPhase,
  FileTaskSnapshot,
  OperationExecutionStrategy,
  TransferChildSnapshot,
} from '@shared/types'
import {
  estimateTaskRemainingSeconds,
  formatTaskClock,
  formatTaskEta,
  formatTransferBytes,
  formatTransferSpeed,
  isFileTaskActive,
  partitionFileTasks,
  taskPercent,
  taskProcessedCount,
} from '@/hooks/useFileTasks'

export interface FileTaskCenterPanelProps {
  open: boolean
  tasks: FileTaskSnapshot[]
  overallPercent?: number | null
  totalBytesPerSecond?: number
  estimatedRemainingSeconds?: number | null
  panelStyle?: CSSProperties
  expandedFolderIds?: string[]
  childrenByTaskId?: Record<string, TransferChildSnapshot[]>
  onClose: () => void
  onCancel: (taskId: string) => void
  onCancelChild?: (taskId: string, childId: string) => void
  onCancelAll?: () => void
  onToggleFolderChildren?: (taskId: string) => void
  onRevealLocal?: (taskId: string) => void
  onDismiss: (taskId: string) => void
  onClearFinished: () => void
}

const VIRTUALIZE_CHILDREN_THRESHOLD = 30
const CHILD_ROW_ESTIMATE_PX = 40

type ChildFilter = 'all' | 'active' | 'failed'

/**
 * Returns the localized label for a task kind.
 * @param kind File task kind.
 * @returns Localized action label.
 */
function kindLabel(kind: FileTaskKind): string {
  if (kind === 'copy') return tr('tasks.kindCopy')
  if (kind === 'move') return tr('tasks.kindMove')
  if (kind === 'extract') return tr('tasks.kindExtract')
  if (kind === 'upload') return tr('tasks.kindUpload')
  return tr('tasks.kindDownload')
}

/**
 * Returns the localized label for a remote overwrite strategy.
 * @param strategy Execution strategy.
 * @returns Localized strategy text.
 */
function strategyLabel(strategy: OperationExecutionStrategy): string {
  if (strategy === 'force') return tr('tasks.strategyForce')
  if (strategy === 'skip') return tr('tasks.strategySkip')
  return tr('tasks.strategyUpdate')
}

/**
 * Returns the localized label for a task or child phase.
 * @param phase Task phase.
 * @returns Localized phase text.
 */
function phaseLabel(phase: FileTaskPhase): string {
  if (phase === 'queued') return tr('tasks.phaseQueued')
  if (phase === 'scanning') return tr('tasks.phaseScanning')
  if (phase === 'running') return tr('tasks.phaseRunning')
  if (phase === 'cancelling') return tr('tasks.phaseCancelling')
  if (phase === 'completed') return tr('tasks.phaseCompleted')
  if (phase === 'completed-with-errors') return tr('tasks.phaseCompletedWithErrors')
  if (phase === 'failed') return tr('tasks.phaseFailed')
  return tr('tasks.phaseCancelled')
}

/**
 * Maps a task phase to its semantic visual tone.
 * @param task File task snapshot.
 * @returns Tone token class name.
 */
function rowTone(task: FileTaskSnapshot): 'active' | 'queued' | 'complete' | 'failed' | 'cancelled' {
  if (task.phase === 'completed') return 'complete'
  if (task.phase === 'completed-with-errors' || task.phase === 'failed') return 'failed'
  if (task.phase === 'cancelled') return 'cancelled'
  if (task.phase === 'queued') return 'queued'
  return 'active'
}

/**
 * Maps a folder child phase to its semantic visual tone.
 * @param phase Child phase.
 * @returns Tone token class name.
 */
function childTone(phase: TransferChildSnapshot['phase']): string {
  if (phase === 'completed') return 'complete'
  if (phase === 'failed') return 'failed'
  if (phase === 'cancelled') return 'cancelled'
  if (phase === 'queued') return 'queued'
  return 'active'
}

/**
 * Builds a concise destination display path while keeping the full route available via tooltip.
 * @param directory Target directory path.
 * @returns Short display label.
 */
function compactDirectoryLabel(directory: string): string {
  if (!directory) return ''
  if (directory === '/') return '/'
  const normalized = directory.replace(/[\\/]+$/, '')
  const parts = normalized.split(/[\\/]/).filter(Boolean)
  if (parts.length <= 2) return normalized
  return `…/${parts.slice(-2).join('/')}`
}

/**
 * Renders the semantic operation icon with a subtle status corner indicator.
 * Replaces bulky colored square blocks so task type is legible at a glance without visual noise.
 */
function TaskGlyph({ task }: { task: FileTaskSnapshot }) {
  const tone = rowTone(task)
  const renderOpIcon = () => {
    if (task.phase === 'scanning' || task.phase === 'cancelling') {
      return <LoaderCircle className="spin" size={14} />
    }
    if (task.phase === 'failed' || task.phase === 'completed-with-errors') {
      return <AlertTriangle size={14} />
    }
    if (task.phase === 'cancelled') {
      return <Ban size={14} />
    }
    if (task.kind === 'copy') return <Copy size={14} />
    if (task.kind === 'move') return <Scissors size={14} />
    if (task.kind === 'extract') return <Archive size={14} />
    if (task.kind === 'upload') return task.entryShape === 'folder' ? <FolderUp size={14} /> : <Upload size={14} />
    return task.entryShape === 'folder' ? <FolderDown size={14} /> : <ArrowDownToLine size={14} />
  }

  return (
    <div className={`ftc-glyph ${tone}`} aria-hidden="true">
      {renderOpIcon()}
      {task.phase === 'completed' && (
        <span className="ftc-glyph-done-badge">
          <Check size={8} strokeWidth={3} />
        </span>
      )}
    </div>
  )
}

/**
 * Renders a single file entry inside an expanded folder transfer list.
 */
function FolderChildRow({
  taskId,
  child,
  onCancelChild,
}: {
  taskId: string
  child: TransferChildSnapshot
  onCancelChild?: (taskId: string, childId: string) => void
}) {
  const tone = childTone(child.phase)
  const percent = child.phase === 'completed'
    ? 100
    : child.totalBytes > 0
      ? Math.min(100, Math.round((child.transferredBytes * 100) / child.totalBytes))
      : null
  const active = child.phase === 'queued' || child.phase === 'running' || child.phase === 'cancelling'

  return (
    <div className={`ftc-child-row ${tone}`} data-child-id={child.id}>
      <div className="ftc-child-main">
        <div className="ftc-child-top">
          <span className="ftc-child-name" title={child.relativePath || child.name}>
            {child.relativePath || child.name}
          </span>
          <span className={`ftc-child-status ${tone}`}>
            {child.phase === 'running' && percent !== null ? `${percent}%` : phaseLabel(child.phase)}
          </span>
        </div>
        <div className="ftc-child-meta">
          {child.error ? (
            <span className="ftc-child-error" title={renderMessage(child.error)}>
              {renderMessage(child.error)}
            </span>
          ) : (
            <>
              {child.totalBytes > 0 && (
                <span>
                  {child.phase === 'running' || child.phase === 'cancelling'
                    ? `${formatTransferBytes(child.transferredBytes)} / ${formatTransferBytes(child.totalBytes)}`
                    : formatTransferBytes(child.totalBytes)}
                </span>
              )}
              {child.phase === 'running' && child.bytesPerSecond > 0 && (
                <span>{formatTransferSpeed(child.bytesPerSecond)}</span>
              )}
            </>
          )}
        </div>
        {child.phase === 'running' && percent !== null && (
          <div className="ftc-child-bar">
            <div className="ftc-child-bar-fill" style={{ width: `${percent}%` }} />
          </div>
        )}
      </div>
      {active && onCancelChild && (
        <button
          type="button"
          className="icon-button subtle danger-hover ftc-child-cancel"
          title={tr('tasks.cancelChild')}
          aria-label={tr('tasks.cancelChild')}
          disabled={child.phase === 'cancelling'}
          onClick={() => onCancelChild(taskId, child.id)}
        >
          <X size={12} />
        </button>
      )}
    </div>
  )
}

/**
 * Renders the expandable virtualized child list for a folder transfer task,
 * with inline filters when the folder contains many files alongside active or failed children.
 */
function FolderChildrenSection({
  taskId,
  childrenItems,
  onCancelChild,
}: {
  taskId: string
  childrenItems: TransferChildSnapshot[]
  onCancelChild?: (taskId: string, childId: string) => void
}) {
  const [filter, setFilter] = useState<ChildFilter>('all')
  const scrollRef = useRef<HTMLDivElement>(null)

  const activeCount = childrenItems.filter(
    (c) => c.phase === 'queued' || c.phase === 'running' || c.phase === 'cancelling',
  ).length
  const failedCount = childrenItems.filter((c) => c.phase === 'failed').length
  const showFilters = childrenItems.length > 10 && (activeCount > 0 || failedCount > 0)

  const visibleItems = filter === 'all'
    ? childrenItems
    : filter === 'active'
      ? childrenItems.filter((c) => c.phase === 'queued' || c.phase === 'running' || c.phase === 'cancelling')
      : childrenItems.filter((c) => c.phase === 'failed')

  const shouldVirtualize = visibleItems.length > VIRTUALIZE_CHILDREN_THRESHOLD
  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? visibleItems.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => CHILD_ROW_ESTIMATE_PX,
    overscan: 6,
    initialRect: { width: 372, height: 210 },
  })

  return (
    <div className="ftc-children-drawer">
      {showFilters && (
        <div className="ftc-children-filters" role="group" aria-label={tr('tasks.filterChildFiles')}>
          <button
            type="button"
            className={'ftc-chip' + (filter === 'all' ? ' active' : '')}
            onClick={() => setFilter('all')}
          >
            {tr('tasks.filterAll', { count: childrenItems.length })}
          </button>
          {activeCount > 0 && (
            <button
              type="button"
              className={'ftc-chip' + (filter === 'active' ? ' active' : '')}
              onClick={() => setFilter('active')}
            >
              {tr('tasks.filterActive', { count: activeCount })}
            </button>
          )}
          {failedCount > 0 && (
            <button
              type="button"
              className={'ftc-chip danger' + (filter === 'failed' ? ' active' : '')}
              onClick={() => setFilter('failed')}
            >
              {tr('tasks.filterFailed', { count: failedCount })}
            </button>
          )}
        </div>
      )}

      {!shouldVirtualize ? (
        <div className="ftc-children-viewport" role="list">
          {visibleItems.map((child) => (
            <FolderChildRow
              key={child.id}
              taskId={taskId}
              child={child}
              onCancelChild={onCancelChild}
            />
          ))}
        </div>
      ) : (
        <div className="ftc-children-viewport" ref={scrollRef} role="list">
          <div style={{ height: `${virtualizer.getTotalSize()}px`, position: 'relative', width: '100%' }}>
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const child = visibleItems[virtualRow.index]
              return (
                <div
                  key={child.id}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                >
                  <FolderChildRow
                    taskId={taskId}
                    child={child}
                    onCancelChild={onCancelChild}
                  />
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * Renders one flat architectural task row in the File Task Center.
 * Visual weight matches urgency: active transfers show live telemetry + hairline bar,
 * completed history collapses into a quiet single-line record without progress bars.
 */
function FileTaskRow({
  task,
  folderChildrenExpanded,
  folderChildren,
  onToggleFolderChildren,
  onRevealLocal,
  onCancel,
  onCancelChild,
  onDismiss,
}: {
  task: FileTaskSnapshot
  folderChildrenExpanded: boolean
  folderChildren?: TransferChildSnapshot[]
  onToggleFolderChildren?: (taskId: string) => void
  onRevealLocal?: (taskId: string) => void
  onCancel: (taskId: string) => void
  onCancelChild?: (taskId: string, childId: string) => void
  onDismiss: (taskId: string) => void
}) {
  const tone = rowTone(task)
  const active = isFileTaskActive(task)
  const percent = taskPercent(task)
  const showProgressBar = task.phase === 'running' || task.phase === 'scanning' || task.phase === 'cancelling'
  const indeterminate = task.phase === 'scanning' || (task.phase === 'running' && percent === null)
  const processed = taskProcessedCount(task)
  const isFolderTransfer = task.queue === 'transfer' && task.entryShape === 'folder'
  const isFileTransfer = task.queue === 'transfer' && task.entryShape === 'file'
  const childCount = task.childCount ?? folderChildren?.length ?? 0
  const etaSeconds = estimateTaskRemainingSeconds(task)
  const canRevealLocal = Boolean(
    onRevealLocal
    && task.kind === 'download'
    && task.targetDirectory
    && (task.phase === 'completed' || task.phase === 'completed-with-errors' || (task.phase === 'cancelled' && task.completedItems > 0)),
  )

  const routeTooltip = task.sourceDirectory
    ? `${task.sourceDirectory} → ${task.targetDirectory}`
    : task.targetDirectory

  const rightIndicator = (() => {
    if (task.phase === 'running') {
      return percent !== null ? `${percent}%` : tr('tasks.phaseRunning')
    }
    if (task.phase === 'scanning') return tr('tasks.phaseScanning')
    if (task.phase === 'cancelling') return tr('tasks.phaseCancelling')
    if (task.phase === 'queued') return tr('tasks.phaseQueued')
    if (task.phase === 'failed') return tr('tasks.phaseFailed')
    if (task.phase === 'completed-with-errors') return tr('tasks.failedCount', { count: task.failedItems })
    if (task.phase === 'cancelled') return tr('tasks.phaseCancelled')
    // Completed: calm completion clock or size, never a screaming "100%".
    const clock = formatTaskClock(task.completedAt)
    if (clock) return clock
    if (task.totalBytes !== undefined && (task.totalBytes > 0 || isFileTransfer)) {
      return formatTransferBytes(task.totalBytes)
    }
    return ''
  })()

  const metaParts: string[] = [kindLabel(task.kind)]

  if (task.strategy && task.queue === 'remote') {
    metaParts.push(strategyLabel(task.strategy))
  }

  if (task.phase === 'scanning') {
    metaParts.push(
      task.scannedItems > 0
        ? tr('tasks.scanningProgress', { items: task.scannedItems })
        : tr('tasks.phaseScanning'),
    )
  } else if (task.phase === 'queued') {
    if (task.totalBytes !== undefined && task.totalBytes > 0) {
      metaParts.push(formatTransferBytes(task.totalBytes))
    } else if (!isFileTransfer && task.totalItems !== null && task.totalItems > 0) {
      metaParts.push(tr('tasks.itemsDone', { done: task.totalItems }))
    }
  } else if (task.phase === 'running' || task.phase === 'cancelling') {
    if (!isFileTransfer && task.totalItems !== null && task.totalItems > 0) {
      metaParts.push(tr('tasks.itemsProgress', { done: processed, total: task.totalItems }))
    } else if (!isFileTransfer && processed > 0) {
      metaParts.push(tr('tasks.itemsDone', { done: processed }))
    }
    if (task.queue === 'transfer' && task.totalBytes !== undefined && task.totalBytes > 0) {
      metaParts.push(`${formatTransferBytes(task.transferredBytes ?? 0)} / ${formatTransferBytes(task.totalBytes)}`)
    }
    if (task.phase === 'running' && task.bytesPerSecond && task.bytesPerSecond > 0) {
      metaParts.push(formatTransferSpeed(task.bytesPerSecond))
    }
    if (etaSeconds !== null) {
      metaParts.push(formatTaskEta(etaSeconds))
    }
  } else if (task.phase === 'completed') {
    if (!isFileTransfer && processed > 0) {
      metaParts.push(tr('tasks.itemsDone', { done: processed }))
    }
    if (task.totalBytes !== undefined && (task.totalBytes > 0 || isFileTransfer)) {
      metaParts.push(formatTransferBytes(task.totalBytes))
    }
    if (task.skippedItems > 0) {
      metaParts.push(tr('tasks.skippedCount', { count: task.skippedItems }))
    }
  } else {
    // Failed, completed-with-errors, or cancelled
    if (!isFileTransfer && task.totalItems !== null && task.totalItems > 0) {
      metaParts.push(tr('tasks.itemsProgress', { done: processed, total: task.totalItems }))
    } else if (task.totalBytes !== undefined && task.totalBytes > 0) {
      metaParts.push(formatTransferBytes(task.totalBytes))
    }
    if (task.skippedItems > 0) {
      metaParts.push(tr('tasks.skippedCount', { count: task.skippedItems }))
    }
    if ((task.cancelledItems ?? 0) > 0 && !isFileTransfer) {
      metaParts.push(tr('tasks.cancelledCount', { count: task.cancelledItems }))
    }
  }

  return (
    <article
      className={`ftc-row ${tone}`}
      data-task-id={task.id}
      data-task-kind={task.kind}
      data-task-shape={task.entryShape ?? 'remote'}
    >
      <div className="ftc-row-main">
        <TaskGlyph task={task} />

        <div className="ftc-row-content">
          <div className="ftc-row-top">
            <span className="ftc-row-name" title={renderMessage(task.title)}>
              {renderMessage(task.title)}
            </span>

            {isFolderTransfer && childCount > 0 && onToggleFolderChildren && (
              <button
                type="button"
                className={'ftc-folder-toggle' + (folderChildrenExpanded ? ' expanded' : '')}
                aria-expanded={folderChildrenExpanded}
                title={folderChildrenExpanded
                  ? tr('tasks.hideFiles', { count: childCount })
                  : tr('tasks.showFiles', { count: childCount })}
                onClick={() => onToggleFolderChildren(task.id)}
              >
                <span>{tr('tasks.folderFileCount', { count: childCount })}</span>
                {folderChildrenExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
              </button>
            )}

            <div className="ftc-row-trailing">
              {rightIndicator && (
                <span className={`ftc-row-status ${tone}`}>{rightIndicator}</span>
              )}
              <div className={'ftc-row-actions' + (active ? ' always-visible' : '')}>
                {canRevealLocal && (
                  <button
                    type="button"
                    className="icon-button subtle ftc-row-btn"
                    title={tr('tasks.locateLocal')}
                    aria-label={tr('tasks.locateLocal')}
                    onClick={() => onRevealLocal!(task.id)}
                  >
                    <FolderOpen size={13} />
                  </button>
                )}
                {active ? (
                  <button
                    type="button"
                    className="icon-button subtle danger-hover ftc-row-btn"
                    title={task.phase === 'cancelling' ? tr('tasks.phaseCancelling') : tr('tasks.cancelTask')}
                    aria-label={task.phase === 'cancelling' ? tr('tasks.phaseCancelling') : tr('tasks.cancelTask')}
                    disabled={task.phase === 'cancelling'}
                    onClick={() => onCancel(task.id)}
                  >
                    <X size={13} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="icon-button subtle ftc-row-btn"
                    title={tr('tasks.dismissTask')}
                    aria-label={tr('tasks.dismissTask')}
                    onClick={() => onDismiss(task.id)}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="ftc-row-meta">
            <span className="ftc-row-meta-summary">{metaParts.join(' · ')}</span>
            {task.targetDirectory && (
              <span className="ftc-row-route" title={routeTooltip}>
                → {compactDirectoryLabel(task.targetDirectory)}
              </span>
            )}
          </div>

          {!isFileTransfer && task.phase === 'running' && task.currentItems.length > 0 && !folderChildrenExpanded && (
            <div className="ftc-row-current" title={task.currentItems.map((item) => item.path).join('\n')}>
              <span className="ftc-row-current-label">{tr('tasks.currentLabel')}</span>
              <span className="ftc-row-current-name">
                {task.currentItems[0].name}
                {task.currentItems.length > 1 ? ` +${task.currentItems.length - 1}` : ''}
              </span>
            </div>
          )}
        </div>
      </div>

      {showProgressBar && (
        <div className="ftc-progress-track">
          <div
            className={`ftc-progress-fill ${tone}${indeterminate ? ' indeterminate' : ''}`}
            style={!indeterminate ? { width: `${percent ?? 0}%` } : undefined}
          />
        </div>
      )}

      {task.phase === 'cancelled' && (
        <div className={'ftc-row-notice' + (task.cancelUncertain ? ' warning' : '')}>
          {task.cancelUncertain ? tr('tasks.cancelUncertainNote') : tr('tasks.cancelledPartialCleanup')}
        </div>
      )}

      {task.error && (
        <div className="ftc-row-error" role="alert">
          {renderMessage(task.error)}
        </div>
      )}

      {!isFileTransfer && task.failures.length > 0 && !folderChildrenExpanded && (
        <details className="ftc-row-failures">
          <summary>{tr('tasks.viewFailures', { count: task.failures.length })}</summary>
          <div className="ftc-failure-list">
            {task.failures.map((failure, index) => (
              <div className="ftc-failure-item" key={`${failure.path}-${index}`}>
                <span title={failure.path}>{failure.path}</span>
                <small>{renderMessage(failure.message)}</small>
              </div>
            ))}
          </div>
        </details>
      )}

      {isFolderTransfer && folderChildrenExpanded && folderChildren && (
        <FolderChildrenSection
          taskId={task.id}
          childrenItems={folderChildren}
          onCancelChild={onCancelChild}
        />
      )}
    </article>
  )
}

/**
 * Renders the topbar-anchored File Task Center popover with live aggregate telemetry
 * and a single flat list split into lightweight sections.
 */
export default function FileTaskCenterPanel({
  open,
  tasks,
  overallPercent = null,
  totalBytesPerSecond = 0,
  estimatedRemainingSeconds = null,
  panelStyle,
  expandedFolderIds = [],
  childrenByTaskId = {},
  onClose,
  onCancel,
  onCancelChild,
  onCancelAll,
  onToggleFolderChildren,
  onRevealLocal,
  onDismiss,
  onClearFinished,
}: FileTaskCenterPanelProps) {
  useLanguage()

  if (!open) return null

  const { active: activeTasks, issues: issueTasks, completed: completedTasks } = partitionFileTasks(tasks)
  const runningCount = activeTasks.filter((task) => task.phase !== 'queued').length
  const queuedCount = activeTasks.length - runningCount
  const hasActiveOrQueued = activeTasks.length > 0
  const hasFinished = issueTasks.length > 0 || completedTasks.length > 0
  const expandedFolderSet = new Set(expandedFolderIds)

  const liveSpeed = totalBytesPerSecond > 0
    ? totalBytesPerSecond
    : activeTasks.reduce((sum, task) => sum + (task.phase === 'running' ? (task.bytesPerSecond ?? 0) : 0), 0)

  const activeTransferTotals = activeTasks.reduce(
    (acc, task) => {
      if (task.queue === 'transfer' && task.totalBytes !== undefined && task.totalBytes > 0) {
        acc.total += task.totalBytes
        acc.transferred += task.transferredBytes ?? 0
      }
      return acc
    },
    { transferred: 0, total: 0 },
  )

  const summaryStatusParts: string[] = []
  if (runningCount > 0) summaryStatusParts.push(tr('tasks.activeCount', { count: runningCount }))
  if (queuedCount > 0) summaryStatusParts.push(tr('tasks.queuedCount', { count: queuedCount }))

  const summaryMetricParts: string[] = []
  if (activeTransferTotals.total > 0) {
    summaryMetricParts.push(
      `${formatTransferBytes(activeTransferTotals.transferred)} / ${formatTransferBytes(activeTransferTotals.total)}`,
    )
  }
  if (liveSpeed > 0) summaryMetricParts.push(formatTransferSpeed(liveSpeed))
  if (estimatedRemainingSeconds !== null && estimatedRemainingSeconds > 0) {
    summaryMetricParts.push(formatTaskEta(estimatedRemainingSeconds))
  }

  const effectivePercent = overallPercent ?? (
    activeTransferTotals.total > 0
      ? Math.min(100, Math.round((activeTransferTotals.transferred * 100) / activeTransferTotals.total))
      : activeTasks.length === 1
        ? taskPercent(activeTasks[0])
        : null
  )

  const renderTaskRow = (task: FileTaskSnapshot) => (
    <FileTaskRow
      key={task.id}
      task={task}
      folderChildrenExpanded={expandedFolderSet.has(task.id)}
      folderChildren={childrenByTaskId[task.id]}
      onToggleFolderChildren={onToggleFolderChildren}
      onRevealLocal={onRevealLocal}
      onCancel={onCancel}
      onCancelChild={onCancelChild}
      onDismiss={onDismiss}
    />
  )

  return (
    <section
      className="ftc-popover"
      role="dialog"
      aria-label={tr('tasks.title')}
      style={panelStyle}
    >
      <header className="ftc-header">
        <div className="ftc-header-title">
          <strong>{tr('tasks.title')}</strong>
          {tasks.length > 0 && <span className="ftc-header-count">{tasks.length}</span>}
        </div>
        <div className="ftc-header-actions">
          {hasActiveOrQueued && onCancelAll && (
            <button
              type="button"
              className="ftc-action-text danger"
              onClick={onCancelAll}
            >
              {tr('tasks.cancelAll')}
            </button>
          )}
          {hasFinished && (
            <button
              type="button"
              className="ftc-action-text"
              onClick={onClearFinished}
            >
              {tr('tasks.clearFinished')}
            </button>
          )}
          <button
            type="button"
            className="icon-button subtle"
            title={tr('tasks.closePanel')}
            aria-label={tr('tasks.closePanel')}
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>
      </header>

      {hasActiveOrQueued && (
        <div className="ftc-summary-bar">
          <div className="ftc-summary-copy">
            <span className="ftc-summary-status">{summaryStatusParts.join(' · ')}</span>
            {summaryMetricParts.length > 0 && (
              <span className="ftc-summary-metrics">{summaryMetricParts.join(' · ')}</span>
            )}
          </div>
          <div className="ftc-summary-track" aria-hidden="true">
            <div
              className={'ftc-summary-fill' + (effectivePercent === null ? ' indeterminate' : '')}
              style={effectivePercent !== null ? { width: `${effectivePercent}%` } : undefined}
            />
          </div>
        </div>
      )}

      {tasks.length === 0 ? (
        <div className="ftc-empty">
          <span className="ftc-empty-icon" aria-hidden="true">
            <ArrowUpDown size={18} />
          </span>
          <strong>{tr('tasks.empty')}</strong>
          <p>{tr('tasks.emptyHint')}</p>
        </div>
      ) : (
        <div className="ftc-body">
          {activeTasks.length > 0 && (
            <div className="ftc-section" data-section="active">
              {activeTasks.map(renderTaskRow)}
            </div>
          )}

          {issueTasks.length > 0 && (
            <div className="ftc-section" data-section="issues">
              <div className="ftc-section-label issue">
                <span>{tr('tasks.sectionIssues')}</span>
                <small>{issueTasks.length}</small>
              </div>
              {issueTasks.map(renderTaskRow)}
            </div>
          )}

          {completedTasks.length > 0 && (
            <div className="ftc-section" data-section="completed">
              <div className="ftc-section-label">
                <span>{tr('tasks.sectionCompleted')}</span>
                <small>{completedTasks.length}</small>
              </div>
              {completedTasks.map(renderTaskRow)}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
