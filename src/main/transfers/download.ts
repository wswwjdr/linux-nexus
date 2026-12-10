import { dialog } from 'electron'
import { lstat as localLstat, mkdir } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import { type MessageValue, LocalizedError, msg, tr } from '../../shared/i18n/messages'
import type { FileIdentity, TransferEnqueueResult } from '@shared/types'
import { getMainWindow, messageFromError, sessions, type TransferItem } from '../runtime'
import { activeFileIdentity, resolveLiveTransferAuth } from '../file-identity'
import { filesSession, iterateRemoteTree, remoteFileSize } from '../remote-fs'
import { runRemoteCommand, type RemoteCommandTarget } from '../ssh-commands'
import { verifyFileOperation } from '../file-dependencies'
import { transferQueueEngine } from './scheduler'
import { transferFileStream } from './stream-transfer'
import {
  assertWindowsPath,
  findPathCollisions,
  localDestination,
  localPathLockKey,
  remotePathLockKey,
} from './shared'
import type { TransferUnitSpec } from './types'

function isLocalNotFound(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

export function validateDownloadPaths(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new LocalizedError(msg('errors.selectAtLeastOneRemoteFileOrFolder'))
  }
  const paths = value.map((candidate) => {
    if (typeof candidate !== 'string' || !candidate.startsWith('/')) {
      throw new LocalizedError(msg('errors.downloadPathsMustBeAbsolute'))
    }
    const path = posix.resolve('/', candidate)
    if (path === '/') {
      throw new LocalizedError(msg('errors.downloadingTheServerRootDirectoryIsNotSupported'))
    }
    return path
  })
  if (new Set(paths).size !== paths.length) {
    throw new LocalizedError(msg('errors.downloadListContainsDuplicatePaths'))
  }
  return paths
}

function failedParent(relativePath: string, blocked: Map<string, MessageValue>): MessageValue | undefined {
  let current = relativePath
  while (current && current !== '.') {
    const failure = blocked.get(current)
    if (failure) return failure
    current = posix.dirname(current)
  }
  return blocked.get('')
}

function hasChildFile(items: TransferItem[], relativePath: string): boolean {
  return items.some((item) => item.type === 'file'
    && (!relativePath || item.relativePath.startsWith(relativePath + '/')))
}

async function chooseDownloadDirectory(signal: AbortSignal): Promise<string | null> {
  const options: Electron.OpenDialogOptions = {
    title: tr('errors.chooseDownloadLocation'),
    properties: ['openDirectory'],
  }
  const window = getMainWindow()
  const destination = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options)
  signal.throwIfAborted()
  return destination.canceled || !destination.filePaths[0] ? null : destination.filePaths[0]
}

interface ProbedRemoteEntry {
  remotePath: string
  type: 'file' | 'directory' | 'symlink' | 'other'
  size: number
}

async function probeRemoteEntries(
  target: RemoteCommandTarget,
  remotePaths: string[],
  signal: AbortSignal,
): Promise<ProbedRemoteEntry[]> {
  const { stdout } = await runRemoteCommand(
    target,
    [
      'for p in "$@"; do',
      '  if [[ -L "$p" ]]; then printf "l\\00\\0"',
      '  elif [[ -d "$p" ]]; then printf "d\\00\\0"',
      '  elif [[ -f "$p" ]]; then sz=$(stat -c %s -- "$p" 2>/dev/null || printf 0); printf "f\\0%s\\0" "$sz"',
      '  else printf "o\\00\\0"',
      '  fi',
      'done',
    ].join('\n'),
    remotePaths,
    { signal },
  )
  const fields = stdout.toString('utf8').split('\0')
  if (fields.at(-1) === '') fields.pop()
  const result: ProbedRemoteEntry[] = []
  for (let i = 0; i < remotePaths.length; i += 1) {
    const kind = fields[i * 2] ?? 'o'
    const rawSize = Number(fields[i * 2 + 1] ?? '0')
    const type = kind === 'f' ? 'file' : kind === 'd' ? 'directory' : kind === 'l' ? 'symlink' : 'other'
    result.push({
      remotePath: remotePaths[i],
      type,
      size: Number.isSafeInteger(rawSize) && rawSize >= 0 ? rawSize : 0,
    })
  }
  return result
}

function sessionIdentity(sessionId: string): FileIdentity {
  const active = sessions.get(sessionId)
  if (!active || active.kind !== 'files') throw new LocalizedError(msg('errors.fileSessionIsNotConnected'))
  return activeFileIdentity(active).identity
}

export async function uniqueDownloadName(directory: string, originalName: string, reserved: Set<string>): Promise<string> {
  const extensionIndex = originalName.lastIndexOf('.')
  const stem = extensionIndex > 0 ? originalName.slice(0, extensionIndex) : originalName
  const extension = extensionIndex > 0 ? originalName.slice(extensionIndex) : ''
  for (let index = 0; ; index += 1) {
    const candidate = index === 0 ? originalName : `${stem} (${index})${extension}`
    if (reserved.has(candidate.toLowerCase())) continue
    try {
      await localLstat(join(directory, candidate))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return candidate
      throw error
    }
  }
}

/**
 * Checks tools, selects a local destination folder, and enqueues each remote file as an independent
 * file transfer and each remote folder as an expandable folder transfer.
 * Local collisions are preserved using atomic browser-style numbering (`name (1).ext`).
 */
export async function downloadEntries(
  sessionId: string,
  rawPaths: unknown,
): Promise<TransferEnqueueResult> {
  const remotePaths = validateDownloadPaths(rawPaths)
  const session = filesSession(sessionId)
  await verifyFileOperation(session, 'download', session.commands.signal)
  const destination = await chooseDownloadDirectory(session.commands.signal)
  if (!destination) return { started: false, taskIds: [] }

  const identity = sessionIdentity(sessionId)
  const probed = await probeRemoteEntries(session.commands, remotePaths, session.commands.signal)
  const reservedFolderNames = new Set<string>()
  const taskIds: string[] = []

  for (const entry of probed) {
    const originalName = posix.basename(entry.remotePath) || entry.remotePath
    const sourceDirectory = posix.dirname(entry.remotePath)

    if (entry.type === 'symlink' || entry.type === 'other') {
      const errorMessage = entry.type === 'symlink'
        ? msg('errors.cannotDownloadSymbolicLinks')
        : msg('errors.onlyRegularFilesOrFoldersCanBeDownloaded')
      const id = transferQueueEngine.enqueueFile({
        direction: 'download',
        profileId: session.profileId,
        sessionId: session.sessionId,
        identity,
        title: originalName,
        sourceDirectory,
        targetDirectory: destination,
        unit: {
          relativePath: originalName,
          name: originalName,
          sourcePath: entry.remotePath,
          destinationPath: join(destination, originalName),
          size: 0,
          lockKeys: [remotePathLockKey(session.profileId, entry.remotePath)],
          execute: async () => { throw new LocalizedError(errorMessage) },
        },
        resolveAuth: () => resolveLiveTransferAuth(session.profileId, identity, session.sessionId),
      })
      taskIds.push(id)
      continue
    }

    if (entry.type === 'file') {
      const localTarget = join(destination, originalName)
      let attempt = 0
      const id = transferQueueEngine.enqueueFile({
        direction: 'download',
        profileId: session.profileId,
        sessionId: session.sessionId,
        identity,
        title: originalName,
        sourceDirectory,
        targetDirectory: destination,
        unit: {
          relativePath: originalName,
          name: originalName,
          sourcePath: entry.remotePath,
          destinationPath: localTarget,
          size: entry.size,
          lockKeys: [
            remotePathLockKey(session.profileId, entry.remotePath),
            localPathLockKey(localTarget),
          ],
          execute: async ({ target, signal, onProgress, setTotalBytes }) => {
            signal.throwIfAborted()
            assertWindowsPath(originalName)
            const targetPath = localDestination(destination, originalName)
            const isRetry = attempt > 0
            attempt += 1
            const actualSize = isRetry ? await remoteFileSize(target, entry.remotePath) : entry.size
            if (isRetry) setTotalBytes(actualSize)
            await mkdir(dirname(targetPath), { recursive: true })
            await transferFileStream('download', target, entry.remotePath, targetPath, actualSize, signal, onProgress)
          },
        },
        resolveAuth: () => resolveLiveTransferAuth(session.profileId, identity, session.sessionId),
      })
      taskIds.push(id)
      continue
    }

    // Folder download: reserve unique folder name during scan, stream tree, enqueue child files.
    const id = transferQueueEngine.enqueueFolder({
      direction: 'download',
      profileId: session.profileId,
      sessionId: session.sessionId,
      identity,
      title: originalName,
      sourceDirectory,
      sourcePaths: [entry.remotePath],
      targetDirectory: destination,
      resolveAuth: () => resolveLiveTransferAuth(session.profileId, identity, session.sessionId),
      scan: async ({ acquireTransport, signal, onScannedItems }) => {
        assertWindowsPath(originalName)
        let reservedName = await uniqueDownloadName(destination, originalName, reservedFolderNames)
        reservedFolderNames.add(reservedName.toLowerCase())
        for (;;) {
          signal.throwIfAborted()
          try {
            await mkdir(join(destination, reservedName))
            break
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
            reservedName = await uniqueDownloadName(destination, originalName, reservedFolderNames)
            reservedFolderNames.add(reservedName.toLowerCase())
          }
        }

        const items: TransferItem[] = []
        const initialFailures: Array<{ relativePath: string; name: string; sourcePath: string; destinationPath: string; message: MessageValue }> = []
        let scanned = 0

        const lease = await acquireTransport(signal)
        try {
          for await (const item of iterateRemoteTree(lease.target, entry.remotePath, signal)) {
            if (item.type === 'file' || item.type === 'directory') {
              items.push({
                ...item,
                type: item.type,
                relativePath: item.relativePath ? posix.join(reservedName, item.relativePath) : reservedName,
              })
            } else {
              initialFailures.push({
                relativePath: item.relativePath || posix.basename(item.remotePath),
                name: posix.basename(item.remotePath) || item.remotePath,
                sourcePath: item.remotePath,
                destinationPath: '',
                message: item.type === 'symlink'
                  ? msg('errors.folderContainsSymbolicLinksAndCannotBeDownloaded')
                  : msg('errors.folderContainsUnsupportedFileTypes'),
              })
            }
            scanned += 1
            if (scanned % 25 === 0) onScannedItems(scanned)
          }
        } finally {
          lease.release()
        }
        onScannedItems(scanned)

        const blockedDirectories = new Map<string, MessageValue>()
        const colliding = new Set<TransferItem>()
        for (const group of findPathCollisions(items, (item) => item.relativePath.toLowerCase())) {
          const message = msg('errors.serverContainsPathsThatWindowsCannotDistinguish')
          for (const item of group) {
            colliding.add(item)
            const remote = item.remotePath ?? item.relativePath
            initialFailures.push({
              relativePath: item.relativePath,
              name: posix.basename(remote) || remote,
              sourcePath: remote,
              destinationPath: '',
              message,
            })
            if (item.type === 'directory') blockedDirectories.set(item.relativePath, message)
          }
        }

        const validItems = items.filter((item) => !colliding.has(item))
        const directories = validItems
          .filter((item) => item.type === 'directory')
          .sort((left, right) => left.relativePath.split('/').length - right.relativePath.split('/').length)

        for (const dirItem of directories) {
          signal.throwIfAborted()
          const parentFailure = failedParent(dirItem.relativePath ? posix.dirname(dirItem.relativePath) : '', blockedDirectories)
          if (parentFailure) {
            blockedDirectories.set(dirItem.relativePath, parentFailure)
            continue
          }
          try {
            const destDir = localDestination(destination, dirItem.relativePath)
            let attrs: Awaited<ReturnType<typeof localLstat>> | undefined
            try {
              attrs = await localLstat(destDir)
            } catch (error) {
              if (!isLocalNotFound(error)) throw error
            }
            signal.throwIfAborted()
            if (attrs?.isSymbolicLink()) throw new LocalizedError(msg('errors.destinationContainsASymbolicLink'))
            if (attrs && !attrs.isDirectory()) throw new LocalizedError(msg('errors.aFileWithTheSameNameAlreadyExistsAtThe'))
            if (!attrs) await mkdir(destDir, { recursive: true })
          } catch (error) {
            if (signal.aborted) throw error
            const message = messageFromError(error)
            blockedDirectories.set(dirItem.relativePath, message)
            if (!hasChildFile(validItems, dirItem.relativePath)) {
              initialFailures.push({
                relativePath: dirItem.relativePath,
                name: posix.basename(dirItem.relativePath) || dirItem.relativePath,
                sourcePath: dirItem.remotePath ?? dirItem.relativePath,
                destinationPath: join(destination, ...dirItem.relativePath.split('/')),
                message,
              })
            }
          }
        }

        const files = validItems.filter((item) => item.type === 'file' && item.remotePath)
        const units: TransferUnitSpec[] = files.map((fileItem) => {
          const displayRel = fileItem.relativePath.startsWith(reservedName + '/')
            ? fileItem.relativePath.slice(reservedName.length + 1)
            : fileItem.relativePath
          const localFilePath = join(destination, ...fileItem.relativePath.split('/'))
          let attempt = 0
          return {
            relativePath: displayRel,
            name: posix.basename(fileItem.remotePath!) || displayRel,
            sourcePath: fileItem.remotePath!,
            destinationPath: localFilePath,
            size: fileItem.size,
            lockKeys: [
              remotePathLockKey(session.profileId, fileItem.remotePath!),
              localPathLockKey(localFilePath),
            ],
            execute: async ({ target, signal: unitSignal, onProgress, setTotalBytes }) => {
              unitSignal.throwIfAborted()
              const parentFailure = failedParent(posix.dirname(fileItem.relativePath), blockedDirectories)
              if (parentFailure) {
                throw new LocalizedError(msg('errors.destinationDirectoryIsUnavailable', { parentFailure }))
              }
              assertWindowsPath(fileItem.relativePath)
              const destPath = localDestination(destination, fileItem.relativePath)
              let attrs: Awaited<ReturnType<typeof localLstat>> | undefined
              try {
                attrs = await localLstat(destPath)
              } catch (error) {
                if (!isLocalNotFound(error)) throw error
              }
              if (attrs?.isSymbolicLink()) throw new LocalizedError(msg('errors.destinationContainsASymbolicLink'))
              if (attrs && !attrs.isFile()) {
                throw new LocalizedError(msg('errors.destinationFolderHasTheSameNameAsAFileBeing'))
              }
              unitSignal.throwIfAborted()
              const isRetry = attempt > 0
              attempt += 1
              const actualSize = isRetry ? await remoteFileSize(target, fileItem.remotePath!) : fileItem.size
              if (isRetry) setTotalBytes(actualSize)
              await mkdir(dirname(destPath), { recursive: true })
              await transferFileStream('download', target, fileItem.remotePath!, destPath, actualSize, unitSignal, onProgress)
            },
          }
        })

        return { units, initialFailures }
      },
    })
    taskIds.push(id)
  }

  return { started: taskIds.length > 0, taskIds }
}
