import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import type { FileTaskSnapshot, TransferChildSnapshot } from '@shared/types'
import FileTaskCenterButton from './FileTaskCenterButton'
import FileTaskCenterPanel from './FileTaskCenterPanel'

interface FileTaskCenterProps {
  tasks: FileTaskSnapshot[]
  overallPercent: number | null
  totalBytesPerSecond: number
  estimatedRemainingSeconds: number | null
  hasUnseenCompletion: boolean
  open: boolean
  expandedFolderIds: string[]
  childrenByTaskId: Record<string, TransferChildSnapshot[]>
  onOpenChange: (open: boolean) => void
  onCancel: (taskId: string) => void
  onCancelChild: (taskId: string, childId: string) => void
  onCancelAll: () => void
  onToggleFolderChildren: (taskId: string) => void
  onRevealLocal: (taskId: string) => void
  onDismiss: (taskId: string) => void
  onClearFinished: () => void
}

const POPOVER_MAX_WIDTH = 440
const VIEWPORT_MARGIN = 12
const TRIGGER_GAP = 8

/**
 * Computes fixed viewport-clamped coordinates anchoring the popover directly below the toolbar trigger.
 * Falls back cleanly to CSS defaults in non-layout environments such as jsdom/SSR.
 * @param trigger The topbar trigger button element.
 * @returns Inline CSS coordinates or undefined if layout geometry is unavailable.
 */
function computePopoverStyle(trigger: HTMLButtonElement | null): CSSProperties | undefined {
  if (!trigger || typeof window === 'undefined') return undefined
  const rect = trigger.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return undefined
  const viewportWidth = window.innerWidth
  const panelWidth = Math.min(POPOVER_MAX_WIDTH, Math.max(280, viewportWidth - VIEWPORT_MARGIN * 2))
  const idealLeft = rect.right - panelWidth
  const clampedLeft = Math.max(
    VIEWPORT_MARGIN,
    Math.min(idealLeft, viewportWidth - panelWidth - VIEWPORT_MARGIN),
  )
  return {
    top: `${Math.round(rect.bottom + TRIGGER_GAP)}px`,
    left: `${Math.round(clampedLeft)}px`,
    right: 'auto',
    width: `${panelWidth}px`,
  }
}

/**
 * Connects the topbar File Task Center trigger pill and its anchored dropdown popover,
 * handling viewport clamping, outside-click dismissal, and Escape key dismissal.
 */
export default function FileTaskCenter({
  tasks,
  overallPercent,
  totalBytesPerSecond,
  estimatedRemainingSeconds,
  hasUnseenCompletion,
  open,
  expandedFolderIds,
  childrenByTaskId,
  onOpenChange,
  onCancel,
  onCancelChild,
  onCancelAll,
  onToggleFolderChildren,
  onRevealLocal,
  onDismiss,
  onClearFinished,
}: FileTaskCenterProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [panelStyle, setPanelStyle] = useState<CSSProperties | undefined>(undefined)

  const close = useCallback(() => {
    onOpenChange(false)
    triggerRef.current?.focus()
  }, [onOpenChange])

  useLayoutEffect(() => {
    if (!open) return
    const syncPosition = () => setPanelStyle(computePopoverStyle(triggerRef.current))
    syncPosition()
    window.addEventListener('resize', syncPosition)
    return () => window.removeEventListener('resize', syncPosition)
  }, [open, tasks.length, overallPercent, totalBytesPerSecond])

  useEffect(() => {
    if (!open) return

    function dismissOutside(event: PointerEvent) {
      if (rootRef.current?.contains(event.target as Node)) return
      onOpenChange(false)
    }

    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      close()
    }

    document.addEventListener('pointerdown', dismissOutside, true)
    window.addEventListener('keydown', dismissOnEscape)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true)
      window.removeEventListener('keydown', dismissOnEscape)
    }
  }, [open, onOpenChange, close])

  return (
    <div className="file-task-center" ref={rootRef}>
      <FileTaskCenterButton
        ref={triggerRef}
        tasks={tasks}
        overallPercent={overallPercent}
        totalBytesPerSecond={totalBytesPerSecond}
        hasUnseenCompletion={hasUnseenCompletion}
        open={open}
        onToggle={() => onOpenChange(!open)}
      />
      <FileTaskCenterPanel
        open={open}
        tasks={tasks}
        overallPercent={overallPercent}
        totalBytesPerSecond={totalBytesPerSecond}
        estimatedRemainingSeconds={estimatedRemainingSeconds}
        panelStyle={panelStyle}
        expandedFolderIds={expandedFolderIds}
        childrenByTaskId={childrenByTaskId}
        onClose={close}
        onCancel={onCancel}
        onCancelChild={onCancelChild}
        onCancelAll={onCancelAll}
        onToggleFolderChildren={onToggleFolderChildren}
        onRevealLocal={onRevealLocal}
        onDismiss={onDismiss}
        onClearFinished={onClearFinished}
      />
    </div>
  )
}
