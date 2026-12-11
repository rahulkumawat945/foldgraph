import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { nodeOperationsFs, type OperationsFs } from './fs-adapter'
import { errorCodeOf, friendlyMessage, toOperationError } from './errors'
import { hasBlockingConflicts } from './plan'
import type {
  ApplyResult,
  OperationError,
  OperationPlan,
  PlannedStep,
  ProgressEvent,
  StepResult,
  UndoEntry
} from './types'
import { OperationsError } from './types'
import type { UndoStore } from './undo-store'

/**
 * Sequential executor for a validated plan.
 *
 * Every step is attempted in order and reported individually. A pre-flight pass
 * revalidates the plan's directory snapshot and source/destination state before
 * the first mutation, so a stale or conflicted plan changes nothing on disk.
 * `move` falls back to copy → verify → trash on `EXDEV`; copy failures keep the
 * source and clean up any partial destination.
 */

export interface ExecContext {
  fs: OperationsFs
  trashItem: (absolutePath: string) => Promise<void>
  platform: NodeJS.Platform
  retryDelayMs: number
  now: () => number
}

export interface ExecuteDeps {
  trashItem: (absolutePath: string) => Promise<void>
  fs?: OperationsFs
  platform?: NodeJS.Platform
  /** Delay before the single Windows EBUSY/EPERM retry. Defaults to 150 ms. */
  retryDelayMs?: number
  now?: () => number
}

export const COPY_OPTIONS = {
  recursive: true,
  dereference: false,
  errorOnExist: true,
  force: false
} as const

export function createExecContext(deps: ExecuteDeps): ExecContext {
  return {
    fs: deps.fs ?? nodeOperationsFs,
    trashItem: deps.trashItem,
    platform: deps.platform ?? process.platform,
    retryDelayMs: deps.retryDelayMs ?? 150,
    now: deps.now ?? Date.now
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds)
  })
}

async function withWindowsRetry<T>(context: ExecContext, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    const code = errorCodeOf(error)
    if (context.platform !== 'win32' || (code !== 'EBUSY' && code !== 'EPERM')) throw error
    if (context.retryDelayMs > 0) await delay(context.retryDelayMs)
    return run()
  }
}

async function pathExists(context: ExecContext, targetPath: string): Promise<boolean> {
  try {
    await context.fs.lstat(targetPath)
    return true
  } catch (error) {
    const code = errorCodeOf(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') return false
    throw error
  }
}

async function assertDestinationFree(context: ExecContext, targetPath: string): Promise<void> {
  if (await pathExists(context, targetPath)) {
    throw new OperationsError('EEXIST', friendlyMessage('EEXIST'), targetPath)
  }
}

async function verifyCopy(context: ExecContext, source: string, destination: string): Promise<void> {
  let sourceStats
  let destinationStats
  try {
    sourceStats = await context.fs.lstat(source)
    destinationStats = await context.fs.lstat(destination)
  } catch (error) {
    throw toOperationError(error, destination)
  }

  if (sourceStats.isFile() && !sourceStats.isSymbolicLink()) {
    if (sourceStats.size !== destinationStats.size) {
      throw new OperationsError(
        'EIO',
        'The copied file does not match the original size.',
        destination
      )
    }
    return
  }

  if (sourceStats.isDirectory()) {
    // Best effort: compare direct entry counts so an interrupted recursive copy
    // is very unlikely to be mistaken for success.
    const [sourceEntries, destinationEntries] = await Promise.all([
      context.fs.readdir(source),
      context.fs.readdir(destination)
    ])
    if (sourceEntries.length !== destinationEntries.length) {
      throw new OperationsError('EIO', 'The copied folder is incomplete.', destination)
    }
  }
}

async function removeQuietly(context: ExecContext, targetPath: string): Promise<void> {
  try {
    await context.fs.rm(targetPath, { recursive: true, force: true })
  } catch {
    // Cleanup is best effort; the original failure is what the caller needs.
  }
}

/**
 * Remove an existing destination for an explicit "Replace" operation. Planner
 * has already restricted this to a file or an empty folder; a failure here
 * aborts the step before the source moves.
 */
async function removeDestination(context: ExecContext, targetPath: string): Promise<void> {
  await withWindowsRetry(context, () => context.fs.rm(targetPath, { recursive: true, force: false }))
}

/**
 * Re-check an explicit "Replace" immediately before deleting the destination.
 * The planner only permits a file or an empty folder, but that folder may have
 * gained content between plan and apply (another process, plan TTL). Refusing
 * here keeps the same typed conflict the planner reports instead of silently
 * deleting a tree.
 */
async function assertReplaceable(context: ExecContext, targetPath: string): Promise<void> {
  const stats = await context.fs.lstat(targetPath)
  if (!stats.isDirectory() || stats.isSymbolicLink()) return
  const entries = await context.fs.readdir(targetPath)
  if (entries.length > 0) {
    throw new OperationsError(
      'EEXIST',
      `"${path.basename(targetPath)}" is a folder that is not empty; only files and empty folders can be replaced.`,
      targetPath
    )
  }
}

async function crossVolumeMove(context: ExecContext, source: string, destination: string): Promise<void> {
  try {
    await withWindowsRetry(context, () => context.fs.cp(source, destination, COPY_OPTIONS))
  } catch (error) {
    // Never delete a destination we may not have created. EEXIST means another
    // process won the race.
    const code = errorCodeOf(error)
    if (code !== 'EEXIST' && code !== 'ERR_FS_CP_EEXIST') {
      await removeQuietly(context, destination)
    }
    throw error
  }

  try {
    await verifyCopy(context, source, destination)
  } catch (error) {
    await removeQuietly(context, destination)
    throw error
  }

  // The copy is complete and verified; only now is the source expendable.
  await context.trashItem(source)
}

async function renameCaseOnly(context: ExecContext, source: string, destination: string): Promise<void> {
  const temporary = path.join(path.dirname(source), `.__foldgraph_tmp__${randomUUID()}`)
  await withWindowsRetry(context, () => context.fs.rename(source, temporary))
  try {
    await withWindowsRetry(context, () => context.fs.rename(temporary, destination))
  } catch (error) {
    // Put the original name back before reporting so the item never disappears.
    await context.fs.rename(temporary, source).catch(() => undefined)
    throw error
  }
}

/** Move one entry, using the copy→verify→trash path when the OS reports EXDEV. */
export async function moveEntry(context: ExecContext, source: string, destination: string): Promise<void> {
  await assertDestinationFree(context, destination)
  try {
    await withWindowsRetry(context, () => context.fs.rename(source, destination))
  } catch (error) {
    if (errorCodeOf(error) === 'EXDEV') {
      await crossVolumeMove(context, source, destination)
      return
    }
    throw error
  }
}

/** Rename one entry, routing case-only changes through a temporary name. */
export async function renameEntry(
  context: ExecContext,
  source: string,
  destination: string,
  caseOnly: boolean
): Promise<void> {
  if (caseOnly) {
    await renameCaseOnly(context, source, destination)
    return
  }
  await moveEntry(context, source, destination)
}

/** Remove a copy during undo. Missing targets are failures, never silent. */
export async function removeEntry(context: ExecContext, targetPath: string): Promise<void> {
  await context.fs.rm(targetPath, { recursive: true, force: false })
}

async function executeStep(context: ExecContext, step: PlannedStep): Promise<void> {
  if (step.operation.op === 'trash') {
    try {
      await context.trashItem(step.source)
    } catch (error) {
      const code = errorCodeOf(error)
      const message = error instanceof Error ? error.message : ''
      if (code === '' && /gio|trash/i.test(message)) {
        throw new OperationsError('TRASH_UNAVAILABLE', friendlyMessage('TRASH_UNAVAILABLE'), step.source)
      }
      throw error
    }
    return
  }

  const destination = step.destination
  if (destination === null) {
    throw new OperationsError('INVALID_OPERATION', 'The plan step has no destination.', step.source)
  }

  const overwrite = step.operation.op === 'move' || step.operation.op === 'copy' ? step.operation.overwrite === true : false
  if (overwrite && (await pathExists(context, destination))) {
    await assertReplaceable(context, destination)
    await removeDestination(context, destination)
  }

  switch (step.operation.op) {
    case 'move':
      await moveEntry(context, step.source, destination)
      return
    case 'copy':
      await withWindowsRetry(context, () => context.fs.cp(step.source, destination, COPY_OPTIONS))
      return
    case 'rename':
      await renameEntry(context, step.source, destination, step.conflict === 'case-only')
      return
    case 'mkdir':
      await withWindowsRetry(context, () => context.fs.mkdir(destination))
      return
  }
}

function staleError(targetPath: string): OperationsError {
  return new OperationsError(
    'PLAN_STALE',
    'The folder changed after this plan was created. Re-plan and try again.',
    targetPath
  )
}

function failurePath(step: PlannedStep): string {
  if (step.operation.op === 'mkdir') return step.destination ?? step.source
  return step.source
}

/** Revalidate the plan before touching disk; any deviation means nothing runs. */
async function validateFreshPlan(plan: OperationPlan, context: ExecContext): Promise<void> {
  if (context.now() >= plan.expiresAt) {
    throw new OperationsError('PLAN_EXPIRED', 'This plan has expired. Re-plan and try again.')
  }
  if (hasBlockingConflicts(plan)) {
    throw new OperationsError('PLAN_CONFLICT', 'This plan still has unresolved conflicts.')
  }

  for (const snapshot of plan.snapshot) {
    let stats
    try {
      stats = await context.fs.stat(snapshot.path)
    } catch {
      throw staleError(snapshot.path)
    }
    if (!stats.isDirectory()) throw staleError(snapshot.path)
    if (stats.mtimeMs !== snapshot.mtimeMs || stats.size !== snapshot.size) {
      throw staleError(snapshot.path)
    }
  }

  for (const step of plan.steps) {
    if (step.operation.op !== 'mkdir') {
      try {
        await context.fs.lstat(step.source)
      } catch {
        throw staleError(step.source)
      }
    }

    const overwrite =
      (step.operation.op === 'move' || step.operation.op === 'copy') && step.operation.overwrite === true
    if (step.destination !== null && step.conflict !== 'case-only' && !overwrite) {
      if (await pathExists(context, step.destination)) {
        throw staleError(step.destination)
      }
    }
  }
}

export interface ApplyPlanInput extends ExecuteDeps {
  plan: OperationPlan
  shouldStop?: () => boolean
  onProgress?: (event: ProgressEvent) => void
  /** When supplied, a token and undo record are registered for this batch. */
  undoStore?: UndoStore
  undoToken?: string
}

export async function applyPlan(input: ApplyPlanInput): Promise<ApplyResult> {
  const context = createExecContext(input)
  const plan = input.plan
  const total = plan.steps.length
  const undoToken = input.undoToken ?? randomUUID()
  const completed: StepResult[] = []
  const failed: StepResult[] = []
  const skipped: StepResult[] = []
  const entries: UndoEntry[] = []

  await validateFreshPlan(plan, context)

  for (let index = 0; index < total; index += 1) {
    const step = plan.steps[index]

    if (index > 0 && input.shouldStop?.() === true) {
      for (let rest = index; rest < total; rest += 1) {
        const remaining = plan.steps[rest]
        skipped.push({ step: remaining, status: 'skipped' })
        input.onProgress?.({ step: remaining, index: rest, total, status: 'skipped' })
      }
      break
    }

    input.onProgress?.({ step, index, total, status: 'running' })
    try {
      await executeStep(context, step)
      completed.push({ step, status: 'done' })
      if (step.operation.op !== 'trash') {
        entries.push({ step, completedAt: context.now() })
      }
      input.onProgress?.({ step, index, total, status: 'done' })
    } catch (error) {
      const mapped: OperationError = toOperationError(error, failurePath(step))
      failed.push({ step, status: 'failed', error: mapped })
      input.onProgress?.({ step, index, total, status: 'failed', error: mapped })
    }
  }

  // Trash is irreversible, so it is never part of an undo/redo record. A
  // mixed batch keeps the token for its reversible steps only.
  const undoOperations = plan.steps
    .filter((step) => step.operation.op !== 'trash')
    .map((step) => step.operation)

  if (entries.length > 0) {
    input.undoStore?.add({
      token: undoToken,
      rootId: plan.rootId,
      rootPath: plan.rootPath,
      planId: plan.planId,
      actor: plan.actor,
      operations: undoOperations,
      entries,
      createdAt: context.now()
    })
  }

  return { planId: plan.planId, completed, failed, skipped, undoToken }
}
