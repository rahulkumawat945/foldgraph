import { describe, expect, it } from 'vitest'
import {
  COLUMN_PITCH,
  GROUP_WIDTH,
  HEADER_HEIGHT,
  LIST_PADDING,
  MIN_GROUP_HEIGHT,
  ROW_HEIGHT,
  SIBLING_GAP,
  groupHeight,
  layoutBranchGroups,
  type BranchGroup,
  type LayoutResult
} from '../src/core/layout'

function group(id: string, overrides: Partial<BranchGroup> = {}): BranchGroup {
  return {
    id,
    parentId: null,
    rowIndexInParent: 0,
    rowCount: 0,
    folded: false,
    ...overrides
  }
}

function height(result: LayoutResult, id: string): number {
  const value = result.heights[id]
  if (value === undefined) throw new Error(`No height for ${id}`)
  return value
}

function subtreeRange(groups: BranchGroup[], result: LayoutResult, rootId: string): { top: number; bottom: number } {
  const childrenByParent = new Map<string, string[]>()
  for (const entry of groups) {
    if (entry.parentId === null) continue
    const siblings = childrenByParent.get(entry.parentId)
    if (siblings === undefined) childrenByParent.set(entry.parentId, [entry.id])
    else siblings.push(entry.id)
  }

  let top = Number.POSITIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  const visit = (id: string): void => {
    const position = result.positions[id]
    if (position === undefined) throw new Error(`No position for ${id}`)
    top = Math.min(top, position.y)
    bottom = Math.max(bottom, position.y + height(result, id))
    for (const childId of childrenByParent.get(id) ?? []) visit(childId)
  }
  visit(rootId)
  return { top, bottom }
}

describe('groupHeight', () => {
  it('uses the header, list padding, and row rhythm', () => {
    expect(HEADER_HEIGHT + LIST_PADDING).toBe(36)
    expect(groupHeight({ folded: false, rowCount: 0 })).toBe(MIN_GROUP_HEIGHT)
    expect(groupHeight({ folded: false, rowCount: 3 })).toBe(36 + 3 * ROW_HEIGHT)
    expect(groupHeight({ folded: false, rowCount: 100 })).toBe(36 + 100 * ROW_HEIGHT)
  })

  it('folds to the minimum height and ignores hidden rows', () => {
    expect(groupHeight({ folded: true, rowCount: 0 })).toBe(MIN_GROUP_HEIGHT)
    expect(groupHeight({ folded: true, rowCount: 12 })).toBe(MIN_GROUP_HEIGHT)
  })
})

describe('layoutBranchGroups', () => {
  it('returns an empty layout for an empty tree', () => {
    expect(layoutBranchGroups([])).toEqual({ positions: {}, width: 0, height: 0, edges: [], heights: {} })
  })

  it('places columns at depth x 290 and a single chain at one center line', () => {
    const groups = [
      group('root'),
      group('a', { parentId: 'root', rowIndexInParent: 0 }),
      group('b', { parentId: 'a', rowIndexInParent: 0 })
    ]
    const result = layoutBranchGroups(groups)

    expect(result.positions['root']).toEqual({ x: 0, y: 0 })
    expect(result.positions['a']?.x).toBe(COLUMN_PITCH)
    expect(result.positions['b']?.x).toBe(COLUMN_PITCH * 2)
    expect(result.positions['a']?.y).toBe(0)
    expect(result.positions['b']?.y).toBe(0)
    expect(result.width).toBe(COLUMN_PITCH * 2 + GROUP_WIDTH)
    expect(result.height).toBe(MIN_GROUP_HEIGHT)
    expect(result.edges).toHaveLength(2)
  })

  it('pins the root at y = 0 and centers each parent over its child groups', () => {
    const groups = [
      group('root', { rowCount: 4 }),
      group('a', { parentId: 'root', rowIndexInParent: 0, rowCount: 5 }),
      group('a1', { parentId: 'a', rowIndexInParent: 1 }),
      group('a2', { parentId: 'a', rowIndexInParent: 3 }),
      group('b', { parentId: 'root', rowIndexInParent: 2, rowCount: 1 }),
      group('b1', { parentId: 'b', rowIndexInParent: 0 })
    ]
    const result = layoutBranchGroups(groups)

    expect(result.positions['root']?.y).toBe(0)

    for (const parentId of ['root', 'a', 'b']) {
      const children = groups.filter((entry) => entry.parentId === parentId)
      const top = Math.min(...children.map((child) => result.positions[child.id]?.y ?? 0))
      const bottom = Math.max(
        ...children.map((child) => (result.positions[child.id]?.y ?? 0) + height(result, child.id))
      )
      const parentCenter = (result.positions[parentId]?.y ?? 0) + height(result, parentId) / 2
      expect(parentCenter).toBeCloseTo((top + bottom) / 2, 10)
    }
  })

  it('keeps sibling subtrees apart with the 12 px gap, even with unequal heights', () => {
    const groups = [
      group('root', { rowCount: 2 }),
      group('tall', { parentId: 'root', rowIndexInParent: 0, rowCount: 12 }),
      group('tall-child', { parentId: 'tall', rowIndexInParent: 0, rowCount: 2 }),
      group('short', { parentId: 'root', rowIndexInParent: 1, rowCount: 0 }),
      group('short-child', { parentId: 'short', rowIndexInParent: 0 })
    ]
    const result = layoutBranchGroups(groups)

    const tallRange = subtreeRange(groups, result, 'tall')
    const shortRange = subtreeRange(groups, result, 'short')
    expect(shortRange.top - tallRange.bottom).toBeCloseTo(SIBLING_GAP, 10)
  })

  it('gives every visible pair of siblings at least the sibling gap', () => {
    const groups = [
      group('root', { rowCount: 3 }),
      group('one', { parentId: 'root', rowIndexInParent: 0, rowCount: 2 }),
      group('one-a', { parentId: 'one', rowIndexInParent: 0 }),
      group('two', { parentId: 'root', rowIndexInParent: 1, rowCount: 7 }),
      group('two-a', { parentId: 'two', rowIndexInParent: 0 }),
      group('two-b', { parentId: 'two', rowIndexInParent: 1, rowCount: 2 }),
      group('three', { parentId: 'root', rowIndexInParent: 2 })
    ]
    const result = layoutBranchGroups(groups)

    for (const parent of groups) {
      const children = groups
        .filter((entry) => entry.parentId === parent.id)
        .sort((a, b) => (result.positions[a.id]?.y ?? 0) - (result.positions[b.id]?.y ?? 0))
      for (let index = 1; index < children.length; index += 1) {
        const previous = children[index - 1]
        const current = children[index]
        const previousBottom =
          (result.positions[previous.id]?.y ?? 0) + height(result, previous.id)
        expect(result.positions[current.id]?.y ?? 0).toBeGreaterThanOrEqual(
          previousBottom + SIBLING_GAP - 1e-9
        )
      }
    }
  })

  it('stacks sibling subtrees without overlap using their full extents', () => {
    const groups = [
      group('root', { rowCount: 2 }),
      group('left', { parentId: 'root', rowIndexInParent: 0, rowCount: 2 }),
      group('left-deep', { parentId: 'left', rowIndexInParent: 0, rowCount: 9 }),
      group('right', { parentId: 'root', rowIndexInParent: 1, rowCount: 1 }),
      group('right-deep', { parentId: 'right', rowIndexInParent: 0, rowCount: 1 })
    ]
    const result = layoutBranchGroups(groups)

    const leftRange = subtreeRange(groups, result, 'left')
    const rightRange = subtreeRange(groups, result, 'right')
    expect(rightRange.top).toBeGreaterThanOrEqual(leftRange.bottom + SIBLING_GAP - 1e-9)
  })

  it('removes a folded group and all of its descendants from positions and edges', () => {
    const groups = [
      group('root', { rowCount: 3 }),
      group('folded', { parentId: 'root', rowIndexInParent: 1, rowCount: 2, folded: true }),
      group('hidden-child', { parentId: 'folded', rowIndexInParent: 0 }),
      group('hidden-grandchild', { parentId: 'hidden-child', rowIndexInParent: 0 }),
      group('visible', { parentId: 'root', rowIndexInParent: 2 })
    ]
    const result = layoutBranchGroups(groups)

    expect(Object.keys(result.positions).sort()).toEqual(['folded', 'root', 'visible'])
    expect(result.positions['hidden-child']).toBeUndefined()
    expect(result.positions['hidden-grandchild']).toBeUndefined()
    expect(result.heights['folded']).toBe(MIN_GROUP_HEIGHT)
    expect(result.edges.map((edge) => edge.targetGroupId).sort()).toEqual(['folded', 'visible'])
    expect(result.edges.some((edge) => edge.sourceGroupId === 'folded')).toBe(false)
  })

  it('anchors edges at the parent row center and the child header middle', () => {
    const groups = [
      group('root', { rowCount: 3 }),
      group('child', { parentId: 'root', rowIndexInParent: 2 })
    ]
    const result = layoutBranchGroups(groups)
    const edge = result.edges[0]

    expect(edge).toEqual({
      sourceGroupId: 'root',
      sourceRowIndex: 2,
      targetGroupId: 'child',
      sourceAnchor: { x: GROUP_WIDTH, y: HEADER_HEIGHT + LIST_PADDING + 2 * ROW_HEIGHT + ROW_HEIGHT / 2 },
      targetAnchor: { x: 0, y: HEADER_HEIGHT / 2 }
    })
  })

  it('is byte-identical for the same tree regardless of input order', () => {
    const groups = [
      group('root', { rowCount: 2 }),
      group('a', { parentId: 'root', rowIndexInParent: 0, rowCount: 2 }),
      group('a1', { parentId: 'a', rowIndexInParent: 0 }),
      group('a2', { parentId: 'a', rowIndexInParent: 1 }),
      group('b', { parentId: 'root', rowIndexInParent: 1, rowCount: 1 }),
      group('b1', { parentId: 'b', rowIndexInParent: 0 })
    ]

    const first = layoutBranchGroups(groups)
    const second = layoutBranchGroups([...groups].reverse())
    const third = layoutBranchGroups(groups.map((entry) => ({ ...entry })))

    expect(JSON.stringify(second)).toBe(JSON.stringify(first))
    expect(JSON.stringify(third)).toBe(JSON.stringify(first))
  })

  it('rejects an unknown parent and a cyclic parent map', () => {
    expect(() => layoutBranchGroups([group('root'), group('orphan', { parentId: 'missing' })])).toThrow(
      /unknown parent/
    )
    expect(() =>
      layoutBranchGroups([
        group('a', { parentId: 'b' }),
        group('b', { parentId: 'a' })
      ])
    ).toThrow(/cyclic/)
    expect(() => layoutBranchGroups([group('root'), group('root')])).toThrow(/Duplicate/)
  })

  it('supports folded roots without dropping them', () => {
    const groups = [
      group('root', { rowCount: 2, folded: true }),
      group('child', { parentId: 'root', rowIndexInParent: 0 })
    ]
    const result = layoutBranchGroups(groups)

    expect(result.positions).toEqual({ root: { x: 0, y: 0 } })
    expect(result.heights['root']).toBe(MIN_GROUP_HEIGHT)
    expect(result.edges).toEqual([])
    expect(result.width).toBe(GROUP_WIDTH)
    expect(result.height).toBe(MIN_GROUP_HEIGHT)
  })
})
