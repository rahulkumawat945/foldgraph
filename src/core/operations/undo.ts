import { applyPlan, createExecContext, moveEntry, removeEntry, renameEntry, type ExecuteDeps } from './execute'
import { errorCodeOf, friendlyMessage, toOperationError } from './errors'
import { hasBlockingConflicts } from './plan'
import type {
  ApplyResult,
  Operation,
  OperationPlan,
  PlannedStep,
  ProgressEvent,
  StepResult,
  UndoResult
} from './types'
import { OperationsError } from './types'
import type { UndoStore } from './undo-store'

/**
 * Undo/redo for completed batches.
 *
 * Undo walks the recorded steps in reverse order and reports each result; a
 * failure never rolls back the items that already succeeded. Trash is not
 * recorded, so it is never resurrected. Redo re-plans the original operation
 * list and refuses when the tree no longer permits it.
 */

export interface UndoApplyInput extends ExecuteDeps {
  token: string
  store: UndoStore
  onProgress?: (event: ProgressEvent) => void
}

export interface RedoApplyInput extends ExecuteDeps {
  token: string
  store: UndoStore
  /** Planner bound to the record's root (the engine supplies this). */
  plan: (operations: Operation[]) => Promise<OperationPlan>
  onProgress?: (event: ProgressEvent) => void
  shouldStop?: () => boolean
}

async function pathExists(targetPath: string, context: ReturnType<typeof createExecContext>): Promise<boolean> {
  try {
    await context.fs.lstat(targetPath)
    return true
  } catch (error) {
    const code = errorCodeOf(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') return false
    throw error
  }
}

function missingError(targetPath: string): OperationsError {
  return new OperationsError('ENOENT', friendlyMessage('ENOENT'), targetPath)
}

function occupiedError(targetPath: string): OperationsError {
  return new OperationsError('EEXIST', friendlyMessage('EEXIST'), targetPath)
}

async function reverseStep(context: ReturnType<typeof createExecContext>, step: PlannedStep): Promise<void> {
  const destination = step.destination
  if (step.operation.op === 'trash') {
    throw new OperationsError('INVALID_OPERATION', 'Trash cannot be undone.', step.source)
  }
  if (destination === null) {
    throw new OperationsError('INVALID_OPERATION', 'The undo record has no destination.', step.source)
  }

  switch (step.operation.op) {
    case 'move': {
      if (!(await pathExists(destination, context))) throw missingError(destination)
      if (await pathExists(step.source, context)) throw occupiedError(step.source)
      await moveEntry(context, destination, step.source)
      return
    }
    case 'copy':
      if (!(await pathExists(destination, context))) throw missingError(destination)
      await removeEntry(context, destination)
      return
    case 'rename': {
      if (!(await pathExists(destination, context))) throw missingError(destination)
      const caseOnly =
        step.conflict === 'case-only' ||
        (step.source !== destination && step.source.toLowerCase() === destination.toLowerCase())
      if (!caseOnly && (await pathExists(step.source, context))) throw occupiedError(step.source)
      await renameEntry(context, destination, step.source, caseOnly)
      return
    }
    case 'mkdir':
      await context.fs.rmdir(destination)
      return
  }
}

export async function undoApply(input: UndoApplyInput): Promise<UndoResult> {
  const record = input.store.get(input.token)
  if (record === undefined) {
    throw new OperationsError('PLAN_NOT_FOUND', 'This undo action is no longer available.')
  }

  const context = createExecContext(input)
  const completed: StepResult[] = []
  const failed: StepResult[] = []
  const total = record.entries.length

  for (let offset = total - 1; offset >= 0; offset -= 1) {
    const step = record.entries[offset].step
    input.onProgress?.({ step, index: total - 1 - offset, total, status: 'running' })
    try {
      await reverseStep(context, step)
      completed.push({ step, status: 'done' })
      input.onProgress?.({ step, index: total - 1 - offset, total, status: 'done' })
    } catch (error) {
      const mapped = toOperationError(error, step.destination ?? step.source)
      failed.push({ step, status: 'failed', error: mapped })
      input.onProgress?.({ step, index: total - 1 - offset, total, status: 'failed', error: mapped })
    }
  }

  record.undoneAt = context.now()
  return { token: record.token, completed, failed, skipped: [] }
}

export async function redoApply(input: RedoApplyInput): Promise<ApplyResult> {
  const record = input.store.get(input.token)
  if (record === undefined) {
    throw new OperationsError('PLAN_NOT_FOUND', 'This redo action is no longer available.')
  }
  if (record.undoneAt === undefined) {
    throw new OperationsError('NOT_UNDONE', 'Only an undone batch can be redone.', record.rootPath)
  }

  let plan: OperationPlan
  try {
    plan = await input.plan(record.operations)
  } catch {
    throw new OperationsError(
      'TREE_CHANGED',
      'The folder changed since the undo; redo is no longer available.',
      record.rootPath
    )
  }
  if (hasBlockingConflicts(plan)) {
    throw new OperationsError(
      'TREE_CHANGED',
      'The folder changed since the undo; redo is no longer available.',
      record.rootPath
    )
  }

  const result = await applyPlan({
    plan,
    trashItem: input.trashItem,
    fs: input.fs,
    platform: input.platform,
    retryDelayMs: input.retryDelayMs,
    now: input.now,
    shouldStop: input.shouldStop,
    onProgress: input.onProgress,
    undoStore: input.store
  })
  record.undoneAt = undefined
  return result
}
