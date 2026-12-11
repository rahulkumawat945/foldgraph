import type { ThemeMode } from '@shared/types'

export const THEME_STORAGE_KEY = 'foldgraph.theme'

export type ResolvedTheme = 'light' | 'dark'

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system'
}

export function storedTheme(): ThemeMode {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY)
    return isThemeMode(value) ? value : 'system'
  } catch {
    return 'system'
  }
}

export function persistTheme(mode: ThemeMode): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, mode)
  } catch {
    // A renderer without storage still gets the live theme.
  }
}

export function systemPrefersDark(): boolean {
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

export function resolveTheme(mode: ThemeMode, systemDark: boolean): ResolvedTheme {
  if (mode === 'light') return 'light'
  if (mode === 'dark') return 'dark'
  return systemDark ? 'dark' : 'light'
}

/** Apply the theme before React paints; no component reads the media query. */
export function applyTheme(mode: ThemeMode, systemDark: boolean): ResolvedTheme {
  const resolved = resolveTheme(mode, systemDark)
  document.documentElement.dataset['theme'] = resolved
  document.documentElement.style.colorScheme = resolved
  return resolved
}

export function bootstrapTheme(): ThemeMode {
  const mode = storedTheme()
  applyTheme(mode, systemPrefersDark())
  return mode
}
