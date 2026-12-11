import { describe, expect, it } from 'vitest'
import type { GraphNode } from '../src/shared/types'
import { navigate, type NavigationInput } from '../src/renderer/src/state/navigation'

function node(path: string, kind: 'file' | 'folder', parentId: string | null, hasChildren = kind === 'folder'): GraphNode {
  const name = path.slice(path.lastIndexOf('/') + 1)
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
    hasChildren
  }
}

const nodes: Record<string, GraphNode> = {
  '/r': node('/r', 'folder', null),
  '/r/a': node('/r/a', 'folder', '/r'),
  '/r/a/a1.txt': node('/r/a/a1.txt', 'file', '/r/a'),
  '/r/a/a2.txt': node('/r/a/a2.txt', 'file', '/r/a'),
  '/r/b.txt': node('/r/b.txt', 'file', '/r'),
  '/r/c.txt': node('/r/c.txt', 'file', '/r')
}

function input(overrides: Partial<NavigationInput> = {}): NavigationInput {
  return {
    rootPath: '/r',
    nodes,
    childrenByDir: {
      '/r': ['/r/a', '/r/b.txt', '/r/c.txt'],
      '/r/a': ['/r/a/a1.txt', '/r/a/a2.txt']
    },
    expanded: new Set(['/r', '/r/a']),
    folded: new Set(),
    primary: '/r/b.txt',
    ...overrides
  }
}

describe('visible-row navigation', () => {
  it('moves up and down within the selected group', () => {
    expect(navigate(input(), 'up').primary).toBe('/r/a')
    expect(navigate(input(), 'down').primary).toBe('/r/c.txt')
    // First/last rows clamp instead of entering a neighbouring group.
    expect(navigate(input({ primary: '/r/a' }), 'up').primary).toBe('/r/a')
    expect(navigate(input({ primary: '/r/c.txt' }), 'down').primary).toBe('/r/c.txt')
  })

  it('jumps to the first and last sibling', () => {
    expect(navigate(input(), 'home').primary).toBe('/r/a')
    expect(navigate(input(), 'end').primary).toBe('/r/c.txt')
    expect(navigate(input({ primary: '/r/a/a2.txt' }), 'end').primary).toBe('/r/a/a2.txt')
  })

  it('starts at the first row when nothing is selected', () => {
    expect(navigate(input({ primary: null }), 'down').primary).toBe('/r/a')
    expect(navigate(input({ primary: null, childrenByDir: { '/r': [] } }), 'down').primary).toBe('/r')
  })

  it('left collapses an expanded folder, then moves to its parent group', () => {
    expect(navigate(input({ primary: '/r/a' }), 'left')).toEqual({ primary: '/r/a', collapse: '/r/a' })

    const collapsed = input({ primary: '/r/a', expanded: new Set(['/r']) })
    expect(navigate(collapsed, 'left')).toEqual({ primary: '/r' })

    expect(navigate(input({ primary: '/r/a/a1.txt' }), 'left')).toEqual({ primary: '/r/a' })
  })

  it('right unfolds a folded group, expands a folder, then enters its first child', () => {
    expect(navigate(input({ primary: '/r/a', folded: new Set(['/r/a']) }), 'right')).toEqual({
      primary: '/r/a',
      unfold: '/r/a'
    })

    const collapsed = input({ primary: '/r/a', expanded: new Set(['/r']) })
    expect(navigate(collapsed, 'right')).toEqual({ primary: '/r/a', expand: '/r/a' })

    expect(navigate(input({ primary: '/r/a' }), 'right')).toEqual({ primary: '/r/a/a1.txt' })
    expect(navigate(input({ primary: '/r/b.txt' }), 'right').primary).toBe('/r/b.txt')
  })

  it('does not traverse rows inside a folded group', () => {
    const folded = input({ primary: '/r/a', folded: new Set(['/r']) })
    expect(navigate(folded, 'down').primary).toBe('/r/a')
    expect(navigate(folded, 'home').primary).toBe('/r/a')
  })
})
