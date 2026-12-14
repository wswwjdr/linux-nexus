import { useLanguage } from '@/i18n'
import { type MessageValue, tr } from '@shared/i18n/messages'
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { PanelBottom, PanelRight, RefreshCw, Shield, Terminal, User, X } from 'lucide-react'
import type { FileIdentity, ServerProfile, SplitTerminalOrientation } from '@shared/types'
import type { SessionTab } from '@/app-types'
import TerminalSessionView from '@/components/TerminalSessionView'

export interface SplitTerminalPaneEntry {
  hostSessionId: string
  session: SessionTab
  profile: ServerProfile | null
  orientation: SplitTerminalOrientation
  active: boolean
  identityMismatch: boolean
  onToggleOrientation: () => void
  onClose: () => void
}

interface SplitTerminalLayoutProps {
  activeHostSessionId: string | null
  panes: SplitTerminalPaneEntry[]
  copyOnSelect: boolean
  children: ReactNode
  onReconnect: (sessionId: string) => void
  onError: (message: MessageValue) => void
}

const STORAGE_KEY = 'linux-nexus:split-terminal-ratio'

/** Reads the saved split ratio for the embedded terminal pane. */
function readRatio(): number {
  try {
    const parsed = Number(localStorage.getItem(STORAGE_KEY))
    if (Number.isFinite(parsed) && parsed >= 0.2 && parsed <= 0.72) return parsed
  } catch { /* ignore */ }
  return 0.38
}

/** Formats the display label for a session's effective login identity. */
function formatIdentityLabel(identity: FileIdentity, username: string): string {
  if (identity === 'sudo-root') return 'sudo root'
  if (identity === 'root-login') return tr('common.rootLogin')
  return username
}

/**
 * Hosts the file workspace alongside persistent resizable embedded SSH terminal panes.
 * Keeps every open split terminal mounted across session tab switches so its PTY and output
 * remain alive, while delegating connection lifecycle and rendering to the shared terminal stack.
 * @param props Active host file session id, open split terminal entries, child file browser, and callbacks.
 * @returns The file workspace with persistent docked SSH terminal panes.
 */
export function SplitTerminalLayout({
  activeHostSessionId,
  panes,
  copyOnSelect,
  children,
  onReconnect,
  onError,
}: SplitTerminalLayoutProps) {
  useLanguage()
  const containerRef = useRef<HTMLDivElement>(null)
  const [ratio, setRatio] = useState(readRatio)
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 })

  const syncContainerSize = useCallback(() => {
    const node = containerRef.current
    if (!node) return
    const width = node.clientWidth
    const height = node.clientHeight
    setContainerSize((current) => (current.width === width && current.height === height ? current : { width, height }))
  }, [])

  useLayoutEffect(() => {
    const node = containerRef.current
    if (!node) return
    syncContainerSize()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width
      const height = entry.contentRect.height
      setContainerSize((current) => (current.width === width && current.height === height ? current : { width, height }))
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [syncContainerSize])

  useLayoutEffect(() => {
    syncContainerSize()
  }, [activeHostSessionId, syncContainerSize])

  const updateRatio = (next: number) => {
    const clamped = Math.max(0.2, Math.min(0.72, next))
    setRatio(clamped)
    try {
      localStorage.setItem(STORAGE_KEY, String(clamped))
    } catch { /* ignore */ }
  }

  const activePane = activeHostSessionId
    ? panes.find((pane) => pane.hostSessionId === activeHostSessionId) ?? null
    : null
  const open = Boolean(activePane)
  const orientation: SplitTerminalOrientation = activePane?.orientation ?? 'bottom'

  return (
    <div
      ref={containerRef}
      className={'split-terminal-layout' + (open ? ` split-open split-${orientation}` : '')}
    >
      <div className="split-file-region">{children}</div>
      {open && (
        <div
          className={'split-terminal-divider ' + orientation}
          role="separator"
          aria-orientation={orientation === 'right' ? 'vertical' : 'horizontal'}
          aria-label={tr('connections.resizeSplitTerminal')}
          tabIndex={0}
          onKeyDown={(event) => {
            const step = 0.04
            if (orientation === 'right' && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
              event.preventDefault()
              updateRatio(ratio + (event.key === 'ArrowLeft' ? step : -step))
            } else if (orientation === 'bottom' && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
              event.preventDefault()
              updateRatio(ratio + (event.key === 'ArrowUp' ? step : -step))
            }
          }}
          onPointerDown={(event) => {
            if (event.button !== 0) return
            event.currentTarget.setPointerCapture(event.pointerId)
            event.preventDefault()
          }}
          onPointerMove={(event) => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId) || !containerRef.current) return
            const bounds = containerRef.current.getBoundingClientRect()
            if (orientation === 'right') {
              updateRatio((bounds.right - event.clientX) / Math.max(1, bounds.width))
            } else {
              updateRatio((bounds.bottom - event.clientY) / Math.max(1, bounds.height))
            }
          }}
        />
      )}
      {panes.map((pane) => {
        const visible = pane.hostSessionId === activeHostSessionId
        const axisSize = pane.orientation === 'right' ? containerSize.width : containerSize.height
        const paneSize = axisSize > 0
          ? Math.max(pane.orientation === 'right' ? 280 : 180, Math.min(axisSize - 220, Math.round(axisSize * ratio)))
          : undefined
        const style = paneSize
          ? pane.orientation === 'right'
            ? { width: paneSize }
            : { height: paneSize }
          : undefined
        const terminalIdentity: FileIdentity = pane.session.terminalIdentity ?? 'login'
        const identityLabel = formatIdentityLabel(terminalIdentity, pane.profile?.username ?? '')
        const isElevated = terminalIdentity === 'sudo-root' || terminalIdentity === 'root-login'

        return (
          <section
            key={pane.session.id}
            className={'split-terminal-pane ' + pane.orientation}
            style={style}
            hidden={!visible}
            aria-label={tr('connections.splitTerminal')}
          >
            <header className="split-terminal-header">
              <div className="split-terminal-title">
                <span className={'statusbar-dot ' + pane.session.status} aria-hidden="true" />
                <Terminal size={13} aria-hidden="true" />
                <strong>{tr('connections.splitTerminal')}</strong>
                {pane.profile && (
                  <span className="split-terminal-host">
                    {pane.profile.username}@{pane.profile.host}
                  </span>
                )}
                {pane.identityMismatch && identityLabel && (
                  <span
                    className={'identity-badge ' + (isElevated ? 'elevated' : 'login')}
                    role="status"
                    title={tr('connections.terminalIdentityDiffersTooltip', { identity: identityLabel })}
                  >
                    {isElevated ? <Shield size={11} aria-hidden="true" /> : <User size={11} aria-hidden="true" />}
                    {tr('connections.terminalIdentityBadge', { identity: identityLabel })}
                  </span>
                )}
              </div>
              <div className="split-terminal-actions">
                {pane.session.status === 'disconnected' && (
                  <button
                    type="button"
                    className="icon-button subtle"
                    title={tr('common.reconnect')}
                    aria-label={tr('common.reconnect')}
                    onClick={() => onReconnect(pane.session.id)}
                  >
                    <RefreshCw size={13} />
                  </button>
                )}
                <button
                  type="button"
                  className="icon-button subtle"
                  title={pane.orientation === 'bottom' ? tr('connections.splitTerminalRight') : tr('connections.splitTerminalBottom')}
                  aria-label={pane.orientation === 'bottom' ? tr('connections.splitTerminalRight') : tr('connections.splitTerminalBottom')}
                  onClick={pane.onToggleOrientation}
                >
                  {pane.orientation === 'bottom' ? <PanelRight size={13} /> : <PanelBottom size={13} />}
                </button>
                <button
                  type="button"
                  className="icon-button subtle"
                  title={tr('connections.closeSplitTerminal')}
                  aria-label={tr('connections.closeSplitTerminal')}
                  onClick={pane.onClose}
                >
                  <X size={13} />
                </button>
              </div>
            </header>
            <TerminalSessionView
              session={pane.session}
              active={visible && pane.active}
              copyOnSelect={copyOnSelect}
              onReconnect={onReconnect}
              onError={onError}
            />
          </section>
        )
      })}
    </div>
  )
}
