import { promises as fs } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  nodeOperationsFs,
  OperationsEngine,
  PLAN_TTL_MS,
  type Operation,
  type OperationsEngineOptions,
  type OperationsFs
} from '../src/core/operations'
import { createFixtureTree, type FixtureTree } from './fixtures'

describe('operation engine', () => {
  let tree: FixtureTree
  let trashed: string[]
  let journalDirectory: string

  beforeEach(async () => {
    tree = await createFixtureTree({
      largeFolder: false,
      unreadableFolder: false,
      symlinks: false
    })
    trashed = []
    journalDirectory = await mkdtemp(path.join(tmpdir(), 'foldgraph-journal-'))
  })

  afterEach(async () => {
    await rm(journalDirectory, { recursive: true, force: true })
    await tree.cleanup()
  })

  const trashItem = async (absolutePath: string): Promise<void> => {
    trashed.push(absolutePath)
    await fs.rm(absolutePath, { recursive: true, force: true })
  }

  const engine = (overrides: Partial<OperationsEngineOptions> = {}): OperationsEngine =>
    new OperationsEngine({
      rootPath: tree.root,
      rootId: 'root-1',
      trashItem,
      platform: 'darwin',
      retryDelayMs: 0,
      ...overrides
    })

  const exists = async (targetPath: string): Promise<boolean> => {
    try {
      await fs.lstat(targetPath)
      return true
    } catch {
      return false
    }
  }

  const names = async (directory: string): Promise<string[]> => fs.readdir(directory)

  it('plans, applies, and undoes a three-step batch in reverse order', async () => {
    const progress: string[] = []
    const operations: Operation[] = [
      { op: 'mkdir', parentDir: tree.alpha, name: 'created' },
      { op: 'move', source: tree.visibleFile, destinationDir: tree.alpha },
      { op: 'copy', source: path.join(tree.alpha, 'nested', 'note.md'), destinationDir: tree.beta }
    ]
    const runner = engine({
      onProgress: (event) => {
        if (event.status === 'done') progress.push(event.step.operation.op)
      }
    })

    const plan = await runner.plan(operations)
    const result = await runner.apply(plan.planId)

    expect(result.completed).toHaveLength(3)
    expect(result.failed).toHaveLength(0)
    expect(progress).toEqual(['mkdir', 'move', 'copy'])
    expect(await exists(path.join(tree.alpha, 'visible.txt'))).toBe(true)
    expect(await fs.readFile(path.join(tree.alpha, 'visible.txt'), 'utf8')).toBe('visible')
    expect(await exists(path.join(tree.alpha, 'beta', 'note.md'))).toBe(true)
    expect(await exists(tree.visibleFile)).toBe(false)

    progress.length = 0
    const undo = await runner.undo(result.undoToken)

    expect(undo.completed).toHaveLength(3)
    expect(undo.failed).toHaveLength(0)
    expect(progress).toEqual(['copy', 'move', 'mkdir'])
    expect(await exists(tree.visibleFile)).toBe(true)
    expect(await exists(path.join(tree.alpha, 'created'))).toBe(false)
    expect(await exists(path.join(tree.alpha, 'beta', 'note.md'))).toBe(false)
  })

  it('applies and undoes a case-only rename through a temporary name', async () => {
    const source = path.join(tree.root, 'CaseName.txt')
    await writeFile(source, 'case', 'utf8')
    const runner = engine({ caseInsensitive: true })

    const plan = await runner.plan([{ op: 'rename', path: source, newName: 'casename.txt' }])
    expect(plan.steps[0].conflict).toBe('case-only')

    const result = await runner.apply(plan.planId)
    expect(result.completed).toHaveLength(1)
    expect(result.failed).toHaveLength(0)

    const renamed = await names(tree.root)
    expect(renamed).toContain('casename.txt')
    expect(renamed).not.toContain('CaseName.txt')

    const undo = await runner.undo(result.undoToken)
    expect(undo.failed).toHaveLength(0)
    const restored = await names(tree.root)
    expect(restored).toContain('CaseName.txt')
    expect(restored).not.toContain('casename.txt')
  })

  it('renames a file normally and restores the old name on undo', async () => {
    const source = path.join(tree.root, 'before.txt')
    await writeFile(source, 'rename', 'utf8')
    const runner = engine()

    const plan = await runner.plan([{ op: 'rename', path: source, newName: 'after.txt' }])
    expect(plan.steps[0].conflict).toBe(null)

    const result = await runner.apply(plan.planId)
    expect(result.completed).toHaveLength(1)
    expect(await exists(path.join(tree.root, 'after.txt'))).toBe(true)
    expect(await exists(source)).toBe(false)

    const undo = await runner.undo(result.undoToken)
    expect(undo.failed).toHaveLength(0)
    expect(await fs.readFile(source, 'utf8')).toBe('rename')
  })

  it('refuses a plan with a blocking conflict without changing disk', async () => {
    const runner = engine()
    const plan = await runner.plan([
      { op: 'copy', source: tree.visibleFile, destinationDir: tree.root }
    ])
    expect(plan.steps[0].conflict).toBe('exists')

    await expect(runner.apply(plan.planId)).rejects.toMatchObject({ code: 'PLAN_CONFLICT' })
    expect(await fs.readFile(tree.visibleFile, 'utf8')).toBe('visible')
  })

  it('rejects a stale plan before the first mutation', async () => {
    const runner = engine()
    const plan = await runner.plan([
      { op: 'move', source: tree.visibleFile, destinationDir: tree.alpha }
    ])

    await writeFile(path.join(tree.root, 'appeared.txt'), 'new', 'utf8')
    const future = new Date(Date.now() + 10_000)
    await fs.utimes(tree.root, future, future)

    await expect(runner.apply(plan.planId)).rejects.toMatchObject({ code: 'PLAN_STALE' })
    expect(await exists(tree.visibleFile)).toBe(true)
    expect(await exists(path.join(tree.alpha, 'visible.txt'))).toBe(false)
  })

  it('rejects an expired plan before the first mutation', async () => {
    let clock = 1_700_000_000_000
    const runner = engine({ now: () => clock })
    const plan = await runner.plan([{ op: 'mkdir', parentDir: tree.root, name: 'later' }])

    clock += PLAN_TTL_MS
    await expect(runner.apply(plan.planId)).rejects.toMatchObject({ code: 'PLAN_EXPIRED' })
    expect(await exists(path.join(tree.root, 'later'))).toBe(false)
  })

  it('falls back to copy, verify, and trash on EXDEV', async () => {
    const realVisible = await fs.realpath(tree.visibleFile)
    const fsMock: OperationsFs = {
      ...nodeOperationsFs,
      rename: async (from, to) => {
        if (from === realVisible) {
          throw Object.assign(new Error('cross-device link'), { code: 'EXDEV' })
        }
        return nodeOperationsFs.rename(from, to)
      }
    }
    const runner = engine({ fs: fsMock })
    const plan = await runner.plan([
      { op: 'move', source: tree.visibleFile, destinationDir: tree.alpha }
    ])

    const result = await runner.apply(plan.planId)
    expect(result.completed).toHaveLength(1)
    expect(result.failed).toHaveLength(0)
    expect(await fs.readFile(path.join(tree.alpha, 'visible.txt'), 'utf8')).toBe('visible')
    expect(await exists(tree.visibleFile)).toBe(false)
    expect(trashed).toEqual([realVisible])
  })

  it('keeps the source when the cross-volume copy fails', async () => {
    const realVisible = await fs.realpath(tree.visibleFile)
    const fsMock: OperationsFs = {
      ...nodeOperationsFs,
      rename: async (from, to) => {
        if (from === realVisible) {
          throw Object.assign(new Error('cross-device link'), { code: 'EXDEV' })
        }
        return nodeOperationsFs.rename(from, to)
      },
      cp: async () => {
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
      }
    }
    const runner = engine({ fs: fsMock })
    const plan = await runner.plan([
      { op: 'move', source: tree.visibleFile, destinationDir: tree.alpha }
    ])

    const result = await runner.apply(plan.planId)
    expect(result.completed).toHaveLength(0)
    expect(result.failed).toHaveLength(1)
    expect(result.failed[0].error?.code).toBe('ENOSPC')
    expect(await fs.readFile(tree.visibleFile, 'utf8')).toBe('visible')
    expect(await exists(path.join(tree.alpha, 'visible.txt'))).toBe(false)
    expect(trashed).toHaveLength(0)
  })

  it('retries once after EBUSY on Windows', async () => {
    const realVisible = await fs.realpath(tree.visibleFile)
    let renameCalls = 0
    const fsMock: OperationsFs = {
      ...nodeOperationsFs,
      rename: async (from, to) => {
        renameCalls += 1
        if (from === realVisible && renameCalls === 1) {
          throw Object.assign(new Error('busy'), { code: 'EBUSY' })
        }
        return nodeOperationsFs.rename(from, to)
      }
    }
    const runner = engine({ fs: fsMock, platform: 'win32', retryDelayMs: 0 })
    const plan = await runner.plan([
      { op: 'move', source: tree.visibleFile, destinationDir: tree.alpha }
    ])

    const result = await runner.apply(plan.planId)
    expect(result.completed).toHaveLength(1)
    expect(renameCalls).toBe(2)
    expect(await exists(path.join(tree.alpha, 'visible.txt'))).toBe(true)
  })

  it('stops after the current step and reports the rest as skipped', async () => {
    const namesToMove = ['stop-a.txt', 'stop-b.txt', 'stop-c.txt']
    await Promise.all(namesToMove.map((name) => writeFile(path.join(tree.root, name), name, 'utf8')))
    const runner = engine({ shouldStop: () => true })

    const plan = await runner.plan(
      namesToMove.map((name) => ({
        op: 'move' as const,
        source: path.join(tree.root, name),
        destinationDir: tree.alpha
      }))
    )
    const result = await runner.apply(plan.planId)

    expect(result.completed).toHaveLength(1)
    expect(result.skipped).toHaveLength(2)
    expect(await exists(path.join(tree.alpha, 'stop-a.txt'))).toBe(true)
    expect(await exists(path.join(tree.alpha, 'stop-b.txt'))).toBe(false)

    const undo = await runner.undo(result.undoToken)
    expect(undo.completed).toHaveLength(1)
    expect(await exists(path.join(tree.root, 'stop-a.txt'))).toBe(true)
  })

  it('reports a partial failure and continues with later steps', async () => {
    const namesToMove = ['partial-a.txt', 'partial-b.txt', 'partial-c.txt']
    await Promise.all(namesToMove.map((name) => writeFile(path.join(tree.root, name), name, 'utf8')))

    const realB = await fs.realpath(path.join(tree.root, 'partial-b.txt'))
    const fsMock: OperationsFs = {
      ...nodeOperationsFs,
      rename: async (from, to) => {
        if (from === realB) throw Object.assign(new Error('denied'), { code: 'EACCES' })
        return nodeOperationsFs.rename(from, to)
      }
    }
    const runner = engine({ fs: fsMock })
    const plan = await runner.plan(
      namesToMove.map((name) => ({
        op: 'move' as const,
        source: path.join(tree.root, name),
        destinationDir: tree.alpha
      }))
    )
    const result = await runner.apply(plan.planId)

    expect(result.completed).toHaveLength(2)
    expect(result.failed).toHaveLength(1)
    expect(result.failed[0].error?.code).toBe('EACCES')
    expect(result.failed[0].error?.path).toBe(realB)
    expect(await exists(path.join(tree.alpha, 'partial-a.txt'))).toBe(true)
    expect(await exists(path.join(tree.root, 'partial-b.txt'))).toBe(true)
    expect(await exists(path.join(tree.alpha, 'partial-c.txt'))).toBe(true)

    const undo = await runner.undo(result.undoToken)
    expect(undo.failed).toHaveLength(0)
    expect(await exists(path.join(tree.root, 'partial-a.txt'))).toBe(true)
    expect(await exists(path.join(tree.root, 'partial-c.txt'))).toBe(true)
  })

  it('restores all fifty items in a batch', async () => {
    const batch = Array.from({ length: 50 }, (_, index) => `batch-${String(index).padStart(3, '0')}.txt`)
    await Promise.all(batch.map((name) => writeFile(path.join(tree.root, name), name, 'utf8')))

    const runner = engine()
    const plan = await runner.plan(
      batch.map((name) => ({
        op: 'move' as const,
        source: path.join(tree.root, name),
        destinationDir: tree.alpha
      }))
    )
    expect(plan.steps).toHaveLength(50)

    const result = await runner.apply(plan.planId)
    expect(result.completed).toHaveLength(50)
    expect(result.failed).toHaveLength(0)

    const undo = await runner.undo(result.undoToken)
    expect(undo.completed).toHaveLength(50)
    expect(undo.failed).toHaveLength(0)

    const rootNames = await names(tree.root)
    const alphaNames = await names(tree.alpha)
    for (const name of batch) {
      expect(rootNames).toContain(name)
      expect(alphaNames).not.toContain(name)
    }
  })

  it('removes an empty created folder on undo and reports a non-empty one', async () => {
    const runner = engine()

    const emptyPlan = await runner.plan([{ op: 'mkdir', parentDir: tree.alpha, name: 'empty-dir' }])
    const emptyApply = await runner.apply(emptyPlan.planId)
    const emptyUndo = await runner.undo(emptyApply.undoToken)
    expect(emptyUndo.failed).toHaveLength(0)
    expect(await exists(path.join(tree.alpha, 'empty-dir'))).toBe(false)

    const fullPlan = await runner.plan([{ op: 'mkdir', parentDir: tree.alpha, name: 'full-dir' }])
    const fullApply = await runner.apply(fullPlan.planId)
    await writeFile(path.join(tree.alpha, 'full-dir', 'child.txt'), 'child', 'utf8')
    const fullUndo = await runner.undo(fullApply.undoToken)

    expect(fullUndo.completed).toHaveLength(0)
    expect(fullUndo.failed).toHaveLength(1)
    expect(fullUndo.failed[0].error?.code).toBe('ENOTEMPTY')
    expect(await exists(path.join(tree.alpha, 'full-dir'))).toBe(true)
  })

  it('applies trash but never records it for undo', async () => {
    const runner = engine()
    const plan = await runner.plan([{ op: 'trash', path: tree.visibleFile }])
    const result = await runner.apply(plan.planId)

    expect(result.completed).toHaveLength(1)
    expect(trashed).toHaveLength(1)
    expect(await exists(tree.visibleFile)).toBe(false)
    expect(runner.undoes.get(result.undoToken)).toBeUndefined()
    await expect(runner.undo(result.undoToken)).rejects.toMatchObject({ code: 'PLAN_NOT_FOUND' })
    expect(await exists(tree.visibleFile)).toBe(false)
  })

  it('filters trash out of a mixed batch redo so items are not trashed twice', async () => {
    const runner = engine()
    const plan = await runner.plan([
      { op: 'move', source: tree.visibleFile, destinationDir: tree.alpha },
      { op: 'trash', path: tree.hiddenFile }
    ])
    const applied = await runner.apply(plan.planId)
    expect(trashed).toHaveLength(1)

    await runner.undo(applied.undoToken)
    expect(await exists(tree.visibleFile)).toBe(true)

    const redone = await runner.redo(applied.undoToken)
    expect(redone.failed).toHaveLength(0)
    expect(trashed).toHaveLength(1)
    expect(await exists(path.join(tree.alpha, 'visible.txt'))).toBe(true)
  })

  it('refuses an overwrite when the destination gains content between plan and apply', async () => {
    const target = path.join(tree.root, 'raced')
    await mkdir(target)
    const runner = engine()
    const plan = await runner.plan([
      {
        op: 'move',
        source: tree.spaces,
        destinationDir: tree.root,
        destinationName: 'raced',
        overwrite: true
      }
    ])
    expect(plan.steps[0].conflict).toBeNull()

    // Another process adds a file after the plan; the apply must not delete it.
    await writeFile(path.join(target, 'late.txt'), 'late', 'utf8')

    const applied = await runner.apply(plan.planId)
    expect(applied.failed).toHaveLength(1)
    expect(applied.failed[0].error?.code).toBe('EEXIST')
    expect(applied.failed[0].error?.message).toMatch(/not empty/i)
    expect(await exists(path.join(target, 'late.txt'))).toBe(true)
    expect(await exists(tree.spaces)).toBe(true)
  })

  it('redoes an undone batch and refuses when the destination changed', async () => {
    const runner = engine()
    const plan = await runner.plan([
      { op: 'move', source: tree.visibleFile, destinationDir: tree.alpha }
    ])
    const applied = await runner.apply(plan.planId)
    await runner.undo(applied.undoToken)
    expect(await exists(tree.visibleFile)).toBe(true)

    const redone = await runner.redo(applied.undoToken)
    expect(redone.completed).toHaveLength(1)
    expect(await exists(path.join(tree.alpha, 'visible.txt'))).toBe(true)

    await runner.undo(applied.undoToken)
    await writeFile(path.join(tree.alpha, 'visible.txt'), 'blocker', 'utf8')
    await expect(runner.redo(applied.undoToken)).rejects.toMatchObject({ code: 'TREE_CHANGED' })
  })

  it('surfaces a typed error when the trash helper is unavailable', async () => {
    const runner = engine({
      trashItem: async () => {
        throw new Error('gio: Failed to move item to trash')
      }
    })
    const plan = await runner.plan([{ op: 'trash', path: tree.visibleFile }])
    const result = await runner.apply(plan.planId)

    expect(result.completed).toHaveLength(0)
    expect(result.failed).toHaveLength(1)
    expect(result.failed[0].error?.code).toBe('TRASH_UNAVAILABLE')
    expect(await exists(tree.visibleFile)).toBe(true)
  })

  it('applies a Keep Both destination name and restores the source on undo', async () => {
    const source = tree.visibleFile
    const destination = path.join(await fs.realpath(tree.alpha), 'visible 2.txt')
    const runner = engine()

    const plan = await runner.plan([
      { op: 'move', source, destinationDir: tree.alpha, destinationName: 'visible 2.txt' }
    ])
    expect(plan.steps[0].conflict).toBeNull()
    expect(plan.steps[0].destination).toBe(destination)

    const applied = await runner.apply(plan.planId)
    expect(applied.completed).toHaveLength(1)
    expect(await exists(destination)).toBe(true)
    expect(await exists(source)).toBe(false)

    const undone = await runner.undo(applied.undoToken)
    expect(undone.failed).toHaveLength(0)
    expect(await exists(source)).toBe(true)
    expect(await exists(destination)).toBe(false)
  })

  it('replaces an existing destination only when overwrite is explicit', async () => {
    const destination = path.join(tree.alpha, 'visible.txt')
    await writeFile(destination, 'old', 'utf8')
    const runner = engine()

    const blocked = await runner.plan([
      { op: 'move', source: tree.visibleFile, destinationDir: tree.alpha }
    ])
    expect(blocked.steps[0].conflict).toBe('exists')

    const plan = await runner.plan([
      { op: 'move', source: tree.visibleFile, destinationDir: tree.alpha, overwrite: true }
    ])
    expect(plan.steps[0].conflict).toBeNull()
    expect(plan.steps[0].warning).toMatch(/replaced/i)

    const applied = await runner.apply(plan.planId)
    expect(applied.completed).toHaveLength(1)
    expect(await fs.readFile(destination, 'utf8')).toBe('visible')
    expect(await exists(tree.visibleFile)).toBe(false)
  })

  it('refuses to replace a folder that is not empty', async () => {
    const target = path.join(tree.root, 'dropbox')
    await mkdir(target)
    await writeFile(path.join(target, 'kept.txt'), 'keep', 'utf8')

    const runner = engine()
    const plan = await runner.plan([
      {
        op: 'move',
        source: tree.spaces,
        destinationDir: tree.root,
        destinationName: 'dropbox',
        overwrite: true
      }
    ])
    expect(plan.steps[0].conflict).toBe('exists')
    expect(plan.steps[0].warning).toMatch(/not empty/i)
  })

  it('writes one journal record per applied step and audits undo', async () => {
    const runner = engine({ journalPath: path.join(journalDirectory, 'journal.jsonl') })
    const plan = await runner.plan([
      { op: 'move', source: tree.visibleFile, destinationDir: tree.alpha },
      { op: 'mkdir', parentDir: tree.alpha, name: 'audited' },
      { op: 'copy', source: path.join(tree.alpha, 'nested', 'note.md'), destinationDir: tree.beta }
    ])
    const result = await runner.apply(plan.planId)

    const applied = await runner.journal()
    expect(applied).toHaveLength(3)
    expect(applied.every((record) => record.action === 'apply')).toBe(true)
    expect(applied.every((record) => record.planId === plan.planId)).toBe(true)
    expect(applied.every((record) => record.undoToken === result.undoToken)).toBe(true)
    expect(applied.every((record) => record.result === 'success')).toBe(true)

    await runner.undo(result.undoToken)
    const all = await runner.journal()
    expect(all).toHaveLength(6)
    expect(all.filter((record) => record.action === 'undo')).toHaveLength(3)
    expect(all[0].action).toBe('undo')
  })
})
