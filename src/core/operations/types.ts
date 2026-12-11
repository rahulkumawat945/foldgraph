/**
 * Operation engine contracts.
 *
 * The shapes were promoted to `src/shared/types.ts` when the engine was wired
 * over IPC; this module re-exports them so the pure core and its tests keep a
 * local import path. Only the error class and its runtime import stay here.
 */

export type {
  Actor,
  ApplyResult,
  ConflictKind,
  DirectorySnapshot,
  JournalAction,
  JournalQuery,
  JournalRecord,
  JournalRecordInput,
  JournalResult,
  Operation,
  OperationError,
  OperationErrorCode,
  OperationKind,
  OperationPlan,
  PlannedStep,
  ProgressEvent,
  StepResult,
  StepStatus,
  UndoEntry,
  UndoRecord,
  UndoResult
} from '@shared/types'

export { MAX_PLANS, PLAN_TTL_MS } from '@shared/types'

import type { OperationErrorCode } from '@shared/types'

export class OperationsError extends Error {
  readonly code: OperationErrorCode
  readonly path?: string

  constructor(code: OperationErrorCode, message: string, targetPath?: string) {
    super(message)
    this.name = 'OperationsError'
    this.code = code
    if (targetPath !== undefined) this.path = targetPath
  }
}
