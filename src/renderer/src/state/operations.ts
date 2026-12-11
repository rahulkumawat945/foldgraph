import { create } from 'zustand'
import type {
  ApplyResult,
  Operation,
  OperationError,
  OperationPlan,
  PlannedStep,
  ProgressEvent,
  StepResult,
  StepStatus,
  UndoResult
} from '@shared/types'
import {
  baseName,
  dedupeDragSources,
  dirName,
  isPathOrWithin,
  isSamePath,
  nextAvailableName,
  type PathPlatform
} from '../lib/paths'
import {
  applyOutcomeMessage,
  blockingSteps,
  buildResolvedOperations,
  destinationDirectoryFor,
  plannedDestinationName,
  type ConflictResolution
} from '../lib/operations'
import { useGraphStore, type ToastAction } from './store'

export type DropTargetKind = 'group' | 'row' | 'breadcrumb' | 'sidebar'

export interface DropTarget {
  path: string
  kind: DropTargetKind
}

export interface DragState {
  sources: string[]
  over: DropTarget | null
}

export type OperationPhase = 'idle' | 'planning' | 'applying' | 'undoing' | 'redoing'

export interface ProgressItem {
  step: PlannedStep
  status: StepStatus
  error?: OperationError
}

export interface ProgressState {
  visible: boolean
  finished: boolean
  total: number
  items: ProgressItem[]
  currentIndex: number
  title: string
  canCancel: boolean
  stopRequested: boolean
}

interface OperationStore {
  phase: OperationPhase
  undoStack: string[]
  redoStack: string[]
  drag: DragState | null
  conflict: OperationPlan | null
  conflictError: string | null
  progress: ProgressState | null

  beginDrag(sources: string[]): void
  setDropTarget(target: DropTarget | null): void
  canDropOn(targetDir: string): boolean
  endDrag(): void
  dropOnDirectory(targetDir: string, copy: boolean): Promise<void>
  moveSelectionTo(): Promise<void>

  resolveConflicts(resolutions: ConflictResolution[]): Promise<void>
  dismissConflicts(): void
  undoLast(): Promise<void>
  redoLast(): Promise<void>
  handleProgress(event: ProgressEvent): void
  stopBatch(): void
  dismissProgress(): void
  reset(): void
}

function activeRoot(): { id: string; path: string } | null {
  const root = useGraphStore.getState().root
  return root === null ? null : { id: root.id, path: root.path }
}

function toast(message: string, action?: ToastAction): void {
  useGraphStore.getState().showToast(message, action)
}

function progressFromPlan(plan: OperationPlan, title: string, visible: boolean): ProgressState {
  return {
    visible,
    finished: false,
    total: plan.steps.length,
    items: plan.steps.map((step) => ({ step, status: 'pending' as StepStatus })),
    currentIndex: 0,
    title,
    canCancel: true,
    stopRequested: false
  }
}

function finishedProgress(
  total: number,
  results: { completed: StepResult[]; failed: StepResult[]; skipped: StepResult[] },
  title: string,
  stopRequested: boolean
): ProgressState {
  return {
    visible: true,
    finished: true,
    total,
    items: [
      ...results.completed.map((result) => ({ step: result.step, status: 'done' as StepStatus })),
      ...results.failed.map((result) => ({
        step: result.step,
        status: 'failed' as StepStatus,
        ...(result.error !== undefined ? { error: result.error } : {})
      })),
      ...results.skipped.map((result) => ({ step: result.step, status: 'skipped' as StepStatus }))
    ],
    currentIndex: Math.max(0, total - 1),
    title,
    canCancel: false,
    stopRequested
  }
}

function resultFailures(results: ApplyResult | UndoResult): boolean {
  return results.failed.length > 0 || results.skipped.length > 0
}

function batchVerb(plan: OperationPlan): 'Moved' | 'Copied' {
  return plan.steps.length > 0 && plan.steps.every((step) => step.operation.op === 'copy') ? 'Copied' : 'Moved'
}

function singleSummary(plan: OperationPlan, platform: PathPlatform): { source?: string; destination?: string } {
  if (plan.steps.length !== 1) return {}
  const step = plan.steps[0]
  const destination = step.destination
  const targetDir = destination === null ? null : dirName(destination, platform)
  return {
    source: baseName(step.source, platform),
    ...(targetDir !== null ? { destination: baseName(targetDir, platform) } : {})
  }
}

export const useOperationStore = create<OperationStore>()((set, get) => {
  let revealTimer: number | null = null

  const clearReveal = (): void => {
    if (revealTimer !== null) {
      window.clearTimeout(revealTimer)
      revealTimer = null
    }
  }

  const finishBatch = async (
    plan: OperationPlan,
    result: ApplyResult,
    verb: 'Moved' | 'Copied'
  ): Promise<void> => {
    const platform = window.branch.platform
    const completed = result.completed
    if (completed.length > 0) {
      set((state) => ({
        undoStack: [...state.undoStack, result.undoToken],
        redoStack: []
      }))
      await useGraphStore.getState().refreshAfterMutation(completed, 'forward')
    }

    const names = singleSummary(plan, platform)
    const message = applyOutcomeMessage(
      verb,
      completed.length,
      result.failed.length,
      result.skipped.length,
      plan.steps.length,
      names.source,
      names.destination
    )

    if (resultFailures(result)) {
      set({
        phase: 'idle',
        progress: finishedProgress(
          plan.steps.length,
          result,
          result.failed.length > 0 ? 'Some changes failed' : 'Changes stopped',
          result.skipped.length > 0
        )
      })
      toast(message, { kind: 'review', label: 'Review' })
      return
    }

    set({ phase: 'idle', progress: null })
    toast(message, completed.length > 0 ? { kind: 'undo', label: 'Undo' } : undefined)
  }

  const executePlan = async (plan: OperationPlan, verb: 'Moved' | 'Copied'): Promise<void> => {
    const root = activeRoot()
    if (root === null) return

    const total = plan.steps.length
    const title = total === 1 ? 'Applying 1 change' : `Applying ${total} changes`
    set({ phase: 'applying', progress: progressFromPlan(plan, title, total > 5) })

    clearReveal()
    revealTimer = window.setTimeout(() => {
      const current = get()
      if (current.phase === 'applying' && current.progress !== null && !current.progress.visible) {
        set({ progress: { ...current.progress, visible: true } })
      }
    }, 500)

    const response = await window.branch.apply({ rootId: root.id, planId: plan.planId })
    clearReveal()

    if (useGraphStore.getState().root?.id !== root.id) {
      set({ phase: 'idle', progress: null })
      return
    }
    if (!response.ok) {
      set({ phase: 'idle', progress: null })
      toast(response.error.message)
      return
    }

    await finishBatch(plan, response.value, verb)
  }

  const runPlan = async (operations: Operation[], verb: 'Moved' | 'Copied'): Promise<void> => {
    const root = activeRoot()
    if (root === null) return
    if (get().phase !== 'idle') {
      toast('Wait for the current change to finish.')
      return
    }
    if (operations.length === 0) return

    set({ phase: 'planning', conflictError: null })
    const response = await window.branch.plan({ rootId: root.id, operations })

    if (useGraphStore.getState().root?.id !== root.id) {
      set({ phase: 'idle' })
      return
    }
    if (!response.ok) {
      set({ phase: 'idle' })
      toast(response.error.message)
      return
    }

    const plan = response.value
    if (plan.steps.length === 0) {
      set({ phase: 'idle' })
      toast('Nothing to change — those items are already there.')
      return
    }

    if (blockingSteps(plan).length > 0) {
      set({ phase: 'idle', conflict: plan, conflictError: null })
      return
    }

    if (plan.steps.some((step) => step.conflict === 'cross-volume')) {
      toast('Cross-volume move: copying to the new volume, then removing the original.')
    }

    await executePlan(plan, verb)
  }

  return {
    phase: 'idle',
    undoStack: [],
    redoStack: [],
    drag: null,
    conflict: null,
    conflictError: null,
    progress: null,

    beginDrag(sources): void {
      const platform = window.branch.platform
      const deduped = dedupeDragSources(sources, platform)
      if (deduped.length === 0) return
      set({ drag: { sources: deduped, over: null } })
    },

    setDropTarget(target): void {
      const drag = get().drag
      if (drag === null) return
      const current = drag.over
      if (current?.path === target?.path && current?.kind === target?.kind) return
      set({ drag: { ...drag, over: target } })
    },

    canDropOn(targetDir): boolean {
      const drag = get().drag
      const root = activeRoot()
      if (drag === null || root === null || get().phase !== 'idle') return false
      const platform = window.branch.platform
      const nodes = useGraphStore.getState().nodes
      if (!isPathOrWithin(root.path, targetDir, platform)) return false

      const candidates = drag.sources.filter(
        (source) => !isSamePath(dirName(source, platform), targetDir, platform)
      )
      if (candidates.length === 0) return false
      for (const source of candidates) {
        const node = nodes[source]
        if (node?.kind === 'folder' && isPathOrWithin(source, targetDir, platform)) return false
      }
      return true
    },

    endDrag(): void {
      if (get().drag !== null) set({ drag: null })
    },

    async dropOnDirectory(targetDir, copy): Promise<void> {
      const drag = get().drag
      set({ drag: null })
      if (drag === null) return

      const root = activeRoot()
      if (root === null) return
      const platform = window.branch.platform
      const nodes = useGraphStore.getState().nodes

      if (!isPathOrWithin(root.path, targetDir, platform)) {
        toast('You can only move items inside the open folder.')
        return
      }

      const sources = drag.sources.filter(
        (source) => !isSamePath(dirName(source, platform), targetDir, platform)
      )
      if (sources.length === 0) {
        toast('Already in that folder.')
        return
      }

      for (const source of sources) {
        const node = nodes[source]
        if (node?.kind === 'folder' && isPathOrWithin(source, targetDir, platform)) {
          toast("Can't move a folder into itself.")
          return
        }
      }

      const operations: Operation[] = sources.map((source) =>
        copy
          ? { op: 'copy', source, destinationDir: targetDir }
          : { op: 'move', source, destinationDir: targetDir }
      )
      await runPlan(operations, copy ? 'Copied' : 'Moved')
    },

    async moveSelectionTo(): Promise<void> {
      const root = activeRoot()
      if (root === null) return
      const selection = [...useGraphStore.getState().selection]
      if (selection.length === 0) {
        toast('Select an item to move first.')
        return
      }

      const response = await window.branch.pickMoveDestination(root.id)
      if (!response.ok) {
        toast(response.error.message)
        return
      }
      if (response.value === null) return

      const platform = window.branch.platform
      const targetDir = response.value
      const nodes = useGraphStore.getState().nodes
      const sources = selection.filter(
        (source) => !isSamePath(dirName(source, platform), targetDir, platform)
      )
      if (sources.length === 0) {
        toast('Already in that folder.')
        return
      }
      for (const source of sources) {
        if (nodes[source]?.kind === 'folder' && isPathOrWithin(source, targetDir, platform)) {
          toast("Can't move a folder into itself.")
          return
        }
      }

      const operations: Operation[] = sources.map((source) => ({
        op: 'move',
        source,
        destinationDir: targetDir
      }))
      await runPlan(operations, 'Moved')
    },

    async resolveConflicts(resolutions): Promise<void> {
      const plan = get().conflict
      const root = activeRoot()
      if (plan === null || root === null) return
      if (get().phase !== 'idle') return

      const platform = window.branch.platform
      const graph = useGraphStore.getState()
      const nodes = graph.nodes
      const resolutionBySource = new Map(resolutions.map((resolution) => [resolution.source, resolution]))

      const takenByDirectory = new Map<string, Set<string>>()
      for (const step of plan.steps) {
        const directory = destinationDirectoryFor(step, platform)
        if (directory === null) continue
        const taken = takenByDirectory.get(directory) ?? new Set<string>()
        for (const childId of graph.childrenByDir[directory] ?? []) {
          const child = nodes[childId]
          if (child !== undefined) taken.add(child.name)
        }
        const resolution = resolutionBySource.get(step.source)
        if (resolution?.choice !== 'skip') taken.add(plannedDestinationName(step, platform))
        takenByDirectory.set(directory, taken)
      }

      const nameBySource = new Map<string, string>()
      const counterBySource = new Map<string, number>()
      for (const step of plan.steps) {
        const resolution = resolutionBySource.get(step.source)
        if (resolution?.choice !== 'keep-both') continue
        const directory = destinationDirectoryFor(step, platform)
        if (directory === null) continue
        const taken = takenByDirectory.get(directory) ?? new Set<string>()
        const isDirectory = nodes[step.source]?.kind === 'folder'
        const picked = nextAvailableName(
          plannedDestinationName(step, platform),
          isDirectory,
          taken,
          platform
        )
        nameBySource.set(step.source, picked.name)
        counterBySource.set(step.source, picked.counter)
        taken.add(picked.name)
      }

      set({ phase: 'planning' })

      for (let attempt = 0; attempt < 25; attempt += 1) {
        const resolved = resolutions.map((resolution) => {
          if (resolution.choice !== 'keep-both') return resolution
          const name = nameBySource.get(resolution.source)
          return name === undefined ? resolution : { ...resolution, destinationName: name }
        })
        const operations = buildResolvedOperations(plan, resolved)

        if (operations.length === 0) {
          set({ phase: 'idle', conflict: null, conflictError: null })
          return
        }

        const response = await window.branch.plan({ rootId: root.id, operations })
        if (!response.ok) {
          set({ phase: 'idle' })
          toast(response.error.message)
          return
        }

        const nextPlan = response.value
        const blocking = blockingSteps(nextPlan)
        const retryable = blocking.filter(
          (step) => step.conflict === 'exists' && resolutionBySource.get(step.source)?.choice === 'keep-both'
        )

        if (blocking.length === 0) {
          set({ phase: 'idle', conflict: null, conflictError: null })
          await executePlan(nextPlan, batchVerb(nextPlan))
          return
        }

        if (retryable.length === 0) {
          set({
            phase: 'idle',
            conflict: nextPlan,
            conflictError: 'Some conflicts still block this batch. Pick another option.'
          })
          toast('Some conflicts could not be resolved.')
          return
        }

        // A destination appeared that the graph did not know about (for
        // example a file created by another app). Advance the suffix.
        for (const step of retryable) {
          const directory = destinationDirectoryFor(step, platform)
          if (directory === null) continue
          const taken = takenByDirectory.get(directory) ?? new Set<string>()
          const base = plannedDestinationName(step, platform)
          const isDirectory = nodes[step.source]?.kind === 'folder'
          const start = (counterBySource.get(step.source) ?? 1) + 1
          const picked = nextAvailableName(base, isDirectory, taken, platform, start)
          nameBySource.set(step.source, picked.name)
          counterBySource.set(step.source, picked.counter)
          taken.add(picked.name)
        }
      }

      set({
        phase: 'idle',
        conflictError: 'Keep Both could not find a free name. Rename the item and try again.'
      })
      toast('Could not resolve the conflicts.')
    },

    dismissConflicts(): void {
      if (get().phase === 'idle') set({ conflict: null, conflictError: null })
    },

    async undoLast(): Promise<void> {
      const root = activeRoot()
      const token = get().undoStack.at(-1)
      if (root === null || token === undefined || get().phase !== 'idle') return

      set({ phase: 'undoing', progress: null })
      const response = await window.branch.undo({ rootId: root.id, token })
      if (useGraphStore.getState().root?.id !== root.id) {
        set({ phase: 'idle' })
        return
      }
      if (!response.ok) {
        set({ phase: 'idle' })
        toast(response.error.message)
        return
      }

      const result = response.value
      set((state) => ({
        phase: 'idle',
        undoStack: state.undoStack.slice(0, -1),
        redoStack: [...state.redoStack, token]
      }))
      await useGraphStore.getState().refreshAfterMutation(result.completed, 'backward')

      if (result.failed.length > 0) {
        set({ progress: finishedProgress(result.completed.length + result.failed.length, result, 'Some items could not be undone', false) })
        toast('Undo partially failed', { kind: 'review', label: 'Review' })
        return
      }
      toast('Undone')
    },

    async redoLast(): Promise<void> {
      const root = activeRoot()
      const token = get().redoStack.at(-1)
      if (root === null || token === undefined || get().phase !== 'idle') return

      set({ phase: 'redoing', progress: null })
      const response = await window.branch.redo({ rootId: root.id, token })
      if (useGraphStore.getState().root?.id !== root.id) {
        set({ phase: 'idle' })
        return
      }
      if (!response.ok) {
        set({ phase: 'idle' })
        toast(response.error.message)
        return
      }

      const result = response.value
      set((state) => ({
        phase: 'idle',
        redoStack: state.redoStack.slice(0, -1),
        undoStack: [...state.undoStack, result.undoToken]
      }))
      await useGraphStore.getState().refreshAfterMutation(result.completed, 'forward')

      if (resultFailures(result)) {
        set({ progress: finishedProgress(result.completed.length + result.failed.length + result.skipped.length, result, 'Redo did not finish', false) })
        toast('Redo failed', { kind: 'review', label: 'Review' })
        return
      }
      toast('Redone')
    },

    handleProgress(event): void {
      const progress = get().progress
      if (progress === null || progress.finished) return
      const items = progress.items.map((item, index) =>
        index === event.index
          ? { ...item, status: event.status, ...(event.error !== undefined ? { error: event.error } : {}) }
          : item
      )
      set({ progress: { ...progress, items, currentIndex: event.index } })
    },

    stopBatch(): void {
      const progress = get().progress
      if (progress === null || progress.finished || progress.stopRequested) return
      set({ progress: { ...progress, stopRequested: true, canCancel: false } })
      const root = activeRoot()
      if (root !== null) void window.branch.cancel(root.id)
    },

    dismissProgress(): void {
      if (get().progress?.finished === true) set({ progress: null })
    },

    reset(): void {
      clearReveal()
      set({
        phase: 'idle',
        undoStack: [],
        redoStack: [],
        drag: null,
        conflict: null,
        conflictError: null,
        progress: null
      })
    }
  }
})

let lastRootId: string | null = null
useGraphStore.subscribe((state) => {
  const id = state.root?.id ?? null
  if (id === lastRootId) return
  lastRootId = id
  useOperationStore.getState().reset()
})
