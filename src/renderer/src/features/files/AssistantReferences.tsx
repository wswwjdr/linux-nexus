import { File, FileText, Folder, X } from 'lucide-react'
import { tr } from '@shared/i18n/messages'
import type { AssistantReference } from '@shared/assistant-message'

/**
 * Returns a readable name for a referenced remote entry.
 * @param path Absolute remote path.
 * @returns Final path component or the root path.
 */
export function referenceName(path: string): string {
  return path.split('/').filter(Boolean).at(-1) ?? path
}

/**
 * Shows structured references in a draft or a sent message.
 * @param props Ordered references and an optional handler for removing a draft reference.
 * @returns Reference labels with expandable text excerpts.
 */
export function AssistantReferences({ references, onRemove }: {
  references: AssistantReference[]
  onRemove?: (index: number) => void
}) {
  if (!references.length) return null
  return <ul className="assistant-references">
    {references.map((reference, index) => {
      const name = referenceName(reference.path)
      const Icon = reference.kind === 'directory' ? Folder : File
      return <li key={JSON.stringify([index, reference.kind, reference.path])} className="assistant-reference">
        <div className="assistant-reference-content">
          {reference.kind === 'selection' ? <details>
            <summary title={reference.path}><FileText size={14} aria-hidden="true" /> {name} · {tr('assistant.selectionLines', {
              start: reference.startLine, end: reference.endLine,
            })}</summary>
            <code>{reference.path}</code>
            <pre>{reference.text}</pre>
          </details> : <span title={reference.path}><Icon size={14} aria-hidden="true" /> {name}</span>}
        </div>
        {onRemove && <button type="button" className="icon-button" aria-label={tr('assistant.removeReference', { name })}
          onClick={() => onRemove(index)}><X size={14} /></button>}
      </li>
    })}
  </ul>
}
