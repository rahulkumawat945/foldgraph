import type { ApplyResult, GraphNode, StepResult } from '@shared/types'

/**
 * Trash confirmation and undoability rules.
 *
 * `shell.trashItem` is irreversible from FoldGraph's point of view, so the
 * confirmation depends on the setting and the selection shape:
 *
 * - any folder always confirms (a folder is a whole subtree),
 * - a multi-selection always confirms (one click removing several items),
 * - a single file skips the sheet only when `confirmTrash` is off.
 */
export function shouldConfirmTrash(
  targets: readonly GraphNode[],
  confirmTrash: boolean
): boolean {
  if (targets.length === 0) return false
  if (confirmTrash) return true
  if (targets.length > 1) return true
  return targets.some((target) => target.kind === 'folder')
}

/** True when a finished batch contains nothing undo can restore. */
export function isTrashOnlyResult(results: {
  completed: readonly StepResult[]
  failed: readonly StepResult[]
  skipped: readonly StepResult[]
}): boolean {
  const done = results.completed.filter((result) => result.status === 'done')
  if (done.length === 0) return false
  return done.every((result) => result.step.operation.op === 'trash')
}

/** Number of completed steps that undo can reverse (everything but trash). */
export function reversibleCount(result: ApplyResult): number {
  return result.completed.filter(
    (step) => step.status === 'done' && step.step.operation.op !== 'trash'
  ).length
}

export const TRASH_UNDO_REFUSAL =
  "Trash can't be undone here — recover the items from Finder or Explorer."
