import type { OperationsFs } from './fs-adapter'
import { applyPlan } from './execute'
import { Journal } from './journal'
import { planOperations, PlanRegistry, type VolumeIdResolver } from './plan'
import type {
  Actor,
  ApplyResult,
  JournalQuery,
  JournalRecord,
  JournalRecordInput,
  Operation,
  OperationPlan,
  ProgressEvent,
  StepResult,
  UndoResult
} from './types'
import { OperationsError } from './types'
import { redoApply, undoApply } from './undo'
import { UndoStore } from './undo-store'

/**
 * Composition root for the operation engine: one planner registry, one undo
 * registry, one journal. Main/CommandBus can bind this per root without the
 * core taking an Electron dependency.
 *
 * Approval is accepted here but not enforced: automation allowlisting belongs
 * to the M3 CommandBus/settings layer (the IPC follow-up for this lane).
 */

export interface OperationsEngineOptions {
  rootPath: string
  rootId: string
  trashItem: (absolutePath: string) => Promise<void>
  /** Defaults to a Journal only when `journalPath` is supplied. */
  journalPath?: string
  journal?: Journal
  actor?: Actor
  platform?: NodeJS.Platform
  now?: () => number
  idFactory?: () => string
  maxPlans?: number
  retryDelayMs?: number
  caseInsensitive?: boolean
  volumeId?: VolumeIdResolver
  fs?: OperationsFs
  shouldStop?: () => boolean
  onProgress?: (event: ProgressEvent) => void
}

export class OperationsEngine {
  readonly rootPath: string
  readonly rootId: string
  readonly plans: PlanRegistry
  readonly undoes: UndoStore
  private readonly journalStore: Journal | undefined
  private readonly options: OperationsEngineOptions

  constructor(options: OperationsEngineOptions) {
    this.options = options
    this.rootPath = options.rootPath
    this.rootId = options.rootId
    this.plans = new PlanRegistry(options.maxPlans)
    this.undoes = new UndoStore()
    this.journalStore =
      options.journal ??
      (options.journalPath !== undefined ? new Journal({ filePath: options.journalPath, now: options.now }) : undefined)
  }

  plan(operations: Operation[], actor?: Actor): Promise<OperationPlan> {
    return planOperations({
      rootPath: this.rootPath,
      rootId: this.rootId,
      operations,
      actor: actor ?? this.options.actor ?? 'user',
      platform: this.options.platform,
      now: this.options.now,
      idFactory: this.options.idFactory,
      caseInsensitive: this.options.caseInsensitive,
      volumeId: this.options.volumeId,
      plans: this.plans
    })
  }

  async apply(planId: string, approval: Actor = 'user'): Promise<ApplyResult> {
    const plan = this.plans.get(this.rootId, planId)
    if (plan === undefined) {
      throw new OperationsError('PLAN_NOT_FOUND', 'This plan is no longer available. Re-plan and try again.')
    }

    const result = await applyPlan({
      plan,
      trashItem: this.options.trashItem,
      fs: this.options.fs,
      platform: this.options.platform,
      retryDelayMs: this.options.retryDelayMs,
      now: this.options.now,
      shouldStop: this.options.shouldStop,
      onProgress: this.options.onProgress,
      undoStore: this.undoes
    })

    // A plan is one-shot whether it fully succeeded or only partially applied.
    this.plans.delete(this.rootId, planId)
    await this.record('apply', plan.planId, approval, result)
    return result
  }

  async undo(token: string): Promise<UndoResult> {
    const record = this.undoes.get(token)
    if (record === undefined) {
      throw new OperationsError('PLAN_NOT_FOUND', 'This undo action is no longer available.')
    }

    const result = await undoApply({
      token,
      store: this.undoes,
      trashItem: this.options.trashItem,
      fs: this.options.fs,
      platform: this.options.platform,
      retryDelayMs: this.options.retryDelayMs,
      now: this.options.now,
      onProgress: this.options.onProgress
    })

    await this.recordSteps('undo', record.planId, record.actor, result.completed, result.failed, token)
    return result
  }

  async redo(token: string): Promise<ApplyResult> {
    const record = this.undoes.get(token)
    if (record === undefined) {
      throw new OperationsError('PLAN_NOT_FOUND', 'This redo action is no longer available.')
    }

    const result = await redoApply({
      token,
      store: this.undoes,
      plan: (operations) => this.plan(operations, record.actor),
      trashItem: this.options.trashItem,
      fs: this.options.fs,
      platform: this.options.platform,
      retryDelayMs: this.options.retryDelayMs,
      now: this.options.now,
      shouldStop: this.options.shouldStop,
      onProgress: this.options.onProgress
    })

    this.plans.delete(this.rootId, result.planId)
    await this.record('redo', result.planId, record.actor, result)
    return result
  }

  journal(query: JournalQuery = {}): Promise<JournalRecord[]> {
    if (this.journalStore === undefined) return Promise.resolve([])
    return this.journalStore.read(query)
  }

  private async record(
    action: 'apply' | 'redo',
    planId: string,
    actor: Actor,
    result: ApplyResult
  ): Promise<void> {
    await this.recordSteps(action, planId, actor, result.completed, result.failed, result.undoToken)
  }

  private async recordSteps(
    action: 'apply' | 'undo' | 'redo',
    planId: string,
    actor: Actor,
    completed: StepResult[],
    failed: StepResult[],
    undoToken: string
  ): Promise<void> {
    if (this.journalStore === undefined) return
    const records: JournalRecordInput[] = []
    for (const result of [...completed, ...failed]) {
      records.push({
        actor,
        action,
        planId,
        undoToken,
        operation: result.step.operation,
        source: result.step.source,
        destination: result.step.destination,
        result: result.status === 'done' ? 'success' : 'failure',
        error: result.error ?? null
      })
    }
    await this.journalStore.appendMany(records)
  }
}
