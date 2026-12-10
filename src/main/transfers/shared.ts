import { msg, LocalizedError } from '../../shared/i18n/messages'
import { lstat as localLstat, readdir as localReaddir } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import type { FileTaskFailure } from '@shared/types'
import { messageFromError, type TransferItem } from '../runtime'
import { collectRemoteTree as collectRemoteTreeEntries, normalizedRemotePath } from '../remote-fs'
import type { RemoteCommandTarget } from '../ssh-commands'

export interface CollectedTransferTree {
  items: TransferItem[]
  failures: FileTaskFailure[]
}

export function remotePathLockKey(profileId: string, remotePath: string): string {
  return `remote:${profileId}:${normalizedRemotePath(remotePath)}`
}

export function localPathLockKey(localPath: string): string {
  return `local:${resolve(localPath).toLowerCase()}`
}

export function findPathCollisions(items: TransferItem[], pathKey: (item: TransferItem) => string): TransferItem[][] {
  const groups = new Map<string, TransferItem[]>()
  for (const item of items) {
    const key = pathKey(item)
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return [...groups.values()].filter((group) => group.length > 1)
}

export async function collectRemoteTree(client: RemoteCommandTarget, remoteRoot: string, signal: AbortSignal): Promise<CollectedTransferTree> {
  try {
    const entries = await collectRemoteTreeEntries(client, remoteRoot, signal)
    const items = entries.filter((entry) => entry.type === 'file' || entry.type === 'directory')
      .map((entry) => ({
        relativePath: entry.relativePath,
        type: entry.type as 'file' | 'directory',
        size: entry.size,
        remotePath: entry.remotePath,
      }))
    const failures = entries.filter((entry) => entry.type === 'symlink' || entry.type === 'other')
      .map((entry) => ({
        path: entry.remotePath,
        message: entry.type === 'symlink' ? msg('errors.folderContainsSymbolicLinksAndCannotBeTransferred') : msg('errors.folderContainsUnsupportedFileTypes'),
      }))
    return { items, failures }
  } catch (error) {
    if (signal.aborted) throw error
    return { items: [], failures: [{ path: remoteRoot, message: messageFromError(error) }] }
  }
}

export async function collectLocalTree(
  localRoot: string,
  signal: AbortSignal,
  onScanned?: (count: number) => void,
): Promise<CollectedTransferTree> {
  const items: TransferItem[] = []
  const failures: FileTaskFailure[] = []
  let scanned = 0

  const visit = async (localPath: string, relativePath: string) => {
    signal.throwIfAborted()
    let attrs: Awaited<ReturnType<typeof localLstat>>
    try {
      attrs = await localLstat(localPath)
    } catch (error) {
      if (signal.aborted) throw error
      failures.push({ path: localPath, message: messageFromError(error) })
      scanned += 1
      onScanned?.(scanned)
      return
    }
    if (attrs.isSymbolicLink()) {
      failures.push({ path: localPath, message: msg('errors.folderContainsSymbolicLinksAndCannotBeTransferred') })
      scanned += 1
      onScanned?.(scanned)
      return
    }
    if (attrs.isDirectory()) {
      items.push({ relativePath, type: 'directory', size: 0, modifiedAtMs: attrs.mtimeMs, localPath })
      scanned += 1
      if (scanned % 25 === 0) onScanned?.(scanned)
      let entries: Dirent[]
      try {
        entries = await localReaddir(localPath, { withFileTypes: true })
      } catch (error) {
        if (signal.aborted) throw error
        failures.push({ path: localPath, message: messageFromError(error) })
        return
      }
      for (const entry of entries) {
        signal.throwIfAborted()
        const childPath = join(localPath, entry.name)
        const childRelativePath = relativePath ? posix.join(relativePath, entry.name) : entry.name
        await visit(childPath, childRelativePath)
      }
      return
    }
    if (!attrs.isFile()) {
      failures.push({ path: localPath, message: msg('errors.folderContainsUnsupportedFileTypes') })
      scanned += 1
      onScanned?.(scanned)
      return
    }
    items.push({ relativePath, type: 'file', size: attrs.size, modifiedAtMs: attrs.mtimeMs, localPath })
    scanned += 1
    if (scanned % 25 === 0) onScanned?.(scanned)
  }

  await visit(localRoot, '')
  onScanned?.(scanned)
  return { items, failures }
}

export function assertWindowsPath(relativePath: string): void {
  for (const name of relativePath.split('/')) {
    if (!name) continue
    if (/[<>:"/\\|?*\u0000-\u001f]/.test(name) || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(name)) {
      throw new LocalizedError(msg('errors.windowsDoesNotSupportThisFilename', { "name": name }))
    }
  }
}

export function localDestination(destinationRoot: string, relativePath: string): string {
  const root = resolve(destinationRoot)
  assertWindowsPath(relativePath)
  const destination = relativePath ? resolve(root, ...relativePath.split('/')) : root
  const fromRoot = relative(root, destination)
  if (fromRoot === '..' || fromRoot.startsWith('..' + sep) || isAbsolute(fromRoot)) {
    throw new LocalizedError(msg('errors.invalidDownloadPath', { "relativePath": relativePath }))
  }
  return destination
}
