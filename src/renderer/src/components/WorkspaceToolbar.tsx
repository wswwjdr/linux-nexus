import { useLanguage } from '@/i18n'
import { tr } from '@shared/i18n/messages'
import {
  Bot,
  Cloud,
  FileUp,
  FolderOpen,
  FolderUp,
  LoaderCircle,
  PanelBottom,
  PanelRight,
  RefreshCw,
  Search,
  Shield,
  Terminal,
} from 'lucide-react'
import type { PerformanceMonitorState, PerformanceThresholds, ServerProfile, SplitTerminalOrientation } from '@shared/types'
import type { AssistantTurn } from '@shared/types/assistant'
import type { SessionTab } from '@/app-types'
import type { useFileTasks } from '@/hooks/useFileTasks'
import FileTaskCenter from '@/components/FileTaskCenter'
import PerformanceMonitor from '@/components/PerformanceMonitor'

interface WorkspaceToolbarProps {
  activeSession: SessionTab | null
  connectedProfile: ServerProfile | null
  connectedProfileId: string | null
  connectedSessionId: string | null
  loading: boolean
  searchOpen: boolean
  assistantOpen: boolean
  assistantStatus?: AssistantTurn['status'] | 'question' | 'pending'
  splitTerminalOpen: boolean
  splitTerminalOrientation: SplitTerminalOrientation
  rootRequest: {
    sessionId: string
    phase: 'entering' | 'password' | 'verifying' | 'leaving'
  } | null
  fileTasks: ReturnType<typeof useFileTasks>
  performanceState: PerformanceMonitorState | null
  performanceHistory?: { cpu: number[]; memory: number[]; disk: number[] }
  performanceThresholds: PerformanceThresholds
  performancePanelOpen: boolean
  onPerformancePanelOpenChange: (open: boolean) => void
  onPerformanceEnabledChange: (enabled: boolean) => void
  onRefreshPerformance: () => void
  onToggleRoot: () => void
  onToggleSearch: () => void
  onToggleAssistant: () => void
  onToggleSplitTerminal: () => void
  onOpenTerminalTab: () => void
  onOpenFileForProfile: () => void
  onUploadFiles: () => void
  onUploadFolder: () => void
  onRefreshDirectory: () => void
  onReconnect: () => void
}

/**
 * Renders the context-aware workspace toolbar directly below the integrated titlebar.
 * Hidden on the Home Server Console so the dashboard owns the full vertical viewport.
 * @param props Active session metadata, telemetry state, and workspace action callbacks.
 * @returns The workspace toolbar for connected or reconnecting sessions, or null on Home.
 */
export default function WorkspaceToolbar({
  activeSession,
  connectedProfile,
  connectedProfileId,
  connectedSessionId,
  loading,
  searchOpen,
  assistantOpen,
  assistantStatus,
  splitTerminalOpen,
  splitTerminalOrientation,
  rootRequest,
  fileTasks,
  performanceState,
  performanceHistory,
  performanceThresholds,
  performancePanelOpen,
  onPerformancePanelOpenChange,
  onPerformanceEnabledChange,
  onRefreshPerformance,
  onToggleRoot,
  onToggleSearch,
  onToggleAssistant,
  onToggleSplitTerminal,
  onOpenTerminalTab,
  onOpenFileForProfile,
  onUploadFiles,
  onUploadFolder,
  onRefreshDirectory,
  onReconnect,
}: WorkspaceToolbarProps) {
  useLanguage()
  if (!activeSession) return null

  return (
    <div className="topbar" role="toolbar" aria-label={tr('connections.sessionActions')}>
      <div className="topbar-left">
        {connectedProfile && (
          <span className="connected-host">
            {connectedProfile.color && (
              <span
                className="group-color-dot"
                style={{ background: `var(--group-${connectedProfile.color})` }}
                aria-hidden="true"
              />
            )}
            <Cloud size={13} aria-hidden="true" />
            <span>{connectedProfile.username}@{connectedProfile.host}</span>
          </span>
        )}
        {activeSession.status !== 'connected' && (
          <span className={'active-session-status ' + activeSession.status}>
            {activeSession.status === 'connecting'
              ? tr('common.connecting')
              : activeSession.status === 'awaiting-trust'
                ? tr('common.awaitingFingerprintVerification')
                : tr('common.disconnected')}
          </span>
        )}
        {activeSession.kind === 'files' && connectedSessionId && (
          activeSession.fileIdentity === 'root-login' ? (
            <span className="file-root-identity" role="status">
              <Shield size={13} aria-hidden="true" />
              {tr('common.rootLogin')}
            </span>
          ) : (
            <button
              type="button"
              className={'text-button' + (activeSession.fileIdentity === 'sudo-root' ? ' file-root-identity' : '')}
              disabled={
                (rootRequest !== null && !(rootRequest.phase === 'entering' && rootRequest.sessionId === connectedSessionId))
                || (fileTasks.hasActiveTransfers && !(rootRequest?.phase === 'entering' && rootRequest.sessionId === connectedSessionId))
              }
              title={fileTasks.hasActiveTransfers ? tr('tasks.cannotSwitchIdentityTooltip') : undefined}
              onClick={onToggleRoot}
            >
              <Shield size={14} />
              {rootRequest?.sessionId === connectedSessionId && rootRequest.phase === 'entering'
                ? tr('common.cancelElevation')
                : rootRequest?.sessionId === connectedSessionId && rootRequest.phase === 'leaving'
                  ? tr('common.leavingRootMode')
                  : activeSession.fileIdentity === 'sudo-root'
                    ? tr('common.leaveRootMode')
                    : tr('common.enterRootMode')}
            </button>
          )
        )}
      </div>

      <div className="topbar-actions">
        {connectedProfileId && (
          <>
            <FileTaskCenter
              tasks={fileTasks.serverTasks}
              overallPercent={fileTasks.overallPercent}
              totalBytesPerSecond={fileTasks.totalBytesPerSecond}
              estimatedRemainingSeconds={fileTasks.estimatedRemainingSeconds}
              hasUnseenCompletion={fileTasks.hasUnseenCompletion}
              open={fileTasks.panelOpen}
              expandedFolderIds={fileTasks.expandedFolderIds}
              childrenByTaskId={fileTasks.childrenByTaskId}
              onOpenChange={fileTasks.setPanelOpen}
              onCancel={fileTasks.cancelTask}
              onCancelChild={fileTasks.cancelChild}
              onCancelAll={fileTasks.cancelAllTasks}
              onToggleFolderChildren={fileTasks.toggleFolderChildren}
              onRevealLocal={fileTasks.revealLocalTarget}
              onDismiss={fileTasks.dismissTask}
              onClearFinished={fileTasks.clearFinishedTasks}
            />
            <PerformanceMonitor
              state={performanceState}
              history={performanceHistory}
              thresholds={performanceThresholds}
              open={performancePanelOpen}
              onOpenChange={onPerformancePanelOpenChange}
              onEnabledChange={onPerformanceEnabledChange}
              onRefresh={onRefreshPerformance}
            />
            <span className="topbar-separator" aria-hidden="true" />
          </>
        )}

        {activeSession.kind === 'files' && connectedSessionId ? (
          <>
            <button
              type="button"
              className="icon-button toolbar-button"
              title={tr('common.searchFiles')}
              aria-label={tr('common.searchFiles')}
              aria-haspopup="dialog"
              aria-expanded={searchOpen}
              onClick={onToggleSearch}
            >
              <Search size={15} />
            </button>
            <button
              type="button"
              className="icon-button toolbar-button"
              title={tr('connections.toggleSplitTerminal')}
              aria-label={tr('connections.toggleSplitTerminal')}
              aria-pressed={splitTerminalOpen}
              disabled={rootRequest?.sessionId === connectedSessionId}
              onClick={onToggleSplitTerminal}
            >
              {splitTerminalOrientation === 'right' ? <PanelRight size={15} /> : <PanelBottom size={15} />}
            </button>
            <button
              type="button"
              className="icon-button toolbar-button"
              title={tr('common.newSshTerminal')}
              aria-label={tr('common.newSshTerminal')}
              disabled={rootRequest?.sessionId === connectedSessionId}
              onClick={onOpenTerminalTab}
            >
              <Terminal size={15} />
            </button>
            <button
              type="button"
              className="toolbar-ai-button"
              title={tr(assistantStatus ? `assistant.${assistantStatus}` : 'assistant.title')}
              aria-label={tr('assistant.title')}
              aria-pressed={assistantOpen}
              onClick={onToggleAssistant}
            >
              {assistantStatus ? <LoaderCircle className="spin" size={14} /> : <Bot size={14} />}
              <span>{tr('assistant.title')}</span>
            </button>
            <button
              type="button"
              className="toolbar-cta-button upload-button"
              title={tr('common.uploadFilesToTheCurrentDirectory')}
              aria-label={tr('common.uploadFilesToTheCurrentDirectory')}
              onClick={onUploadFiles}
            >
              <FileUp size={14} />
              <span>{tr('common.uploadFiles')}</span>
            </button>
            <button
              type="button"
              className="icon-button toolbar-button upload-button"
              title={tr('common.uploadAFolderToTheCurrentDirectory')}
              aria-label={tr('common.uploadAFolderToTheCurrentDirectory')}
              onClick={onUploadFolder}
            >
              <FolderUp size={15} />
            </button>
            <button
              type="button"
              className="icon-button toolbar-button"
              title={tr('common.refreshDirectoryF5')}
              aria-label={tr('common.refreshDirectory')}
              aria-keyshortcuts="F5"
              disabled={loading}
              onClick={onRefreshDirectory}
            >
              <RefreshCw className={loading ? 'spin' : ''} size={15} />
            </button>
          </>
        ) : activeSession.kind === 'terminal' && connectedSessionId ? (
          <button type="button" className="text-button" onClick={onOpenFileForProfile}>
            <FolderOpen size={14} />
            {tr('common.fileManager')}
          </button>
        ) : activeSession.status === 'disconnected' ? (
          <button type="button" className="text-button" onClick={onReconnect}>
            <RefreshCw size={14} />
            {tr('common.reconnect')}
          </button>
        ) : activeSession.status === 'connecting' ? (
          <LoaderCircle className="spin" size={16} />
        ) : null}
      </div>
    </div>
  )
}
