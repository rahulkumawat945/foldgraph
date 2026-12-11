/**
 * Operation engine contracts for FoldGraph.
 *
 * These types are intentionally local to `src/core` for the M2.1 lane: the
 * renderer-owned `src/shared/types.ts` is being edited by the M1 UI sprint, so
 * the shared promotion happens in a small follow-up once both branches land.
 * Nothing here imports Electron or React.
 */

export type Operation =
  | { op: 'move'; source: string; destinationDir: string }
  | { op: 'copy'; source: string; destinationDir: string }
  | { op: 'rename'; path: string; newName: string }
  | { op: 'mkdir'; parentDir: string; name: string }
  | { op: 'trash'; path: string }

export type OperationKind = Operation['op']

export type ConflictKind = 'exists' | 'case-only' | 'cross-volume' | 'invalid-name'

export type Actor = 'user' | 'automation'

/**
 * One validated unit of a plan. `destination` is null for trash and for names
 * that failed validation (the step is reported as a blocking conflict so the
 * caller can re-plan with a corrected name).
 */
export interface PlannedStep {
  operation: Operation
  source: string
  destination: string | null
  conflict: ConflictKind | null
  warning?: string
}

/** Directory fingerprint used to detect a plan going stale between plan/apply. */
export interface DirectorySnapshot {
  path: string
  mtimeMs: number
  size: number
}

export const PLAN_TTL_MS = 5 * 60 * 1000
export const MAX_PLANS = 20

export interface OperationPlan {
  planId: string
  rootId: string
  /** Absolute root the plan is bound to; never crosses into the renderer as fs. */
  rootPath: string
  actor: Actor
  steps: PlannedStep[]
  warnings: string[]
  createdAt: number
  expiresAt: number
  /** One entry per affected directory, captured after validation. */
  snapshot: DirectorySnapshot[]
}

export type OperationErrorCode =
  | 'INVALID_OPERATION'
  | 'INVALID_PATH'
  | 'PATH_OUTSIDE_ROOT'
  | 'SOURCE_NOT_FOUND'
  | 'MOVE_INTO_DESCENDANT'
  | 'NOT_A_DIRECTORY'
  | 'PLAN_EXPIRED'
  | 'PLAN_STALE'
  | 'PLAN_NOT_FOUND'
  | 'PLAN_CONFLICT'
  | 'TREE_CHANGED'
  | 'NOT_UNDONE'
  | 'TRASH_UNAVAILABLE'
  | 'EACCES'
  | 'EPERM'
  | 'EBUSY'
  | 'ENOSPC'
  | 'ENOTEMPTY'
  | 'EEXIST'
  | 'ENOENT'
  | 'EXDEV'
  | 'ENOTDIR'
  | 'EIO'

export interface OperationError {
  code: OperationErrorCode
  message: string
  path?: string
}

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

export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped'

export interface StepResult {
  step: PlannedStep
  status: StepStatus
  error?: OperationError
}

export interface ApplyResult {
  planId: string
  completed: StepResult[]
  failed: StepResult[]
  /** Steps never attempted because `shouldStop()` returned true. */
  skipped: StepResult[]
  undoToken: string
}

export interface ProgressEvent {
  step: PlannedStep
  index: number
  total: number
  status: StepStatus
  error?: OperationError
}

/** One reversible completed step, recorded in reverse order by undo. */
export interface UndoEntry {
  step: PlannedStep
  completedAt: number
}

export interface UndoRecord {
  token: string
  rootId: string
  rootPath: string
  planId: string
  actor: Actor
  operations: Operation[]
  entries: UndoEntry[]
  createdAt: number
  undoneAt?: number
}

export interface UndoResult {
  token: string
  completed: StepResult[]
  failed: StepResult[]
  skipped: StepResult[]
}

export type JournalAction = 'apply' | 'undo' | 'redo'
export type JournalResult = 'success' | 'failure' | 'skipped'

export interface JournalRecord {
  timestamp: string
  actor: Actor
  action: JournalAction
  planId: string
  undoToken: string
  operation: Operation
  source: string
  destination: string | null
  result: JournalResult
  error: OperationError | null
}

/** Input to `journal.append` / `appendMany`; the journal stamps `timestamp`. */
export type JournalRecordInput = Omit<JournalRecord, 'timestamp'> & { timestamp?: string }

export interface JournalQuery {
  since?: string
  limit?: number
}
