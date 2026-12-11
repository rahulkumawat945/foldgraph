import type { GraphNode, Operation, OperationPlan, PlannedStep } from '@shared/types'
import { baseName, dirName, type PathPlatform } from './paths'

/**
 * Pure conflict-resolution helpers. The sheet never mutates a plan: it returns
 * a resolution list and the store re-plans a fresh `Operation[]`.
 */

export type ConflictChoice = 'keep-both' | 'replace' | 'skip'

export interface ConflictResolution {
  /** Planned step source, which is unique within one plan. */
  source: string
  choice: ConflictChoice
  /** Set for keep-both; a validated base name such as `Report 2.pdf`. */
  destinationName?: string
}

export function blockingSteps(plan: OperationPlan): PlannedStep[] {
  return plan.steps.filter((step) => step.conflict === 'exists' || step.conflict === 'invalid-name')
}

export function plannedDestinationName(step: PlannedStep, platform: PathPlatform = 'darwin'): string {
  const operation = step.operation
  if (operation.op === 'move' || operation.op === 'copy') {
    return operation.destinationName ?? baseName(step.source, platform)
  }
  if (step.destination !== null) return baseName(step.destination, platform)
  return baseName(step.source, platform)
}

export function destinationDirectoryFor(
  step: PlannedStep,
  platform: PathPlatform = 'darwin'
): string | null {
  const operation = step.operation
  if (operation.op === 'move' || operation.op === 'copy') return operation.destinationDir
  if (operation.op === 'mkdir') return operation.parentDir
  if (operation.op === 'rename') {
    return step.destination !== null ? dirName(step.destination, platform) : dirName(step.source, platform)
  }
  return null
}

/**
 * Replace is destructive and acts on the destination, not the source. The
 * engine independently enforces "file or empty folder"; the UI uses the loaded
 * graph node for the destination to hide the choice when it knows that folder
 * has children. A destination the graph has not loaded stays ineligible.
 */
export function canReplaceStep(step: PlannedStep, nodes: Record<string, GraphNode>): boolean {
  if (step.conflict !== 'exists') return false
  const operation = step.operation
  if (operation.op !== 'move' && operation.op !== 'copy') return false
  if (step.destination === null) return false
  const node = nodes[step.destination]
  if (node === undefined) return false
  if (node.kind === 'file') return true
  return node.kind === 'folder' && !node.hasChildren
}

export function buildResolvedOperations(
  plan: OperationPlan,
  resolutions: readonly ConflictResolution[]
): Operation[] {
  const bySource = new Map(resolutions.map((resolution) => [resolution.source, resolution]))
  const operations: Operation[] = []

  for (const step of plan.steps) {
    const resolution = bySource.get(step.source)
    if (resolution?.choice === 'skip') continue

    const operation = step.operation
    if (resolution === undefined) {
      operations.push(operation)
      continue
    }

    if (resilientMove(operation)) {
      if (resolution.choice === 'keep-both') {
        operations.push({
          ...operation,
          destinationName: resolution.destinationName ?? plannedDestinationName(step)
        })
        continue
      }
      if (resolution.choice === 'replace') {
        operations.push({ ...operation, overwrite: true })
        continue
      }
    }

    operations.push(operation)
  }

  return operations
}

function resilientMove(operation: Operation): operation is Extract<Operation, { op: 'move' | 'copy' }> {
  return operation.op === 'move' || operation.op === 'copy'
}

/** Short, user-facing summary for a completed/failed batch. */
export function applyOutcomeMessage(
  verb: 'Moved' | 'Copied',
  completed: number,
  failed: number,
  skipped: number,
  total: number,
  firstSourceName?: string,
  firstDestinationName?: string
): string {
  if (total === 1 && failed === 0 && skipped === 0) {
    if (firstSourceName !== undefined && firstDestinationName !== undefined) {
      return `${verb} ${firstSourceName} to ${firstDestinationName}`
    }
    return `${verb} 1 item`
  }
  if (failed > 0) return `${failed} of ${total} items failed`
  if (skipped > 0) return `Stopped after ${completed} of ${total} items`
  return `${verb} ${completed} items`
}
