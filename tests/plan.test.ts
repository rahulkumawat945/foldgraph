import { promises as fs } from 'node:fs'
import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  hasBlockingConflicts,
  isPlanExpired,
  PLAN_TTL_MS,
  PlanRegistry,
  planOperations,
  validateName,
  type Operation,
  type PlanOperationsOptions
} from '../src/core/operations'
import { createFixtureTree, type FixtureTree } from './fixtures'

describe('planOperations', () => {
  let tree: FixtureTree
  let realRoot: string
  const extraCleanup: string[] = []

  beforeEach(async () => {
    tree = await createFixtureTree({
      largeFolder: false,
      unreadableFolder: false,
      symlinks: false
    })
    realRoot = await fs.realpath(tree.root)
  })

  afterEach(async () => {
    for (const directory of extraCleanup.splice(0)) {
      await rm(directory, { recursive: true, force: true })
    }
    await tree.cleanup()
  })

  const at = (...segments: string[]): string => path.join(realRoot, ...segments)

  const plan = (operations: Operation[], overrides: Partial<PlanOperationsOptions> = {}) =>
    planOperations({ rootPath: tree.root, rootId: 'root-1', operations, ...overrides })

  it('builds destinations, a five-minute TTL, and a snapshot of affected directories', async () => {
    const result = await plan([
      { op: 'move', source: tree.visibleFile, destinationDir: tree.alpha },
      { op: 'copy', source: at('alpha', 'nested', 'note.md'), destinationDir: tree.beta },
      { op: 'mkdir', parentDir: tree.alpha, name: 'new-folder' }
    ])

    expect(result.steps).toHaveLength(3)
    expect(result.steps[0].destination).toBe(at('alpha', 'visible.txt'))
    expect(result.steps[1].destination).toBe(at('alpha', 'beta', 'note.md'))
    expect(result.steps[2].destination).toBe(at('alpha', 'new-folder'))
    expect(result.steps.every((step) => step.conflict === null)).toBe(true)
    expect(hasBlockingConflicts(result)).toBe(false)
    expect(result.expiresAt - result.createdAt).toBe(PLAN_TTL_MS)

    const snapshotPaths = result.snapshot.map((entry) => entry.path)
    expect(snapshotPaths).toContain(realRoot)
    expect(snapshotPaths).toContain(at('alpha'))
    expect(snapshotPaths).toContain(at('alpha', 'nested'))
    expect(snapshotPaths).toContain(at('alpha', 'beta'))
    expect(new Set(snapshotPaths).size).toBe(snapshotPaths.length)
  })

  it('marks an existing destination as a blocking conflict', async () => {
    const mkdir = await plan([{ op: 'mkdir', parentDir: tree.alpha, name: 'beta' }])
    expect(mkdir.steps[0].conflict).toBe('exists')
    expect(mkdir.steps[0].warning).toMatch(/already exists/i)
    expect(hasBlockingConflicts(mkdir)).toBe(true)

    const moveInPlace = await plan([
      { op: 'move', source: tree.visibleFile, destinationDir: tree.root }
    ])
    expect(moveInPlace.steps[0].conflict).toBe('exists')
    expect(hasBlockingConflicts(moveInPlace)).toBe(true)
  })

  it('detects a case-only rename on a case-insensitive volume', async () => {
    await fs.writeFile(at('CaseName.txt'), 'case', 'utf8')

    const result = await plan(
      [{ op: 'rename', path: at('CaseName.txt'), newName: 'casename.txt' }],
      { caseInsensitive: true }
    )

    expect(result.steps[0].conflict).toBe('case-only')
    expect(result.steps[0].warning).toMatch(/temporary name/i)
    expect(hasBlockingConflicts(result)).toBe(false)

    const normalRename = await plan(
      [{ op: 'rename', path: at('CaseName.txt'), newName: 'renamed.txt' }],
      { caseInsensitive: false }
    )
    expect(normalRename.steps[0].conflict).toBe(null)
  })

  it('flags a move across volumes but not a copy', async () => {
    const volumeId = async (dirPath: string): Promise<string | null> =>
      dirPath === realRoot ? 'volume-a' : 'volume-b'

    const move = await plan(
      [{ op: 'move', source: tree.visibleFile, destinationDir: tree.alpha }],
      { volumeId }
    )
    expect(move.steps[0].conflict).toBe('cross-volume')
    expect(move.steps[0].warning).toMatch(/copies the item/i)
    expect(hasBlockingConflicts(move)).toBe(false)

    const copy = await plan(
      [{ op: 'copy', source: tree.visibleFile, destinationDir: tree.alpha }],
      { volumeId }
    )
    expect(copy.steps[0].conflict).toBe(null)
  })

  it('reports invalid names as conflicts per platform', async () => {
    const invalid = await plan(
      [{ op: 'rename', path: tree.visibleFile, newName: '..' }],
      { platform: 'linux' }
    )
    expect(invalid.steps[0].conflict).toBe('invalid-name')
    expect(invalid.steps[0].destination).toBeNull()
    expect(hasBlockingConflicts(invalid)).toBe(true)

    const windowsReserved = await plan(
      [{ op: 'mkdir', parentDir: tree.root, name: 'CON' }],
      { platform: 'win32' }
    )
    expect(windowsReserved.steps[0].conflict).toBe('invalid-name')
    expect(windowsReserved.steps[0].warning).toMatch(/reserved/i)

    const windowsTrailingDot = await plan(
      [{ op: 'mkdir', parentDir: tree.root, name: 'folder.' }],
      { platform: 'win32' }
    )
    expect(windowsTrailingDot.steps[0].conflict).toBe('invalid-name')

    const macColon = await plan(
      [{ op: 'mkdir', parentDir: tree.root, name: 'a:b' }],
      { platform: 'darwin' }
    )
    expect(macColon.steps[0].conflict).toBe(null)
    expect(macColon.steps[0].warning).toMatch(/displays ":" as "\/"/)
  })

  it('rejects moving or copying a folder into itself or a descendant', async () => {
    await expect(
      plan([{ op: 'move', source: tree.alpha, destinationDir: tree.nested }])
    ).rejects.toMatchObject({ code: 'MOVE_INTO_DESCENDANT' })

    await expect(
      plan([{ op: 'copy', source: tree.alpha, destinationDir: tree.deep }])
    ).rejects.toMatchObject({ code: 'MOVE_INTO_DESCENDANT' })

    await expect(
      plan([{ op: 'move', source: tree.alpha, destinationDir: tree.alpha }])
    ).rejects.toMatchObject({ code: 'MOVE_INTO_DESCENDANT' })
  })

  it('rejects paths outside the root, the root itself, and missing sources', async () => {
    await expect(
      plan([{ op: 'move', source: path.join(tree.root, '..', 'outside.txt'), destinationDir: tree.root }])
    ).rejects.toMatchObject({ code: 'PATH_OUTSIDE_ROOT' })

    await expect(plan([{ op: 'trash', path: tree.root }])).rejects.toMatchObject({
      code: 'PATH_OUTSIDE_ROOT'
    })

    await expect(
      plan([{ op: 'trash', path: path.join(tree.root, 'never-existed.txt') }])
    ).rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND' })
  })

  it('dedupes identical operations with a warning', async () => {
    const operation: Operation = {
      op: 'move',
      source: tree.visibleFile,
      destinationDir: tree.alpha
    }
    const result = await plan([operation, operation])
    expect(result.steps).toHaveLength(1)
    expect(result.warnings.some((warning) => /Duplicate move/.test(warning))).toBe(true)
  })

  it('expires the plan after five minutes', async () => {
    let clock = 1_700_000_000_000
    const result = await plan([{ op: 'mkdir', parentDir: tree.root, name: 'created' }], {
      now: () => clock
    })

    expect(result.expiresAt).toBe(clock + PLAN_TTL_MS)
    expect(isPlanExpired(result, clock)).toBe(false)

    clock += PLAN_TTL_MS
    expect(isPlanExpired(result, clock)).toBe(true)
  })

  it('keeps at most the configured number of plans and scopes lookups by root', async () => {
    const registry = new PlanRegistry(3)
    let counter = 0
    const make = (name: string) =>
      plan([{ op: 'mkdir', parentDir: tree.root, name }], {
        plans: registry,
        idFactory: () => `plan-${++counter}`
      })

    const first = await make('created-1')
    await make('created-2')
    await make('created-3')
    expect(registry.size).toBe(3)

    const fourth = await make('created-4')
    expect(registry.size).toBe(3)
    expect(registry.get('root-1', first.planId)).toBeUndefined()
    expect(registry.get('root-1', fourth.planId)).toBeDefined()
    expect(registry.get('another-root', fourth.planId)).toBeUndefined()
    expect(new PlanRegistry().max).toBe(20)
  })

  it('marks two operations destined for the same new name as a conflict', async () => {
    const result = await plan(
      [
        { op: 'move', source: tree.visibleFile, destinationDir: tree.alpha, destinationName: 'same.txt' },
        { op: 'copy', source: tree.hiddenFile, destinationDir: tree.alpha, destinationName: 'same.txt' }
      ],
      { caseInsensitive: false }
    )
    expect(result.steps[0].conflict).toBeNull()
    expect(result.steps[1].conflict).toBe('exists')
    expect(result.steps[1].warning).toMatch(/already targets/i)
    expect(hasBlockingConflicts(result)).toBe(true)
  })

  it('rejects an invalid explicit destination name without a filesystem call', async () => {
    const result = await plan([
      { op: 'move', source: tree.visibleFile, destinationDir: tree.alpha, destinationName: 'a/b' }
    ])
    expect(result.steps[0].conflict).toBe('invalid-name')
    expect(result.steps[0].destination).toBeNull()
  })

  it('rejects a destination directory that is a symlink escaping the root', async () => {
    if (process.platform === 'win32') return

    const outside = await mkdtemp(path.join(tmpdir(), 'foldgraph-outside-'))
    extraCleanup.push(outside)
    await symlink(outside, path.join(tree.root, 'escape'))

    await expect(
      plan([{ op: 'move', source: tree.visibleFile, destinationDir: path.join(tree.root, 'escape') }])
    ).rejects.toMatchObject({ code: 'PATH_OUTSIDE_ROOT' })
  })
})

describe('validateName', () => {
  it('applies cross-platform rules', () => {
    expect(validateName('report.txt', { platform: 'linux' }).valid).toBe(true)
    expect(validateName('a\\b', { platform: 'linux' }).valid).toBe(true)
    expect(validateName('a:b', { platform: 'linux' }).valid).toBe(true)
    expect(validateName('a:b', { platform: 'darwin' }).valid).toBe(true)
    expect(validateName('a:b', { platform: 'darwin' }).warnings).toHaveLength(1)
    expect(validateName('a:b', { platform: 'win32' }).valid).toBe(false)
    expect(validateName('a\\b', { platform: 'win32' }).valid).toBe(false)
    expect(validateName('a/b', { platform: 'darwin' }).valid).toBe(false)
    expect(validateName('CON.txt', { platform: 'win32' }).valid).toBe(false)
    expect(validateName('com1', { platform: 'win32' }).valid).toBe(false)
    expect(validateName('folder.', { platform: 'win32' }).valid).toBe(false)
    expect(validateName('folder ', { platform: 'win32' }).valid).toBe(false)
  })

  it('rejects empty, dot, NUL, and over-long names', () => {
    expect(validateName('', { platform: 'linux' }).valid).toBe(false)
    expect(validateName('   ', { platform: 'linux' }).valid).toBe(false)
    expect(validateName('.', { platform: 'linux' }).valid).toBe(false)
    expect(validateName('..', { platform: 'linux' }).valid).toBe(false)
    expect(validateName('a\0b', { platform: 'linux' }).valid).toBe(false)
    expect(validateName('a'.repeat(256), { platform: 'linux' }).valid).toBe(false)
    expect(validateName('a'.repeat(255), { platform: 'linux' }).valid).toBe(true)
  })
})
