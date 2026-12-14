import type { ThemeMode } from '@shared/types'

let currentMode: ThemeMode = 'dark'
let mediaQuery: MediaQueryList | null = null

/** Resolves a theme preference into an explicit dark or light scheme. */
export function resolveRendererTheme(theme: ThemeMode): 'dark' | 'light' {
  if (theme !== 'system') return theme
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/** Updates DOM theme attributes and theme-color metadata for the resolved scheme. */
function applyResolvedTheme(theme: ThemeMode): void {
  const resolved = resolveRendererTheme(theme)
  document.documentElement.dataset.theme = resolved
  document.documentElement.dataset.themeMode = theme
  const lightMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"][media="(prefers-color-scheme: light)"]')
  const darkMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"][media="(prefers-color-scheme: dark)"]')
  lightMeta?.setAttribute('content', resolved === 'dark' ? '#111111' : '#efefef')
  darkMeta?.setAttribute('content', resolved === 'dark' ? '#111111' : '#efefef')
}

/** Applies the selected theme mode and keeps system mode synced with OS changes. */
export function applyRendererTheme(theme: ThemeMode): void {
  currentMode = theme
  applyResolvedTheme(theme)
  if (!mediaQuery && typeof window.matchMedia === 'function') {
    mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
    mediaQuery.addEventListener?.('change', () => {
      if (currentMode === 'system') applyResolvedTheme(currentMode)
    })
  }
}
