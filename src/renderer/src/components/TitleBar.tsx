import { useLanguage } from '@/i18n'
import { tr } from '@shared/i18n/messages'
import { FilePenLine, House, Keyboard, Settings } from 'lucide-react'
import type { ServerProfile } from '@shared/types'
import type { SessionTab } from '@/app-types'
import SessionTabBar from '@/features/sessions/SessionTabBar'
import type { useSessionOperations } from '@/features/sessions/useSessionOperations'

interface TitleBarProps {
  sessions: SessionTab[]
  profiles: ServerProfile[]
  activeSessionId: string | null
  localEditsCount: number
  hasLocalEditConflict: boolean
  hasModifiedLocalEdit: boolean
  sessionActions: Pick<ReturnType<typeof useSessionOperations>,
    'closeSession' | 'activateSession' | 'openSessionContextMenu' | 'handleSessionTabContextMenuKeyDown' | 'reorderSession'>
  onGoHome: () => void
  onOpenNewSession: () => void
  onOpenLocalEdits: () => void
  onOpenShortcutGuide: () => void
  onOpenSettings: () => void
}

/**
 * Renders the integrated custom window titlebar fusing the brand home trigger,
 * live session tabs, and global utility actions alongside Windows caption controls.
 * @param props Active sessions, server profiles, indicator flags, and navigation callbacks.
 * @returns The integrated application titlebar.
 */
export default function TitleBar({
  sessions,
  profiles,
  activeSessionId,
  localEditsCount,
  hasLocalEditConflict,
  hasModifiedLocalEdit,
  sessionActions,
  onGoHome,
  onOpenNewSession,
  onOpenLocalEdits,
  onOpenShortcutGuide,
  onOpenSettings,
}: TitleBarProps) {
  useLanguage()
  const isHome = activeSessionId === null

  return (
    <header className="app-titlebar">
      <div className="titlebar-leading">
        <button
          type="button"
          className={'titlebar-brand' + (isHome ? ' active' : '')}
          title={tr('common.home')}
          aria-label={tr('common.home')}
          aria-current={isHome ? 'page' : undefined}
          onClick={onGoHome}
        >
          <span className="titlebar-brand-mark" aria-hidden="true">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
              <path d="M3 12.5V3.5L8 8L13 3.5V12.5" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
              <circle cx="8" cy="12" r="1.4" fill="currentColor" />
            </svg>
          </span>
          <span className="titlebar-brand-label">Linux Nexus</span>
        </button>
        <button
          type="button"
          className={'titlebar-icon-btn' + (isHome ? ' active' : '')}
          title={tr('common.home')}
          aria-label={tr('common.home')}
          disabled={isHome}
          onClick={onGoHome}
        >
          <House size={15} />
        </button>
        <span className="titlebar-divider" aria-hidden="true" />
      </div>

      <div className="titlebar-tabs-zone">
        <SessionTabBar
          sessions={sessions}
          profiles={profiles}
          activeSessionId={activeSessionId}
          actions={sessionActions}
          onAdd={onOpenNewSession}
        />
      </div>

      <div className="titlebar-trailing">
        {localEditsCount > 0 && (
          <button
            type="button"
            className="titlebar-icon-btn local-edits-button"
            title={tr('localEdit.title')}
            aria-label={tr('localEdit.title')}
            onClick={onOpenLocalEdits}
          >
            <FilePenLine size={15} />
            {(hasLocalEditConflict || hasModifiedLocalEdit) && (
              <span className={hasLocalEditConflict ? 'local-edits-indicator conflict' : 'local-edits-indicator'} />
            )}
          </button>
        )}
        <button
          type="button"
          className="titlebar-icon-btn"
          title={tr('common.keyboardShortcuts')}
          aria-label={tr('common.keyboardShortcuts')}
          onClick={onOpenShortcutGuide}
        >
          <Keyboard size={15} />
        </button>
        <button
          type="button"
          className="titlebar-icon-btn"
          title={tr('common.settings')}
          aria-label={tr('common.settings')}
          onClick={onOpenSettings}
        >
          <Settings size={15} />
        </button>
      </div>
    </header>
  )
}
