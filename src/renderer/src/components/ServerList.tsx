import { useLanguage } from '@/i18n'
import { tr } from '@shared/i18n/messages'
import {
  Clock,
  FolderOpen,
  HardDrive,
  LayoutGrid,
  List,
  LoaderCircle,
  Pencil,
  Pin,
  Plus,
  Search,
  Server,
  Terminal,
  Trash2,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import type { ServerColor, ServerProfile, SessionKind } from '@shared/types'
import { formatDate } from '@/app-utils'

interface ServerContextMenuState {
  profile: ServerProfile
  x: number
  y: number
}

interface ServerListProps {
  profiles: { profile: ServerProfile; connectedAt?: number }[]
  activeSessionCounts?: Record<string, number>
  connectionPending: boolean
  onAdd: () => void
  onConnect: (profile: ServerProfile, kind: SessionKind) => void
  onEdit: (profile: ServerProfile) => void
  onSetPinned: (profile: ServerProfile, pinned: boolean) => void
  onDelete: (profile: ServerProfile) => void
}

type ServerConsoleLayout = 'cards' | 'list'
const CONSOLE_LAYOUT_KEY = 'linux-nexus:server-console-layout'

/** Reads the user's preferred home server console layout. */
function readConsoleLayout(): ServerConsoleLayout {
  try {
    return window.localStorage.getItem(CONSOLE_LAYOUT_KEY) === 'list' ? 'list' : 'cards'
  } catch {
    return 'cards'
  }
}

/**
 * Renders the Home Server Console with search, group filtering, shared group colors,
 * card/list view toggle, and direct one-click Files or SSH launches.
 * @param props Saved server profiles, live session counts, and profile lifecycle handlers.
 * @returns The server management console.
 */
export default function ServerList({
  profiles,
  activeSessionCounts = {},
  connectionPending,
  onAdd,
  onConnect,
  onEdit,
  onSetPinned,
  onDelete,
}: ServerListProps) {
  useLanguage()
  const [query, setQuery] = useState('')
  const [selectedGroup, setSelectedGroup] = useState<string>('__all__')
  const [layout, setLayout] = useState<ServerConsoleLayout>(readConsoleLayout)
  const [contextMenu, setContextMenu] = useState<ServerContextMenuState | null>(null)
  const contextMenuRef = useRef<HTMLDivElement>(null)

  const changeLayout = (next: ServerConsoleLayout) => {
    setLayout(next)
    try {
      window.localStorage.setItem(CONSOLE_LAYOUT_KEY, next)
    } catch { /* ignore storage errors */ }
  }

  const groups = useMemo(() => {
    const map = new Map<string, { name: string; color: ServerColor; count: number }>()
    let ungroupedCount = 0
    for (const { profile } of profiles) {
      if (!profile.group) {
        ungroupedCount += 1
        continue
      }
      const key = profile.group.toLowerCase()
      const existing = map.get(key)
      if (existing) existing.count += 1
      else map.set(key, { name: profile.group, color: profile.color ?? 'indigo', count: 1 })
    }
    return { items: [...map.values()], ungroupedCount }
  }, [profiles])

  useEffect(() => {
    if (selectedGroup === '__all__' || selectedGroup === '__ungrouped__') return
    if (!groups.items.some((group) => group.name.toLowerCase() === selectedGroup.toLowerCase())) {
      setSelectedGroup('__all__')
    }
  }, [groups.items, selectedGroup])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return profiles.filter(({ profile }) => {
      if (selectedGroup === '__ungrouped__' && profile.group) return false
      if (selectedGroup !== '__all__' && selectedGroup !== '__ungrouped__') {
        if (profile.group?.toLowerCase() !== selectedGroup.toLowerCase()) return false
      }
      if (!needle) return true
      return (
        profile.name.toLowerCase().includes(needle)
        || profile.host.toLowerCase().includes(needle)
        || profile.username.toLowerCase().includes(needle)
        || (profile.group?.toLowerCase().includes(needle) ?? false)
      )
    })
  }, [profiles, query, selectedGroup])

  useEffect(() => {
    if (!contextMenu) return
    const dismissOutside = (event: PointerEvent) => {
      if (!contextMenuRef.current?.contains(event.target as Node)) setContextMenu(null)
    }
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setContextMenu(null)
    }
    const dismiss = () => setContextMenu(null)

    document.addEventListener('pointerdown', dismissOutside, true)
    window.addEventListener('keydown', dismissOnEscape)
    window.addEventListener('blur', dismiss)
    window.addEventListener('resize', dismiss)
    window.addEventListener('scroll', dismiss, true)
    contextMenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true)
      window.removeEventListener('keydown', dismissOnEscape)
      window.removeEventListener('blur', dismiss)
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('scroll', dismiss, true)
    }
  }, [contextMenu])

  const openContextMenu = (event: MouseEvent<HTMLElement>, profile: ServerProfile) => {
    event.preventDefault()
    if (connectionPending) return
    const menuWidth = 204
    const menuHeight = 84
    const inset = 8
    setContextMenu({
      profile,
      x: Math.max(inset, Math.min(event.clientX, window.innerWidth - menuWidth - inset)),
      y: Math.max(inset, Math.min(event.clientY, window.innerHeight - menuHeight - inset)),
    })
  }

  return (
    <div className="welcome-state welcome-servers">
      <section className="server-console" aria-labelledby="server-connections-title">
        <header className="console-header">
          <div className="console-title-row">
            <div className="console-title-group">
              <div className="server-list-heading-icon" aria-hidden="true">
                <Server size={18} />
              </div>
              <div>
                <div className="console-title-line">
                  <h1 id="server-connections-title">{tr('connections.serverConsole')}</h1>
                  <span className="console-count-pill">{profiles.length}</span>
                </div>
              </div>
            </div>
            <div className="console-header-actions">
              {profiles.length > 0 && (
                <div className="console-search-box">
                  <Search size={14} aria-hidden="true" />
                  <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={tr('connections.searchServers')}
                    aria-label={tr('connections.searchServers')}
                  />
                  {query && (
                    <button
                      type="button"
                      className="console-search-clear"
                      aria-label={tr('connections.clearFilter')}
                      onClick={() => setQuery('')}
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              )}
              {profiles.length > 0 && (
                <div className="view-toggle" role="group" aria-label={tr('files.fileView')}>
                  <button
                    type="button"
                    className="view-toggle-button"
                    title={tr('connections.cardView')}
                    aria-label={tr('connections.cardView')}
                    aria-pressed={layout === 'cards'}
                    onClick={() => changeLayout('cards')}
                  >
                    <LayoutGrid size={15} />
                  </button>
                  <button
                    type="button"
                    className="view-toggle-button"
                    title={tr('connections.listView')}
                    aria-label={tr('connections.listView')}
                    aria-pressed={layout === 'list'}
                    onClick={() => changeLayout('list')}
                  >
                    <List size={16} />
                  </button>
                </div>
              )}
              <button type="button" className="primary-button" onClick={onAdd}>
                <Plus size={15} />
                {tr('connections.addServer')}
              </button>
            </div>
          </div>

          {groups.items.length > 0 && (
            <div className="console-group-bar" role="tablist" aria-label={tr('connections.serverGroup')}>
              <button
                type="button"
                role="tab"
                className={'console-group-chip' + (selectedGroup === '__all__' ? ' active' : '')}
                aria-selected={selectedGroup === '__all__'}
                onClick={() => setSelectedGroup('__all__')}
              >
                <span>{tr('connections.allGroups')}</span>
                <small>{profiles.length}</small>
              </button>
              {groups.items.map((group) => (
                <button
                  type="button"
                  role="tab"
                  key={group.name}
                  className={'console-group-chip' + (selectedGroup.toLowerCase() === group.name.toLowerCase() ? ' active' : '')}
                  aria-selected={selectedGroup.toLowerCase() === group.name.toLowerCase()}
                  onClick={() => setSelectedGroup(group.name)}
                >
                  <span
                    className="group-color-dot"
                    style={{ background: `var(--group-${group.color})` }}
                    aria-hidden="true"
                  />
                  <span>{group.name}</span>
                  <small>{group.count}</small>
                </button>
              ))}
              {groups.ungroupedCount > 0 && (
                <button
                  type="button"
                  role="tab"
                  className={'console-group-chip' + (selectedGroup === '__ungrouped__' ? ' active' : '')}
                  aria-selected={selectedGroup === '__ungrouped__'}
                  onClick={() => setSelectedGroup('__ungrouped__')}
                >
                  <span>{tr('connections.ungrouped')}</span>
                  <small>{groups.ungroupedCount}</small>
                </button>
              )}
            </div>
          )}
        </header>

        {profiles.length === 0 ? (
          <div className="empty-server-list">
            <div className="welcome-icon"><HardDrive size={24} /></div>
            <h2>{tr('connections.noServersConfigured')}</h2>
            <p>{tr('connections.addSshConnectionDetailsToBrowseRemoteDirectories')}</p>
            <button type="button" className="primary-button" onClick={onAdd}>
              <Plus size={15} />
              {tr('connections.addServer')}
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="empty-server-list">
            <div className="welcome-icon"><Search size={22} /></div>
            <h2>{tr('connections.noMatchingServers')}</h2>
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setQuery('')
                setSelectedGroup('__all__')
              }}
            >
              {tr('connections.clearFilter')}
            </button>
          </div>
        ) : layout === 'cards' ? (
          <div className="server-card-grid">
            {filtered.map(({ profile, connectedAt }) => {
              const colorVar = `var(--group-${profile.color ?? 'indigo'})`
              const openCount = activeSessionCounts[profile.id] ?? 0
              return (
                <article
                  key={profile.id}
                  className={'server-card' + (profile.pinned ? ' is-pinned' : '')}
                  style={{ '--server-accent': colorVar } as React.CSSProperties}
                  onContextMenu={(event) => openContextMenu(event, profile)}
                >
                  <div className="server-card-accent" aria-hidden="true" />
                  <div className="server-card-top">
                    <button
                      type="button"
                      className="server-card-identity"
                      disabled={connectionPending}
                      onClick={() => onConnect(profile, 'files')}
                    >
                      <span className="server-card-icon">
                        <Server size={16} />
                      </span>
                      <span className="server-card-copy">
                        <span className="server-card-name-row">
                          <span className="server-card-name">{profile.name}</span>
                          {profile.group && (
                            <span className="server-group-badge">
                              <span className="group-color-dot" style={{ background: colorVar }} aria-hidden="true" />
                              {profile.group}
                            </span>
                          )}
                        </span>
                        <span className="server-card-address">
                          {profile.username}@{profile.host}:{profile.port}
                        </span>
                      </span>
                    </button>
                    <div className="server-entry-actions">
                      <button
                        type="button"
                        className={'icon-button subtle server-entry-pin' + (profile.pinned ? ' is-pinned' : '')}
                        title={profile.pinned ? tr('connections.unpin') : tr('connections.pinServer')}
                        aria-label={profile.pinned ? tr('connections.unpin2', { name: profile.name }) : tr('connections.pin', { name: profile.name })}
                        aria-pressed={profile.pinned}
                        onClick={() => onSetPinned(profile, !profile.pinned)}
                      >
                        <Pin size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon-button subtle"
                        title={tr('connections.editConnection')}
                        aria-label={tr('connections.edit', { name: profile.name })}
                        onClick={() => onEdit(profile)}
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon-button subtle danger-hover"
                        title={tr('connections.deleteConnection')}
                        aria-label={tr('settings.delete', { name: profile.name })}
                        onClick={() => onDelete(profile)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>

                  <div className="server-card-footer">
                    <span className="server-card-meta">
                      {openCount > 0 ? (
                        <span className="server-live-pill">
                          <span className="statusbar-dot connected" aria-hidden="true" />
                          {tr('connections.activeSessions', { count: openCount })}
                        </span>
                      ) : (
                        <>
                          <Clock size={12} aria-hidden="true" />
                          <span>
                            {connectedAt === undefined
                              ? tr('connections.notConnected')
                              : formatDate(new Date(connectedAt).toISOString())}
                          </span>
                        </>
                      )}
                    </span>
                    <div className="server-card-launchers">
                      <button
                        type="button"
                        className="server-launch-btn primary"
                        disabled={connectionPending}
                        onClick={() => onConnect(profile, 'files')}
                      >
                        <FolderOpen size={13} />
                        {tr('connections.openFiles')}
                      </button>
                      <button
                        type="button"
                        className="server-launch-btn"
                        disabled={connectionPending}
                        onClick={() => onConnect(profile, 'terminal')}
                      >
                        <Terminal size={13} />
                        {tr('connections.openTerminal')}
                      </button>
                    </div>
                  </div>
                </article>
              )
            })}
          </div>
        ) : (
          <div className="server-list">
            {filtered.map(({ profile, connectedAt }) => {
              const colorVar = `var(--group-${profile.color ?? 'indigo'})`
              const openCount = activeSessionCounts[profile.id] ?? 0
              return (
                <div
                  className="server-entry"
                  key={profile.id}
                  style={{ '--server-accent': colorVar } as React.CSSProperties}
                  onContextMenu={(event) => openContextMenu(event, profile)}
                >
                  <button
                    type="button"
                    className="server-entry-connect"
                    disabled={connectionPending}
                    onClick={() => onConnect(profile, 'files')}
                  >
                    <span className="server-entry-icon"><Server size={15} /></span>
                    <span className="server-entry-copy">
                      <span className="server-card-name-row">
                        <span className="server-entry-name">{profile.name}</span>
                        {profile.group && (
                          <span className="server-group-badge">
                            <span className="group-color-dot" style={{ background: colorVar }} aria-hidden="true" />
                            {profile.group}
                          </span>
                        )}
                      </span>
                      <span className="server-entry-address">{profile.username}@{profile.host}:{profile.port}</span>
                    </span>
                    <span className="server-entry-connected-at">
                      {openCount > 0 ? (
                        <span className="server-live-pill">
                          <span className="statusbar-dot connected" aria-hidden="true" />
                          {tr('connections.activeSessions', { count: openCount })}
                        </span>
                      ) : connectedAt === undefined
                        ? tr('connections.notConnected')
                        : formatDate(new Date(connectedAt).toISOString())}
                    </span>
                  </button>
                  <div className="server-entry-launch-group">
                    <button
                      type="button"
                      className="server-launch-btn primary"
                      disabled={connectionPending}
                      onClick={() => onConnect(profile, 'files')}
                    >
                      <FolderOpen size={13} />
                      {tr('connections.openFiles')}
                    </button>
                    <button
                      type="button"
                      className="server-launch-btn"
                      disabled={connectionPending}
                      onClick={() => onConnect(profile, 'terminal')}
                    >
                      <Terminal size={13} />
                      {tr('connections.openTerminal')}
                    </button>
                  </div>
                  <div className="server-entry-actions">
                    <button
                      type="button"
                      className={'icon-button subtle server-entry-pin' + (profile.pinned ? ' is-pinned' : '')}
                      title={profile.pinned ? tr('connections.unpin') : tr('connections.pinServer')}
                      aria-label={profile.pinned ? tr('connections.unpin2', { name: profile.name }) : tr('connections.pin', { name: profile.name })}
                      aria-pressed={profile.pinned}
                      onClick={() => onSetPinned(profile, !profile.pinned)}
                    >
                      <Pin size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon-button subtle"
                      title={tr('connections.editConnection')}
                      aria-label={tr('connections.edit', { name: profile.name })}
                      onClick={() => onEdit(profile)}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon-button subtle danger-hover"
                      title={tr('connections.deleteConnection')}
                      aria-label={tr('settings.delete', { name: profile.name })}
                      onClick={() => onDelete(profile)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
        {connectionPending && (
          <div className="welcome-loading">
            <LoaderCircle className="spin" size={15} />
            {tr('connections.connecting')}
          </div>
        )}
      </section>

      {contextMenu && (
        <div
          className="browser-context-menu"
          ref={contextMenuRef}
          role="menu"
          aria-label={tr('connections.connectionTypeFor', { name: contextMenu.profile.name })}
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onContextMenu={(event) => event.preventDefault()}
        >
          <button
            type="button"
            className="entry-context-action"
            role="menuitem"
            onClick={() => {
              setContextMenu(null)
              onConnect(contextMenu.profile, 'files')
            }}
          >
            <FolderOpen size={15} />
            {tr('common.fileManager')}
          </button>
          <button
            type="button"
            className="entry-context-action"
            role="menuitem"
            onClick={() => {
              setContextMenu(null)
              onConnect(contextMenu.profile, 'terminal')
            }}
          >
            <Terminal size={15} />
            {tr('settings.sshTerminal')}
          </button>
        </div>
      )}
    </div>
  )
}
