import type { GraphNode, IpcError } from '@shared/types'

/**
 * Pure derivation of the visible branch groups. Keeping this out of React makes
 * the fold/expand rules testable without a DOM and keeps the canvas component
 * focused on rendering.
 */

export interface DirectoryTotals {
  total: number
  truncated: boolean
}

export interface GraphViewInput {
  rootPath: string | null
  nodes: Record<string, GraphNode>
  childrenByDir: Record<string, string[]>
  expanded: ReadonlySet<string>
  folded: ReadonlySet<string>
  loaded: ReadonlySet<string>
  loading: Record<string, boolean>
  errors: Record<string, IpcError>
  totals: Record<string, DirectoryTotals>
  /** A pending (not yet on disk) folder row in one group. */
  pendingFolder?: { parentDir: string; name: string } | null
}

export type SyntheticRow = 'empty' | 'loading' | 'error' | 'truncated'

export interface GroupModel {
  path: string
  node: GraphNode
  parentPath: string | null
  depth: number
  /** Zero-based row in the parent group this child group hangs from. */
  rowIndexInParent: number
  /** Loaded child rows, in scan order. */
  rows: GraphNode[]
  /** A non-item row rendered after the rows: empty, loading, error, or limit note. */
  synthetic: SyntheticRow | null
  syntheticTotal?: number
  /** Name of a pending new-folder row, when this group owns one. */
  pendingName: string | null
  /** Rows rendered in the body, including the synthetic and pending rows. */
  rowCount: number
  folded: boolean
}

function syntheticRowFor(path: string, input: GraphViewInput, rowCount: number): SyntheticRow | null {
  if (input.errors[path] !== undefined) return 'error'
  if (input.loading[path] === true) return 'loading'
  if (!input.loaded.has(path)) return 'loading'
  if (rowCount === 0) return 'empty'
  if (input.totals[path]?.truncated === true) return 'truncated'
  return null
}

/**
 * A group is visible when it is the root or when its parent is expanded. A
 * folded group contributes its header only; its descendants are removed
 * regardless of their own expansion/fold state. Unfolding restores them
 * because the sets are not mutated by folding.
 */
export function collectVisibleGroups(input: GraphViewInput): GroupModel[] {
  if (input.rootPath === null) return []
  const rootNode = input.nodes[input.rootPath]
  if (rootNode === undefined) return []

  const groups: GroupModel[] = []

  const visit = (node: GraphNode, parentPath: string | null, depth: number, rowIndexInParent: number): void => {
    const folded = input.folded.has(node.path)
    const childIds = folded ? [] : (input.childrenByDir[node.path] ?? [])
    const rows = childIds.map((id) => input.nodes[id]).filter((entry): entry is GraphNode => entry !== undefined)
    const pendingName =
      !folded && input.pendingFolder?.parentDir === node.path ? input.pendingFolder.name : null
    const synthetic = folded || pendingName !== null ? null : syntheticRowFor(node.path, input, rows.length)

    groups.push({
      path: node.path,
      node,
      parentPath,
      depth,
      rowIndexInParent,
      rows,
      synthetic,
      ...(synthetic === 'truncated' ? { syntheticTotal: input.totals[node.path]?.total } : {}),
      pendingName,
      rowCount: folded ? 0 : rows.length + (synthetic === null ? 0 : 1) + (pendingName === null ? 0 : 1),
      folded
    })

    if (folded) return

    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex]
      if (row.kind !== 'folder') continue
      if (input.expanded.has(row.path)) {
        visit(row, node.path, depth + 1, rowIndex)
      }
    }
  }

  visit(rootNode, null, 0, 0)
  return groups
}

/** Contiguous selection range within one directory's visible rows. */
export function rangeWithinSiblings(siblingIds: string[], anchorId: string | null, targetId: string): string[] {
  const targetIndex = siblingIds.indexOf(targetId)
  if (targetIndex < 0) return [targetId]
  if (anchorId === null) return [targetId]
  const anchorIndex = siblingIds.indexOf(anchorId)
  if (anchorIndex < 0) return [targetId]

  const start = Math.min(anchorIndex, targetIndex)
  const end = Math.max(anchorIndex, targetIndex)
  return siblingIds.slice(start, end + 1)
}

/**
 * Group paths whose incoming edge is part of the root-to-selection path. A file
 * selection highlights the chain into the group that contains it.
 */
export function selectionPathTargets(nodes: Record<string, GraphNode>, primaryPath: string | null): Set<string> {
  const targets = new Set<string>()
  if (primaryPath === null) return targets

  let cursor: GraphNode | undefined = nodes[primaryPath]
  const guard = new Set<string>()
  while (cursor !== undefined && !guard.has(cursor.path)) {
    guard.add(cursor.path)
    if (cursor.parentId !== null) targets.add(cursor.path === primaryPath && cursor.kind === 'file' ? cursor.parentId : cursor.path)
    cursor = cursor.parentId === null ? undefined : nodes[cursor.parentId]
  }

  if (primaryPath !== null && targets.size === 0) {
    const node = nodes[primaryPath]
    if (node !== undefined && node.parentId !== null) targets.add(node.parentId)
  }
  return targets
}

export function normalizeQuery(value: string): string {
  return value.normalize('NFC').toLocaleLowerCase()
}

export function matchesQuery(name: string, query: string): boolean {
  if (query.length === 0) return false
  return normalizeQuery(name).includes(normalizeQuery(query))
}

/** Loaded nodes whose name matches, ordered by path for determinism. */
export function findMatches(nodes: Record<string, GraphNode>, query: string): GraphNode[] {
  if (query.trim().length === 0) return []
  return Object.values(nodes)
    .filter((node) => matchesQuery(node.name, query))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}
