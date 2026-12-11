import { promises as fs } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_DIRECTORY_LIMIT,
  isPackageName,
  listDirectory,
  scanTree,
  type DirectoryEntry
} from '../src/core/scan'
import { createFixtureTree, LARGE_FOLDER_FILE_COUNT, type FixtureTree } from './fixtures'

let fixture: FixtureTree

beforeEach(async () => {
  fixture = await createFixtureTree({ largeFolder: false })
})

afterEach(async () => {
  await fixture.cleanup()
})

async function listRoot(overrides: Partial<Parameters<typeof listDirectory>[0]> = {}) {
  return listDirectory({ rootPath: fixture.root, dirPath: fixture.root, ...overrides })
}

function entryByName(entries: DirectoryEntry[], name: string): DirectoryEntry {
  const entry = entries.find((candidate) => candidate.name === name)
  if (entry === undefined) throw new Error(`Missing fixture entry ${name}`)
  return entry
}

function expectFolderOnlyEntries(entries: DirectoryEntry[]): void {
  for (const entry of entries) expect(entry.kind).toBe('folder')
}

describe('listDirectory', () => {
  it('lists files and folders with flags, sizes, and modification times', async () => {
    const listing = await listRoot({ showHidden: true })
    const names = listing.entries.map((entry) => entry.name)

    expect(names).toContain('alpha')
    expect(names).toContain('visible.txt')
    expect(names).toContain('.hidden-folder')
    expect(listing.path).toBe(await fs.realpath(fixture.root))
    expect(listing.truncated).toBe(false)
    expect(listing.total).toBe(listing.entries.length)

    const folder = entryByName(listing.entries, 'alpha')
    expect(folder).toMatchObject({ kind: 'folder', isSymlink: false, hasChildren: true })
    expect(folder.size).toBeUndefined()
    expect(folder.modifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)

    const file = entryByName(listing.entries, 'visible.txt')
    expect(file).toMatchObject({ kind: 'file', isSymlink: false, hasChildren: false })
    expect(file.size).toBe('visible'.length)
    expect(path.isAbsolute(file.path)).toBe(true)
  })

  it('hides dot entries by default and includes them on request', async () => {
    const visible = await listRoot()
    expect(visible.entries.map((entry) => entry.name)).not.toContain('.hidden-file.txt')
    expect(visible.entries.map((entry) => entry.name)).not.toContain('.hidden-folder')

    const all = await listRoot({ showHidden: true })
    expect(all.entries.map((entry) => entry.name)).toEqual(
      expect.arrayContaining(['.hidden-file.txt', '.hidden-folder'])
    )
  })

  it('returns folders only when showFiles is false', async () => {
    const listing = await listRoot({ showFiles: false, showHidden: true })

    expect(listing.entries.length).toBeGreaterThan(0)
    expectFolderOnlyEntries(listing.entries)
    expect(listing.entries.map((entry) => entry.name)).not.toContain('visible.txt')
    if (process.platform === 'darwin' || process.platform === 'win32') {
      expect(listing.entries.map((entry) => entry.name)).not.toContain('Sample.app')
    }
  })

  it('sorts folders first, then files with numeric, case-insensitive collation', async () => {
    const listing = await listDirectory({ rootPath: fixture.root, dirPath: fixture.sorting })

    expect(listing.entries.map((entry) => entry.name)).toEqual([
      '10-folder',
      'alpha',
      'Beta',
      'File-1.txt',
      'file-2.txt',
      'file-10.txt'
    ])
  })

  it('keeps a case-only pair distinct on a case-sensitive volume', async () => {
    if (!fixture.caseOnlyPair) return

    const listing = await listDirectory({
      rootPath: fixture.root,
      dirPath: path.join(fixture.root, 'case-only')
    })
    expect(listing.entries.map((entry) => entry.name)).toEqual(['Report.txt', 'report.txt'])
    expect(listing.total).toBe(2)
    expect(listing.truncated).toBe(false)
  })

  it('detects macOS/Windows packages and treats them as files for expansion', async () => {
    const listing = await listRoot({ showHidden: true })
    const packageEntry = entryByName(listing.entries, 'Sample.app')

    if (process.platform === 'darwin' || process.platform === 'win32') {
      expect(packageEntry).toMatchObject({ kind: 'file', isPackage: true, hasChildren: false })
    } else {
      expect(packageEntry).toMatchObject({ kind: 'folder', isPackage: false })
    }

    expect(isPackageName('Preview.app', 'darwin')).toBe(true)
    expect(isPackageName('Preview.APP', 'win32')).toBe(true)
    expect(isPackageName('Slides.key', 'darwin')).toBe(false)
    expect(isPackageName('Preview.app', 'linux')).toBe(false)
  })

  it('lists symlinks without following them, including a symlink loop and a dangling link', async () => {
    if (!fixture.symlinksCreated) return

    const listing = await listRoot({ showHidden: true })
    const loop = entryByName(listing.entries, 'loop-a')
    const broken = entryByName(listing.entries, 'broken-link')

    expect(loop).toMatchObject({ kind: 'file', isSymlink: true, hasChildren: false })
    expect(broken).toMatchObject({ kind: 'file', isSymlink: true })
    expect(broken.error).toBeUndefined()

    // A symlink to a directory is not a folder that can be expanded.
    const listingAgain = await listDirectory({ rootPath: fixture.root, dirPath: fixture.root })
    expect(entryByName(listingAgain.entries, 'loop-a').kind).toBe('file')
  })

  it('truncates at the default 500 entries and reports the unclipped total', async () => {
    const heavy = await createFixtureTree()
    try {
      const listing = await listDirectory({
        rootPath: heavy.root,
        dirPath: heavy.largeFolder,
        showFiles: true
      })

      expect(DEFAULT_DIRECTORY_LIMIT).toBe(500)
      expect(listing.entries).toHaveLength(500)
      expect(listing.total).toBe(LARGE_FOLDER_FILE_COUNT)
      expect(listing.truncated).toBe(true)

      const limited = await listDirectory({
        rootPath: heavy.root,
        dirPath: heavy.largeFolder,
        limit: 7
      })
      expect(limited.entries).toHaveLength(7)
      expect(limited.total).toBe(LARGE_FOLDER_FILE_COUNT)
      expect(limited.truncated).toBe(true)

      const filtered = await listDirectory({
        rootPath: heavy.root,
        dirPath: heavy.largeFolder,
        showFiles: false
      })
      expect(filtered.entries).toEqual([])
      expect(filtered.total).toBe(0)
      expect(filtered.truncated).toBe(false)
    } finally {
      await heavy.cleanup()
    }
  })

  it('lists a 1,000-entry directory in under 400 ms', async () => {
    const heavy = await createFixtureTree()
    try {
      const started = performance.now()
      const listing = await listDirectory({
        rootPath: heavy.root,
        dirPath: heavy.largeFolder,
        showFiles: true
      })
      const elapsed = performance.now() - started

      expect(listing.entries).toHaveLength(500)
      expect(elapsed).toBeLessThan(400)
    } finally {
      await heavy.cleanup()
    }
  })

  it('tolerates a per-entry inspection failure without failing the listing', async () => {
    const original = fs.lstat.bind(fs)
    const spy = vi.spyOn(fs, 'lstat').mockImplementation((async (
      target: Parameters<typeof fs.lstat>[0],
      options?: Parameters<typeof fs.lstat>[1]
    ) => {
      if (String(target).endsWith(`${path.sep}alpha`)) {
        throw Object.assign(new Error('denied'), { code: 'EACCES' })
      }
      return original(target, options as never)
    }) as typeof fs.lstat)

    try {
      const listing = await listRoot({ showHidden: true })
      const alpha = entryByName(listing.entries, 'alpha')
      expect(alpha.error).toEqual({ code: 'EACCES', message: expect.any(String) })
      expect(listing.entries.map((entry) => entry.name)).toContain('visible.txt')
    } finally {
      spy.mockRestore()
    }
  })

  it('throws typed errors for missing, non-directory, unreadable, and looping folders', async () => {
    await expect(
      listDirectory({ rootPath: fixture.root, dirPath: path.join(fixture.root, 'missing') })
    ).rejects.toMatchObject({ code: 'ENOENT' })

    await expect(
      listDirectory({ rootPath: fixture.root, dirPath: fixture.visibleFile })
    ).rejects.toMatchObject({ code: 'ENOTDIR' })

    await expect(
      listDirectory({ rootPath: fixture.root, dirPath: path.join(fixture.root, '..') })
    ).rejects.toMatchObject({ code: 'EINVAL' })

    if (fixture.symlinksCreated) {
      await expect(
        listDirectory({ rootPath: fixture.root, dirPath: fixture.loopA })
      ).rejects.toMatchObject({ code: 'ELOOP' })
    }

    const isRoot = typeof process.getuid === 'function' && process.getuid() === 0
    if (fixture.unreadableFolder !== null && !isRoot) {
      await expect(
        listDirectory({ rootPath: fixture.root, dirPath: fixture.unreadableFolder })
      ).rejects.toMatchObject({ code: 'EACCES' })

      // The parent listing itself still succeeds and reports the folder.
      const listing = await listRoot()
      expect(entryByName(listing.entries, 'unreadable').kind).toBe('folder')
    }
  })
})

describe('scanTree', () => {
  it('returns only the root at depth 0', async () => {
    const tree = await scanTree(fixture.root, { depth: 0 })

    expect(tree.depth).toBe(0)
    expect(tree.root.kind).toBe('folder')
    expect(tree.root.children).toBeUndefined()
    expect(tree.root.hasChildren).toBe(true)
  })

  it('loads one level at depth 1 without reading grandchildren', async () => {
    const tree = await scanTree(fixture.root, { depth: 1, showFiles: false })

    const alpha = tree.root.children?.find((node) => node.name === 'alpha')
    expect(alpha).toBeDefined()
    expect(alpha?.children).toBeUndefined()
    expect(alpha?.hasChildren).toBe(true)
    expect(tree.root.children?.map((node) => node.name)).not.toContain('visible.txt')
  })

  it('preloads breadth-first to the requested depth and corrects empty folders', async () => {
    const tree = await scanTree(fixture.root, { depth: 2, showFiles: false, showHidden: false })

    const alpha = tree.root.children?.find((node) => node.name === 'alpha')
    const nested = alpha?.children?.find((node) => node.name === 'nested')
    const large = tree.root.children?.find((node) => node.name === 'large')

    expect(alpha?.children?.map((node) => node.name)).toEqual(['beta', 'nested'])
    expect(nested?.children).toBeUndefined()
    expect(large?.children).toEqual([])
    expect(large?.hasChildren).toBe(false)
  })

  it('does not descend into symlinks or packages', async () => {
    const tree = await scanTree(fixture.root, { depth: 5, showHidden: true })

    const loop = tree.root.children?.find((node) => node.name === 'loop-a')
    const packageNode = tree.root.children?.find((node) => node.name === 'Sample.app')
    expect(loop?.children).toBeUndefined()
    expect(packageNode?.children).toBeUndefined()
    if (process.platform === 'darwin' || process.platform === 'win32') {
      expect(packageNode?.kind).toBe('file')
    }
  })

  it('reports per-directory truncation markers', async () => {
    const heavy = await createFixtureTree()
    try {
      const tree = await scanTree(heavy.root, { depth: 2, showFiles: true, limitPerDir: 10 })
      const large = tree.root.children?.find((node) => node.name === 'large')

      expect(large?.children).toHaveLength(10)
      expect(large?.total).toBe(1000)
      expect(large?.truncated).toBe(true)
    } finally {
      await heavy.cleanup()
    }
  })

  it('throws when the root itself cannot be read', async () => {
    await expect(scanTree(path.join(fixture.root, 'missing'), { depth: 1 })).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })
})
