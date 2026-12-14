import { nativeTheme, type TitleBarOverlay } from 'electron'
import type { ThemeMode } from '@shared/types'
import { getMainWindow } from './runtime'

let currentTheme: ThemeMode = 'dark'
let nativeListenerRegistered = false

const backgrounds = {
  dark: '#111111',
  light: '#efefef',
} as const

const overlaySymbols = {
  dark: '#a1a1aa',
  light: '#52525b',
} as const

/** Resolves the effective dark/light palette for the active theme preference. */
export function resolvedThemeKind(): 'dark' | 'light' {
  if (currentTheme === 'system') return nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  return currentTheme
}

/** Returns the BrowserWindow background color for the resolved theme. */
export function themeBackgroundColor(): string {
  return backgrounds[resolvedThemeKind()]
}

/** Returns Windows titleBarOverlay styling matched to the resolved theme. */
export function titleBarOverlayOptions(): TitleBarOverlay {
  const kind = resolvedThemeKind()
  return {
    color: backgrounds[kind],
    symbolColor: overlaySymbols[kind],
    height: 40,
  }
}

/** Synchronizes the live main window background and Windows titlebar overlay. */
function syncMainWindowTheme(): void {
  const window = getMainWindow()
  if (!window || window.isDestroyed()) return
  window.setBackgroundColor(themeBackgroundColor())
  if (process.platform === 'win32' && typeof window.setTitleBarOverlay === 'function') {
    try {
      window.setTitleBarOverlay(titleBarOverlayOptions())
    } catch {
      // Ignore windows created without titleBarOverlay (e.g. headless test fixtures).
    }
  }
}

/** Applies the requested theme mode to Electron nativeTheme and the active window. */
export function applyTheme(theme: ThemeMode): void {
  currentTheme = theme
  nativeTheme.themeSource = theme
  if (!nativeListenerRegistered) {
    nativeListenerRegistered = true
    nativeTheme.on('updated', () => {
      if (currentTheme === 'system') syncMainWindowTheme()
    })
  }
  syncMainWindowTheme()
}
