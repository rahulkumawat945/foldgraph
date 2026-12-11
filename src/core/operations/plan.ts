import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isPathWithin, PathSafetyError, probeCaseSensitivity, resolveWithinRoot } from '../path-safety'
import { errorCodeOf, toOperationsError } from './errors'
import { validateName } from './name-validation'
import type {
  Actor,
  ConflictKind,
  DirectorySnapshot,
  Operation,
  OperationPlan,
  PlannedStep
} from './types'
import { MAX_PLANS, OperationsError, PLAN_TTL_MS } from './types'

/**
 * Plan a batch of operations against one root.
 *
 * Planning is read-only: it normalizes and contains every path, validates new
 * names, detects conflicts and cross-volume moves, rejects folder→descendant
 * moves, dedupes identical operations, and fingerprints each affected
 * directory so `apply` can refuse a stale plan without mutating anything.
 */

export type VolumeIdResolver = (dirPath: string) => Promise<string | null>

export interface PlanOperationsOptions {
  rootPath: string
  rootId: string
  operations: Operation[]
  actor?: Actor
  platform?: NodeJS.Platform
  now?: () => number
  idFactory?: () => string
  /** Override the volume probe (tests simulate a case-insensitive volume). */
  caseInsensitive?: boolean
  /** Override device-id lookup (tests simulate a second volume). */
  volumeId?: VolumeIdResolver
  /** When supplied, the new plan is registered in this store. */
  plans?: PlanRegistry
}

interface SourceInfo {
  path: string
  isDirectory: boolean
  isSymlink: boolean
}

function planKey(rootId: string, planId: string): string {
  return `${rootId}\u0000${planId}`
}

/** Bounded in-memory plan registry keyed by root + plan id (oldest evicted). */
export class PlanRegistry {
  private readonly plans = new Map<string, OperationPlan>()
  readonly max: number

  constructor(max: number = MAX_PLANS) {
    this.max = Math.max(1, Math.floor(max))
  }

  add(plan: OperationPlan): void {
    const key = planKey(plan.rootId, plan.planId)
    this.plans.delete(key)
    while (this.plans.size >= this.max) {
      const oldest = this.plans.keys().next()
      if (oldest.done === true) break
      this.plans.delete(oldest.value)
    }
    this.plans.set(key, plan)
  }

  get(rootId: string, planId: string): OperationPlan | undefined {
    const plan = this.plans.get(planKey(rootId, planId))
    if (plan === undefined || plan.rootId !== rootId) return undefined
    return plan
  }

  delete(rootId: string, planId: string): void {
    this.plans.delete(planKey(rootId, planId))
  }

  clear(): void {
    this.plans.clear()
  }

  get size(): number {
    return this.plans.size
  }

  values(): OperationPlan[] {
    return [...this.plans.values()]
  }
}

function containedError(error: unknown, targetPath: string): OperationsError {
  if (error instanceof PathSafetyError) {
    switch (error.code) {
      case 'PATH_OUTSIDE_ROOT':
        return new OperationsError('PATH_OUTSIDE_ROOT', error.message, error.path ?? targetPath)
      case 'INVALID_PATH':
        return new OperationsError('INVALID_PATH', error.message, error.path ?? targetPath)
      case 'PATH_NOT_FOUND':
        return new OperationsError('ENOENT', error.message, error.path ?? targetPath)
      case 'PERMISSION_DENIED':
        return new OperationsError('EACCES', error.message, error.path ?? targetPath)
      case 'ELOOP':
        return new OperationsError('EIO', error.message, error.path ?? targetPath)
    }
  }
  return toOperationsError(error, targetPath)
}

interface RootPair {
  /** The path the caller passed in, resolved lexically. */
  lexical: string
  /** `fs.realpath` of the lexical root. */
  real: string
}

/**
 * Operation paths arrive from either the renderer (real paths from the scan) or
 * a caller holding the lexical root (a tmpdir on macOS is `/var/...` but its
 * real path is `/private/var/...`). Pick the root that lexically contains the
 * target; `resolveWithinRoot` always compares against the real root internally.
 */
function containmentRoot(root: RootPair, targetPath: string): string {
  if (path.isAbsolute(targetPath)) {
    if (isPathWithin(root.lexical, targetPath)) return root.lexical
    if (isPathWithin(root.real, targetPath)) return root.real
  }
  return root.real
}

async function contain(root: RootPair, targetPath: string, requireChild: boolean): Promise<string> {
  try {
    return await resolveWithinRoot(containmentRoot(root, targetPath), targetPath, { requireChild })
  } catch (error) {
    throw containedError(error, targetPath)
  }
}

async function resolveDirectory(root: RootPair, dirPath: string): Promise<string> {
  let resolved: string
  try {
    // Follow the final component so a destination directory that is a symlink
    // pointing outside the root is rejected instead of written through.
    resolved = await resolveWithinRoot(containmentRoot(root, dirPath), dirPath, { followFinal: true })
  } catch (error) {
    throw containedError(error, dirPath)
  }
  let stats
  try {
    stats = await fs.stat(resolved)
  } catch (error) {
    throw toOperationsError(error, resolved)
  }
  if (!stats.isDirectory()) {
    throw new OperationsError('NOT_A_DIRECTORY', 'The destination is not a folder.', resolved)
  }
  return resolved
}

async function resolveSource(root: RootPair, sourcePath: string): Promise<SourceInfo> {
  const resolved = await contain(root, sourcePath, true)
  let stats
  try {
    stats = await fs.lstat(resolved)
  } catch (error) {
    if (errorCodeOf(error) === 'ENOENT' || errorCodeOf(error) === 'ENOTDIR') {
      throw new OperationsError('SOURCE_NOT_FOUND', 'The item no longer exists.', resolved)
    }
    throw toOperationsError(error, resolved)
  }
  return { path: resolved, isDirectory: stats.isDirectory(), isSymlink: stats.isSymbolicLink() }
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath)
    return true
  } catch (error) {
    const code = errorCodeOf(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') return false
    throw toOperationsError(error, targetPath)
  }
}

function samePathInsensitive(a: string, b: string, caseInsensitive: boolean): boolean {
  return caseInsensitive && a !== b && a.toLowerCase() === b.toLowerCase()
}

/**
 * "Replace" is destructive, so the engine only permits it for a file or an
 * empty folder. A non-empty folder would silently discard a tree, which is
 * exactly what the ticket forbids.
 */
async function canReplace(targetPath: string): Promise<boolean> {
  let stats
  try {
    stats = await fs.lstat(targetPath)
  } catch {
    return false
  }
  if (stats.isSymbolicLink() || stats.isFile()) return true
  if (!stats.isDirectory()) return false
  try {
    return (await fs.readdir(targetPath)).length === 0
  } catch {
    return false
  }
}

function sourceLabel(operation: Operation): string {
  switch (operation.op) {
    case 'move':
    case 'copy':
      return operation.source
    case 'rename':
    case 'trash':
      return operation.path
    case 'mkdir':
      return operation.parentDir
  }
}

function operationKey(operation: Operation): string {
  switch (operation.op) {
    case 'move':
      return `move\u0000${operation.source}\u0000${operation.destinationDir}`
    case 'copy':
      return `copy\u0000${operation.source}\u0000${operation.destinationDir}`
    case 'rename':
      return `rename\u0000${operation.path}\u0000${operation.newName}`
    case 'mkdir':
      return `mkdir\u0000${operation.parentDir}\u0000${operation.name}`
    case 'trash':
      return `trash\u0000${operation.path}`
  }
}

function assertOperation(operation: unknown, index: number): asserts operation is Operation {
  if (typeof operation !== 'object' || operation === null || !('op' in operation)) {
    throw new OperationsError('INVALID_OPERATION', `Operation ${index} is not an object.`)
  }
  const kind = (operation as { op: unknown }).op
  if (kind !== 'move' && kind !== 'copy' && kind !== 'rename' && kind !== 'mkdir' && kind !== 'trash') {
    throw new OperationsError('INVALID_OPERATION', `Operation ${index} has an unknown kind.`)
  }
  const record = operation as Record<string, unknown>
  const requireString = (field: string): string => {
    const value = record[field]
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new OperationsError('INVALID_OPERATION', `Operation ${index} is missing "${field}".`)
    }
    return value
  }
  switch (kind) {
    case 'move':
    case 'copy': {
      requireString('source')
      requireString('destinationDir')
      const destinationName = record['destinationName']
      if (destinationName !== undefined && (typeof destinationName !== 'string' || destinationName.trim().length === 0)) {
        throw new OperationsError('INVALID_OPERATION', `Operation ${index} has an invalid "destinationName".`)
      }
      const overwrite = record['overwrite']
      if (overwrite !== undefined && typeof overwrite !== 'boolean') {
        throw new OperationsError('INVALID_OPERATION', `Operation ${index} has an invalid "overwrite" flag.`)
      }
      break
    }
    case 'rename':
      requireString('path')
      requireString('newName')
      break
    case 'mkdir':
      requireString('parentDir')
      requireString('name')
      break
    case 'trash':
      requireString('path')
      break
  }
}

async function defaultVolumeId(dirPath: string): Promise<string | null> {
  try {
    const stats = await fs.stat(dirPath)
    return String(stats.dev)
  } catch {
    return null
  }
}

async function snapshotDirectories(directories: Iterable<string>): Promise<DirectorySnapshot[]> {
  const unique = [...new Set(directories)].sort()
  const snapshots: DirectorySnapshot[] = []
  for (const directory of unique) {
    let stats
    try {
      stats = await fs.stat(directory)
    } catch (error) {
      throw toOperationsError(error, directory)
    }
    if (!stats.isDirectory()) {
      throw new OperationsError('NOT_A_DIRECTORY', 'An affected path is not a folder.', directory)
    }
    snapshots.push({ path: directory, mtimeMs: stats.mtimeMs, size: stats.size })
  }
  return snapshots
}

function mergeWarnings(...groups: string[][]): string[] {
  return [...new Set(groups.flat())]
}

export async function planOperations(options: PlanOperationsOptions): Promise<OperationPlan> {
  const now = options.now ?? Date.now
  const platform = options.platform ?? process.platform
  const actor = options.actor ?? 'user'
  const idFactory = options.idFactory ?? randomUUID
  const volumeId = options.volumeId ?? defaultVolumeId

  const rootPath = path.resolve(options.rootPath)
  let rootStats
  try {
    rootStats = await fs.stat(rootPath)
  } catch (error) {
    throw toOperationsError(error, rootPath)
  }
  if (!rootStats.isDirectory()) {
    throw new OperationsError('NOT_A_DIRECTORY', 'The root must be a folder.', rootPath)
  }
  const realRoot = await fs.realpath(rootPath).catch((error: unknown) => {
    throw toOperationsError(error, rootPath)
  })
  const roots: RootPair = { lexical: rootPath, real: realRoot }

  let caseInsensitive: boolean
  if (options.caseInsensitive !== undefined) {
    caseInsensitive = options.caseInsensitive
  } else {
    try {
      caseInsensitive = !(await probeCaseSensitivity(realRoot))
    } catch (error) {
      throw toOperationsError(error, realRoot)
    }
  }

  const warnings: string[] = []
  const steps: PlannedStep[] = []
  const seen = new Set<string>()
  const affectedDirectories = new Set<string>()
  /** Destinations claimed by earlier steps so two items cannot race for one name. */
  const plannedDestinations = new Set<string>()

  const destinationKey = (targetPath: string): string =>
    caseInsensitive ? targetPath.toLowerCase() : targetPath

  for (let index = 0; index < options.operations.length; index += 1) {
    const raw = options.operations[index]
    assertOperation(raw, index)
    const operation = raw

    const key = operationKey(operation)
    if (seen.has(key)) {
      warnings.push(`Duplicate ${operation.op} for ${sourceLabel(operation)} was ignored.`)
      continue
    }
    seen.add(key)

    const stepWarnings: string[] = []
    let conflict: ConflictKind | null = null
    let stepWarning: string | undefined
    let source: string
    let destination: string | null = null

    switch (operation.op) {
      case 'move':
      case 'copy': {
        const sourceInfo = await resolveSource(roots, operation.source)
        source = sourceInfo.path
        const destinationDir = await resolveDirectory(roots, operation.destinationDir)
        const destinationName = operation.destinationName ?? path.basename(source)

        const nameValidation = validateName(destinationName, { platform })
        stepWarnings.push(...nameValidation.warnings)
        if (!nameValidation.valid) {
          conflict = 'invalid-name'
          stepWarning = nameValidation.reason ?? 'The name is not valid on this platform.'
          break
        }

        destination = path.join(destinationDir, destinationName)
        const destinationClaimed = plannedDestinations.has(destinationKey(destination))
        plannedDestinations.add(destinationKey(destination))
        affectedDirectories.add(path.dirname(source))
        affectedDirectories.add(destinationDir)

        if (destination === source) {
          conflict = 'exists'
          stepWarning = 'The item is already in that folder.'
        } else if (
          sourceInfo.isDirectory &&
          !sourceInfo.isSymlink &&
          isPathWithin(source, destination, { caseInsensitive })
        ) {
          throw new OperationsError(
            'MOVE_INTO_DESCENDANT',
            "A folder can't be moved or copied into itself.",
            source
          )
        } else if (destinationClaimed) {
          conflict = 'exists'
          stepWarning = `Another item in this batch already targets "${destinationName}".`
        }

        if (conflict === null && (await pathExists(destination))) {
          if (operation.overwrite === true) {
            if (await canReplace(destination)) {
              stepWarning = `The existing "${destinationName}" will be replaced.`
            } else {
              conflict = 'exists'
              stepWarning = `"${destinationName}" is a folder that is not empty; only files and empty folders can be replaced.`
            }
          } else {
            conflict = 'exists'
            stepWarning = `An item named "${destinationName}" already exists there.`
          }
        }

        if (conflict === null && operation.op === 'move') {
          const [sourceVolume, destinationVolume] = await Promise.all([
            volumeId(path.dirname(source)),
            volumeId(destinationDir)
          ])
          if (sourceVolume !== null && destinationVolume !== null && sourceVolume !== destinationVolume) {
            conflict = 'cross-volume'
            stepWarning = 'This move copies the item to the new volume and then moves the original to Trash.'
          }
        }
        break
      }
      case 'rename': {
        const sourceInfo = await resolveSource(roots, operation.path)
        source = sourceInfo.path
        const parentDirectory = path.dirname(source)
        affectedDirectories.add(parentDirectory)

        const validation = validateName(operation.newName, { platform })
        stepWarnings.push(...validation.warnings)
        if (!validation.valid) {
          conflict = 'invalid-name'
          stepWarning = validation.reason ?? 'The name is not valid on this platform.'
          break
        }

        destination = path.join(parentDirectory, operation.newName)
        // A validated name has no separators, so the destination stays inside
        // the parent. Re-check anyway in case a platform quirk slips through.
        await contain(roots, destination, true)

        const renameClaimed = plannedDestinations.has(destinationKey(destination))
        plannedDestinations.add(destinationKey(destination))

        if (destination === source) {
          conflict = 'exists'
          stepWarning = 'The new name matches the current name.'
        } else if (samePathInsensitive(destination, source, caseInsensitive)) {
          conflict = 'case-only'
          stepWarning = 'Only the letter case changes; the rename goes through a temporary name.'
        } else if (renameClaimed) {
          conflict = 'exists'
          stepWarning = `Another item in this batch already targets "${operation.newName}".`
        } else if (await pathExists(destination)) {
          conflict = 'exists'
          stepWarning = `An item named "${operation.newName}" already exists.`
        }
        break
      }
      case 'mkdir': {
        const parentDirectory = await resolveDirectory(roots, operation.parentDir)
        source = parentDirectory
        affectedDirectories.add(parentDirectory)

        const validation = validateName(operation.name, { platform })
        stepWarnings.push(...validation.warnings)
        if (!validation.valid) {
          conflict = 'invalid-name'
          stepWarning = validation.reason ?? 'The name is not valid on this platform.'
          break
        }

        destination = path.join(parentDirectory, operation.name)
        await contain(roots, destination, true)
        const mkdirClaimed = plannedDestinations.has(destinationKey(destination))
        plannedDestinations.add(destinationKey(destination))
        if (mkdirClaimed) {
          conflict = 'exists'
          stepWarning = `Another item in this batch already targets "${operation.name}".`
        } else if (await pathExists(destination)) {
          conflict = 'exists'
          stepWarning = `An item named "${operation.name}" already exists.`
        }
        break
      }
      case 'trash': {
        const sourceInfo = await resolveSource(roots, operation.path)
        source = sourceInfo.path
        affectedDirectories.add(path.dirname(source))
        break
      }
    }

    if (stepWarning !== undefined) {
      warnings.push(stepWarning)
    }
    const mergedStepWarnings = mergeWarnings(stepWarnings)
    const step: PlannedStep = {
      operation,
      source,
      destination,
      conflict
    }
    if (mergedStepWarnings.length > 0) {
      step.warning = mergedStepWarnings.join(' ')
      warnings.push(...mergedStepWarnings)
    } else if (stepWarning !== undefined) {
      step.warning = stepWarning
    }
    steps.push(step)
  }

  const snapshot = await snapshotDirectories(affectedDirectories)
  const createdAt = now()
  const plan: OperationPlan = {
    planId: idFactory(),
    rootId: options.rootId,
    rootPath: realRoot,
    actor,
    steps,
    warnings: mergeWarnings(warnings),
    createdAt,
    expiresAt: createdAt + PLAN_TTL_MS,
    snapshot
  }

  options.plans?.add(plan)
  return plan
}

/** A plan with either of these conflicts must be resolved before applying. */
export function hasBlockingConflicts(plan: OperationPlan): boolean {
  return plan.steps.some((step) => step.conflict === 'exists' || step.conflict === 'invalid-name')
}

export function isPlanExpired(plan: OperationPlan, at: number = Date.now()): boolean {
  return at >= plan.expiresAt
}
