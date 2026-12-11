import { app } from 'electron'

/**
 * OS file icons are expensive to fetch and rarely change, so keep a bounded
 * in-memory cache of data URLs. `app.getFileIcon` is Electron-only; this module
 * is imported by the main process and never by the renderer.
 */

const MAX_ICON_CACHE_ENTRIES = 2_000
const ICON_TIMEOUT_MS = 5_000

const cache = new Map<string, string>()

export function iconCacheKey(targetPath: string, statsKey: string | undefined): string {
  return `${targetPath}\u0000${statsKey ?? ''}`
}

export function clearIconCache(): void {
  cache.clear()
}

function remember(key: string, value: string): void {
  if (cache.has(key)) cache.delete(key)
  cache.set(key, value)
  while (cache.size > MAX_ICON_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

/**
 * Return a PNG data URL for the OS icon at `targetPath`, or `null` when the OS
 * has no icon. Failures are non-fatal: the renderer falls back to a bundled
 * glyph.
 */
export async function fileIconDataUrl(targetPath: string, statsKey?: string): Promise<string | null> {
  const key = iconCacheKey(targetPath, statsKey)
  const cached = cache.get(key)
  if (cached !== undefined) {
    remember(key, cached)
    return cached
  }

  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    const icon = await Promise.race([
      app.getFileIcon(targetPath, { size: 'normal' }),
      new Promise<null>((resolve) => {
        timeout = setTimeout(() => resolve(null), ICON_TIMEOUT_MS)
      })
    ])
    if (icon === null || icon.isEmpty()) return null

    const dataUrl = icon.toDataURL()
    if (dataUrl.length === 0) return null
    remember(key, dataUrl)
    return dataUrl
  } catch {
    return null
  } finally {
    if (timeout !== undefined) clearTimeout(timeout)
  }
}
