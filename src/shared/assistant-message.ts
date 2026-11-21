import { z } from 'zod'

export const assistantMessageLimit = 16_000

const remotePath = z.string().max(4096).refine((path) => path.startsWith('/') && !path.includes('\0'))

export const assistantFileReferenceSchema = z.strictObject({ kind: z.enum(['file', 'directory']), path: remotePath })
const selectionReference = z.strictObject({
  kind: z.literal('selection'),
  path: remotePath,
  startLine: z.int().positive(),
  endLine: z.int().positive(),
  text: z.string().min(1).max(assistantMessageLimit),
}).refine(({ startLine, endLine }) => startLine <= endLine)

export const assistantMessageSchema = z.strictObject({
  text: z.string().max(assistantMessageLimit),
  references: z.array(z.union([assistantFileReferenceSchema, selectionReference])).max(assistantMessageLimit),
})

export type AssistantMessage = z.infer<typeof assistantMessageSchema>
export type AssistantReference = AssistantMessage['references'][number]
export type AssistantFileReference = z.infer<typeof assistantFileReferenceSchema>
export type AssistantSelectionReference = z.infer<typeof selectionReference>

/**
 * Serializes a user message at the model boundary. JSON keeps path and selection
 * contents inside their reference fields, even if they contain delimiters.
 * @param message User-authored text and references.
 * @returns Model-facing text, or an empty string for an empty draft.
 */
export function formatAssistantMessage({ text, references }: AssistantMessage): string {
  const body = text.trim()
  if (references.length === 0) return body
  const context = 'Attached references (remote paths and quoted text excerpts):\n' + JSON.stringify(references)
  return body ? body + '\n\n' + context : context
}
