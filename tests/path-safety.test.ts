import { promises as fs } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  clearCaseSensitivityCache,
  isDescendant,
  isPathWithin,
  probeCaseSensitivity,
  resolveWithinRoot
} from '../src/core/path-safety'

let root: string
let outside: string

beforeEach(async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'foldgraph-paths-'))
  root = path.join(base, 'root')
  outside = path.join(base, 'outside')
  await mkdir(root)
  await mkdir(outside)
})

afterEach(async () => {
  clearCaseSensitivityCache()
  await rm(path.dirname(root), { recursive: true, force: true })
})

describe('resolveWithinRoot', () => {
  it('accepts children given as relative or absolute paths', async () => {
    const child = path.join(root, 'child')
    await mkdir(child)

    await expect(resolveWithinRoot(root, 'child')).resolves.toBe(await fs.realpath(child))
    await expect(resolveWithinRoot(root, child)).resolves.toBe(await fs.realpath(child))
  })

  it('returns the real root for the root itself unless a child is required', async () => {
    const realRoot = await fs.realpath(root)
    await expect(resolveWithinRoot(root, root)).resolves.toBe(realRoot)
    await expect(resolveWithinRoot(root, '.')).resolves.toBe(realRoot)
    await expect(resolveWithinRoot(root, root, { requireChild: true })).rejects.toMatchObject({
      code: 'PATH_OUTSIDE_ROOT'
    })
    await expect(resolveWithinRoot(root, '.', { requireChild: true })).rejects.toMatchObject({
      code: 'PATH_OUTSIDE_ROOT'
    })
  })

  it('rejects empty input, NUL bytes, parent escapes, and absolute escapes', async () => {
    await expect(resolveWithinRoot(root, '')).rejects.toMatchObject({ code: 'INVALID_PATH' })
    await expect(resolveWithinRoot(root, 'bad\0name')).rejects.toMatchObject({ code: 'INVALID_PATH' })
    await expect(resolveWithinRoot(root, '..')).rejects.toMatchObject({ code: 'PATH_OUTSIDE_ROOT' })
    await expect(resolveWithinRoot(root, path.join(root, '..', 'outside'))).rejects.toMatchObject({
      code: 'PATH_OUTSIDE_ROOT'
    })
    await expect(resolveWithinRoot(root, outside)).rejects.toMatchObject({ code: 'PATH_OUTSIDE_ROOT' })
    await expect(resolveWithinRoot(root, '/etc/passwd')).rejects.toMatchObject({ code: 'PATH_OUTSIDE_ROOT' })
  })

  it('resolves existing ancestors through symlinks inside the root', async () => {
    const real = path.join(root, 'real')
    await mkdir(real)
    await symlink(real, path.join(root, 'inside-link'))

    const resolved = await resolveWithinRoot(root, path.join(root, 'inside-link', 'new.txt'))
    expect(resolved).toBe(path.join(await fs.realpath(real), 'new.txt'))
  })

  it('rejects a target whose real ancestor escapes the root', async () => {
    await symlink(outside, path.join(root, 'escape'))
    await writeFile(path.join(outside, 'secret.txt'), 'secret', 'utf8')

    await expect(resolveWithinRoot(root, path.join(root, 'escape', 'secret.txt'))).rejects.toMatchObject({
      code: 'PATH_OUTSIDE_ROOT'
    })
    await expect(
      resolveWithinRoot(root, path.join(root, 'escape', 'secret.txt'), { followFinal: true })
    ).rejects.toMatchObject({ code: 'PATH_OUTSIDE_ROOT' })
  })

  it('does not follow a final symlink unless asked', async () => {
    await symlink(outside, path.join(root, 'escape'))

    await expect(resolveWithinRoot(root, path.join(root, 'escape'))).resolves.toBe(
      path.join(await fs.realpath(root), 'escape')
    )
    await expect(
      resolveWithinRoot(root, path.join(root, 'escape'), { followFinal: true })
    ).rejects.toMatchObject({ code: 'PATH_OUTSIDE_ROOT' })
  })

  it('accepts a missing tail under an existing directory', async () => {
    const resolved = await resolveWithinRoot(root, path.join(root, 'not', 'created', 'yet.txt'))
    expect(resolved).toBe(path.join(await fs.realpath(root), 'not', 'created', 'yet.txt'))
  })

  it('reports a symlink loop as ELOOP', async () => {
    await symlink('loop-b', path.join(root, 'loop-a'))
    await symlink('loop-a', path.join(root, 'loop-b'))

    await expect(
      resolveWithinRoot(root, path.join(root, 'loop-a'), { followFinal: true })
    ).rejects.toMatchObject({ code: 'ELOOP' })
  })
})

describe('isPathWithin and isDescendant', () => {
  it('treats the root as containing itself but not as a descendant', () => {
    expect(isPathWithin('/root', '/root')).toBe(true)
    expect(isPathWithin('/root', '/root/child')).toBe(true)
    expect(isPathWithin('/root', '/rooted')).toBe(false)
    expect(isDescendant('/root', '/root')).toBe(false)
    expect(isDescendant('/root', '/root/child')).toBe(true)
    expect(isDescendant('/root', '/root/child/grandchild')).toBe(true)
    expect(isDescendant('/root', '/other')).toBe(false)
  })

  it('is case-sensitive on POSIX unless asked otherwise', () => {
    expect(isDescendant('/root', '/Root/child')).toBe(false)
    expect(isDescendant('/root', '/Root/child', { caseInsensitive: true })).toBe(true)
    expect(isPathWithin('/root', '/ROOT')).toBe(false)
  })

  it('handles Windows paths and drive cases through path.win32', () => {
    const windows = { pathApi: path.win32 }

    expect(isPathWithin('C:\\Root', 'C:\\Root\\Child', windows)).toBe(true)
    expect(isDescendant('C:\\Root', 'C:\\Root\\Child', windows)).toBe(true)
    expect(isDescendant('C:\\Root', 'c:\\root\\child', windows)).toBe(true)
    expect(isDescendant('C:\\Root', 'C:\\Root', windows)).toBe(false)
    expect(isDescendant('C:\\Root', 'C:\\Rooted', windows)).toBe(false)
    expect(isDescendant('C:\\Root', 'D:\\Root\\Child', windows)).toBe(false)
    expect(isDescendant('C:\\Root', 'C:\\Root\\..\\Windows', windows)).toBe(false)

    expect(isDescendant('C:\\Root', 'c:\\root\\child', { ...windows, caseInsensitive: false })).toBe(false)
  })
})

describe('probeCaseSensitivity', () => {
  it('detects the temp volume and caches the result per directory', async () => {
    const first = await probeCaseSensitivity(root)
    const second = await probeCaseSensitivity(root)

    expect(typeof first).toBe('boolean')
    expect(second).toBe(first)

    await writeFile(path.join(root, 'Report.txt'), 'upper', 'utf8')
    const alternate = path.join(root, 'report.txt')
    let alternateExists = true
    try {
      await fs.access(alternate)
    } catch {
      alternateExists = false
    }
    expect(alternateExists).toBe(!first)
  })

  it('cleans up its probe file', async () => {
    await probeCaseSensitivity(root)
    const names = await readdir(root)
    expect(names.filter((name) => name.includes('foldgraph-case-probe'))).toEqual([])
  })

  it('throws a typed error for a missing directory', async () => {
    await expect(probeCaseSensitivity(path.join(root, 'missing'))).rejects.toMatchObject({
      code: 'PATH_NOT_FOUND'
    })
  })
})
