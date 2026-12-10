import { tr } from '@shared/i18n/messages'
import { useLanguage } from '@/i18n'
import { useState } from 'react'
import { ChevronDown, ChevronUp, ClipboardPaste, Copy, File, Folder, Scissors, X } from 'lucide-react'
import type { PasteStrategy } from '@shared/types'
import { getParentPath } from '@/app-utils'

export interface RemoteClipboardItem {
  path: string
  name: string
  type: 'file' | 'directory'
}

export interface RemoteClipboardState {
  mode: 'copy' | 'cut'
  items: RemoteClipboardItem[]
}

interface FileClipboardBarProps {
  clipboard: RemoteClipboardState
  canPaste: boolean
  onPaste: (strategy: PasteStrategy) => void
  onRemoveItem: (path: string) => void
  onClear: () => void
}

export default function FileClipboardBar({
  clipboard,
  canPaste,
  onPaste,
  onRemoveItem,
  onClear,
}: FileClipboardBarProps) {
  useLanguage()
  const [expanded, setExpanded] = useState(false)
  const count = clipboard.items.length
  if (count === 0) return null

  const parents = new Set(clipboard.items.map((item) => getParentPath(item.path)))
  const sourceLabel = parents.size === 1
    ? tr('clipboard.fromDirectory', { directory: [...parents][0] })
    : tr('clipboard.fromMultipleDirectories')
  const modeLabel = clipboard.mode === 'copy'
    ? tr('clipboard.copiedCount', { count })
    : tr('clipboard.cutCount', { count })
  const firstItem = clipboard.items[0]
  const previewNames = count === 1
    ? firstItem.name
    : tr('tasks.multipleItemsTitle', { name: firstItem.name, count })

  return (
    <div className={`clipboard-bar ${clipboard.mode}`} role="region" aria-label={tr('clipboard.barLabel')}>
      <div className="clipboard-bar-main">
        <div className="clipboard-bar-summary">
          <span className={`clipboard-mode-badge ${clipboard.mode}`}>
            {clipboard.mode === 'copy' ? <Copy size={13} /> : <Scissors size={13} />}
            <span>{modeLabel}</span>
          </span>
          <span className="clipboard-preview-name" title={previewNames}>{previewNames}</span>
          <span className="clipboard-source-dir" title={sourceLabel}>{sourceLabel}</span>
          <button
            type="button"
            className="clipboard-expand-button"
            aria-expanded={expanded}
            title={expanded ? tr('clipboard.hideItems') : tr('clipboard.showItems')}
            onClick={() => setExpanded((current) => !current)}
          >
            <span>{expanded ? tr('clipboard.hideItems') : tr('clipboard.showItems')}</span>
            {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>
        </div>

        <div className="clipboard-bar-actions">
          <button
            type="button"
            className="clipboard-paste-button primary"
            disabled={!canPaste}
            title={tr('clipboard.pasteOverwriteTitle')}
            onClick={() => onPaste('force')}
          >
            <ClipboardPaste size={13} />
            <span>{tr('clipboard.pasteHere')}</span>
          </button>
          <button
            type="button"
            className="clipboard-paste-button"
            disabled={!canPaste}
            title={tr('clipboard.pasteSkipTitle')}
            onClick={() => onPaste('skip')}
          >
            <span>{tr('clipboard.pasteSkip')}</span>
          </button>
          <button
            type="button"
            className="icon-button subtle"
            title={tr('clipboard.clear')}
            aria-label={tr('clipboard.clear')}
            onClick={onClear}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {expanded && (
        <ul className="clipboard-item-list">
          {clipboard.items.map((item) => (
            <li className="clipboard-item-row" key={item.path}>
              <span className="clipboard-item-icon" aria-hidden="true">
                {item.type === 'directory' ? <Folder size={14} fill="currentColor" strokeWidth={1.8} /> : <File size={14} />}
              </span>
              <span className="clipboard-item-name" title={item.path}>{item.name}</span>
              <span className="clipboard-item-path" title={item.path}>{getParentPath(item.path)}</span>
              <button
                type="button"
                className="icon-button subtle clipboard-item-remove"
                title={tr('clipboard.removeItem', { name: item.name })}
                aria-label={tr('clipboard.removeItem', { name: item.name })}
                onClick={() => onRemoveItem(item.path)}
              >
                <X size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
