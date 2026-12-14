import { renderMessage, tr } from '@shared/i18n/messages'
import { useLanguage } from '@/i18n'
import type { ComponentProps, RefObject } from 'react'
import { AssistantSplit } from '../files/AssistantSplit'
import { SplitTerminalLayout, type SplitTerminalPaneEntry } from '../files/SplitTerminalPane'
import { Cloud, Copy, LoaderCircle } from 'lucide-react'
import FileBrowser from '../files/FileBrowser'
import FileSessionWorkspace from '../files/FileSessionWorkspace'
import FileContextMenu from '../files/FileContextMenu'
import ServerList from '../../components/ServerList'
import FileTaskCenterPanel from '../../components/FileTaskCenterPanel'
import TerminalSessionView from '../../components/TerminalSessionView'
import type { FileTaskSnapshot, FileTypeExtensions, PasteStrategy, RemoteEntry, ServerProfile, SplitTerminalOrientation, TransferChildSnapshot } from '@shared/types'
import type { RemoteClipboardState } from '../files/FileClipboardBar'
import type {
  BrowserContextMenu,
  FileViewMode,
  ScriptExecutionDialogState,
  SessionContextMenuState,
  SessionTab,
  SortColumn,
} from '../../app-types'
import type { useSessionOperations } from './useSessionOperations'
import type { useRemoteOperations } from '../remote-files/useRemoteOperations'
import type { ScriptCommandDialog } from '../files/useScriptExecution'

type FileBrowserProps = ComponentProps<typeof FileBrowser>
type FileWorkspaceProps = ComponentProps<typeof FileSessionWorkspace>
type ServerListProps = ComponentProps<typeof ServerList>
type TerminalViewProps = ComponentProps<typeof TerminalSessionView>
type SessionOperations = ReturnType<typeof useSessionOperations>
type RemoteOperations = ReturnType<typeof useRemoteOperations>

interface SessionWorkspaceState {
  sessions: SessionTab[]
  profiles: ServerProfile[]
  offlineProfiles: ServerListProps['profiles']
  activeSessionCounts: Record<string, number>
  activeSession: SessionTab | null
  activeSessionId: string | null
  connectedSessionId: string | null
  currentPath: string
  entries: RemoteEntry[]
  loading: boolean
  viewMode: FileViewMode
  breadcrumbs: Array<{ label: string; path: string }>
  sort: SessionTab['sort']
  sortedEntries: RemoteEntry[]
  clipboard: RemoteClipboardState | null
  canPasteRemote: boolean
  cutPaths: ReadonlySet<string>
  highlightedPath: string | null
  sessionContextMenu: SessionContextMenuState | null
  browserContextMenu: BrowserContextMenu | null
  searchOpenSessionIds: Set<string>
  entryPropertiesSessionId: string | null
  scriptCommandDialogs: ReadonlyMap<string, ScriptCommandDialog>
  scriptExecutionDialogs: ReadonlyMap<string, ScriptExecutionDialogState>
  fileTypeExtensions: FileTypeExtensions
  sshCopyOnSelect: boolean
  splitTerminalDefaultOrientation: SplitTerminalOrientation
  fileTasks: FileTaskSnapshot[]
  taskPanelOpen: boolean
  expandedFolderIds: string[]
  childrenByTaskId: Record<string, TransferChildSnapshot[]>
}

interface SessionWorkspaceActions {
  sessions: Pick<SessionOperations,
    'closeSession' | 'closeSplitTerminal' | 'openSessionContextMenu' | 'handleSessionTabContextMenuKeyDown' | 'duplicateSession' | 'reorderSession' | 'activateSession' | 'reconnectSession' | 'navigate'>
  remoteFiles: Pick<RemoteOperations,
    'requestRemoteEntriesDeletion' | 'beginRemoteMove' | 'extractRemoteArchive' | 'removeClipboardItem' | 'clearRemoteClipboard'> & {
      pasteCurrentDirectory: (strategy: PasteStrategy) => void
    }
  browser: Pick<FileBrowserProps,
    'onOpenFile' | 'onOpenEntryContextMenu' | 'onOpenDirectoryContextMenu' | 'onDropUpload' | 'onError'>
  serverList: Pick<ServerListProps, 'onAdd' | 'onConnect' | 'onEdit' | 'onSetPinned' | 'onDelete'>
  terminal: {
    onReconnect: SessionOperations['reconnectSession']
    onError: TerminalViewProps['onError']
  }
  fileWorkspace: Pick<FileWorkspaceProps,
    'showToast' | 'onSearchOpenChange' | 'onWorkspaceOpenChange' | 'onBlockingChange'
    | 'onRegisterWorkspaceActions' | 'onCloseScriptCommand' | 'onUpdateScriptCommand'
    | 'onSubmitScriptCommand' | 'onCloseScriptExecution' | 'onStopScriptExecution'
    | 'onMenuAction' | 'onOpenExternalLink' | 'onAddAssistantSelection'>
  loadDirectory: (sessionId: string, remotePath: string) => Promise<boolean>
  onMinimizeTaskPanel: () => void
  onCancelTask: (taskId: string) => void
  onCancelTaskChild: (taskId: string, childId: string) => void
  onCancelAllTasks: () => void
  onToggleFolderChildren: (taskId: string) => void
  onDismissTask: (taskId: string) => void
  onClearFinishedTasks: () => void
  onCloseBrowserContextMenu: () => void
  patchSession: (sessionId: string, patch: Partial<SessionTab>) => void
  toggleSort: (column: SortColumn) => void
}

interface SessionWorkspaceViewProps {
  assistant?: ComponentProps<typeof AssistantSplit>['assistant']
  state: SessionWorkspaceState
  actions: SessionWorkspaceActions
  sessionContextMenuRef: RefObject<HTMLDivElement | null>
  contextMenuAnchorRef: RefObject<HTMLElement | null>
}

/**
 * Displays the active session workspace (Server Console, File Browser with optional Split Terminal
 * and AI Assistant, or full SSH Terminal), plus docked task center and context menus.
 * @param props Workspace state, actions, optional assistant renderer, and menu refs.
 * @returns The active workspace content area.
 */
export default function SessionWorkspaceView(props: SessionWorkspaceViewProps) {
  useLanguage()
  const { state, actions, sessionContextMenuRef, contextMenuAnchorRef } = props
  const {
    sessions, profiles, offlineProfiles, activeSessionCounts, activeSession, activeSessionId,
    connectedSessionId, currentPath, entries, loading, viewMode, breadcrumbs,
    sort, sortedEntries, clipboard, canPasteRemote, cutPaths, highlightedPath,
    sessionContextMenu, browserContextMenu, searchOpenSessionIds,
    scriptCommandDialogs, scriptExecutionDialogs, fileTypeExtensions, sshCopyOnSelect,
    splitTerminalDefaultOrientation,
    fileTasks, taskPanelOpen, expandedFolderIds, childrenByTaskId,
  } = state
  const { duplicateSession, reconnectSession, closeSplitTerminal, navigate } = actions.sessions
  const {
    requestRemoteEntriesDeletion,
    beginRemoteMove,
    pasteCurrentDirectory,
    removeClipboardItem,
    clearRemoteClipboard,
  } = actions.remoteFiles
  const {
    onOpenEntryContextMenu: openEntryContextMenu,
    onOpenDirectoryContextMenu: openDirectoryContextMenu,
    onDropUpload: uploadDroppedEntries,
    onError,
  } = actions.browser
  const { onAdd, onConnect, onEdit, onSetPinned, onDelete } = actions.serverList
  const {
    showToast,
    onSearchOpenChange: setSearchOpen,
    onWorkspaceOpenChange: setWorkspaceOpen,
    onBlockingChange: setWorkspaceBlocking,
    onRegisterWorkspaceActions: registerWorkspaceActions,
    onCloseScriptCommand,
    onUpdateScriptCommand,
    onSubmitScriptCommand,
    onCloseScriptExecution,
    onStopScriptExecution,
    onMenuAction: dispatchFileMenuAction,
    onOpenExternalLink,
  } = actions.fileWorkspace
  const {
    onMinimizeTaskPanel,
    onCancelTask,
    onCancelTaskChild,
    onCancelAllTasks,
    onToggleFolderChildren,
    onDismissTask,
    onClearFinishedTasks,
    onCloseBrowserContextMenu,
    toggleSort,
    patchSession,
  } = actions
  const reportTerminalError = actions.terminal.onError
  const activeFilesSession = activeSession?.kind === 'files' && connectedSessionId ? activeSession : null
  const splitTerminalPanes: SplitTerminalPaneEntry[] = sessions
    .filter((session) => session.kind === 'terminal' && Boolean(session.hostSessionId))
    .flatMap((terminalSession) => {
      const host = sessions.find((candidate) => candidate.id === terminalSession.hostSessionId && candidate.kind === 'files')
      if (!host) return []
      const orientation = host.splitTerminalOrientation ?? splitTerminalDefaultOrientation
      const hostIdentity = host.fileIdentity ?? 'login'
      const terminalIdentity = terminalSession.terminalIdentity ?? 'login'
      const identityMismatch = host.status === 'connected' && hostIdentity !== terminalIdentity
      return [{
        hostSessionId: host.id,
        session: terminalSession,
        profile: profiles.find((candidate) => candidate.id === host.profileId) ?? null,
        orientation,
        active: activeSessionId === host.id && host.status === 'connected',
        identityMismatch,
        onToggleOrientation: () => patchSession(host.id, {
          splitTerminalOrientation: orientation === 'bottom' ? 'right' : 'bottom',
        }),
        onClose: () => closeSplitTerminal(host.id),
      }]
    })
  const activeSplitPane = activeFilesSession
    ? splitTerminalPanes.find((pane) => pane.hostSessionId === activeFilesSession.id) ?? null
    : null
  const fileIdentityMismatchBadge = activeFilesSession && activeSplitPane?.identityMismatch
    ? {
        identity: activeFilesSession.fileIdentity ?? 'login',
        username: activeSplitPane.profile?.username ?? '',
      }
    : null

  return (
    <>
      {sessionContextMenu && (
        <div
          className="browser-context-menu session-context-menu"
          ref={sessionContextMenuRef}
          role="menu"
          aria-label={tr('connections.sessionActions')}
          style={{ left: sessionContextMenu.x, top: sessionContextMenu.y }}
          onContextMenu={(event) => event.preventDefault()}
        >
          <button
            type="button"
            className="entry-context-action"
            role="menuitem"
            onClick={() => duplicateSession(sessionContextMenu.sessionId)}
          >
            <Copy size={15} />
            {tr('connections.duplicateSession')}
          </button>
        </div>
      )}

      <div className="session-content">
        <div
          className="files-session-panel"
          id={activeFilesSession ? 'session-panel-' + activeFilesSession.id : undefined}
          role={activeFilesSession ? 'tabpanel' : undefined}
          aria-labelledby={activeFilesSession ? 'session-tab-' + activeFilesSession.id : undefined}
          hidden={!activeFilesSession}
        >
          <AssistantSplit assistant={activeFilesSession ? props.assistant : undefined}>
            <SplitTerminalLayout
              activeHostSessionId={activeSplitPane ? activeFilesSession!.id : null}
              panes={splitTerminalPanes}
              copyOnSelect={sshCopyOnSelect}
              onReconnect={reconnectSession}
              onError={reportTerminalError}
            >
              {activeFilesSession && connectedSessionId && (
                <FileBrowser
                  sessionId={connectedSessionId}
                  fileIdentity={activeFilesSession.fileIdentity}
                  identityMismatchBadge={fileIdentityMismatchBadge}
                  currentPath={currentPath}
                  entries={entries}
                  loading={loading}
                  viewMode={viewMode}
                  breadcrumbs={breadcrumbs}
                  sort={sort}
                  sortedEntries={sortedEntries}
                  selectedPaths={activeFilesSession.selectedPaths}
                  clipboard={clipboard}
                  canPaste={canPasteRemote}
                  cutPaths={cutPaths}
                  highlightedPath={highlightedPath}
                  onViewModeChange={(mode) => patchSession(activeFilesSession.id, { viewMode: mode })}
                  onNavigate={navigate}
                  onOpenFile={actions.browser.onOpenFile}
                  onToggleSort={toggleSort}
                  onSelectedPathsChange={(selectedPaths) => patchSession(activeFilesSession.id, { selectedPaths })}
                  onOpenEntryContextMenu={openEntryContextMenu}
                  onOpenDirectoryContextMenu={openDirectoryContextMenu}
                  onDeleteEntries={requestRemoteEntriesDeletion}
                  onDropUpload={uploadDroppedEntries}
                  onDropMove={beginRemoteMove}
                  onPasteClipboard={pasteCurrentDirectory}
                  onRemoveClipboardItem={removeClipboardItem}
                  onClearClipboard={clearRemoteClipboard}
                  onError={onError}
                />
              )}
            </SplitTerminalLayout>
          </AssistantSplit>
        </div>

        {!activeSession ? (
          <ServerList
            profiles={offlineProfiles}
            activeSessionCounts={activeSessionCounts}
            connectionPending={false}
            onAdd={onAdd}
            onConnect={onConnect}
            onEdit={onEdit}
            onSetPinned={onSetPinned}
            onDelete={onDelete}
          />
        ) : activeSession.kind === 'terminal' || activeFilesSession ? null : (
          <div
            className="session-connection-state"
            id={'session-panel-' + activeSession.id}
            role="tabpanel"
            aria-labelledby={'session-tab-' + activeSession.id}
          >
            {activeSession.status === 'connecting' ? <LoaderCircle className="spin" size={22} /> : <Cloud size={22} />}
            <strong>
              {activeSession.status === 'connecting' ? tr('connections.connectingToServer') : tr('connections.sessionDisconnected')}
            </strong>
            {activeSession.error && <span>{renderMessage(activeSession.error)}</span>}
            {activeSession.status === 'disconnected' && (
              <button type="button" className="primary-button" onClick={() => reconnectSession(activeSession.id)}>
                {tr('common.reconnect')}
              </button>
            )}
          </div>
        )}

        <div className="terminal-session-stack" hidden={activeSession?.kind !== 'terminal'}>
          {sessions.filter((session) => session.kind === 'terminal' && !session.hostSessionId).map((session) => (
            <div
              className="terminal-session-pane"
              id={'session-panel-' + session.id}
              role="tabpanel"
              aria-labelledby={'session-tab-' + session.id}
              hidden={activeSessionId !== session.id || activeSession?.kind !== 'terminal'}
              key={session.id}
            >
              <TerminalSessionView
                session={session}
                active={activeSessionId === session.id && activeSession?.kind === 'terminal'}
                copyOnSelect={sshCopyOnSelect}
                onReconnect={reconnectSession}
                onError={reportTerminalError}
              />
            </div>
          ))}
        </div>

        {sessions.filter((session) => session.kind === 'files').map((session) => {
          const profile = profiles.find((candidate) => candidate.id === session.profileId)
          if (!profile) return null
          const scriptCommandDialog = scriptCommandDialogs.get(session.id)
          return (
            <FileSessionWorkspace
              key={session.id + ':' + (session.fileIdentity ?? 'login')}
              propertiesOpen={state.entryPropertiesSessionId === session.id}
              session={session}
              active={activeSessionId === session.id}
              searchOpen={searchOpenSessionIds.has(session.id)}
              scriptCommandDialog={scriptCommandDialog
                ? { name: scriptCommandDialog.entry.name, command: scriptCommandDialog.command }
                : null}
              scriptExecutionDialog={scriptExecutionDialogs.get(session.id) ?? null}
              fileTypeExtensions={fileTypeExtensions}
              showToast={showToast}
              onSearchOpenChange={setSearchOpen}
              onWorkspaceOpenChange={setWorkspaceOpen}
              onBlockingChange={setWorkspaceBlocking}
              onRegisterWorkspaceActions={registerWorkspaceActions}
              onCloseScriptCommand={onCloseScriptCommand}
              onUpdateScriptCommand={onUpdateScriptCommand}
              onSubmitScriptCommand={onSubmitScriptCommand}
              onCloseScriptExecution={onCloseScriptExecution}
              onStopScriptExecution={onStopScriptExecution}
              onMenuAction={dispatchFileMenuAction}
              onAddAssistantSelection={actions.fileWorkspace.onAddAssistantSelection}
              onOpenExternalLink={onOpenExternalLink}
            />
          )
        })}

        {browserContextMenu && activeSession?.kind === 'files' && (
          <FileContextMenu
            context={browserContextMenu.kind === 'directory-background' ? { ...browserContextMenu, sort } : browserContextMenu}
            position={browserContextMenu}
            fileTypeExtensions={fileTypeExtensions}
            anchorRef={contextMenuAnchorRef}
            onAction={(action, context) => dispatchFileMenuAction(action, context, activeSession.id)}
            onClose={onCloseBrowserContextMenu}
          />
        )}
      </div>

      <FileTaskCenterPanel
        open={taskPanelOpen}
        tasks={fileTasks}
        expandedFolderIds={expandedFolderIds}
        childrenByTaskId={childrenByTaskId}
        onMinimize={onMinimizeTaskPanel}
        onCancel={onCancelTask}
        onCancelChild={onCancelTaskChild}
        onCancelAll={onCancelAllTasks}
        onToggleFolderChildren={onToggleFolderChildren}
        onDismiss={onDismissTask}
        onClearFinished={onClearFinishedTasks}
      />
    </>
  )
}
