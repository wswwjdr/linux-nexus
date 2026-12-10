import { renderMessage, tr } from '@shared/i18n/messages'
import { useLanguage } from '@/i18n'
import { useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  AlertTriangle,
  Archive,
  ArrowDownToLine,
  ArrowRight,
  Ban,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  FolderDown,
  FolderUp,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Minus,
  OctagonX,
  RotateCcw,
  Scissors,
  Trash2,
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
  formatTransferBytes,
  formatTransferSpeed,
  isFileTaskActive,
  isFileTaskIssue,
  taskPercent,
  taskProcessedCount,
} from '@/hooks/useFileTasks'

interface FileTaskCenterPanelProps {
  open: boolean
  tasks: FileTaskSnapshot[]
  expandedFolderIds?: string[]
  childrenByTaskId?: Record<string, TransferChildSnapshot[]>
  onMinimize: () => void
  onCancel: (taskId: string) => void
  onCancelChild?: (taskId: string, childId: string) => void
  onCancelAll?: () => void
  onRetry?: (taskId: string) => void
  onRetryChild?: (taskId: string, childId: string) => void
  onRetryFailed?: () => void
  onToggleFolderChildren?: (taskId: string) => void
  onDismiss: (taskId: string) => void
  onClearFinished: () => void
}

const VIRTUALIZE_CHILDREN_THRESHOLD = 30
const CHILD_ROW_ESTIMATE_PX = 44

function kindLabel(kind: FileTaskKind): string {
  if (kind === 'copy') return tr('tasks.kindCopy')
  if (kind === 'move') return tr('tasks.kindMove')
  if (kind === 'extract') return tr('tasks.kindExtract')
  if (kind === 'upload') return tr('tasks.kindUpload')
  return tr('tasks.kindDownload')
}

function strategyLabel(strategy: OperationExecutionStrategy): string {
  if (strategy === 'force') return tr('tasks.strategyForce')
  if (strategy === 'skip') return tr('tasks.strategySkip')
  return tr('tasks.strategyUpdate')
}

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

function TaskGlyph({ task }: { task: FileTaskSnapshot }) {
  if (task.phase === 'completed') return <Check size={15} />
  if (task.phase === 'completed-with-errors' || task.phase === 'failed') return <AlertTriangle size={15} />
  if (task.phase === 'cancelled') return <Ban size={15} />
  if (task.phase === 'scanning' || task.phase === 'cancelling') return <LoaderCircle className="spin" size={15} />
  if (task.kind === 'copy') return <Copy size={15} />
  if (task.kind === 'move') return <Scissors size={15} />
  if (task.kind === 'extract') return <Archive size={15} />
  if (task.kind === 'upload') return task.entryShape === 'folder' ? <FolderUp size={15} /> : <Upload size={15} />
  return task.entryShape === 'folder' ? <FolderDown size={15} /> : <ArrowDownToLine size={15} />
}

function cardTone(task: FileTaskSnapshot): string {
  if (task.phase === 'completed') return 'complete'
  if (task.phase === 'completed-with-errors' || task.phase === 'failed') return 'failed'
  if (task.phase === 'cancelled') return 'cancelled'
  if (task.phase === 'queued') return 'queued'
  return 'active'
}

function childTone(phase: TransferChildSnapshot['phase']): string {
  if (phase === 'completed') return 'complete'
  if (phase === 'failed') return 'failed'
  if (phase === 'cancelled') return 'cancelled'
  if (phase === 'queued') return 'queued'
  return 'active'
}

function compactSummary(task: FileTaskSnapshot): string {
  const processed = taskProcessedCount(task)
  if (task.phase === 'queued') {
    if (task.totalBytes !== undefined && task.totalBytes > 0) {
      return `${tr('tasks.phaseQueued')} · ${formatTransferBytes(task.totalBytes)}`
    }
    return tr('tasks.phaseQueued')
  }
  if (task.phase === 'scanning') {
    return task.scannedItems > 0
      ? tr('tasks.scanningProgress', { items: task.scannedItems })
      : tr('tasks.phaseScanning')
  }
  if (task.phase === 'cancelling') return tr('tasks.phaseCancelling')
  if (task.phase === 'completed') {
    if (task.queue === 'transfer' && task.entryShape === 'file' && task.totalBytes !== undefined) {
      return `${tr('tasks.phaseCompleted')} · ${formatTransferBytes(task.totalBytes)}`
    }
    return processed > 0
      ? `${tr('tasks.phaseCompleted')} · ${tr('tasks.itemsDone', { done: processed })}`
      : tr('tasks.phaseCompleted')
  }
  if (task.phase === 'completed-with-errors') {
    return `${tr('tasks.phaseCompletedWithErrors')} · ${tr('tasks.failedCount', { count: task.failedItems })}`
  }
  if (task.phase === 'failed') return tr('tasks.phaseFailed')
  if (task.phase === 'cancelled') return tr('tasks.phaseCancelled')

  const parts: string[] = []
  if (task.queue === 'transfer' && task.totalBytes !== undefined && task.totalBytes > 0) {
    parts.push(`${formatTransferBytes(task.transferredBytes ?? 0)} / ${formatTransferBytes(task.totalBytes)}`)
    if (task.bytesPerSecond && task.bytesPerSecond > 0) {
      parts.push(formatTransferSpeed(task.bytesPerSecond))
    }
  } else if (task.totalItems !== null && task.totalItems > 0) {
    parts.push(tr('tasks.itemsProgress', { done: processed, total: task.totalItems }))
  } else if (processed > 0) {
    parts.push(tr('tasks.itemsDone', { done: processed }))
  }
  return parts.length > 0 ? parts.join(' · ') : tr('tasks.phaseRunning')
}

function FolderChildRow({
  taskId,
  child,
  onCancelChild,
  onRetryChild,
}: {
  taskId: string
  child: TransferChildSnapshot
  onCancelChild?: (taskId: string, childId: string) => void
  onRetryChild?: (taskId: string, childId: string) => void
}) {
  const tone = childTone(child.phase)
  const percent = child.phase === 'completed'
    ? 100
    : child.totalBytes > 0
      ? Math.min(100, Math.round((child.transferredBytes * 100) / child.totalBytes))
      : null
  const active = child.phase === 'queued' || child.phase === 'running' || child.phase === 'cancelling'

  return (
    <div className={`file-task-child-row ${tone}`} data-child-id={child.id}>
      <div className="file-task-child-main">
        <div className="file-task-child-top">
          <span className="file-task-child-name" title={child.relativePath || child.name}>
            {child.relativePath || child.name}
          </span>
          <span className={`file-task-child-status ${tone}`}>{phaseLabel(child.phase)}</span>
        </div>
        <div className="file-task-child-meta">
          {child.error ? (
            <span className="file-task-child-error" title={renderMessage(child.error)}>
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
              {child.phase === 'running' && percent !== null && (
                <span>{percent}%</span>
              )}
            </>
          )}
        </div>
        {child.phase === 'running' && percent !== null && (
          <div className="file-task-child-bar">
            <div className="file-task-child-bar-fill" style={{ width: `${percent}%` }} />
          </div>
        )}
      </div>
      <div className="file-task-child-actions">
        {active && onCancelChild && (
          <button
            type="button"
            className="icon-button subtle"
            title={tr('tasks.cancelChild')}
            aria-label={tr('tasks.cancelChild')}
            disabled={child.phase === 'cancelling'}
            onClick={() => onCancelChild(taskId, child.id)}
          >
            <X size={12} />
          </button>
        )}
        {child.canRetry && onRetryChild && (
          <button
            type="button"
            className="icon-button subtle"
            title={tr('tasks.retryChild')}
            aria-label={tr('tasks.retryChild')}
            onClick={() => onRetryChild(taskId, child.id)}
          >
            <RotateCcw size={12} />
          </button>
        )}
      </div>
    </div>
  )
}

function FolderChildrenList({
  taskId,
  childrenItems,
  onCancelChild,
  onRetryChild,
}: {
  taskId: string
  childrenItems: TransferChildSnapshot[]
  onCancelChild?: (taskId: string, childId: string) => void
  onRetryChild?: (taskId: string, childId: string) => void
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const shouldVirtualize = childrenItems.length > VIRTUALIZE_CHILDREN_THRESHOLD
  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? childrenItems.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => CHILD_ROW_ESTIMATE_PX,
    overscan: 6,
    initialRect: { width: 360, height: 220 },
  })

  if (!shouldVirtualize) {
    return (
      <div className="file-task-children-viewport" role="list">
        {childrenItems.map((child) => (
          <FolderChildRow
            key={child.id}
            taskId={taskId}
            child={child}
            onCancelChild={onCancelChild}
            onRetryChild={onRetryChild}
          />
        ))}
      </div>
    )
  }

  return (
    <div className="file-task-children-viewport" ref={scrollRef} role="list">
      <div style={{ height: `${virtualizer.getTotalSize()}px`, position: 'relative', width: '100%' }}>
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const child = childrenItems[virtualRow.index]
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
                onRetryChild={onRetryChild}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}

function FileTaskCard({
  task,
  expanded,
  folderChildrenExpanded,
  folderChildren,
  onToggleExpand,
  onToggleFolderChildren,
  onCancel,
  onCancelChild,
  onRetry,
  onRetryChild,
  onDismiss,
}: {
  task: FileTaskSnapshot
  expanded: boolean
  folderChildrenExpanded: boolean
  folderChildren?: TransferChildSnapshot[]
  onToggleExpand: () => void
  onToggleFolderChildren?: (taskId: string) => void
  onCancel: (taskId: string) => void
  onCancelChild?: (taskId: string, childId: string) => void
  onRetry?: (taskId: string) => void
  onRetryChild?: (taskId: string, childId: string) => void
  onDismiss: (taskId: string) => void
}) {
  const tone = cardTone(task)
  const percent = taskPercent(task)
  const active = isFileTaskActive(task)
  const indeterminate = task.phase === 'scanning' || (task.phase === 'running' && percent === null)
  const processed = taskProcessedCount(task)
  const isFolderTransfer = task.queue === 'transfer' && task.entryShape === 'folder'
  const isFileTransfer = task.queue === 'transfer' && task.entryShape === 'file'
  const childCount = task.childCount ?? folderChildren?.length ?? 0

  return (
    <article
      className={`file-task-card ${tone}${expanded ? ' expanded' : ' compact'}`}
      data-task-id={task.id}
      data-task-kind={task.kind}
      data-task-shape={task.entryShape ?? 'remote'}
    >
      <div className="file-task-header">
        <div className={`file-task-icon ${tone}`} aria-hidden="true">
          <TaskGlyph task={task} />
        </div>
        <div className="file-task-heading">
          <div className="file-task-title-row">
            <span className="file-task-kind-badge">{kindLabel(task.kind)}</span>
            <strong className="file-task-title" title={renderMessage(task.title)}>{renderMessage(task.title)}</strong>
          </div>
          {!expanded && (
            <div className="file-task-compact-meta">{compactSummary(task)}</div>
          )}
          {expanded && (
            <div className="file-task-badges">
              <span className={`file-task-phase-badge ${tone}`}>{phaseLabel(task.phase)}</span>
              {task.strategy && <span className="file-task-strategy-badge">{strategyLabel(task.strategy)}</span>}
              {task.phase === 'running' && task.bytesPerSecond !== undefined && task.bytesPerSecond > 0 && (
                <span className="file-task-speed-badge">{formatTransferSpeed(task.bytesPerSecond)}</span>
              )}
            </div>
          )}
        </div>
        <div className="file-task-actions">
          {task.canRetry && onRetry && (
            <button
              type="button"
              className="icon-button subtle"
              title={isFolderTransfer && task.phase === 'completed-with-errors' ? tr('tasks.retryFailedItems') : tr('tasks.retryTask')}
              aria-label={isFolderTransfer && task.phase === 'completed-with-errors' ? tr('tasks.retryFailedItems') : tr('tasks.retryTask')}
              onClick={() => onRetry(task.id)}
            >
              <RotateCcw size={14} />
            </button>
          )}
          <button
            type="button"
            className="icon-button subtle"
            title={expanded ? tr('tasks.collapseCard') : tr('tasks.expandCard')}
            aria-label={expanded ? tr('tasks.collapseCard') : tr('tasks.expandCard')}
            aria-expanded={expanded}
            onClick={onToggleExpand}
          >
            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {active ? (
            <button
              type="button"
              className="icon-button subtle"
              title={task.phase === 'cancelling' ? tr('tasks.phaseCancelling') : tr('tasks.cancelTask')}
              aria-label={task.phase === 'cancelling' ? tr('tasks.phaseCancelling') : tr('tasks.cancelTask')}
              disabled={task.phase === 'cancelling'}
              onClick={() => onCancel(task.id)}
            >
              <X size={14} />
            </button>
          ) : (
            <button
              type="button"
              className="icon-button subtle"
              title={tr('tasks.dismissTask')}
              aria-label={tr('tasks.dismissTask')}
              onClick={() => onDismiss(task.id)}
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      <div className="file-task-progress-row">
        <div className={`file-task-progress-track ${tone}`}>
          <div
            className={`file-task-progress-fill ${tone}${indeterminate ? ' indeterminate' : ''}`}
            style={!indeterminate ? { width: `${percent ?? 0}%` } : undefined}
          />
        </div>
        {percent !== null && <span className="file-task-percent">{percent}%</span>}
      </div>

      {expanded && (
        <div className="file-task-details">
          {(task.sourceDirectory || task.targetDirectory) && (
            <div className="file-task-route" title={`${task.sourceDirectory ?? ''} -> ${task.targetDirectory}`}>
              {task.sourceDirectory && (
                <>
                  <span className="file-task-path">{task.sourceDirectory}</span>
                  <ArrowRight size={11} className="file-task-route-arrow" aria-hidden="true" />
                </>
              )}
              <span className="file-task-path">{task.targetDirectory}</span>
            </div>
          )}

          <div className="file-task-metrics">
            {task.phase === 'scanning' ? (
              <span>{tr('tasks.scanningProgress', { items: task.scannedItems })}</span>
            ) : (
              <>
                {!isFileTransfer && task.totalItems !== null && task.totalItems > 0 ? (
                  <span>{tr('tasks.itemsProgress', { done: processed, total: task.totalItems })}</span>
                ) : !isFileTransfer && processed > 0 ? (
                  <span>{tr('tasks.itemsDone', { done: processed })}</span>
                ) : null}
                {task.totalBytes !== undefined && (task.totalBytes > 0 || isFileTransfer) && (
                  <span>
                    {task.phase === 'completed'
                      ? formatTransferBytes(task.totalBytes)
                      : `${formatTransferBytes(task.transferredBytes ?? 0)} / ${formatTransferBytes(task.totalBytes)}`}
                  </span>
                )}
                {task.skippedItems > 0 && (
                  <span className="file-task-metric-muted">{tr('tasks.skippedCount', { count: task.skippedItems })}</span>
                )}
                {task.failedItems > 0 && !isFileTransfer && (
                  <span className="file-task-metric-danger">{tr('tasks.failedCount', { count: task.failedItems })}</span>
                )}
                {(task.cancelledItems ?? 0) > 0 && !isFileTransfer && (
                  <span className="file-task-metric-muted">{tr('tasks.cancelledCount', { count: task.cancelledItems })}</span>
                )}
              </>
            )}
          </div>

          {!isFileTransfer && task.currentItems.length > 0 && !folderChildrenExpanded && (
            <div className="file-task-current-group" aria-label={tr('tasks.currentItems')}>
              <span className="file-task-current-label">{tr('tasks.currentLabel')}</span>
              <div className="file-task-current-list">
                {task.currentItems.map((item) => (
                  <div className="file-task-current" key={item.path} title={item.path}>
                    {item.name}
                  </div>
                ))}
              </div>
            </div>
          )}

          {isFolderTransfer && childCount > 0 && onToggleFolderChildren && (
            <div className="file-task-children-section">
              <button
                type="button"
                className="file-task-children-toggle"
                aria-expanded={folderChildrenExpanded}
                onClick={() => onToggleFolderChildren(task.id)}
              >
                {folderChildrenExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <span>
                  {folderChildrenExpanded
                    ? tr('tasks.hideFiles', { count: childCount })
                    : tr('tasks.showFiles', { count: childCount })}
                </span>
              </button>
              {folderChildrenExpanded && folderChildren && (
                <FolderChildrenList
                  taskId={task.id}
                  childrenItems={folderChildren}
                  onCancelChild={onCancelChild}
                  onRetryChild={onRetryChild}
                />
              )}
            </div>
          )}

          {task.phase === 'cancelled' && (
            <div className={'file-task-notice' + (task.cancelUncertain ? ' warning' : '')}>
              {task.cancelUncertain ? tr('tasks.cancelUncertainNote') : tr('tasks.cancelledPartialCleanup')}
            </div>
          )}

          {task.error && (
            <div className="file-task-error" role="alert">
              {renderMessage(task.error)}
            </div>
          )}

          {!isFileTransfer && task.failures.length > 0 && !folderChildrenExpanded && (
            <details className="file-task-failures">
              <summary>{tr('tasks.viewFailures', { count: task.failures.length })}</summary>
              <div className="file-task-failure-list">
                {task.failures.map((failure, index) => (
                  <div className="file-task-failure" key={`${failure.path}-${index}`}>
                    <span title={failure.path}>{failure.path}</span>
                    <small>{renderMessage(failure.message)}</small>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}
    </article>
  )
}

export default function FileTaskCenterPanel({
  open,
  tasks,
  expandedFolderIds = [],
  childrenByTaskId = {},
  onMinimize,
  onCancel,
  onCancelChild,
  onCancelAll,
  onRetry,
  onRetryChild,
  onRetryFailed,
  onToggleFolderChildren,
  onDismiss,
  onClearFinished,
}: FileTaskCenterPanelProps) {
  useLanguage()
  const [defaultCompact, setDefaultCompact] = useState(false)
  const [overrides, setOverrides] = useState<Record<string, boolean>>({})
  const [completedOverride, setCompletedOverride] = useState<boolean | null>(null)

  if (!open) return null

  const primaryTasks = tasks.filter((task) => task.phase !== 'completed')
  const completedTasks = tasks.filter((task) => task.phase === 'completed')

  const activeCount = tasks.filter((task) => task.phase === 'scanning' || task.phase === 'running' || task.phase === 'cancelling').length
  const queuedCount = tasks.filter((task) => task.phase === 'queued').length
  const issueCount = tasks.filter(isFileTaskIssue).length
  const hasActiveOrQueued = activeCount > 0 || queuedCount > 0
  const hasRetryable = tasks.some((task) => task.canRetry)
  const hasFinished = tasks.some((task) => !isFileTaskActive(task))
  const totalSpeed = tasks.reduce((sum, task) => sum + (task.phase === 'running' ? (task.bytesPerSecond ?? 0) : 0), 0)

  const completedExpanded = completedOverride ?? (primaryTasks.length === 0)
  const expandedFolderSet = new Set(expandedFolderIds)

  const isCardExpanded = (task: FileTaskSnapshot) => {
    if (Object.hasOwn(overrides, task.id)) return overrides[task.id]
    if (defaultCompact) return false
    return task.phase !== 'queued' && task.phase !== 'completed'
  }

  const toggleAllView = () => {
    setDefaultCompact((current) => !current)
    setOverrides({})
  }

  const summaryParts: string[] = []
  if (activeCount > 0) summaryParts.push(tr('tasks.activeCount', { count: activeCount }))
  if (queuedCount > 0) summaryParts.push(tr('tasks.queuedCount', { count: queuedCount }))
  if (issueCount > 0) summaryParts.push(tr('tasks.issueCount', { count: issueCount }))
  if (totalSpeed > 0) summaryParts.push(formatTransferSpeed(totalSpeed))

  return (
    <section className="file-task-panel" role="region" aria-label={tr('tasks.title')}>
      <header className="file-task-panel-header">
        <div className="file-task-panel-title">
          <strong>{tr('tasks.title')}</strong>
          {summaryParts.length > 0 && <span>{summaryParts.join(' · ')}</span>}
        </div>
        <div className="file-task-panel-tools">
          {hasRetryable && onRetryFailed && (
            <button
              type="button"
              className="icon-button subtle"
              title={tr('tasks.retryAllFailed')}
              aria-label={tr('tasks.retryAllFailed')}
              onClick={onRetryFailed}
            >
              <RotateCcw size={14} />
            </button>
          )}
          {hasActiveOrQueued && onCancelAll && (
            <button
              type="button"
              className="icon-button subtle"
              title={tr('tasks.cancelAll')}
              aria-label={tr('tasks.cancelAll')}
              onClick={onCancelAll}
            >
              <OctagonX size={14} />
            </button>
          )}
          {tasks.length > 0 && (
            <button
              type="button"
              className="icon-button subtle"
              title={defaultCompact ? tr('tasks.expandAll') : tr('tasks.compactAll')}
              aria-label={defaultCompact ? tr('tasks.expandAll') : tr('tasks.compactAll')}
              onClick={toggleAllView}
            >
              {defaultCompact ? <Maximize2 size={14} /> : <Minimize2 size={14} />}
            </button>
          )}
          {hasFinished && (
            <button
              type="button"
              className="icon-button subtle"
              title={tr('tasks.clearFinished')}
              aria-label={tr('tasks.clearFinished')}
              onClick={onClearFinished}
            >
              <Trash2 size={14} />
            </button>
          )}
          <button
            type="button"
            className="icon-button subtle"
            title={tr('tasks.minimizePanel')}
            aria-label={tr('tasks.minimizePanel')}
            onClick={onMinimize}
          >
            <Minus size={14} />
          </button>
        </div>
      </header>

      {tasks.length === 0 ? (
        <div className="file-task-empty">{tr('tasks.empty')}</div>
      ) : (
        <div className="file-task-list">
          {primaryTasks.map((task) => (
            <FileTaskCard
              key={task.id}
              task={task}
              expanded={isCardExpanded(task)}
              folderChildrenExpanded={expandedFolderSet.has(task.id)}
              folderChildren={childrenByTaskId[task.id]}
              onToggleExpand={() => setOverrides((current) => ({ ...current, [task.id]: !isCardExpanded(task) }))}
              onToggleFolderChildren={onToggleFolderChildren}
              onCancel={onCancel}
              onCancelChild={onCancelChild}
              onRetry={onRetry}
              onRetryChild={onRetryChild}
              onDismiss={onDismiss}
            />
          ))}

          {completedTasks.length > 0 && (
            <div className="file-task-completed-group">
              <button
                type="button"
                className="file-task-completed-toggle"
                aria-expanded={completedExpanded}
                onClick={() => setCompletedOverride(!completedExpanded)}
              >
                {completedExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <span>{tr('tasks.completedSection', { count: completedTasks.length })}</span>
              </button>
              {completedExpanded && (
                <div className="file-task-completed-list">
                  {completedTasks.map((task) => (
                    <FileTaskCard
                      key={task.id}
                      task={task}
                      expanded={isCardExpanded(task)}
                      folderChildrenExpanded={expandedFolderSet.has(task.id)}
                      folderChildren={childrenByTaskId[task.id]}
                      onToggleExpand={() => setOverrides((current) => ({ ...current, [task.id]: !isCardExpanded(task) }))}
                      onToggleFolderChildren={onToggleFolderChildren}
                      onCancel={onCancel}
                      onCancelChild={onCancelChild}
                      onRetry={onRetry}
                      onRetryChild={onRetryChild}
                      onDismiss={onDismiss}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
