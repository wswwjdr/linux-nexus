import { type LanguagePreference } from '@shared/i18n/languages'
import { type MessageValue } from '@shared/i18n/messages'
import type { CommandAlias, FileIdentity, LogPreviewPage, PerformanceThresholds, FileTypeExtensions, PreviewLimits, PreviewResult, RemoteEntry, ScriptExecutionRequest, ServerColor, ServerProfile, SessionKind, SplitTerminalOrientation, ThemeMode } from '@shared/types'
import type { FileContextMenuTarget } from './features/files/file-menu'

export interface ProfileForm {
  id: string
  name: string
  host: string
  port: string
  username: string
  password: string
  group: string
  color: ServerColor
}

export interface PendingHostKey {
  sessionId: string
  profile: ServerProfile
  kind: SessionKind
  startPath: string
  fingerprint: string
  previousFingerprint?: string
}

export interface PendingAliasHostKey {
  profile: ServerProfile
  fingerprint: string
  previousFingerprint?: string
}

export interface CommandAliasConfirmation {
  alias: CommandAlias
  profileName: string
}

export interface SessionTab {
  id: string
  profileId: string
  kind: SessionKind
  /** When set, this terminal session belongs to and renders inside the specified file session tab. */
  hostSessionId?: string
  fileIdentity?: FileIdentity
  /** The effective login identity a terminal session was launched with. */
  terminalIdentity?: FileIdentity
  assistantOpen?: boolean
  /** Dock orientation owned by an embedded split terminal session; snapshotted from settings on open. */
  splitTerminalOrientation?: SplitTerminalOrientation
  status: 'connecting' | 'connected' | 'disconnected' | 'awaiting-trust'
  currentPath: string
  startPath: string
  rootSourceSessionId?: string
  entries: RemoteEntry[]
  selectedPaths: string[]
  loading: boolean
  viewMode: FileViewMode
  sort: { column: SortColumn; direction: SortDirection }
  highlightedPath: string | null
  history: string[]
  historyIndex: number
  error: MessageValue | null
}

export interface DirectoryLoadOptions {
  quiet?: boolean
  reveal?: { path: string; select?: boolean }
}

export interface ScriptExecutionOutputChunk {
  stream: 'stdout' | 'stderr'
  data: string
}

export interface ScriptExecutionDialogState {
  request: ScriptExecutionRequest
  name: string
  status: 'starting' | 'running' | 'cancelling' | 'completed' | 'cancelled' | 'failed'
  output: ScriptExecutionOutputChunk[]
  message: MessageValue | null
}

export interface RecentConnection {
  profileId: string
  connectedAt: number
}

export interface ContextMenuPosition {
  x: number
  y: number
}

export interface SessionContextMenuState extends ContextMenuPosition {
  sessionId: string
}

export type BrowserContextMenu = Exclude<FileContextMenuTarget, { kind: 'search-result' }>
  & ContextMenuPosition
  & { anchor: HTMLElement }

export type PreviewDialog =
  | { kind: 'loading'; name: string }
  | { kind: 'ready'; path: string; result: PreviewResult }

export type LogPreviewDialog =
  | { kind: 'loading'; name: string }
  | (LogPreviewPage & { kind: 'ready'; sessionId: string; path: string; loadingEarlier: boolean })

export type FileViewMode = 'icons' | 'details'
export type SortColumn = 'name' | 'size' | 'modifiedAt' | 'permissions' | 'type'
export type SortDirection = 'ascending' | 'descending'
export type PreviewLimitKey = keyof PreviewLimits
export type PreviewLimitsForm = Record<PreviewLimitKey, string>
export interface SettingsForm extends PreviewLimitsForm {
  language: LanguagePreference
  theme: ThemeMode
  sshCopyOnSelect: boolean
  splitTerminalOrientation: SplitTerminalOrientation
  fileTypeExtensions: FileTypeExtensions
  directoryUsageEntryLimit: string
  transferFileConcurrency: string
  performanceSampleIntervalSeconds: string
  performanceThresholds: Record<PerformanceThresholdField, string>
  defaultView: FileViewMode
  startupProfileId: string
  startupKind: SessionKind
}

export type PerformanceThresholdField = 'cpuWarning' | 'cpuCritical'
  | 'memoryWarning' | 'memoryCritical'
  | 'diskWarning' | 'diskCritical'
  | 'loadPerCoreWarning' | 'loadPerCoreCritical'
export type SettingsFieldKey = PreviewLimitKey | 'directoryUsageEntryLimit' | 'transferFileConcurrency' | 'performanceSampleIntervalSeconds' | PerformanceThresholdField
export type PerformanceThresholdFieldValues = Record<PerformanceThresholdField, string>

export function performanceThresholdsToForm(thresholds: PerformanceThresholds): PerformanceThresholdFieldValues {
  return {
    cpuWarning: String(thresholds.cpu.warning),
    cpuCritical: String(thresholds.cpu.critical),
    memoryWarning: String(thresholds.memory.warning),
    memoryCritical: String(thresholds.memory.critical),
    diskWarning: String(thresholds.disk.warning),
    diskCritical: String(thresholds.disk.critical),
    loadPerCoreWarning: String(thresholds.loadPerCore.warning),
    loadPerCoreCritical: String(thresholds.loadPerCore.critical),
  }
}
