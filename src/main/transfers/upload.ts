import { dialog } from 'electron'
import { lstat as localLstat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, posix } from 'node:path'
import { LocalizedError, msg, tr } from '../../shared/i18n/messages'
import type { DroppedUploadEntry, FileIdentity, TransferEnqueueResult } from '@shared/types'
import { getMainWindow, messageFromError, sessions, type TransferItem } from '../runtime'
import { activeFileIdentity, resolveLiveTransferAuth } from '../file-identity'
import { filesSession, normalizedRemotePath } from '../remote-fs'
import { runRemoteCommand } from '../ssh-commands'
import { verifyFileOperation } from '../file-dependencies'
import { transferQueueEngine } from './scheduler'
import { transferFileStream } from './stream-transfer'
import { collectLocalTree, findPathCollisions, remotePathLockKey } from './shared'
import type { TransferUnitSpec } from './types'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function droppedRelativePath(value: unknown): string {
  if (typeof value !== 'string' || !value || value.includes('\0') || value.includes('\\')
    || posix.isAbsolute(value) || isAbsolute(value)) {
    throw new LocalizedError(msg('errors.invalidDroppedFilePath'))
  }
  const parts = value.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw new LocalizedError(msg('errors.invalidDroppedFilePath'))
  }
  return value
}

function sessionIdentity(sessionId: string): FileIdentity {
  const active = sessions.get(sessionId)
  if (!active || active.kind !== 'files') throw new LocalizedError(msg('errors.fileSessionIsNotConnected'))
  return activeFileIdentity(active).identity
}

async function probeLocalFileSize(localPath: string): Promise<number> {
  try {
    const attrs = await localLstat(localPath)
    return attrs.isFile() && !attrs.isSymbolicLink() ? attrs.size : 0
  } catch {
    return 0
  }
}

function createUploadUnitSpec(
  profileId: string,
  localPath: string,
  destinationPath: string,
  relativePath: string,
  initialSize: number,
): TransferUnitSpec {
  const name = basename(localPath) || relativePath.split('/').pop() || destinationPath
  return {
    relativePath,
    name,
    sourcePath: localPath,
    destinationPath,
    size: initialSize,
    lockKeys: [remotePathLockKey(profileId, destinationPath)],
    execute: async ({ target, signal, onProgress, setTotalBytes }) => {
      signal.throwIfAborted()
      const attrs = await localLstat(localPath)
      if (attrs.isSymbolicLink()) throw new LocalizedError(msg('errors.cannotUploadSymbolicLinks'))
      if (!attrs.isFile()) throw new LocalizedError(msg('errors.onlyRegularFilesCanBeUploaded'))
      setTotalBytes(attrs.size)
      await transferFileStream('upload', target, localPath, destinationPath, attrs.size, signal, onProgress, {
        modifiedAtMs: attrs.mtimeMs,
      })
    },
  }
}

async function createRemoteDirectories(
  acquireTransport: (signal: AbortSignal) => Promise<{ target: Parameters<typeof runRemoteCommand>[0]; release: () => void }>,
  directories: string[],
  signal: AbortSignal,
): Promise<void> {
  if (directories.length === 0) return
  // Batch mkdir invocations to stay safely within remote ARG_MAX limits on large trees.
  const BATCH_SIZE = 200
  const lease = await acquireTransport(signal)
  try {
    for (let offset = 0; offset < directories.length; offset += BATCH_SIZE) {
      signal.throwIfAborted()
      const batch = directories.slice(offset, offset + BATCH_SIZE)
      await runRemoteCommand(lease.target, 'set -eu\nmkdir -p -- "$@"', batch, { signal, collectStdout: false })
    }
  } finally {
    lease.release()
  }
}

/**
 * Picks one or more local files and enqueues each file as an independent upload entry.
 * Uploads always overwrite existing remote files atomically without a confirmation dialog.
 */
export async function uploadPickedFiles(sessionId: string, remoteDirectory: string): Promise<TransferEnqueueResult> {
  const session = filesSession(sessionId)
  const targetDir = normalizedRemotePath(remoteDirectory || '/')
  await verifyFileOperation(session, 'upload', session.commands.signal)

  const options: Electron.OpenDialogOptions = {
    title: tr('errors.chooseFilesToUpload'),
    properties: ['openFile', 'multiSelections'],
  }
  const window = getMainWindow()
  const selection = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
  session.commands.signal.throwIfAborted()
  if (selection.canceled || selection.filePaths.length === 0) {
    return { started: false, taskIds: [] }
  }

  const identity = sessionIdentity(sessionId)
  const taskIds: string[] = []
  for (const localPath of selection.filePaths) {
    const fileName = basename(localPath)
    const destination = posix.join(targetDir, fileName)
    const initialSize = await probeLocalFileSize(localPath)
    const id = transferQueueEngine.enqueueFile({
      direction: 'upload',
      profileId: session.profileId,
      sessionId: session.sessionId,
      identity,
      title: fileName,
      sourceDirectory: dirname(localPath),
      targetDirectory: targetDir,
      unit: createUploadUnitSpec(session.profileId, localPath, destination, fileName, initialSize),
      resolveAuth: () => resolveLiveTransferAuth(session.profileId, identity, session.sessionId),
      mutatedDirectory: targetDir,
    })
    taskIds.push(id)
  }

  return { started: taskIds.length > 0, taskIds }
}

/**
 * Picks a local folder and enqueues it as an expandable folder upload entry.
 */
export async function uploadPickedFolder(sessionId: string, remoteDirectory: string): Promise<TransferEnqueueResult> {
  const session = filesSession(sessionId)
  const targetDir = normalizedRemotePath(remoteDirectory || '/')
  await verifyFileOperation(session, 'upload', session.commands.signal)

  const options: Electron.OpenDialogOptions = {
    title: tr('errors.chooseAFolderToUpload'),
    properties: ['openDirectory'],
  }
  const window = getMainWindow()
  const selection = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
  session.commands.signal.throwIfAborted()
  if (selection.canceled || selection.filePaths.length === 0) {
    return { started: false, taskIds: [] }
  }

  const localRoot = selection.filePaths[0]
  const folderName = basename(localRoot)
  const remoteRoot = posix.join(targetDir, folderName)
  const identity = sessionIdentity(sessionId)

  const id = transferQueueEngine.enqueueFolder({
    direction: 'upload',
    profileId: session.profileId,
    sessionId: session.sessionId,
    identity,
    title: folderName,
    sourceDirectory: dirname(localRoot),
    sourcePaths: [localRoot],
    targetDirectory: targetDir,
    resolveAuth: () => resolveLiveTransferAuth(session.profileId, identity, session.sessionId),
    mutatedDirectoryForUnit: (unit) => posix.dirname(unit.destinationPath),
    scan: async ({ acquireTransport, signal, onScannedItems }) => {
      const collected = await collectLocalTree(localRoot, signal, onScannedItems)
      const colliding = new Set<TransferItem>()
      const initialFailures = collected.failures.map((failure) => ({
        relativePath: failure.path,
        name: basename(failure.path) || failure.path,
        sourcePath: failure.path,
        destinationPath: '',
        message: failure.message,
      }))
      for (const group of findPathCollisions(collected.items, (item) => item.relativePath)) {
        const message = msg('errors.thisUploadContainsDuplicateDestinationPaths')
        for (const item of group) {
          colliding.add(item)
          const destination = item.relativePath ? posix.join(remoteRoot, item.relativePath) : remoteRoot
          initialFailures.push({
            relativePath: item.relativePath || folderName,
            name: basename(item.localPath ?? destination),
            sourcePath: item.localPath ?? destination,
            destinationPath: destination,
            message,
          })
        }
      }

      const validItems = collected.items.filter((item) => !colliding.has(item))
      const directories = validItems
        .filter((item) => item.type === 'directory')
        .map((item) => item.relativePath ? posix.join(remoteRoot, item.relativePath) : remoteRoot)
      await createRemoteDirectories(acquireTransport, directories, signal)

      const files = validItems.filter((item) => item.type === 'file' && item.localPath)
      const units: TransferUnitSpec[] = files.map((item) => {
        const destination = item.relativePath ? posix.join(remoteRoot, item.relativePath) : remoteRoot
        return createUploadUnitSpec(session.profileId, item.localPath!, destination, item.relativePath, item.size)
      })
      return {
        units,
        initialFailures,
        mutatedDirectories: directories.length > 0 ? [targetDir, remoteRoot] : [],
      }
    },
  })

  return { started: true, taskIds: [id] }
}

interface NormalizedDroppedEntry {
  relativePath: string
  type: 'file' | 'directory'
  localPath?: string
}

function validateDroppedEntries(rawEntries: unknown): NormalizedDroppedEntry[] {
  if (!Array.isArray(rawEntries) || rawEntries.length === 0) {
    throw new LocalizedError(msg('errors.droppedContentHasNoUploadableFilesOrFolders'))
  }
  const seen = new Set<string>()
  const byPath = new Map<string, NormalizedDroppedEntry>()
  const normalized: NormalizedDroppedEntry[] = []

  for (const entry of rawEntries) {
    if (!isRecord(entry)) throw new LocalizedError(msg('errors.invalidDroppedFileList'))
    const relativePath = droppedRelativePath(entry.relativePath)
    if (seen.has(relativePath)) {
      throw new LocalizedError(msg('errors.droppedContentContainsDuplicatePaths', { relativePath }))
    }
    seen.add(relativePath)

    if (entry.type === 'directory') {
      const item: NormalizedDroppedEntry = { relativePath, type: 'directory' }
      normalized.push(item)
      byPath.set(relativePath, item)
    } else if (entry.type === 'file') {
      const localPath = entry.localPath
      if (typeof localPath !== 'string' || !isAbsolute(localPath)) {
        throw new LocalizedError(msg('errors.invalidLocalPathForDroppedFile'))
      }
      if (basename(localPath).toLowerCase() !== relativePath.split('/').pop()!.toLowerCase()) {
        throw new LocalizedError(msg('errors.droppedFilenameDoesNotMatchItsPath', { localPath }))
      }
      const item: NormalizedDroppedEntry = { relativePath, type: 'file', localPath }
      normalized.push(item)
      byPath.set(relativePath, item)
    } else {
      throw new LocalizedError(msg('errors.droppedContentContainsUnsupportedFileTypes'))
    }
  }

  for (const item of normalized) {
    const parts = item.relativePath.split('/')
    for (let index = 1; index < parts.length; index += 1) {
      const parentPath = parts.slice(0, index).join('/')
      if (byPath.get(parentPath)?.type !== 'directory') {
        throw new LocalizedError(msg('errors.invalidDroppedFolderStructure', { relativePath: item.relativePath }))
      }
    }
  }

  return normalized
}

/**
 * Splits dropped files and folders into flat top-level file entries and expandable folder groups.
 */
export async function uploadDroppedItems(
  sessionId: string,
  remoteDirectory: string,
  rawEntries: unknown,
): Promise<TransferEnqueueResult> {
  const session = filesSession(sessionId)
  const targetDir = normalizedRemotePath(remoteDirectory || '/')
  const entries = validateDroppedEntries(rawEntries)
  await verifyFileOperation(session, 'upload', session.commands.signal)

  const identity = sessionIdentity(sessionId)

  // Partition into top-level standalone files and top-level folder groups while preserving drop order.
  const topLevelOrder: Array<{ kind: 'file'; entry: NormalizedDroppedEntry } | { kind: 'folder'; name: string; entries: NormalizedDroppedEntry[] }> = []
  const folderGroups = new Map<string, { kind: 'folder'; name: string; entries: NormalizedDroppedEntry[] }>()

  for (const entry of entries) {
    const slashIndex = entry.relativePath.indexOf('/')
    if (slashIndex < 0 && entry.type === 'file') {
      topLevelOrder.push({ kind: 'file', entry })
      continue
    }
    const rootName = slashIndex < 0 ? entry.relativePath : entry.relativePath.slice(0, slashIndex)
    let group = folderGroups.get(rootName)
    if (!group) {
      group = { kind: 'folder', name: rootName, entries: [] }
      folderGroups.set(rootName, group)
      topLevelOrder.push(group)
    }
    group.entries.push(entry)
  }

  const taskIds: string[] = []
  for (const item of topLevelOrder) {
    if (item.kind === 'file') {
      const localPath = item.entry.localPath!
      const fileName = item.entry.relativePath
      const destination = posix.join(targetDir, fileName)
      const initialSize = await probeLocalFileSize(localPath)
      const id = transferQueueEngine.enqueueFile({
        direction: 'upload',
        profileId: session.profileId,
        sessionId: session.sessionId,
        identity,
        title: fileName,
        sourceDirectory: dirname(localPath),
        targetDirectory: targetDir,
        unit: createUploadUnitSpec(session.profileId, localPath, destination, fileName, initialSize),
        resolveAuth: () => resolveLiveTransferAuth(session.profileId, identity, session.sessionId),
        mutatedDirectory: targetDir,
      })
      taskIds.push(id)
      continue
    }

    const folderName = item.name
    const remoteRoot = posix.join(targetDir, folderName)
    const groupEntries = item.entries
    const firstFile = groupEntries.find((entry) => entry.type === 'file' && entry.localPath)
    let sourceDirectory: string | undefined
    if (firstFile?.localPath) {
      const depth = firstFile.relativePath.split('/').length
      let parent = firstFile.localPath
      for (let i = 0; i < depth; i += 1) parent = dirname(parent)
      sourceDirectory = parent
    }

    const id = transferQueueEngine.enqueueFolder({
      direction: 'upload',
      profileId: session.profileId,
      sessionId: session.sessionId,
      identity,
      title: folderName,
      sourceDirectory,
      sourcePaths: groupEntries.filter((e) => e.localPath).map((e) => e.localPath!),
      targetDirectory: targetDir,
      resolveAuth: () => resolveLiveTransferAuth(session.profileId, identity, session.sessionId),
      mutatedDirectoryForUnit: (unit) => posix.dirname(unit.destinationPath),
      scan: async ({ acquireTransport, signal, onScannedItems }) => {
        const directories: string[] = []
        const units: TransferUnitSpec[] = []
        const initialFailures: Array<{ relativePath: string; name: string; sourcePath: string; destinationPath: string; message: ReturnType<typeof messageFromError> }> = []
        let scanned = 0

        const sorted = [...groupEntries].sort((left, right) => {
          const depthDiff = left.relativePath.split('/').length - right.relativePath.split('/').length
          if (depthDiff !== 0) return depthDiff
          if (left.type !== right.type) return left.type === 'directory' ? -1 : 1
          return left.relativePath.localeCompare(right.relativePath)
        })

        for (const entry of sorted) {
          signal.throwIfAborted()
          const destination = posix.join(targetDir, entry.relativePath)
          const relInsideFolder = entry.relativePath === folderName
            ? ''
            : entry.relativePath.slice(folderName.length + 1)

          if (entry.type === 'directory') {
            directories.push(destination)
            scanned += 1
            if (scanned % 25 === 0) onScannedItems(scanned)
            continue
          }

          const localPath = entry.localPath!
          try {
            const attrs = await localLstat(localPath)
            if (attrs.isSymbolicLink()) {
              initialFailures.push({
                relativePath: relInsideFolder || entry.relativePath,
                name: basename(localPath),
                sourcePath: localPath,
                destinationPath: destination,
                message: msg('errors.cannotUploadSymbolicLinks'),
              })
            } else if (!attrs.isFile()) {
              initialFailures.push({
                relativePath: relInsideFolder || entry.relativePath,
                name: basename(localPath),
                sourcePath: localPath,
                destinationPath: destination,
                message: msg('errors.onlyRegularFilesCanBeUploaded'),
              })
            } else {
              units.push(createUploadUnitSpec(session.profileId, localPath, destination, relInsideFolder || entry.relativePath, attrs.size))
            }
          } catch (error) {
            if (signal.aborted) throw error
            initialFailures.push({
              relativePath: relInsideFolder || entry.relativePath,
              name: basename(localPath),
              sourcePath: localPath,
              destinationPath: destination,
              message: messageFromError(error),
            })
          }
          scanned += 1
          if (scanned % 25 === 0) onScannedItems(scanned)
        }

        onScannedItems(scanned)
        await createRemoteDirectories(acquireTransport, directories, signal)
        return {
          units,
          initialFailures,
          mutatedDirectories: directories.length > 0 ? [targetDir, remoteRoot] : [],
        }
      },
    })
    taskIds.push(id)
  }

  return { started: taskIds.length > 0, taskIds }
}

export type { DroppedUploadEntry }
