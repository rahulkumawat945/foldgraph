import { promises as fs } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Operation, ProgressEvent } from '../src/shared/types'
import { OperationsService } from '../src/main/operations'
import { createFixtureTree, type FixtureTree } from './fixtures'

/**
 * The plan → apply → undo → redo loop through the same main-process service the
 * IPC handlers use, without Electron. This is the "undo stack through the IPC
 * boundary" test the M2.2 ticket asks for.
 */
describe('OperationsService', () => {
  let tree: FixtureTree
  let journalDirectory: string
  let service: OperationsService
  const progress: ProgressEvent[] = []

  const exists = async (targetPath: string): Promise<boolean> => {
    try {
      await fs.lstat(targetPath)
      return true
    } catch {
      return false
    }
  }

  beforeEach(async () => {
    tree = await createFixtureTree({
      largeFolder: false,
      unreadableFolder: false,
      symlinks: false,
      caseOnlyPair: false
    })
    journalDirectory = await mkdtemp(path.join(tmpdir(), 'foldgraph-service-'))
    progress.length = 0
    service = new OperationsService({
      roots: { getRootPath: () => tree.root },
      trashItem: async (targetPath) => {
        await fs.rm(targetPath, { recursive: true, force: true })
      },
      journalPath: path.join(journalDirectory, 'journal.jsonl'),
      onProgress: (_rootId, event) => progress.push(event)
    })
  })

  afterEach(async () => {
    await rm(journalDirectory, { recursive: true, force: true })
    await tree.cleanup()
  })

  it('plans, applies, undoes, and redoes a batch with the same tokens', async () => {
    const operations: Operation[] = [
      { op: 'move', source: tree.visibleFile, destinationDir: tree.alpha },
      { op: 'copy', source: path.join(tree.alpha, 'nested', 'note.md'), destinationDir: tree.beta }
    ]
    const plan = await service.plan('root-1', operations)
    expect(plan.steps).toHaveLength(2)
    expect(plan.actor).toBe('user')

    const applied = await service.apply('root-1', plan.planId)
    expect(applied.completed).toHaveLength(2)
    expect(applied.failed).toHaveLength(0)
    expect(progress.filter((event) => event.status === 'done')).toHaveLength(2)
    expect(await exists(path.join(tree.alpha, 'visible.txt'))).toBe(true)
    expect(await exists(tree.visibleFile)).toBe(false)

    const undone = await service.undo('root-1', applied.undoToken)
    expect(undone.failed).toHaveLength(0)
    expect(await exists(tree.visibleFile)).toBe(true)
    expect(await exists(path.join(tree.alpha, 'visible.txt'))).toBe(false)

    const redone = await service.redo('root-1', applied.undoToken)
    expect(redone.failed).toHaveLength(0)
    expect(await exists(path.join(tree.alpha, 'visible.txt'))).toBe(true)

    const journal = await service.journal('root-1')
    expect(journal.some((record) => record.action === 'apply')).toBe(true)
    expect(journal.some((record) => record.action === 'undo')).toBe(true)
    expect(journal.some((record) => record.action === 'redo')).toBe(true)
  })

  it('stops after the current item when canceled and reports skipped steps', async () => {
    const runner = new OperationsService({
      roots: { getRootPath: () => tree.root },
      trashItem: async (targetPath) => {
        await fs.rm(targetPath, { recursive: true, force: true })
      },
      onProgress: (_rootId, event) => {
        if (event.status === 'done' && event.index === 0) runner.cancel('root-1')
      }
    })

    const sources = [
      tree.visibleFile,
      tree.hiddenFile,
      path.join(tree.spaces, 'inner file.txt')
    ]
    const plan = await runner.plan(
      'root-1',
      sources.map((source) => ({ op: 'move', source, destinationDir: tree.alpha }) satisfies Operation)
    )
    expect(plan.steps).toHaveLength(3)

    const applied = await runner.apply('root-1', plan.planId)
    expect(applied.completed).toHaveLength(1)
    expect(applied.skipped).toHaveLength(2)
    expect(applied.failed).toHaveLength(0)
  })

  it('routes an invalid plan through a typed OperationsError', async () => {
    await expect(
      service.plan('root-1', [{ op: 'move', source: tree.alpha, destinationDir: tree.deep }])
    ).rejects.toMatchObject({ code: 'MOVE_INTO_DESCENDANT' })
  })

  it('refuses to undo a created folder after content was added', async () => {
    const plan = await service.plan('root-1', [
      { op: 'mkdir', parentDir: tree.root, name: 'new-folder' }
    ])
    const applied = await service.apply('root-1', plan.planId)
    expect(applied.failed).toHaveLength(0)
    const created = path.join(tree.root, 'new-folder')
    expect(await exists(created)).toBe(true)

    await fs.writeFile(path.join(created, 'note.txt'), 'keep', 'utf8')
    const undone = await service.undo('root-1', applied.undoToken)
    expect(undone.failed).toHaveLength(1)
    expect(undone.failed[0].error?.code).toBe('ENOTEMPTY')
    expect(await exists(path.join(created, 'note.txt'))).toBe(true)
  })

  it('never puts a trash-only batch on the undo stack', async () => {
    const plan = await service.plan('root-1', [{ op: 'trash', path: tree.visibleFile }])
    const applied = await service.apply('root-1', plan.planId)
    expect(applied.completed).toHaveLength(1)
    expect(await exists(tree.visibleFile)).toBe(false)
    await expect(service.undo('root-1', applied.undoToken)).rejects.toMatchObject({
      code: 'PLAN_NOT_FOUND'
    })
  })
})
