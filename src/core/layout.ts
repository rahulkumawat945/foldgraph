import { hierarchy, type HierarchyNode } from 'd3-hierarchy'

/**
 * Grouped tidy layout for the foldable directory graph.
 *
 * Each directory is a 204 px branch group: a 28 px header, 8 px list padding,
 * and 28 px rows. Groups sit in columns 290 px apart. `d3-hierarchy` supplies
 * traversal and depth; vertical placement is implemented here because
 * `d3.tree()` assumes uniform node heights, and our groups grow with their
 * rows. The root group is pinned at y = 0 and sibling subtrees are packed by
 * their full measured height, so variable-height branches never overlap.
 */

export const GROUP_WIDTH = 204
export const HEADER_HEIGHT = 28
export const ROW_HEIGHT = 28
export const LIST_PADDING = 8
export const MIN_GROUP_HEIGHT = 36
export const COLUMN_PITCH = 290
export const SIBLING_GAP = 12

export interface BranchGroup {
  id: string
  parentId: string | null
  /** Zero-based row in the parent group this child group hangs from. */
  rowIndexInParent: number
  /** Number of visible rows this group renders (files and folders). */
  rowCount: number
  /** A folded group shows only its header and hides every descendant. */
  folded: boolean
}

export interface LayoutOptions {
  groupWidth?: number
  headerHeight?: number
  rowHeight?: number
  listPadding?: number
  minGroupHeight?: number
  columnPitch?: number
  siblingGap?: number
}

type ResolvedLayoutOptions = Required<LayoutOptions>

export interface LayoutPosition {
  x: number
  y: number
}

export interface LayoutAnchor {
  /** Relative to the group's top-left corner. */
  x: number
  y: number
}

export interface LayoutEdge {
  sourceGroupId: string
  sourceRowIndex: number
  targetGroupId: string
  /** Right edge of the parent row. */
  sourceAnchor: LayoutAnchor
  /** Left edge of the child header. */
  targetAnchor: LayoutAnchor
}

export interface LayoutResult {
  positions: Record<string, LayoutPosition>
  /** Bounding-box width of the laid-out graph. */
  width: number
  /** Bounding-box height of the laid-out graph. */
  height: number
  edges: LayoutEdge[]
  /** Measured height per visible group; React Flow needs it for node bounds. */
  heights: Record<string, number>
}

function resolveOptions(options: LayoutOptions = {}): ResolvedLayoutOptions {
  return {
    groupWidth: options.groupWidth ?? GROUP_WIDTH,
    headerHeight: options.headerHeight ?? HEADER_HEIGHT,
    rowHeight: options.rowHeight ?? ROW_HEIGHT,
    listPadding: options.listPadding ?? LIST_PADDING,
    minGroupHeight: options.minGroupHeight ?? MIN_GROUP_HEIGHT,
    columnPitch: options.columnPitch ?? COLUMN_PITCH,
    siblingGap: options.siblingGap ?? SIBLING_GAP
  }
}

/** Height of one branch group. Folded and empty groups keep the 36 px minimum. */
export function groupHeight(
  group: Pick<BranchGroup, 'folded' | 'rowCount'>,
  options: LayoutOptions = {}
): number {
  const resolved = resolveOptions(options)
  const rows = group.folded ? 0 : Math.max(0, Math.floor(group.rowCount) || 0)
  return Math.max(resolved.minGroupHeight, resolved.headerHeight + resolved.listPadding + rows * resolved.rowHeight)
}

function clampRowIndex(value: number, rowCount: number): number {
  if (!Number.isFinite(value)) return 0
  const index = Math.max(0, Math.floor(value))
  if (rowCount <= 0) return 0
  return Math.min(index, Math.max(0, Math.floor(rowCount) - 1))
}

interface LayoutDatum {
  group: BranchGroup
  children: LayoutDatum[]
}

interface MeasuredSubtree {
  /** Top of each group relative to this subtree's top. */
  offsets: Map<string, number>
  height: number
}

function measureSubtree(node: HierarchyNode<LayoutDatum>, options: ResolvedLayoutOptions): MeasuredSubtree {
  const ownHeight = groupHeight(node.data.group, options)
  const children = node.children ?? []

  if (children.length === 0) {
    return { offsets: new Map([[node.data.group.id, 0]]), height: ownHeight }
  }

  const placed: { node: HierarchyNode<LayoutDatum>; box: MeasuredSubtree; y: number }[] = []
  let cursor = 0
  for (const child of children) {
    const box = measureSubtree(child, options)
    placed.push({ node: child, box, y: cursor })
    cursor += box.height + options.siblingGap
  }

  const childrenBottom = cursor - options.siblingGap
  const first = placed[0]
  const last = placed[placed.length - 1]
  const firstChildTop = first.y + (first.box.offsets.get(first.node.data.group.id) ?? 0)
  const lastChildBottom =
    last.y + (last.box.offsets.get(last.node.data.group.id) ?? 0) + groupHeight(last.node.data.group, options)
  const parentTop = (firstChildTop + lastChildBottom) / 2 - ownHeight / 2

  let minY = Math.min(0, parentTop)
  let maxY = Math.max(parentTop + ownHeight, childrenBottom)
  for (const entry of placed) {
    minY = Math.min(minY, entry.y)
    maxY = Math.max(maxY, entry.y + entry.box.height)
  }

  const shift = -minY
  const offsets = new Map<string, number>()
  offsets.set(node.data.group.id, parentTop + shift)
  for (const entry of placed) {
    for (const [id, relativeY] of entry.box.offsets) {
      offsets.set(id, entry.y + relativeY + shift)
    }
  }

  return { offsets, height: maxY - minY }
}

function byIdOrder(a: BranchGroup, b: BranchGroup): number {
  if (a.id === b.id) return 0
  return a.id < b.id ? -1 : 1
}

function buildLayoutTree(groups: BranchGroup[]): LayoutDatum[] {
  const byId = new Map<string, BranchGroup>()
  for (const group of groups) {
    if (typeof group.id !== 'string' || group.id.length === 0) {
      throw new Error('Layout groups require a non-empty id.')
    }
    if (byId.has(group.id)) throw new Error(`Duplicate layout group id: ${group.id}`)
    if (group.parentId === group.id) throw new Error(`Layout group ${group.id} cannot be its own parent.`)
    byId.set(group.id, group)
  }

  const childrenByParent = new Map<string, BranchGroup[]>()
  const roots: BranchGroup[] = []
  for (const group of groups) {
    if (group.parentId === null) {
      roots.push(group)
      continue
    }
    if (!byId.has(group.parentId)) {
      throw new Error(`Layout group ${group.id} references an unknown parent ${group.parentId}.`)
    }
    const siblings = childrenByParent.get(group.parentId)
    if (siblings === undefined) childrenByParent.set(group.parentId, [group])
    else siblings.push(group)
  }

  if (groups.length > 0 && roots.length === 0) {
    throw new Error('Layout input has no root; the parent map is cyclic.')
  }

  const build = (group: BranchGroup, ancestors: Set<string>): LayoutDatum => {
    if (ancestors.has(group.id)) throw new Error(`Layout input contains a cycle at ${group.id}.`)
    const nextAncestors = new Set(ancestors)
    nextAncestors.add(group.id)

    const childGroups = group.folded ? [] : (childrenByParent.get(group.id) ?? [])
    childGroups.sort((a, b) => {
      const byRow = Math.floor(a.rowIndexInParent) - Math.floor(b.rowIndexInParent)
      if (byRow !== 0) return byRow
      return byIdOrder(a, b)
    })

    return {
      group,
      children: childGroups.map((child) => build(child, nextAncestors))
    }
  }

  return roots.sort(byIdOrder).map((group) => build(group, new Set()))
}

function buildHierarchy(roots: LayoutDatum[]): HierarchyNode<LayoutDatum> {
  const virtual: LayoutDatum = {
    group: { id: '', parentId: null, rowIndexInParent: 0, rowCount: 0, folded: false },
    children: roots
  }
  return hierarchy(virtual)
}

/**
 * Lay out the visible branch groups. Deterministic: the same tree produces the
 * same bytes regardless of the order of the input array or its object keys.
 */
export function layoutBranchGroups(groups: BranchGroup[], options: LayoutOptions = {}): LayoutResult {
  if (groups.length === 0) {
    return { positions: {}, width: 0, height: 0, edges: [], heights: {} }
  }

  const resolved = resolveOptions(options)
  const hierarchyRoot = buildHierarchy(buildLayoutTree(groups))
  const rootNodes = hierarchyRoot.children ?? []

  const measured = rootNodes.map((root) => measureSubtree(root, resolved))
  const offsets = new Map<string, number>()
  let stackedHeight = 0

  for (let index = 0; index < rootNodes.length; index += 1) {
    const box = measured[index]
    for (const [id, relativeY] of box.offsets) offsets.set(id, relativeY + stackedHeight)
    stackedHeight += box.height
    if (index < rootNodes.length - 1) stackedHeight += resolved.siblingGap
  }

  // `d3.tree` convention: the root's cross-axis position is the origin. The
  // first root is pinned at y = 0; deeper subtrees may extend above it.
  const firstRootId = rootNodes[0].data.group.id
  const rootShift = -(offsets.get(firstRootId) ?? 0)
  for (const [id, relativeY] of offsets) offsets.set(id, relativeY + rootShift)

  const positions: Record<string, LayoutPosition> = {}
  const heights: Record<string, number> = {}
  let maxDepth = 0
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  hierarchyRoot.each((node) => {
    if (node.depth === 0) return

    const id = node.data.group.id
    const y = offsets.get(id)
    if (y === undefined) throw new Error(`Missing layout offset for ${id}.`)

    const depth = node.depth - 1
    const height = groupHeight(node.data.group, resolved)
    positions[id] = { x: depth * resolved.columnPitch, y }
    heights[id] = height
    maxDepth = Math.max(maxDepth, depth)
    minY = Math.min(minY, y)
    maxY = Math.max(maxY, y + height)
  })

  const edges: LayoutEdge[] = []
  hierarchyRoot.each((node) => {
    if (node.depth === 0) return
    const sourceGroup = node.data.group

    for (const child of node.children ?? []) {
      const childGroup = child.data.group
      const rowIndex = clampRowIndex(childGroup.rowIndexInParent, sourceGroup.rowCount)
      edges.push({
        sourceGroupId: sourceGroup.id,
        sourceRowIndex: rowIndex,
        targetGroupId: childGroup.id,
        sourceAnchor: {
          x: resolved.groupWidth,
          y:
            resolved.headerHeight +
            resolved.listPadding +
            rowIndex * resolved.rowHeight +
            resolved.rowHeight / 2
        },
        targetAnchor: { x: 0, y: resolved.headerHeight / 2 }
      })
    }
  })

  return {
    positions,
    width: maxDepth * resolved.columnPitch + resolved.groupWidth,
    height: maxY - minY,
    edges,
    heights
  }
}
