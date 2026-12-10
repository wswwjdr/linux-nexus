import { type IpcResult } from '../i18n/messages'
import type { RemoteEntry, RemoteNavigationTarget, SaveProfileInput, ServerProfile, CommandAliasOperationResult, CommandAliasSnapshot } from './profiles'
import type { NameSearchRequest, ContentSearchRequest, NameSearchEvent, ContentSearchEvent } from './search'
import type { ScriptExecutionRequest, ScriptExecutionEvent } from './script-executions'
import type { ConnectResult, TrustHostKeyInput, SessionKind, TerminalOutputEvent, ConnectionClosedEvent, FileElevationResult, FileRootExitResult, FileRootExpiredEvent } from './sessions'
import type { PerformanceMonitorState } from './performance'
import type { AppSettings, AppSettingsUpdate, AppBootstrap } from './settings'
import type {
  DirectoriesChangedEvent,
  DroppedUploadEntry,
  FileTaskChildrenUpdate,
  FileTaskSnapshot,
  FileTasksUpdate,
  OperationExecutionRequest,
  OperationExecutionResult,
  SessionCloseGuard,
  TransferChildSnapshot,
  TransferEnqueueResult,
} from './transfers'
import type { PreviewResult, TextLineEnding, LogPreviewPage, TextEncoding, TextSaveOptions, TextSaveResult } from './previews'
import type { DependencyCheckResult, DependencyInstallResult } from './dependencies'
import type { PreviewType } from '../file-type-registry'
import type { RemoteDirectoryStats, RemoteDirectoryUsageNode, RemoteEntryProperties } from './file-properties'
import type { AssistantEvent, AssistantRequest, AssistantRequests } from './assistant'
import type { LocalEditTask, LocalEditUpdate } from './local-edits'
import type { UpdateState } from './app-update'

export interface RemoteFilesApi {
  assistant<R extends AssistantRequest>(request: R): Promise<AssistantRequests[R['action']]['output']>
  onAssistantEvent(callback: (event: AssistantEvent) => void): () => void
  getBootstrap(): Promise<AppBootstrap>
  getUpdateState(): Promise<UpdateState>
  checkForUpdates(): Promise<UpdateState>
  installUpdate(version: string): Promise<void>
  cancelUpdateDownload(): Promise<void>
  onUpdateState(callback: (state: UpdateState) => void): () => void
  onWindowExpanded(callback: (expanded: boolean) => void): () => void
  listProfiles(): Promise<ServerProfile[]>
  saveProfile(input: SaveProfileInput): Promise<ServerProfile>
  setProfilePinned(profileId: string, pinned: boolean): Promise<ServerProfile>
  deleteProfile(profileId: string): Promise<void>
  connect(sessionId: string, profileId: string, kind: SessionKind, cols: number, rows: number, startPath: string, rootSourceSessionId?: string): Promise<ConnectResult>
  trustHostKey(input: TrustHostKeyInput): Promise<void>
  checkSessionCloseGuard(sessionId: string): Promise<SessionCloseGuard>
  disconnect(sessionId: string): Promise<void>
  enterFileRoot(sessionId: string, password?: string): Promise<FileElevationResult>
  cancelFileRootEntry(sessionId: string): Promise<void>
  leaveFileRoot(sessionId: string): Promise<FileRootExitResult>
  onFileRootExpired(callback: (event: FileRootExpiredEvent) => void): () => void
  writeTerminal(sessionId: string, data: string): Promise<void>
  resizeTerminal(sessionId: string, cols: number, rows: number): Promise<void>
  getPerformanceMonitorState(profileId: string): Promise<PerformanceMonitorState>
  setPerformanceMonitorEnabled(profileId: string, enabled: boolean): Promise<PerformanceMonitorState>
  refreshPerformanceMonitor(profileId: string): Promise<void>
  /** Subscribes to application-close preparation. @param callback Receives the request ID. @returns Unsubscribe function. */
  onSettingsCloseRequested(callback: (requestId: string) => void): () => void
  /** Resolves close preparation. @param requestId Pending request ID. @param allow Whether edits are resolved. @returns IPC completion. */
  completeSettingsClose(requestId: string, allow: boolean): Promise<void>
  /** Subscribes to persisted configuration. @param callback Receives saved snapshots. @returns Unsubscribe function. */
  onAppSettingsChanged(callback: (settings: AppSettings) => void): () => void
  getAppSettings(): Promise<AppSettings>
  /** Commits one complete domain. @param update Validated domain values. @returns The saved configuration snapshot. */
  updateAppSettings(update: AppSettingsUpdate): Promise<AppSettings>
  listCommandAliasSnapshots(): Promise<CommandAliasSnapshot[]>
  syncCommandAliases(profileId: string): Promise<CommandAliasOperationResult>
  saveCommandAlias(profileId: string, name: string, command: string, existingCommand?: string): Promise<CommandAliasOperationResult>
  deleteCommandAlias(profileId: string, name: string, expectedCommand: string): Promise<CommandAliasOperationResult>
  listDirectory(sessionId: string, remotePath: string): Promise<RemoteEntry[]>
  /**
   * Resolves the file browser destination for a remote path.
   * @param sessionId Connected file session.
   * @param remotePath Path to resolve from the remote root.
   * @returns The destination path and type.
   */
  resolveRemoteNavigationTarget(sessionId: string, remotePath: string): Promise<RemoteNavigationTarget>
  getRemoteEntryProperties(sessionId: string, remotePath: string): Promise<RemoteEntryProperties>
  getRemoteDirectoryStats(sessionId: string, remotePath: string): Promise<RemoteDirectoryStats>
  getRemoteDirectoryUsageTree(sessionId: string, remotePath: string, requestId: string): Promise<RemoteDirectoryUsageNode[]>
  cancelRemoteDirectoryUsageTree(requestId: string): Promise<boolean>
  startNameSearch(request: NameSearchRequest): Promise<string>
  cancelNameSearch(requestId: string): Promise<boolean>
  startContentSearch(request: ContentSearchRequest): Promise<string>
  cancelContentSearch(requestId: string): Promise<boolean>
  startScriptExecution(request: ScriptExecutionRequest): Promise<void>
  cancelScriptExecution(requestId: string): Promise<boolean>
  uploadFiles(sessionId: string, remoteDirectory: string): Promise<TransferEnqueueResult>
  uploadFolder(sessionId: string, remoteDirectory: string): Promise<TransferEnqueueResult>
  uploadDroppedEntries(sessionId: string, remoteDirectory: string, entries: DroppedUploadEntry[]): Promise<TransferEnqueueResult>
  getPathForFile(file: File): string
  downloadEntries(sessionId: string, remotePaths: string[]): Promise<TransferEnqueueResult>
  /** Downloads a single remote file and opens the Windows application picker. */
  openLocalEdit(sessionId: string, remotePath: string): Promise<void>
  /** Returns the current app-managed local editing tasks. */
  listLocalEdits(): Promise<LocalEditTask[]>
  /** Queues an upload confirmation for the specified task. */
  uploadLocalEdit(id: string): Promise<void>
  /** Restores upload confirmations for future changes to the specified task. */
  restoreLocalEditPrompt(id: string): Promise<void>
  /** Exports the specified task's copy to a user-selected folder. */
  exportLocalEdit(id: string): Promise<boolean>
  /** Prompts before removing the specified task's local files. */
  discardLocalEdit(id: string): Promise<void>
  /** Subscribes to task changes and returns the unsubscribe callback. */
  onLocalEdits(callback: (update: LocalEditUpdate) => void): () => void
  listFileTasks(): Promise<FileTaskSnapshot[]>
  getFileTaskChildren(taskId: string): Promise<TransferChildSnapshot[]>
  setExpandedFileTasks(taskIds: string[]): Promise<void>
  cancelFileTask(taskId: string): Promise<boolean>
  cancelFileTaskChild(taskId: string, childId: string): Promise<boolean>
  cancelAllFileTasks(profileId: string): Promise<number>
  retryFileTask(taskId: string): Promise<boolean>
  retryFileTaskChild(taskId: string, childId: string): Promise<boolean>
  retryFailedFileTasks(profileId: string): Promise<number>
  dismissFileTask(taskId: string): Promise<boolean>
  clearFinishedFileTasks(profileId: string): Promise<void>
  executeOperation(request: OperationExecutionRequest): Promise<OperationExecutionResult>
  createRemoteDirectory(sessionId: string, remoteDirectory: string, name: string): Promise<void>
  renameRemoteEntry(sessionId: string, remotePath: string, name: string): Promise<string>
  copyRemotePath(sessionId: string, remotePath: string): Promise<void>
  deleteRemoteEntries(sessionId: string, remotePaths: string[]): Promise<void>
  previewFile(sessionId: string, remotePath: string, type: PreviewType, encoding?: TextEncoding): Promise<PreviewResult>
  openExternalUrl(url: string): Promise<void>
  saveTextFile(
    sessionId: string,
    remotePath: string,
    content: string,
    lineEnding: TextLineEnding,
    options: TextSaveOptions,
  ): Promise<TextSaveResult>
  installDependencies(id: string, password?: string): Promise<DependencyInstallResult>
  recheckDependencies(id: string): Promise<DependencyCheckResult>
  cancelDependencies(id: string): Promise<void>
  skipArchivePreparation(id: string): Promise<Extract<DependencyCheckResult, { status: 'ready' }>>
  readLogPreview(
    sessionId: string,
    remotePath: string,
    beforeOffset?: number,
    snapshotSize?: number,
  ): Promise<LogPreviewPage>
  releasePreview(token: string): Promise<void>
  onFileTasksUpdate(callback: (update: FileTasksUpdate) => void): () => void
  onFileTaskChildrenUpdate(callback: (update: FileTaskChildrenUpdate) => void): () => void
  onDirectoriesChanged(callback: (event: DirectoriesChangedEvent) => void): () => void
  onNameSearchEvent(callback: (event: NameSearchEvent) => void): () => void
  onContentSearchEvent(callback: (event: ContentSearchEvent) => void): () => void
  onScriptExecutionEvent(callback: (event: ScriptExecutionEvent) => void): () => void
  onConnectionClosed(callback: (event: ConnectionClosedEvent) => void): () => void
  onTerminalOutput(callback: (event: TerminalOutputEvent) => void): () => void
  onPerformanceUpdate(callback: (event: PerformanceMonitorState) => void): () => void
}

export type RemoteFilesTransport = {
  [K in Exclude<keyof RemoteFilesApi, 'assistant'>]: RemoteFilesApi[K] extends (...args: infer A) => Promise<infer R>
    ? (...args: A) => Promise<IpcResult<R>>
    : RemoteFilesApi[K]
} & {
  assistant<R extends AssistantRequest>(request: R): Promise<IpcResult<AssistantRequests[R['action']]['output']>>
}
