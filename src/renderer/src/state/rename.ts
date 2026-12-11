import type { GraphNode, IpcError } from '@shared/types'
import { baseName, dirName, remapPath, remapPaths, type PathPlatform } from '../lib/paths'
import type { DirectoryTotals } from './model'

/**
 * In-place graph remap for a successful rename.
 *
 * A folder rename moves every descendant path at once, so the store must not
 * refetch: nodes, path-keyed maps, expansion/selection keys, totals and errors
 * are rewritten through the same mapping. The parent's row list is re-sorted
 * with the scan's folders-first / numeric-locale order.
 */

export interface RenameStateInput {
  nodes: Record<string, GraphNode>
  childrenByDir: Record<string, string[]>
  totals: Record<string, DirectoryTotals>
  expanded: Set<string>
  loaded: Set<string>
  folded: Set<string>
  selection: Set<string>
  errors: Record<string, IpcError>
  primary: string | null
  anchor: string | null
  focusPath: string | null
  preSearchExpanded: Set<string> | null
}

function compareRows(a: GraphNode | undefined, b: GraphNode | undefined): number {
  if (a === undefined) return b === undefined ? 0 : 1
  if (b === undefined) return -1
  if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
  const byName = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  if (byName !== 0) return byName
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
}

export function remapRenameState(
  input: RenameStateInput,
  source: string,
  destination: string,
  platform: PathPlatform = 'darwin'
): RenameStateInput {
  const mapping = [{ from: source, to: destination }]
  const nodes: Record<string, GraphNode> = {}

  for (const node of Object.values(input.nodes)) {
    const nextPath = remapPath(node.path, mapping, platform)
    const nextParent = node.parentId === null ? null : remapPath(node.parentId, mapping, platform)
    nodes[nextPath] = {
      ...node,
      id: nextPath,
      path: nextPath,
      parentId: nextParent,
      name: baseName(nextPath, platform)
    }
  }

  const childrenByDir: Record<string, string[]> = {}
  const parentDirectory = dirName(destination, platform)
  for (const [directory, ids] of Object.entries(input.childrenByDir)) {
    const nextDirectory = remapPath(directory, mapping, platform)
    const nextIds = ids.map((id) => remapPath(id, mapping, platform))
    childrenByDir[nextDirectory] =
      nextDirectory === parentDirectory
        ? [...nextIds].sort((a, b) => compareRows(nodes[a], nodes[b]))
        : nextIds
  }

  const totals: Record<string, DirectoryTotals> = {}
  for (const [directory, value] of Object.entries(input.totals)) {
    totals[remapPath(directory, mapping, platform)] = value
  }

  const errors: Record<string, IpcError> = {}
  for (const [directory, value] of Object.entries(input.errors)) {
    errors[remapPath(directory, mapping, platform)] = value
  }

  const remapAlive = (values: Iterable<string>): Set<string> =>
    remapPaths(values, mapping, platform)

  const primary = input.primary === null ? null : remapPath(input.primary, mapping, platform)
  const anchor = input.anchor === null ? null : remapPath(input.anchor, mapping, platform)
  const focusPath = input.focusPath === null ? null : remapPath(input.focusPath, mapping, platform)

  return {
    nodes,
    childrenByDir,
    totals,
    expanded: remapAlive(input.expanded),
    loaded: remapAlive(input.loaded),
    folded: remapAlive(input.folded),
    selection: remapAlive(input.selection),
    errors,
    primary: primary !== null && nodes[primary] !== undefined ? primary : null,
    anchor: anchor !== null && nodes[anchor] !== undefined ? anchor : null,
    focusPath: focusPath !== null && nodes[focusPath] !== undefined ? focusPath : null,
    preSearchExpanded:
      input.preSearchExpanded === null ? null : remapAlive(input.preSearchExpanded)
  }
}
