import { Journal, OperationsEngine, OperationsError } from '@core/operations'
import type {
  Actor,
  ApplyResult,
  JournalQuery,
  JournalRecord,
  Operation,
  OperationPlan,
  ProgressEvent,
  UndoResult
} from '@shared/types'

/**
 * Main-process owner of one `OperationsEngine` per open root.
 *
 * Keeping this free of Electron imports makes the plan → apply → undo loop
 * testable with temp directories; `ipc.ts` supplies `shell.trashItem`, the
 * journal path under `userData`, and the progress broadcast.
 */

export interface RootPathSource {
  getRootPath(rootId: unknown): string
}

export interface OperationsServiceOptions {
  roots: RootPathSource
  trashItem: (absolutePath: string) => Promise<void>
  journalPath?: string
  /** Called for every step transition; the IPC layer broadcasts it to windows. */
  onProgress?: (rootId: string, progress: ProgressEvent) => void
  now?: () => number
  maxOperationsPerPlan?: number
}

interface RootEngineState {
  engine: OperationsEngine
  cancelRequested: boolean
  busy: boolean
}

const DEFAULT_MAX_OPERATIONS = 500

function requireRootId(rootId: unknown): string {
  if (typeof rootId !== 'string' || rootId.trim().length === 0) {
    throw new OperationsError('INVALID_PATH', 'The folder is no longer open.')
  }
  return rootId
}

function requireOperations(operations: unknown, max: number): Operation[] {
  if (!Array.isArray(operations) || operations.length === 0) {
    throw new OperationsError('INVALID_OPERATION', 'There is nothing to move.')
  }
  if (operations.length > max) {
    throw new OperationsError('INVALID_OPERATION', 'That batch is too large.')
  }
  return operations as Operation[]
}

export class OperationsService {
  private readonly states = new Map<string, RootEngineState>()
  private readonly journalStore: Journal | undefined
  private readonly maxOperations: number

  constructor(private readonly options: OperationsServiceOptions) {
    this.journalStore =
      options.journalPath === undefined
        ? undefined
        : new Journal({ filePath: options.journalPath, now: options.now })
    this.maxOperations = options.maxOperationsPerPlan ?? DEFAULT_MAX_OPERATIONS
  }

  plan(rootId: unknown, operations: unknown): Promise<OperationPlan> {
    const id = requireRootId(rootId)
    const batch = requireOperations(operations, this.maxOperations)
    return this.engineFor(id).engine.plan(batch, 'user')
  }

  async apply(rootId: unknown, planId: unknown, approval: Actor = 'user'): Promise<ApplyResult> {
    const id = requireRootId(rootId)
    if (typeof planId !== 'string' || planId.length === 0) {
      throw new OperationsError('PLAN_NOT_FOUND', 'This plan is no longer available.')
    }
    // Automation approval never reaches this service in the M2 lane.
    if (approval !== 'user') {
      throw new OperationsError('INVALID_OPERATION', 'Automation approval is not available yet.')
    }
    const state = this.stateFor(id)
    this.beginBatch(state)
    try {
      return await state.engine.apply(planId, 'user')
    } finally {
      state.busy = false
    }
  }

  async undo(rootId: unknown, token: unknown): Promise<UndoResult> {
    const id = requireRootId(rootId)
    if (typeof token !== 'string' || token.length === 0) {
      throw new OperationsError('PLAN_NOT_FOUND', 'This undo action is no longer available.')
    }
    const state = this.stateFor(id)
    this.beginBatch(state)
    try {
      return await state.engine.undo(token)
    } finally {
      state.busy = false
    }
  }

  async redo(rootId: unknown, token: unknown): Promise<ApplyResult> {
    const id = requireRootId(rootId)
    if (typeof token !== 'string' || token.length === 0) {
      throw new OperationsError('PLAN_NOT_FOUND', 'This redo action is no longer available.')
    }
    const state = this.stateFor(id)
    this.beginBatch(state)
    try {
      return await state.engine.redo(token)
    } finally {
      state.busy = false
    }
  }

  journal(rootId: unknown, query: JournalQuery = {}): Promise<JournalRecord[]> {
    requireRootId(rootId)
    if (this.journalStore === undefined) return Promise.resolve([])
    return this.journalStore.read(query)
  }

  /** Ask the in-flight batch to stop after its current item. */
  cancel(rootId: unknown): void {
    const id = requireRootId(rootId)
    const state = this.states.get(id)
    if (state !== undefined) state.cancelRequested = true
  }

  private beginBatch(state: RootEngineState): void {
    if (state.busy) {
      throw new OperationsError('EBUSY', 'Another change is already running. Wait for it to finish.')
    }
    state.busy = true
    state.cancelRequested = false
  }

  private stateFor(rootId: string): RootEngineState {
    const existing = this.states.get(rootId)
    if (existing !== undefined) return existing

    const rootPath = this.options.roots.getRootPath(rootId)
    const state: RootEngineState = {
      busy: false,
      cancelRequested: false,
      engine: undefined as unknown as OperationsEngine
    }
    state.engine = new OperationsEngine({
      rootPath,
      rootId,
      trashItem: this.options.trashItem,
      journal: this.journalStore,
      now: this.options.now,
      shouldStop: () => state.cancelRequested,
      onProgress: (progress) => this.options.onProgress?.(rootId, progress)
    })
    this.states.set(rootId, state)
    return state
  }

  private engineFor(rootId: string): RootEngineState {
    return this.stateFor(rootId)
  }
}
