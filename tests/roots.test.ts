import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { pickFolder, RootRegistry, type DirectoryPicker } from '../src/main/roots'

let tempDir: string
let registry: RootRegistry

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), 'foldgraph-roots-'))
  registry = new RootRegistry()
})

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true })
})

async function makeFolder(name: string): Promise<string> {
  const folder = path.join(tempDir, name)
  await mkdir(folder, { recursive: true })
  return folder
}

describe('RootRegistry', () => {
  it('registers the resolved real path and reuses the id for the same folder', async () => {
    const folder = await makeFolder('Alpha')
    const first = await registry.openRoot(folder)

    expect(first.path).toBe(await realpath(folder))
    expect(first.name).toBe('Alpha')
    expect(first.id).toHaveLength(36)

    const second = await registry.openRoot(folder)
    expect(second.id).toBe(first.id)
    expect(registry.getRootPath(first.id)).toBe(first.path)
  })

  it('registers a symlinked folder by its real target and reuses that id', async () => {
    const folder = await makeFolder('target')
    const link = path.join(tempDir, 'link')
    await symlink(folder, link)

    const direct = await registry.openRoot(folder)
    const viaLink = await registry.openRoot(link)

    expect(viaLink.id).toBe(direct.id)
    expect(viaLink.path).toBe(await realpath(folder))
  })

  it('rejects an empty path', async () => {
    await expect(registry.openRoot('')).rejects.toMatchObject({ code: 'INVALID_PATH' })
    await expect(registry.openRoot(42)).rejects.toMatchObject({ code: 'INVALID_PATH' })
  })

  it('rejects a file instead of a directory', async () => {
    const file = path.join(tempDir, 'notes.txt')
    await writeFile(file, 'hello', 'utf8')

    await expect(registry.openRoot(file)).rejects.toMatchObject({ code: 'NOT_A_DIRECTORY' })
  })

  it('rejects a path that does not exist', async () => {
    await expect(registry.openRoot(path.join(tempDir, 'missing'))).rejects.toMatchObject({
      code: 'PATH_NOT_FOUND'
    })
  })

  it('rejects a symlink whose target is missing', async () => {
    const link = path.join(tempDir, 'broken-link')
    await symlink(path.join(tempDir, 'missing-target'), link)

    await expect(registry.openRoot(link)).rejects.toMatchObject({ code: 'PATH_NOT_FOUND' })
  })

  it('lists real children inside the root', async () => {
    const root = await makeFolder('root')
    const child = path.join(root, 'child')
    await mkdir(child)
    await writeFile(path.join(root, 'notes.txt'), 'hello', 'utf8')

    const info = await registry.openRoot(root)
    const listing = await registry.listChildren(info.id, info.path)
    expect(listing.entries.map((entry) => entry.name)).toEqual(['child', 'notes.txt'])
    expect(listing.entries[0]).toMatchObject({ kind: 'folder', parentId: info.path })
    expect(listing.total).toBe(2)
    expect(listing.truncated).toBe(false)
  })

  it('rejects a listing target outside the root', async () => {
    const root = await makeFolder('root')
    const info = await registry.openRoot(root)

    await expect(registry.listChildren(info.id, '..')).rejects.toMatchObject({ code: 'PATH_OUTSIDE_ROOT' })
  })

  it('rejects a symlinked target that escapes the root', async () => {
    const root = await makeFolder('root')
    const outside = await makeFolder('outside')
    await symlink(outside, path.join(root, 'escape'))

    const info = await registry.openRoot(root)
    await expect(registry.listChildren(info.id, path.join(root, 'escape'))).rejects.toMatchObject({
      code: 'PATH_OUTSIDE_ROOT'
    })
  })

  it('rejects a listing for an unknown root id', async () => {
    await expect(registry.listChildren('not-a-root', tempDir)).rejects.toMatchObject({
      code: 'ROOT_NOT_FOUND'
    })
  })
})

describe('pickFolder', () => {
  function fakePicker(result: { canceled: boolean; filePaths: string[] }): DirectoryPicker {
    return {
      showOpenDialog: async () => result
    }
  }

  it('returns null when the picker is canceled', async () => {
    await expect(pickFolder(registry, fakePicker({ canceled: true, filePaths: [] }))).resolves.toBeNull()
  })

  it('registers the chosen directory', async () => {
    const folder = await makeFolder('picked')

    const root = await pickFolder(registry, fakePicker({ canceled: false, filePaths: [folder] }))
    expect(root?.name).toBe('picked')
    expect(root?.path).toBe(await realpath(folder))
  })

  it('propagates an invalid pick as a typed failure', async () => {
    const file = path.join(tempDir, 'not-a-folder.txt')
    await writeFile(file, 'hello', 'utf8')

    await expect(pickFolder(registry, fakePicker({ canceled: false, filePaths: [file] }))).rejects.toMatchObject({
      code: 'NOT_A_DIRECTORY'
    })
  })
})
