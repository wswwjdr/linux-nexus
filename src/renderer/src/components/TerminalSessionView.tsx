import { renderMessage, tr, type MessageValue } from '@shared/i18n/messages'
import { useLanguage } from '@/i18n'
import { LoaderCircle } from 'lucide-react'
import type { SessionTab } from '@/app-types'
import TerminalPanel from './TerminalPanel'

interface TerminalSessionViewProps {
  session: SessionTab
  active: boolean
  copyOnSelect: boolean
  onReconnect: (sessionId: string) => void
  onError: (message: MessageValue) => void
}

/**
 * Renders the shared SSH terminal status notice bar (connecting, awaiting host-key verification,
 * or disconnected with reconnect action) above the live xterm panel.
 * Shared by standalone SSH terminal tabs and file-pane split terminals.
 * @param props Terminal session state, visibility/focus flag, copy preference, and callbacks.
 * @returns The unified terminal notice bar and PTY viewport.
 */
export default function TerminalSessionView({
  session,
  active,
  copyOnSelect,
  onReconnect,
  onError,
}: TerminalSessionViewProps) {
  useLanguage()

  return (
    <>
      {session.status !== 'connected' && (
        <div className={'terminal-session-notice ' + session.status}>
          {session.status === 'connecting' && <LoaderCircle className="spin" size={13} />}
          <span>
            {renderMessage(
              session.error ?? (session.status === 'connecting'
                ? tr('connections.connectingToSshTerminal')
                : tr('connections.awaitingServerFingerprintVerification')),
            )}
          </span>
          {session.status === 'disconnected' && (
            <button type="button" className="text-button" onClick={() => onReconnect(session.id)}>
              {tr('common.reconnect')}
            </button>
          )}
        </div>
      )}
      <TerminalPanel
        sessionId={session.id}
        active={active}
        connected={session.status === 'connected'}
        copyOnSelect={copyOnSelect}
        onError={onError}
      />
    </>
  )
}
