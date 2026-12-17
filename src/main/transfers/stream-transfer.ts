import { msg, LocalizedError } from '../../shared/i18n/messages'
import { createReadStream } from 'node:fs'
import { open, link, stat as localStat, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { commitRecord } from '../staged-write'
import { createHash, randomUUID } from 'node:crypto'
import { runRemoteCommand, type RemoteCommandTarget } from '../ssh-commands'
import { buildUploadCommand } from './upload-command'
import { readRemoteBytes } from '../remote-byte-reader'

export const TRANSFER_CHUNK_SIZE = 256 * 1024

type Direction = 'upload' | 'download'

export interface UploadOptions {
  modifiedAtMs: number
}

/** Writes the entire chunk to the current position of the supplied file handle. */
export async function writeAll(file: Awaited<ReturnType<typeof open>>, chunk: Buffer): Promise<void> {
  let offset = 0
  while (offset < chunk.length) {
    const { bytesWritten } = await file.write(chunk, offset, chunk.length - offset)
    if (bytesWritten === 0) throw new LocalizedError(msg('errors.cannotContinueWritingToTheLocalTemporaryFile'))
    offset += bytesWritten
  }
}

/** Streams a known-size file between the specified paths and reports progress under the command target and cancellation signal. */
export async function transferFileStream(
  direction: Direction,
  client: RemoteCommandTarget,
  sourcePath: string,
  destinationPath: string,
  size: number,
  signal: AbortSignal,
  onProgress?: (bytes: number) => void,
  uploadOptions?: UploadOptions,
): Promise<string> {
  signal.throwIfAborted()
  if (direction === 'upload') {
    if (!uploadOptions) throw new LocalizedError(msg('errors.missingUploadParameters'))
    const source = createReadStream(sourcePath, { highWaterMark: TRANSFER_CHUNK_SIZE })
    let uploaded = 0
    let reported = 0
    const hash = createHash('sha256')
    const chunks = async function* () {
      for await (const value of source) {
        const chunk = Buffer.from(value)
        uploaded += chunk.length
        hash.update(chunk)
        if (uploaded > size) throw new LocalizedError(msg('errors.localFileChangedDuringUpload'))
        yield chunk
      }
      const attributes = await localStat(sourcePath)
      if (uploaded !== size || attributes.size !== size || attributes.mtimeMs !== uploadOptions.modifiedAtMs) {
        throw new LocalizedError(msg('errors.localFileChangedDuringUpload'))
      }
      signal.throwIfAborted()
      yield commitRecord(hash.digest('hex'))
    }
    try {
      await runRemoteCommand(client, buildUploadCommand(),
        [destinationPath, String(uploadOptions.modifiedAtMs / 1000), String(size)], {
        signal, timeoutMs: 86_400_000,
        stdin: chunks(),
        collectStdout: false,
        onStdin: (chunk) => { const bytes = Math.min(chunk.length, size - reported); reported += bytes; onProgress?.(bytes) },
      })
    } finally {
      source.destroy()
    }
    return destinationPath
  }

  const temporaryPath = join(dirname(destinationPath), '.' + basename(destinationPath) + '.linux-nexus-' + randomUUID() + '.tmp')
  const file = await open(temporaryPath, 'wx')
  let completed = false
  let fileOpen = true
  let committedPath = destinationPath
  try {
    await readRemoteBytes(client, sourcePath, {
      length: size, signal, timeoutMs: 86_400_000, error: msg('errors.serverFileChangedDuringDownload'),
      onChunk: async chunk => { await writeAll(file, chunk); onProgress?.(chunk.length) },
    })
    await file.sync()
    await file.close()
    fileOpen = false
    const original = basename(destinationPath)
    const dot = original.lastIndexOf('.')
    const stem = dot > 0 ? original.slice(0, dot) : original
    const extension = dot > 0 ? original.slice(dot) : ''
    for (let index = 0; ; index += 1) {
      signal.throwIfAborted()
      const candidate = index === 0 ? destinationPath : join(dirname(destinationPath), `${stem} (${index})${extension}`)
      try {
        // A hard link publishes the complete file without replacing any existing name.
        // Unsupported filesystems fail explicitly; there is no clobbering fallback.
        await link(temporaryPath, candidate)
        committedPath = candidate
        break
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    await unlink(temporaryPath)
    completed = true
    return committedPath
  } finally {
    if (fileOpen) await file.close()
    if (!completed) await unlink(temporaryPath).catch(() => undefined)
  }
}
