import { useState, type DragEvent } from 'react'
import type { AssistantDrafts } from './assistant-drafts'
import { hasRemoteFileDrag, readRemoteFileDrag } from './remote-file-drag'

/**
 * Accepts remote file and directory references on the assistant panel.
 * @param sessionId Connection owning the panel.
 * @param drafts Workspace draft store receiving the drop.
 * @returns Drop feedback state and panel handlers.
 */
export function useAssistantFileDrop(sessionId: string, drafts: AssistantDrafts) {
  const [dropActive, setDropActive] = useState(false)

  /** Marks a matching drag as a reference copy. @param event Panel drag event. */
  function dragOver(event: DragEvent<HTMLElement>): void {
    if (!hasRemoteFileDrag(event.dataTransfer, sessionId)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setDropActive(true)
  }

  /** Clears feedback when the pointer exits the panel. @param event Panel drag event. */
  function dragLeave(event: DragEvent<HTMLElement>): void {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
    setDropActive(false)
  }

  /** Adds validated references without changing remote files. @param event Panel drop event. */
  function drop(event: DragEvent<HTMLElement>): void {
    setDropActive(false)
    if (!hasRemoteFileDrag(event.dataTransfer, sessionId)) return
    event.preventDefault()
    drafts.add(sessionId, readRemoteFileDrag(event.dataTransfer, sessionId))
  }

  return { dropActive, dropHandlers: { onDragOver: dragOver, onDragLeave: dragLeave, onDrop: drop } }
}
