import { msg, LocalizedError } from '@shared/i18n/messages'
import { useRef, useState, type DragEvent, type MutableRefObject } from 'react'
import type { DroppedUploadEntry, RemoteEntry } from '@shared/types'

import { fileReferences, hasRemoteFileDrag, readRemoteFileDrag, writeRemoteFileDrag } from './remote-file-drag'

interface UseFileDragAndDropOptions {
  sessionId: string
  sortedEntries: RemoteEntry[]
  selectedPathsRef: MutableRefObject<string[]>
  operationActive: boolean
  onDropUpload: (entries: DroppedUploadEntry[]) => void
  onDropMove: (sourcePaths: string[], targetDirectory: string) => void
  onDropError: (error: unknown) => void
  onDragStart: () => void
}

function hasDraggedFiles(dataTransfer: DataTransfer): boolean {
  return Array.from(dataTransfer.types).includes('Files')
}

function readFileEntry(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject))
}

function readDirectoryBatch(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => reader.readEntries(resolve, reject))
}

async function readDirectoryEntries(entry: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = entry.createReader()
  const children: FileSystemEntry[] = []
  while (true) {
    const batch = await readDirectoryBatch(reader)
    if (batch.length === 0) return children
    children.push(...batch)
  }
}

function droppedFile(file: File, relativePath: string): DroppedUploadEntry {
  const localPath = window.remoteFiles.getPathForFile(file)
  if (!localPath) throw new LocalizedError(msg('files.cannotReadTheLocalPathOfTheDroppedFile', { "name": file.name }))
  return { relativePath, type: 'file', localPath }
}

async function readDroppedEntry(entry: FileSystemEntry, parentPath: string): Promise<DroppedUploadEntry[]> {
  const relativePath = parentPath ? parentPath + '/' + entry.name : entry.name
  if (entry.isFile) return [droppedFile(await readFileEntry(entry as FileSystemFileEntry), relativePath)]
  if (!entry.isDirectory) throw new LocalizedError(msg('errors.droppedContentContainsUnsupportedFileTypes'))

  const children = await readDirectoryEntries(entry as FileSystemDirectoryEntry)
  const descendants = await Promise.all(children.map((child) => readDroppedEntry(child, relativePath)))
  return [{ relativePath, type: 'directory' }, ...descendants.flat()]
}

async function collectDroppedEntries(dataTransfer: DataTransfer): Promise<DroppedUploadEntry[]> {
  const roots: FileSystemEntry[] = []
  const standaloneFiles: File[] = []
  for (const item of Array.from(dataTransfer.items).filter((candidate) => candidate.kind === 'file')) {
    const entry = item.webkitGetAsEntry()
    if (entry) roots.push(entry)
    else {
      const file = item.getAsFile()
      if (file) standaloneFiles.push(file)
    }
  }

  if (roots.length === 0 && standaloneFiles.length === 0) standaloneFiles.push(...Array.from(dataTransfer.files))
  const rootEntries = await Promise.all(roots.map((entry) => readDroppedEntry(entry, '')))
  const files = standaloneFiles.map((file) => droppedFile(file, file.name))
  return [...rootEntries.flat(), ...files]
}

/**
 * Handles file uploads and same-session remote moves from the file browser.
 * @param options Source session, visible entries and operation callbacks.
 * @returns Drag handlers and drop-target feedback.
 */
export function useFileDragAndDrop({
  sessionId,
  sortedEntries,
  selectedPathsRef,
  operationActive,
  onDropUpload,
  onDropMove,
  onDropError,
  onDragStart,
}: UseFileDragAndDropOptions) {
  const dragDepthRef = useRef(0)
  const remoteSourcePaths = useRef(new Set<string>())
  const [dropActive, setDropActive] = useState(false)
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null)

  const handleContentDragEnter = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    if (!hasDraggedFiles(event.dataTransfer)) return
    dragDepthRef.current += 1
    setDropActive(true)
  }

  /** Updates the background drop effect. @param event Browser content drag event. */
  const handleContentDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    if (hasRemoteFileDrag(event.dataTransfer)) {
      const targetElement = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-entry-path]') : null
      const target = targetElement?.dataset.entryPath
        ? sortedEntries.find((entry) => entry.path === targetElement.dataset.entryPath)
        : undefined
      event.dataTransfer.dropEffect = hasRemoteFileDrag(event.dataTransfer, sessionId) && !operationActive
        && target?.type === 'directory' && !remoteSourcePaths.current.has(target.path) ? 'move' : 'none'
      return
    }
    event.dataTransfer.dropEffect = hasDraggedFiles(event.dataTransfer) ? 'copy' : 'none'
  }

  const handleContentDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    if (dragDepthRef.current === 0) return
    dragDepthRef.current -= 1
    if (dragDepthRef.current === 0) setDropActive(false)
  }

  /** Uploads external files dropped on the browser. @param event Browser content drop event. */
  const handleContentDrop = async (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    dragDepthRef.current = 0
    setDropActive(false)
    if (hasRemoteFileDrag(event.dataTransfer) || !hasDraggedFiles(event.dataTransfer)) return
    try {
      onDropUpload(await collectDroppedEntries(event.dataTransfer))
    } catch (error) {
      onDropError(error)
    }
  }

  /** Captures the dragged entries. @param entry Dragged row. @param event Row drag event. */
  const handleEntryDragStart = (entry: RemoteEntry, event: DragEvent<HTMLElement>) => {
    if (operationActive || (entry.type !== 'file' && entry.type !== 'directory')) {
      event.preventDefault()
      return
    }
    const selected = new Set(selectedPathsRef.current)
    const sources = selected.has(entry.path)
      ? sortedEntries.filter((candidate) => selected.has(candidate.path)
        && (candidate.type === 'file' || candidate.type === 'directory'))
      : [entry]
    const references = fileReferences(sources)
    if (references.length === 0) {
      event.preventDefault()
      return
    }
    onDragStart()
    remoteSourcePaths.current = new Set(references.map(({ path }) => path))
    writeRemoteFileDrag(event.dataTransfer, sessionId, references)
  }

  /** Highlights a valid move target. @param entry Target row. @param event Row drag event. */
  const handleEntryDragOver = (entry: RemoteEntry, event: DragEvent<HTMLElement>) => {
    if (!hasRemoteFileDrag(event.dataTransfer, sessionId)) return
    event.preventDefault()
    const validTarget = !operationActive && entry.type === 'directory' && !remoteSourcePaths.current.has(entry.path)
    event.dataTransfer.dropEffect = validTarget ? 'move' : 'none'
    setDropTargetPath(validTarget ? entry.path : null)
  }

  const handleEntryDragLeave = (entry: RemoteEntry, event: DragEvent<HTMLElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
    setDropTargetPath((current) => current === entry.path ? null : current)
  }

  /** Moves dropped entries after checking the payload. @param entry Target row. @param event Row drop event. */
  const handleEntryDrop = (entry: RemoteEntry, event: DragEvent<HTMLElement>) => {
    if (!hasRemoteFileDrag(event.dataTransfer, sessionId)) return
    event.preventDefault()
    event.stopPropagation()
    setDropTargetPath(null)
    const paths = readRemoteFileDrag(event.dataTransfer, sessionId).map(({ path }) => path)
    if (operationActive || entry.type !== 'directory' || paths.length === 0) return
    if (paths.includes(entry.path)) {
      onDropError(new LocalizedError(msg('files.cannotMoveAFolderIntoItself')))
      return
    }
    onDropMove(paths, entry.path)
  }

  return {
    dropActive,
    dropTargetPath,
    handleContentDragEnter,
    handleContentDragOver,
    handleContentDragLeave,
    handleContentDrop,
    handleEntryDragStart,
    handleEntryDragOver,
    handleEntryDragLeave,
    handleEntryDrop,
  }
}
