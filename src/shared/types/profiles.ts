import { type MessageValue } from '../i18n/messages'

export const SERVER_COLOR_IDS = ['indigo', 'emerald', 'sky', 'amber', 'rose', 'violet', 'teal', 'slate'] as const
export type ServerColor = (typeof SERVER_COLOR_IDS)[number]

/** Reports whether `value` is a supported server accent color identifier. */
export function isServerColor(value: unknown): value is ServerColor {
  return typeof value === 'string' && (SERVER_COLOR_IDS as readonly string[]).includes(value)
}

export interface ServerProfile {
  id: string
  name: string
  host: string
  port: number
  username: string
  pinned: boolean
  group?: string
  color?: ServerColor
}

export interface CommandAlias {
  name: string
  command: string
  removable: boolean
  removalReason: MessageValue | null
}

export interface CommandAliasSnapshot {
  profileId: string
  aliases: CommandAlias[]
  syncedAt: string | null
  status: 'unsynced' | 'synced' | 'stale'
}

export interface CommandAliasConfirmation {
  profileId: string
  operation: 'overwrite' | 'delete'
  name: string
  existingCommand: string
  command?: string
}

export type CommandAliasOperationResult =
  | { status: 'completed'; snapshot: CommandAliasSnapshot }
  | { status: 'host-key-required'; fingerprint: string; previousFingerprint?: string }
  | { status: 'updated-sync-failed'; message: MessageValue; snapshot: CommandAliasSnapshot }

export interface SaveProfileInput {
  profile: Omit<ServerProfile, 'pinned'>
  password?: string
}

export interface RemoteEntry {
  name: string
  path: string
  type: 'directory' | 'file' | 'symlink' | 'other'
  targetType?: RemoteNavigationTarget['type']
  size: number
  modifiedAt: string | null
  permissions: string
}

export interface RemoteNavigationTarget {
  type: 'directory' | 'file'
  path: string
}
