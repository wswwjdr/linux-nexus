import { useLanguage } from '@/i18n'
import { tr } from '@shared/i18n/messages'
import { ArrowDown, ArrowUp, ArrowUpDown, type LucideIcon } from 'lucide-react'
import type { DragEvent, FocusEvent, MouseEvent, RefObject } from 'react'
import type { RemoteEntry } from '@shared/types'
import type { FileViewMode, SortColumn, SortDirection } from '@/app-types'
import { useVirtualRows } from '@/hooks/useVirtualRows'
import { formatDate, formatSize } from '@/app-utils'
import { classifyFileIcon, FileEntryIcon, permissionTone } from './file-icons'

interface FileEntryCollectionProps {
  viewportRef: RefObject<HTMLDivElement | null>
  selectedPaths: string[]
  highlightedPath: string | null
  sort: { column: SortColumn; direction: SortDirection }
  sortedEntries: RemoteEntry[]
  viewMode: FileViewMode
  dropTargetPath: string | null
  hoveredPath: string | null
  cutPaths: ReadonlySet<string>
  hoverCardRef: RefObject<HTMLDivElement | null>
  onToggleSort: (column: SortColumn) => void
  onEntryClick: (path: string, event: MouseEvent<HTMLElement>) => void
  onEntryContextMenu: (event: MouseEvent<HTMLElement>, entry: RemoteEntry) => void
  onEntryDragStart: (entry: RemoteEntry, event: DragEvent<HTMLElement>) => void
  onEntryDragOver: (entry: RemoteEntry, event: DragEvent<HTMLElement>) => void
  onEntryDragLeave: (entry: RemoteEntry, event: DragEvent<HTMLElement>) => void
  onEntryDrop: (entry: RemoteEntry, event: DragEvent<HTMLElement>) => void
  onOpenEntry: (entry: RemoteEntry) => void
  onTileMouseEnter: (entry: RemoteEntry, element: HTMLElement) => void
  onTileMouseLeave: (event: MouseEvent<HTMLElement>) => void
  onTileBlur: (event: FocusEvent<HTMLElement>) => void
}

function SortHeader({
  column,
  label,
  sort,
  onToggle,
}: {
  column: SortColumn
  label: string
  sort: FileEntryCollectionProps['sort']
  onToggle: (column: SortColumn) => void
}) {
  useLanguage()
  const active = sort.column === column
  const directionLabel = sort.direction === 'ascending' ? tr('files.ascending2') : tr('files.descending2')
  const title = tr('files.sortBy2', { label, value2: active ? tr('files.currently', { directionLabel }) : '' })
  const SortIcon: LucideIcon = active
    ? sort.direction === 'ascending' ? ArrowUp : ArrowDown
    : ArrowUpDown
  return (
    <button className={'sort-header ' + (active ? 'active' : '')} title={title} aria-label={title} onClick={() => onToggle(column)}>
      <span>{label}</span>
      <SortIcon size={12} />
    </button>
  )
}

/**
 * Renders the virtualized details table or icon grid with typed colored file icons
 * and semantic octal permission pills.
 * @param props Listing state, selection/drag handlers, and sort controls.
 * @returns The details table or icon grid collection.
 */
export default function FileEntryCollection({
  viewportRef,
  selectedPaths,
  highlightedPath,
  sort,
  sortedEntries,
  viewMode,
  dropTargetPath,
  hoveredPath,
  cutPaths,
  onToggleSort,
  onEntryClick,
  onEntryContextMenu,
  onEntryDragStart,
  onEntryDragOver,
  onEntryDragLeave,
  onEntryDrop,
  onOpenEntry,
  onTileMouseEnter,
  onTileMouseLeave,
  onTileBlur,
}: FileEntryCollectionProps) {
  useLanguage()
  const virtual = useVirtualRows(
    viewportRef,
    sortedEntries.length,
    viewMode === 'details' ? 42 : 114,
    viewMode !== 'details',
    sortedEntries.findIndex((entry) => entry.path === highlightedPath),
  )
  const visibleEntries = sortedEntries.slice(virtual.first, virtual.last)
  const selected = new Set(selectedPaths)

  if (viewMode === 'details') {
    return (
      <table className="file-table">
        <thead>
          <tr>
            <th className="name-col" aria-sort={sort.column === 'name' ? sort.direction : 'none'}>
              <SortHeader column="name" label={tr('common.name')} sort={sort} onToggle={onToggleSort} />
            </th>
            <th className="size-col" aria-sort={sort.column === 'size' ? sort.direction : 'none'}>
              <SortHeader column="size" label={tr('files.size')} sort={sort} onToggle={onToggleSort} />
            </th>
            <th className="date-col" aria-sort={sort.column === 'modifiedAt' ? sort.direction : 'none'}>
              <SortHeader column="modifiedAt" label={tr('files.modified')} sort={sort} onToggle={onToggleSort} />
            </th>
            <th className="permission-col" aria-sort={sort.column === 'permissions' ? sort.direction : 'none'}>
              <SortHeader column="permissions" label={tr('files.permissions')} sort={sort} onToggle={onToggleSort} />
            </th>
          </tr>
        </thead>
        <tbody>
          {virtual.before > 0 && <tr aria-hidden="true"><td colSpan={4} style={{ height: virtual.before, padding: 0, border: 0 }} /></tr>}
          {visibleEntries.map((entry) => {
            const category = classifyFileIcon(entry)
            const permTone = permissionTone(entry.permissions, entry.type)
            return (
              <tr
                className={
                  'file-row '
                  + (entry.path === highlightedPath ? 'entry-highlight ' : '')
                  + (selected.has(entry.path) ? 'selected ' : '')
                  + (cutPaths.has(entry.path) ? 'is-cut ' : '')
                  + (dropTargetPath === entry.path ? 'drop-target' : '')
                }
                key={entry.path}
                data-entry-path={entry.path}
                draggable={entry.type === 'file' || entry.type === 'directory'}
                aria-selected={selected.has(entry.path)}
                tabIndex={entry.path === highlightedPath ? 0 : -1}
                onClick={(event) => onEntryClick(entry.path, event)}
                onDoubleClick={() => onOpenEntry(entry)}
                onContextMenu={(event) => onEntryContextMenu(event, entry)}
                onDragStart={(event) => onEntryDragStart(entry, event)}
                onDragOver={(event) => onEntryDragOver(entry, event)}
                onDragLeave={(event) => onEntryDragLeave(entry, event)}
                onDrop={(event) => onEntryDrop(entry, event)}
              >
                <td className="name-col" title={entry.name}>
                  <button
                    className={'entry-name ' + (entry.type === 'directory' ? 'directory-entry' : '')}
                    title={entry.name}
                    aria-pressed={selected.has(entry.path)}
                  >
                    <span className={`entry-icon file-kind-${category}${entry.type === 'directory' ? ' folder-icon' : ''}`}>
                      <FileEntryIcon entry={entry} />
                    </span>
                    <span className="entry-label">{entry.name}</span>
                  </button>
                </td>
                <td className="size-col">{entry.type === 'directory' ? '—' : formatSize(entry.size)}</td>
                <td className="date-col">{formatDate(entry.modifiedAt)}</td>
                <td className="permission-col">
                  <code className={`perm-badge perm-${permTone}`}>{entry.permissions}</code>
                </td>
              </tr>
            )
          })}
          {virtual.after > 0 && <tr aria-hidden="true"><td colSpan={4} style={{ height: virtual.after, padding: 0, border: 0 }} /></tr>}
        </tbody>
      </table>
    )
  }

  return (
    <div
      className="file-icon-grid"
      style={{
        gridTemplateColumns: `repeat(${virtual.columns}, minmax(0, 1fr))`,
        paddingTop: 16 + virtual.before,
        paddingBottom: 16 + virtual.after,
      }}
    >
      {visibleEntries.map((entry) => {
        const category = classifyFileIcon(entry)
        return (
          <article
            className={
              'file-tile '
              + (entry.path === highlightedPath ? 'entry-highlight ' : '')
              + (selected.has(entry.path) ? 'selected ' : '')
              + (cutPaths.has(entry.path) ? 'is-cut ' : '')
              + (dropTargetPath === entry.path ? 'drop-target' : '')
            }
            key={entry.path}
            data-entry-path={entry.path}
            draggable={entry.type === 'file' || entry.type === 'directory'}
            aria-label={entry.name}
            aria-describedby={hoveredPath === entry.path ? 'entry-hover-details' : undefined}
            tabIndex={entry.path === highlightedPath ? 0 : -1}
            onClick={(event) => onEntryClick(entry.path, event)}
            onDoubleClick={() => onOpenEntry(entry)}
            onMouseEnter={(event) => onTileMouseEnter(entry, event.currentTarget)}
            onMouseLeave={onTileMouseLeave}
            onBlur={onTileBlur}
            onContextMenu={(event) => onEntryContextMenu(event, entry)}
            onDragStart={(event) => onEntryDragStart(entry, event)}
            onDragOver={(event) => onEntryDragOver(entry, event)}
            onDragLeave={(event) => onEntryDragLeave(entry, event)}
            onDrop={(event) => onEntryDrop(entry, event)}
          >
            <button
              className={'file-tile-main ' + (entry.type === 'directory' ? 'directory-entry' : '')}
              aria-label={entry.name}
              aria-pressed={selected.has(entry.path)}
            >
              <span className={`tile-glyph file-kind-${category}${entry.type === 'directory' ? ' folder-glyph' : ''}`}>
                <FileEntryIcon entry={entry} large />
              </span>
              <span className="tile-name">{entry.name}</span>
            </button>
          </article>
        )
      })}
    </div>
  )
}
