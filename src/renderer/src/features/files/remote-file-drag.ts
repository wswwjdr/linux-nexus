import { z } from 'zod'
import { assistantFileReferenceSchema, type AssistantFileReference } from '@shared/assistant-message'
import type { RemoteEntry } from '@shared/types'

const mime = 'application/x-linux-nexus-remote-files'
const payloadSchema = z.strictObject({ sessionId: z.string(), references: z.array(assistantFileReferenceSchema) })

/**
 * Converts supported remote entries into file and directory references.
 * @param entries Entries selected in the browser or search results.
 * @returns References with remote paths and entry types.
 */
export function fileReferences(entries: ReadonlyArray<Pick<RemoteEntry, 'type' | 'path'>>): AssistantFileReference[] {
  const references: AssistantFileReference[] = []
  for (const { type, path } of entries) {
    if (type === 'file' || type === 'directory') references.push({ kind: type, path })
  }
  return references
}

/**
 * Identifies the source session while the browser protects drag payload data.
 * @param sessionId Source connection.
 * @returns Session-specific drag format.
 */
function sessionFormat(sessionId: string): string {
  return mime + '-' + sessionId.toLowerCase()
}

/**
 * Starts a remote drag that supports moving entries or copying references.
 * @param transfer Browser drag data.
 * @param sessionId Source connection.
 * @param references Dragged entries.
 */
export function writeRemoteFileDrag(transfer: DataTransfer, sessionId: string, references: AssistantFileReference[]): void {
  transfer.setData(mime, JSON.stringify({ sessionId, references }))
  transfer.setData(sessionFormat(sessionId), '')
  transfer.effectAllowed = 'copyMove'
}

/**
 * Recognizes remote drag types without accessing the protected payload.
 * @param transfer Browser drag data.
 * @param sessionId Target connection, if the drop must stay within one session.
 * @returns Whether the drag matches the remote format and optional connection.
 */
export function hasRemoteFileDrag(transfer: DataTransfer, sessionId?: string): boolean {
  return transfer.types.includes(mime) && (sessionId === undefined || transfer.types.includes(sessionFormat(sessionId)))
}

/**
 * Validates a dropped payload against the receiving connection.
 * @param transfer Browser drag data available at drop time.
 * @param sessionId Target connection.
 * @returns Validated references, or an empty list for invalid or foreign drops.
 */
export function readRemoteFileDrag(transfer: DataTransfer, sessionId: string): AssistantFileReference[] {
  try {
    const result = payloadSchema.safeParse(JSON.parse(transfer.getData(mime)))
    if (result.success && result.data.sessionId === sessionId) return result.data.references
  } catch {
    // The payload may be absent or malformed.
  }
  return []
}
