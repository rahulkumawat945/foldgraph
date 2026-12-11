import type { StepResult } from '@shared/types'
import { normalizePath, type PathMapping, type PathPlatform } from '../lib/paths'

/**
 * Translate completed engine steps into the graph-state changes the renderer
 * must apply:
 *
 * - `mappings` rewrite a path (and its descendants) from the old location to
 *   the new one. Copy and mkdir create a new path without moving the source.
 * - `removed` lists subtrees that no longer exist at that path (the old source
 *   of a move, or the destination of an undone copy/mkdir).
 *
 * Undo walks the same steps in reverse, so a backward run swaps the endpoints.
 */

export type MutationDirection = 'forward' | 'backward'

export interface MutationPaths {
  mappings: PathMapping[]
  removed: string[]
}

export function mutationPaths(
  results: readonly StepResult[],
  direction: MutationDirection
): MutationPaths {
  const mappings: PathMapping[] = []
  const removed: string[] = []

  for (const result of results) {
    if (result.status !== 'done') continue
    const step = result.step
    const source = step.source
    const destination = step.destination
    if (destination === null) continue

    switch (step.operation.op) {
      case 'move':
      case 'rename':
        if (direction === 'forward') {
          mappings.push({ from: source, to: destination })
          removed.push(source)
        } else {
          mappings.push({ from: destination, to: source })
          removed.push(destination)
        }
        break
      case 'copy':
      case 'mkdir':
        // Forward adds a new path; backward removes it. The source is untouched.
        if (direction === 'backward') removed.push(destination)
        break
      case 'trash':
        if (direction === 'forward') removed.push(source)
        break
    }
  }

  return { mappings, removed }
}

export function isUnderAny(
  target: string,
  roots: readonly string[],
  platform: PathPlatform = 'darwin'
): boolean {
  const normalized = normalizePath(target, platform)
  const separator = platform === 'win32' ? '\\' : '/'
  return roots.some((root) => {
    const normalizedRoot = normalizePath(root, platform)
    if (normalized === normalizedRoot) return true
    const prefix = normalizedRoot.endsWith(separator) ? normalizedRoot : `${normalizedRoot}${separator}`
    return normalized.startsWith(prefix)
  })
}
