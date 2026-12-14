import { updateAppSettings } from '../settings-service'
import { msg, LocalizedError } from '../../shared/i18n/messages'
import { safeStorage } from 'electron'
import { ipcMain } from './trusted-ipc'
import { randomUUID } from 'node:crypto'
import type { SaveProfileInput, ServerColor, ServerProfile } from '@shared/types'
import { isServerColor } from '@shared/types/profiles'
import { connectionIdentityChanged } from '@shared/command-aliases'
import { stopSessionsForProfile } from '../connections'
import { removePerformanceMonitor } from '../performance-monitor'
import { readAppSettings } from '../settings-store'
import { readState, writeState, saveArchivePreparation } from '../state-store'

/** Registers handlers for saved server configurations and their lifecycle. */
export function registerProfilesIpc(): void {
  ipcMain.handle('profiles:list', () => readState().profiles)
  ipcMain.handle('profiles:save', async (_event, input: SaveProfileInput) => {
    const { profile, password } = input
    if (
      typeof profile?.id !== 'string' ||
      typeof profile?.name !== 'string' ||
      typeof profile.host !== 'string' ||
      typeof profile.username !== 'string'
    ) {
      throw new LocalizedError(msg('errors.invalidServerConfigurationEnterTheConnectionDetailsAgain'))
    }
    if (!profile.name.trim() || !profile.host.trim() || !profile.username.trim()) {
      throw new LocalizedError(msg('errors.nameHostAddressAndUsernameAreRequired'))
    }
    if (!Number.isInteger(profile.port) || profile.port < 1 || profile.port > 65535) {
      throw new LocalizedError(msg('errors.sshPortMustBeAnIntegerFrom1To65535'))
    }
    if (profile.group !== undefined && (typeof profile.group !== 'string' || profile.group.trim().length > 40)) {
      throw new LocalizedError(msg('errors.invalidServerConfigurationEnterTheConnectionDetailsAgain'))
    }
    if (profile.color !== undefined && !isServerColor(profile.color)) {
      throw new LocalizedError(msg('errors.invalidServerConfigurationEnterTheConnectionDetailsAgain'))
    }
    if (password !== undefined && typeof password !== 'string') {
      throw new LocalizedError(msg('errors.invalidSshPasswordFormat'))
    }
    if (password && !safeStorage.isEncryptionAvailable()) {
      throw new LocalizedError(msg('errors.windowsCredentialEncryptionIsUnavailableCannotSaveThePasswordSecurely'))
    }

    const state = readState()
    const id = profile.id || randomUUID()
    const existingIndex = state.profiles.findIndex((candidate) => candidate.id === id)
    const previousProfile = state.profiles[existingIndex]
    const normalizedGroup = profile.group?.trim() || undefined
    const groupPeerColor: ServerColor | undefined = normalizedGroup
      ? state.profiles.find((candidate) => candidate.id !== id && candidate.group?.toLowerCase() === normalizedGroup.toLowerCase())?.color
      : undefined
    const resolvedColor: ServerColor | undefined = profile.color ?? groupPeerColor
    const savedProfile: ServerProfile = {
      id,
      name: profile.name.trim(),
      host: profile.host.trim(),
      port: profile.port,
      username: profile.username.trim(),
      pinned: previousProfile?.pinned ?? false,
      ...(normalizedGroup ? { group: normalizedGroup } : {}),
      ...(resolvedColor ? { color: resolvedColor } : {}),
    }
    if (!password && !state.passwords[id]) throw new LocalizedError(msg('errors.enterAnSshPassword'))
    const identityChanged = previousProfile !== undefined && connectionIdentityChanged(previousProfile, savedProfile)
    if (existingIndex === -1) state.profiles.push(savedProfile)
    else {
      state.profiles[existingIndex] = savedProfile
      if (identityChanged) delete state.commandAliases[id]
    }
    if (normalizedGroup && resolvedColor) {
      const targetGroup = normalizedGroup.toLowerCase()
      state.profiles = state.profiles.map((candidate) =>
        candidate.group?.toLowerCase() === targetGroup
          ? { ...candidate, color: resolvedColor }
          : candidate,
      )
    }
    if (password) state.passwords[id] = safeStorage.encryptString(password).toString('base64')
    writeState(state)
    if (identityChanged) {
      saveArchivePreparation(id)
      removePerformanceMonitor(id)
    }
    stopSessionsForProfile(id)
    return savedProfile
  })

  ipcMain.handle('profiles:set-pinned', (_event, profileId: string, pinned: boolean) => {
    if (typeof profileId !== 'string' || !profileId || typeof pinned !== 'boolean') {
      throw new LocalizedError(msg('errors.invalidServerPinState'))
    }
    const state = readState()
    const profile = state.profiles.find((candidate) => candidate.id === profileId)
    if (!profile) throw new LocalizedError(msg('errors.serverConfigurationNotFound'))
    profile.pinned = pinned
    writeState(state)
    return profile
  })

  ipcMain.handle('profiles:delete', (_event, profileId: string) => {
    const state = readState()
    const settings = readAppSettings()
    if (settings.general.startupConnection?.profileId === profileId) {
      updateAppSettings({ domain: 'general', value: { ...settings.general, startupConnection: null } })
    }
    state.profiles = state.profiles.filter((profile) => profile.id !== profileId)
    delete state.passwords[profileId]
    delete state.commandAliases[profileId]
    writeState(state)
    saveArchivePreparation(profileId)
    removePerformanceMonitor(profileId)
    stopSessionsForProfile(profileId)
  })
}
