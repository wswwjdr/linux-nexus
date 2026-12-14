import { useLanguage } from '@/i18n'
import { tr } from '@shared/i18n/messages'
import { Shield } from 'lucide-react'
import type { ServerProfile } from '@shared/types'
import type { SessionTab } from '@/app-types'

interface StatusBarProps {
  activeSession: SessionTab | null
  connectedProfile: ServerProfile | null
  totalServers: number
  openSessionCount: number
  entryCount: number
  selectedCount: number
}

/**
 * Renders the compact bottom status strip showing connection telemetry,
 * root identity, and current directory selection counts.
 * @param props Active session, server profile, and count summaries.
 * @returns The bottom status bar.
 */
export default function StatusBar({
  activeSession,
  connectedProfile,
  totalServers,
  openSessionCount,
  entryCount,
  selectedCount,
}: StatusBarProps) {
  useLanguage()

  if (!activeSession) {
    return (
      <footer className="app-statusbar" role="status">
        <div className="statusbar-left">
          <span className="statusbar-item">
            <span className="statusbar-dot connected" aria-hidden="true" />
            <span>{tr('connections.serverConsole')}</span>
          </span>
          <span className="statusbar-sep" aria-hidden="true" />
          <span className="statusbar-item">{tr('settings.server')} · {totalServers}</span>
        </div>
        <div className="statusbar-right">
          {openSessionCount > 0 && (
            <span className="statusbar-pill accent">
              {tr('connections.activeSessions', { count: openSessionCount })}
            </span>
          )}
          <span className="statusbar-item">SSH</span>
        </div>
      </footer>
    )
  }

  const statusText = activeSession.status === 'connected'
    ? tr('connections.connectedStatus')
    : activeSession.status === 'connecting'
      ? tr('common.connecting')
      : activeSession.status === 'awaiting-trust'
        ? tr('common.awaitingFingerprintVerification')
        : tr('common.disconnected')

  const isElevated = activeSession.kind === 'files'
    && (activeSession.fileIdentity === 'root-login' || activeSession.fileIdentity === 'sudo-root')

  return (
    <footer className="app-statusbar" role="status">
      <div className="statusbar-left">
        <span className="statusbar-item">
          <span className={'statusbar-dot ' + activeSession.status} aria-hidden="true" />
          {connectedProfile && (
            <span className="statusbar-mono">
              {connectedProfile.username}@{connectedProfile.host}:{connectedProfile.port}
            </span>
          )}
          <span>· {statusText}</span>
        </span>
        {connectedProfile?.group && (
          <>
            <span className="statusbar-sep" aria-hidden="true" />
            <span className="statusbar-item">
              <span
                className="group-color-dot"
                style={{ background: `var(--group-${connectedProfile.color ?? 'indigo'})` }}
                aria-hidden="true"
              />
              {connectedProfile.group}
            </span>
          </>
        )}
        {isElevated && (
          <span className="statusbar-pill warning">
            <Shield size={10} aria-hidden="true" />
            {activeSession.fileIdentity === 'root-login' ? tr('common.rootLogin') : 'sudo root'}
          </span>
        )}
      </div>

      <div className="statusbar-right">
        {activeSession.kind === 'files' && activeSession.status === 'connected' && (
          <>
            <span className="statusbar-item">{tr('files.entryCount', { count: entryCount })}</span>
            {selectedCount > 0 && (
              <>
                <span className="statusbar-sep" aria-hidden="true" />
                <span className="statusbar-pill accent">
                  {tr('connections.selectedCount', { count: selectedCount })}
                </span>
              </>
            )}
            <span className="statusbar-sep" aria-hidden="true" />
            <span className="statusbar-item">
              {activeSession.viewMode === 'details' ? tr('settings.details') : tr('settings.iconView')}
            </span>
          </>
        )}
        {activeSession.kind === 'terminal' && (
          <span className="statusbar-item">{tr('settings.sshTerminal')}</span>
        )}
      </div>
    </footer>
  )
}
