import { useLanguage } from '@/i18n'
import { type MessageValue, renderMessage, tr } from '@shared/i18n/messages'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ExternalLink, LoaderCircle, PanelBottom, PanelRight, RefreshCw, Terminal, X } from 'lucide-react'
import type { FileIdentity, ServerProfile } from '@shared/types'
import { connectFailureText, errorMessage } from '@/app-utils'
import TerminalPanel from '@/components/TerminalPanel'

export type SplitOrientation = 'bottom' | 'right'

interface SplitTerminalLayoutProps {
  open: boolean
  orientation: SplitOrientation
  active: boolean
  parentSessionId: string
  profile: ServerProfile | null
  currentPath: string
  fileIdentity?: FileIdentity
  copyOnSelect: boolean
  children: ReactNode
  onToggleOrientation: () => void
  onOpenFullTab: () => void
  onClose: () => void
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

/**
 * Hosts the file workspace alongside an optional resizable embedded SSH terminal pane
 * docked either at the bottom or to the right of the file list.
 * @param props Split state, parent file session metadata, child file browser, and callbacks.
 * @returns The file workspace with an optional embedded SSH terminal split pane.
 */
export function SplitTerminalLayout({
  open,
  orientation,
  active,
  parentSessionId,
  profile,
  currentPath,
  fileIdentity,
  copyOnSelect,
  children,
  onToggleOrientation,
  onOpenFullTab,
  onClose,
  onError,
}: SplitTerminalLayoutProps) {
  useLanguage()
  const containerRef = useRef<HTMLDivElement>(null)
  const [ratio, setRatio] = useState(readRatio)
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 })

  useLayoutEffect(() => {
    const node = containerRef.current
    if (!node) return
    setContainerSize({ width: node.clientWidth, height: node.clientHeight })
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      setContainerSize({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const updateRatio = (next: number) => {
    const clamped = Math.max(0.2, Math.min(0.72, next))
    setRatio(clamped)
    try {
      localStorage.setItem(STORAGE_KEY, String(clamped))
    } catch { /* ignore */ }
  }

  const axisSize = orientation === 'right' ? containerSize.width : containerSize.height
  const paneSize = axisSize > 0
    ? Math.max(orientation === 'right' ? 280 : 180, Math.min(axisSize - 220, Math.round(axisSize * ratio)))
    : undefined

  return (
    <div
      ref={containerRef}
      className={'split-terminal-layout' + (open ? ` split-open split-${orientation}` : '')}
    >
      <div className="split-file-region">{children}</div>
      {open && (
        <>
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
          <EmbeddedTerminalPane
            key={parentSessionId}
            parentSessionId={parentSessionId}
            profile={profile}
            initialPath={currentPath}
            fileIdentity={fileIdentity}
            active={active}
            orientation={orientation}
            paneSize={paneSize}
            copyOnSelect={copyOnSelect}
            onToggleOrientation={onToggleOrientation}
            onOpenFullTab={onOpenFullTab}
            onClose={onClose}
            onError={onError}
          />
        </>
      )}
    </div>
  )
}

interface EmbeddedTerminalPaneProps {
  parentSessionId: string
  profile: ServerProfile | null
  initialPath: string
  fileIdentity?: FileIdentity
  active: boolean
  orientation: SplitOrientation
  paneSize?: number
  copyOnSelect: boolean
  onToggleOrientation: () => void
  onOpenFullTab: () => void
  onClose: () => void
  onError: (message: MessageValue) => void
}

/**
 * Manages the lifecycle of a live SSH PTY channel embedded inside a file session tab.
 * @param props Parent file session metadata, dock orientation, and action callbacks.
 * @returns The docked SSH terminal panel with header controls.
 */
function EmbeddedTerminalPane({
  parentSessionId,
  profile,
  initialPath,
  fileIdentity,
  active,
  orientation,
  paneSize,
  copyOnSelect,
  onToggleOrientation,
  onOpenFullTab,
  onClose,
  onError,
}: EmbeddedTerminalPaneProps) {
  useLanguage()
  const [terminalSessionId] = useState(() => `split-${crypto.randomUUID()}`)
  const [status, setStatus] = useState<'connecting' | 'connected' | 'disconnected'>('connecting')
  const [error, setError] = useState<MessageValue | null>(null)
  const mountedRef = useRef(true)
  const profileId = profile?.id

  const connectEmbedded = useCallback(async () => {
    if (!profileId) return
    setStatus('connecting')
    setError(null)
    try {
      const rootSource = fileIdentity === 'sudo-root' ? parentSessionId : undefined
      const result = await window.remoteFiles.connect(
        terminalSessionId,
        profileId,
        'terminal',
        100,
        24,
        initialPath || '/',
        rootSource,
      )
      if (!mountedRef.current) {
        if (result.ok) void window.remoteFiles.disconnect(terminalSessionId).catch(() => {})
        return
      }
      if (result.ok) {
        setStatus('connected')
        setError(null)
      } else {
        setStatus('disconnected')
        setError(connectFailureText(result))
      }
    } catch (err) {
      if (!mountedRef.current) return
      setStatus('disconnected')
      setError(errorMessage(err))
    }
  }, [fileIdentity, initialPath, parentSessionId, profileId, terminalSessionId])

  useEffect(() => {
    mountedRef.current = true
    void connectEmbedded()
    const unsubscribeClosed = window.remoteFiles.onConnectionClosed((event) => {
      if (event.sessionId !== terminalSessionId || !mountedRef.current) return
      setStatus('disconnected')
      setError(event.message)
    })
    return () => {
      mountedRef.current = false
      unsubscribeClosed()
      void window.remoteFiles.disconnect(terminalSessionId).catch(() => {})
    }
  }, [connectEmbedded, terminalSessionId])

  const style = paneSize
    ? orientation === 'right'
      ? { width: paneSize }
      : { height: paneSize }
    : undefined

  return (
    <section
      className={'split-terminal-pane ' + orientation}
      style={style}
      aria-label={tr('connections.splitTerminal')}
    >
      <header className="split-terminal-header">
        <div className="split-terminal-title">
          <span className={'statusbar-dot ' + status} aria-hidden="true" />
          <Terminal size={13} aria-hidden="true" />
          <strong>{tr('connections.splitTerminal')}</strong>
          {profile && (
            <span className="split-terminal-host">
              {profile.username}@{profile.host}
            </span>
          )}
        </div>
        <div className="split-terminal-actions">
          {status === 'disconnected' && (
            <button
              type="button"
              className="icon-button subtle"
              title={tr('common.reconnect')}
              aria-label={tr('common.reconnect')}
              onClick={() => void connectEmbedded()}
            >
              <RefreshCw size={13} />
            </button>
          )}
          <button
            type="button"
            className="icon-button subtle"
            title={orientation === 'bottom' ? tr('connections.splitTerminalRight') : tr('connections.splitTerminalBottom')}
            aria-label={orientation === 'bottom' ? tr('connections.splitTerminalRight') : tr('connections.splitTerminalBottom')}
            onClick={onToggleOrientation}
          >
            {orientation === 'bottom' ? <PanelRight size={13} /> : <PanelBottom size={13} />}
          </button>
          <button
            type="button"
            className="icon-button subtle"
            title={tr('connections.openInNewTab')}
            aria-label={tr('connections.openInNewTab')}
            onClick={onOpenFullTab}
          >
            <ExternalLink size={13} />
          </button>
          <button
            type="button"
            className="icon-button subtle"
            title={tr('connections.closeSplitTerminal')}
            aria-label={tr('connections.closeSplitTerminal')}
            onClick={onClose}
          >
            <X size={13} />
          </button>
        </div>
      </header>
      {status !== 'connected' && (
        <div className={'terminal-session-notice ' + status}>
          {status === 'connecting' && <LoaderCircle className="spin" size={13} />}
          <span>{error ? renderMessage(error) : tr('connections.connectingToSshTerminal')}</span>
          {status === 'disconnected' && (
            <button type="button" className="text-button" onClick={() => void connectEmbedded()}>
              {tr('common.reconnect')}
            </button>
          )}
        </div>
      )}
      <TerminalPanel
        sessionId={terminalSessionId}
        active={active}
        connected={status === 'connected'}
        copyOnSelect={copyOnSelect}
        onError={onError}
      />
    </section>
  )
}
