import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_RECENTS, SettingsStore } from '../src/main/settings'

let tempDir: string
let userDataDir: string

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), 'foldgraph-settings-'))
  userDataDir = path.join(tempDir, 'userData')
})

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true })
})

async function makeFolder(name: string): Promise<string> {
  const folder = path.join(tempDir, name)
  await mkdir(folder, { recursive: true })
  return folder
}

function settingsFile(): string {
  return path.join(userDataDir, 'settings.json')
}

describe('SettingsStore', () => {
  it('starts from the documented defaults', async () => {
    const store = new SettingsStore(userDataDir)
    const settings = await store.load()

    expect(settings).toEqual({
      version: 1,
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
    })
  })

  it('persists an update atomically and reloads it', async () => {
    const store = new SettingsStore(userDataDir)
    await store.load()
    await store.update({ theme: 'dark', showFiles: true, scanDepth: 4 })

    const onDisk = JSON.parse(await readFile(settingsFile(), 'utf8')) as Record<string, unknown>
    expect(onDisk.theme).toBe('dark')
    expect(onDisk.showFiles).toBe(true)
    expect(onDisk.scanDepth).toBe(4)

    const entries = await readdir(userDataDir)
    expect(entries).toEqual(['settings.json'])

    const reloaded = new SettingsStore(userDataDir)
    const settings = await reloaded.load()
    expect(settings.theme).toBe('dark')
    expect(settings.showFiles).toBe(true)
  })

  it('dedupes recents by path and keeps the newest first', async () => {
    const store = new SettingsStore(userDataDir)
    await store.load()

    const folder = await makeFolder('alpha')
    await store.addRecent(folder, 'alpha', new Date('2026-01-01T00:00:00.000Z'))
    await store.addRecent(folder, 'alpha', new Date('2026-02-01T00:00:00.000Z'))

    const recents = await store.recents()
    expect(recents).toEqual([{ path: folder, name: 'alpha', lastOpenedAt: '2026-02-01T00:00:00.000Z' }])
    expect(store.get().lastRootPath).toBe(folder)
  })

  it('caps recents at ten entries', async () => {
    const store = new SettingsStore(userDataDir)
    await store.load()

    for (let index = 0; index < MAX_RECENTS + 3; index += 1) {
      const folder = await makeFolder(`folder-${index}`)
      await store.addRecent(folder, `folder-${index}`, new Date(Date.UTC(2026, 0, 1, 0, 0, index)))
    }

    const recents = await store.recents()
    expect(recents).toHaveLength(MAX_RECENTS)
    expect(recents[0]?.name).toBe(`folder-${MAX_RECENTS + 2}`)
    expect(recents.at(-1)?.name).toBe('folder-3')
  })

  it('drops missing folders lazily and rewrites the file', async () => {
    const store = new SettingsStore(userDataDir)
    await store.load()

    const first = await makeFolder('first')
    const second = await makeFolder('second')
    const third = await makeFolder('third')

    await store.addRecent(first, 'first', new Date('2026-01-01T00:00:00.000Z'))
    await store.addRecent(second, 'second', new Date('2026-01-02T00:00:00.000Z'))
    await store.addRecent(third, 'third', new Date('2026-01-03T00:00:00.000Z'))

    await rm(second, { recursive: true, force: true })

    const recents = await store.recents()
    expect(recents.map((recent) => recent.name)).toEqual(['third', 'first'])

    const onDisk = JSON.parse(await readFile(settingsFile(), 'utf8')) as { recents: unknown[] }
    expect(onDisk.recents).toHaveLength(2)
  })

  it('clears recents and the last root', async () => {
    const store = new SettingsStore(userDataDir)
    await store.load()

    const folder = await makeFolder('alpha')
    await store.addRecent(folder, 'alpha')
    await store.clearRecents()

    expect(await store.recents()).toEqual([])
    expect(store.get().lastRootPath).toBeNull()
  })

  it('falls back to defaults when the file is corrupt', async () => {
    await mkdir(userDataDir, { recursive: true })
    await writeFile(settingsFile(), '{ this is not json', 'utf8')

    const store = new SettingsStore(userDataDir)
    const settings = await store.load()
    expect(settings.theme).toBe('system')
    expect(settings.recents).toEqual([])
  })

  it('sanitizes invalid persisted values and recents', async () => {
    await mkdir(userDataDir, { recursive: true })
    await writeFile(
      settingsFile(),
      JSON.stringify({
        version: 99,
        recents: [
          { path: '/alpha', name: 'alpha', lastOpenedAt: '2026-01-01T00:00:00.000Z' },
          { path: '/alpha', name: 'alpha duplicate', lastOpenedAt: '2026-01-02T00:00:00.000Z' },
          { path: 42, name: 'invalid', lastOpenedAt: 'nope' }
        ],
        lastRootPath: '',
        theme: 'neon',
        scanDepth: 99,
        showFiles: 'yes',
        automationRoots: ['/alpha', 7],
        windowState: { width: 100, height: 100 }
      }),
      'utf8'
    )

    const store = new SettingsStore(userDataDir)
    const settings = await store.load()

    expect(settings.version).toBe(1)
    expect(settings.recents).toEqual([{ path: '/alpha', name: 'alpha', lastOpenedAt: '2026-01-01T00:00:00.000Z' }])
    expect(settings.lastRootPath).toBeNull()
    expect(settings.theme).toBe('system')
    expect(settings.scanDepth).toBe(2)
    expect(settings.showFiles).toBe(false)
    expect(settings.automationRoots).toEqual(['/alpha'])
    expect(settings.windowState).toBeNull()
  })
})
