import { describe, expect, it } from 'vitest'
import type { GraphNode } from '../src/shared/types'
import {
  collectVisibleGroups,
  rangeWithinSiblings,
  selectionPathTargets,
  type GraphViewInput
} from '../src/renderer/src/state/model'

function node(
  path: string,
  name: string,
  kind: 'file' | 'folder',
  parentId: string | null,
  overrides: Partial<GraphNode> = {}
): GraphNode {
  return {
    id: path,
    rootId: 'root-id',
    parentId,
    path,
    name,
    kind,
    isSymlink: false,
    isPackage: false,
    isHidden: false,
    hasChildren: kind === 'folder',
    ...overrides
  }
}

const root = node('/r', 'r', 'folder', null)
const file = node('/r/notes.txt', 'notes.txt', 'file', '/r', { size: 12 })
const a = node('/r/a', 'a', 'folder', '/r')
const b = node('/r/a/b', 'b', 'folder', '/r/a')
const c = node('/r/a/c.txt', 'c.txt', 'file', '/r/a', { size: 4 })

function input(overrides: Partial<GraphViewInput> = {}): GraphViewInput {
  return {
    rootPath: '/r',
    nodes: {
      [root.path]: root,
      [file.path]: file,
      [a.path]: a,
      [b.path]: b,
      [c.path]: c
    },
    childrenByDir: {
      '/r': ['/r/notes.txt', '/r/a'],
      '/r/a': ['/r/a/c.txt', '/r/a/b'],
      '/r/a/b': []
    },
    expanded: new Set(['/r/a']),
    folded: new Set(),
    loaded: new Set(['/r', '/r/a', '/r/a/b']),
    loading: {},
    errors: {},
    totals: {},
    ...overrides
  }
}

describe('collectVisibleGroups', () => {
  it('renders the root and only expanded child folders', () => {
    const groups = collectVisibleGroups(input({ expanded: new Set() }))
    expect(groups.map((group) => group.path)).toEqual(['/r'])
    expect(groups[0]?.rows.map((row) => row.name)).toEqual(['notes.txt', 'a'])
  })

  it('uses the true row index in the parent, including files', () => {
    const groups = collectVisibleGroups(input())
    expect(groups.map((group) => group.path)).toEqual(['/r', '/r/a'])
    expect(groups[1]?.rowIndexInParent).toBe(1)
  })

  it('includes the nested group at its row index under the expanded parent', () => {
    const groups = collectVisibleGroups(input({ expanded: new Set(['/r/a', '/r/a/b']) }))
    expect(groups.map((group) => group.path)).toEqual(['/r', '/r/a', '/r/a/b'])
    expect(groups[2]?.rowIndexInParent).toBe(1)
    expect(groups[2]?.synthetic).toBe('empty')
    expect(groups[2]?.rowCount).toBe(1)
  })

  it('folds a group to its header and hides every descendant independently of expanded state', () => {
    const groups = collectVisibleGroups(input({ expanded: new Set(['/r/a', '/r/a/b']), folded: new Set(['/r/a']) }))
    expect(groups.map((group) => group.path)).toEqual(['/r', '/r/a'])
    expect(groups[1]?.folded).toBe(true)
    expect(groups[1]?.rowCount).toBe(0)
    expect(groups[1]?.synthetic).toBeNull()
  })

  it('restores descendants when the group unfolds because expanded state was untouched', () => {
    const expanded = new Set(['/r/a', '/r/a/b'])
    const folded = new Set(['/r/a'])
    expect(collectVisibleGroups(input({ expanded, folded })).map((group) => group.path)).toEqual(['/r', '/r/a'])
    expect(collectVisibleGroups(input({ expanded, folded: new Set() })).map((group) => group.path)).toEqual([
      '/r',
      '/r/a',
      '/r/a/b'
    ])
  })

  it('shows a loading row for an expanded folder whose listing has not arrived', () => {
    const groups = collectVisibleGroups(
      input({
        expanded: new Set(['/r/a']),
        loaded: new Set(['/r']),
        loading: { '/r/a': true },
        childrenByDir: { '/r': ['/r/notes.txt', '/r/a'] }
      })
    )
    expect(groups[1]?.synthetic).toBe('loading')
    expect(groups[1]?.rowCount).toBe(1)
  })

  it('shows the permission error inline instead of dropping the group', () => {
    const groups = collectVisibleGroups(
      input({
        expanded: new Set(['/r/a']),
        loaded: new Set(['/r']),
        errors: { '/r/a': { code: 'PERMISSION_DENIED', message: 'Denied', path: '/r/a' } },
        childrenByDir: { '/r': ['/r/notes.txt', '/r/a'] }
      })
    )
    expect(groups[1]?.path).toBe('/r/a')
    expect(groups[1]?.synthetic).toBe('error')
    expect(groups[1]?.rowCount).toBe(1)
  })

  it('adds a limit row when a listing was truncated', () => {
    const groups = collectVisibleGroups(
      input({
        expanded: new Set(['/r/a']),
        totals: { '/r/a': { total: 900, truncated: true } }
      })
    )
    expect(groups[1]?.synthetic).toBe('truncated')
    expect(groups[1]?.syntheticTotal).toBe(900)
    expect(groups[1]?.rowCount).toBe(3)
  })

  it('renders a pending new-folder row and suppresses the empty note', () => {
    const groups = collectVisibleGroups(
      input({
        expanded: new Set(['/r/a']),
        pendingFolder: { parentDir: '/r/a', name: 'untitled folder' }
      })
    )
    const group = groups.find((entry) => entry.path === '/r/a')
    expect(group?.pendingName).toBe('untitled folder')
    expect(group?.synthetic).toBeNull()
    expect(group?.rowCount).toBe(3)

    const empty = collectVisibleGroups(
      input({
        expanded: new Set(['/r/a', '/r/a/b']),
        pendingFolder: { parentDir: '/r/a/b', name: 'untitled folder' }
      })
    ).find((entry) => entry.path === '/r/a/b')
    expect(empty?.synthetic).toBeNull()
    expect(empty?.pendingName).toBe('untitled folder')
    expect(empty?.rowCount).toBe(1)
  })
})

describe('rangeWithinSiblings', () => {
  const siblings = ['a', 'b', 'c', 'd']

  it('selects an inclusive contiguous range within one directory', () => {
    expect(rangeWithinSiblings(siblings, 'b', 'd')).toEqual(['b', 'c', 'd'])
    expect(rangeWithinSiblings(siblings, 'd', 'b')).toEqual(['b', 'c', 'd'])
  })

  it('falls back to the clicked item without a usable anchor', () => {
    expect(rangeWithinSiblings(siblings, null, 'c')).toEqual(['c'])
    expect(rangeWithinSiblings(siblings, 'missing', 'c')).toEqual(['c'])
    expect(rangeWithinSiblings(siblings, 'a', 'missing')).toEqual(['missing'])
  })
})

describe('selectionPathTargets', () => {
  const nodes = {
    [root.path]: root,
    [file.path]: file,
    [a.path]: a,
    [b.path]: b,
    [c.path]: c
  }

  it('highlights every incoming edge on the root-to-folder path', () => {
    expect(Array.from(selectionPathTargets(nodes, '/r/a/b')).sort()).toEqual(['/r/a', '/r/a/b'])
  })

  it('highlights the containing group when a file is selected', () => {
    expect(Array.from(selectionPathTargets(nodes, '/r/a/c.txt'))).toEqual(['/r/a'])
  })
})
