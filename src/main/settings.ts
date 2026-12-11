import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { AppSettings, RecentRoot, ThemeMode, WindowState } from '@shared/types'

export const SETTINGS_VERSION = 1
export const MAX_RECENTS = 10

export function createDefaultSettings(): AppSettings {
  return {
    version: SETTINGS_VERSION,
    recents: [],
    lastRootPath: null,
    theme: 'system',
    scanDepth: 2,
    showFiles: false,
    showHidden: false,
    confirmTrash: true,
    animations: true,
    automationRoots: [],
    windowState: null
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sanitizeRecents(value: unknown): RecentRoot[] {
  if (!Array.isArray(value)) return []

  const seen = new Set<string>()
  const recents: RecentRoot[] = []

  for (const item of value) {
    if (!isRecord(item)) continue

    const recentPath = item.path
    const name = item.name
    const lastOpenedAt = item.lastOpenedAt

    if (typeof recentPath !== 'string' || recentPath.length === 0) continue
    if (typeof name !== 'string') continue
    if (typeof lastOpenedAt !== 'string' || lastOpenedAt.length === 0) continue
    if (seen.has(recentPath)) continue

    seen.add(recentPath)
    recents.push({
      path: recentPath,
      name: name.length > 0 ? name : path.basename(recentPath) || recentPath,
      lastOpenedAt
    })

    if (recents.length === MAX_RECENTS) break
  }

  return recents
}

function sanitizeTheme(value: unknown): ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system' ? value : 'system'
}

function sanitizeScanDepth(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 5) return 2
  return value
}

function sanitizeWindowState(value: unknown): WindowState | null {
  if (!isRecord(value)) return null

  const { width, height } = value
  if (typeof width !== 'number' || typeof height !== 'number') return null
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null
  if (width < 320 || height < 240) return null

  const state: WindowState = { width: Math.round(width), height: Math.round(height) }
  if (typeof value.x === 'number' && Number.isFinite(value.x)) state.x = Math.round(value.x)
  if (typeof value.y === 'number' && Number.isFinite(value.y)) state.y = Math.round(value.y)
  if (typeof value.isMaximized === 'boolean') state.isMaximized = value.isMaximized
  if (typeof value.isFullScreen === 'boolean') state.isFullScreen = value.isFullScreen
  return state
}

/** Merge unknown on-disk data with defaults so a bad file never breaks launch. */
export function sanitizeSettings(value: unknown): AppSettings {
  const defaults = createDefaultSettings()
  if (!isRecord(value)) return defaults

  return {
    version: SETTINGS_VERSION,
    recents: sanitizeRecents(value.recents),
    lastRootPath:
      typeof value.lastRootPath === 'string' && value.lastRootPath.length > 0 ? value.lastRootPath : null,
    theme: sanitizeTheme(value.theme),
    scanDepth: sanitizeScanDepth(value.scanDepth),
    showFiles: typeof value.showFiles === 'boolean' ? value.showFiles : defaults.showFiles,
    showHidden: typeof value.showHidden === 'boolean' ? value.showHidden : defaults.showHidden,
    confirmTrash: typeof value.confirmTrash === 'boolean' ? value.confirmTrash : defaults.confirmTrash,
    animations: typeof value.animations === 'boolean' ? value.animations : defaults.animations,
    automationRoots: Array.isArray(value.automationRoots)
      ? value.automationRoots.filter((root): root is string => typeof root === 'string' && root.length > 0)
      : defaults.automationRoots,
    windowState: sanitizeWindowState(value.windowState)
  }
}

/**
 * Atomic JSON settings store. Writes go to a temp file in the same directory
 * and are renamed into place, so a crash mid-write cannot truncate settings.
 */
export class SettingsStore {
  private settings: AppSettings = createDefaultSettings()
  private readonly filePath: string
  private writeQueue: Promise<void> = Promise.resolve()

  constructor(
    private readonly directory: string,
    fileName = 'settings.json'
  ) {
    this.filePath = path.join(directory, fileName)
  }

  get path(): string {
    return this.filePath
  }

  async load(): Promise<AppSettings> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8')
      this.settings = sanitizeSettings(JSON.parse(raw) as unknown)
    } catch {
      // Missing or corrupt settings fall back to defaults; the next write heals it.
      this.settings = createDefaultSettings()
    }
    return this.get()
  }

  get(): AppSettings {
    return structuredClone(this.settings)
  }

  async update(patch: Partial<AppSettings>): Promise<AppSettings> {
    this.settings = sanitizeSettings({ ...this.settings, ...patch, version: SETTINGS_VERSION })
    await this.persist()
    return this.get()
  }

  async setLastRoot(rootPath: string | null): Promise<AppSettings> {
    this.settings.lastRootPath = rootPath
    await this.persist()
    return this.get()
  }

  async addRecent(rootPath: string, name: string, openedAt = new Date()): Promise<void> {
    const entry: RecentRoot = {
      path: rootPath,
      name,
      lastOpenedAt: openedAt.toISOString()
    }

    this.settings.recents = [entry, ...this.settings.recents.filter((recent) => recent.path !== rootPath)].slice(
      0,
      MAX_RECENTS
    )
    this.settings.lastRootPath = rootPath
    await this.persist()
  }

  /**
   * Return only recents that still exist as directories. Missing entries are
   * dropped from the file lazily; a write failure must not block the call.
   */
  async recents(): Promise<RecentRoot[]> {
    const existing: RecentRoot[] = []

    for (const recent of this.settings.recents) {
      try {
        const stats = await fs.stat(recent.path)
        if (stats.isDirectory()) existing.push(recent)
      } catch {
        // Missing or unreadable: drop it from the list.
      }
    }

    if (existing.length !== this.settings.recents.length) {
      this.settings.recents = existing
      try {
        await this.persist()
      } catch {
        // Pruning is best-effort; keep returning the filtered list.
      }
    }

    return existing.map((recent) => ({ ...recent }))
  }

  async clearRecents(): Promise<void> {
    this.settings.recents = []
    this.settings.lastRootPath = null
    await this.persist()
  }

  private persist(): Promise<void> {
    const serialized = `${JSON.stringify(this.settings, null, 2)}\n`

    const write = async (): Promise<void> => {
      await fs.mkdir(this.directory, { recursive: true })
      const tempPath = path.join(
        this.directory,
        `.${path.basename(this.filePath)}.${process.pid}.${randomUUID()}.tmp`
      )

      try {
        await fs.writeFile(tempPath, serialized, { encoding: 'utf8', mode: 0o600 })
        await fs.rename(tempPath, this.filePath)
      } catch (error) {
        await fs.rm(tempPath, { force: true }).catch(() => undefined)
        throw error
      }
    }

    const next = this.writeQueue.then(write, write)
    this.writeQueue = next.catch(() => undefined)
    return next
  }
}
