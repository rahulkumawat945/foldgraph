import { describe, expect, it } from 'vitest'
import type { GraphNode, IpcError } from '../src/shared/types'
import { remapRenameState, type RenameStateInput } from '../src/renderer/src/state/rename'

function node(path: string, kind: 'file' | 'folder', parentId: string | null): GraphNode {
  return {
    id: path,
    rootId: 'root-id',
    parentId,
    path,
    name: path.slice(path.lastIndexOf('/') + 1),
    kind,
    isSymlink: false,
    isPackage: false,
    isHidden: false,
    hasChildren: kind === 'folder'
  }
}

function state(): RenameStateInput {
  return {
    nodes: {
      '/r': node('/r', 'folder', null),
      '/r/alpha': node('/r/alpha', 'folder', '/r'),
      '/r/alpha/child.txt': node('/r/alpha/child.txt', 'file', '/r/alpha'),
      '/r/beta.txt': node('/r/beta.txt', 'file', '/r'),
      '/r/zeta.txt': node('/r/zeta.txt', 'file', '/r')
    },
    childrenByDir: {
      '/r': ['/r/alpha', '/r/beta.txt', '/r/zeta.txt'],
      '/r/alpha': ['/r/alpha/child.txt']
    },
    totals: { '/r': { total: 3, truncated: false } },
    expanded: new Set(['/r', '/r/alpha']),
    loaded: new Set(['/r', '/r/alpha']),
    folded: new Set(['/r/alpha']),
    selection: new Set(['/r/zeta.txt']),
    errors: { '/r/alpha': { code: 'EACCES', message: 'Nope' } },
    primary: '/r/zeta.txt',
    anchor: '/r/zeta.txt',
    focusPath: '/r/zeta.txt',
    preSearchExpanded: new Set(['/r/alpha'])
  }
}

describe('in-place rename remap', () => {
  it('renames a file, re-sorts the parent, and moves every path-keyed value', () => {
    const next = remapRenameState(state(), '/r/zeta.txt', '/r/aaa.txt', 'darwin')

    expect(next.nodes['/r/zeta.txt']).toBeUndefined()
    expect(next.nodes['/r/aaa.txt']?.name).toBe('aaa.txt')
    expect(next.childrenByDir['/r']).toEqual(['/r/alpha', '/r/aaa.txt', '/r/beta.txt'])
    expect([...next.selection]).toEqual(['/r/aaa.txt'])
    expect(next.primary).toBe('/r/aaa.txt')
    expect(next.anchor).toBe('/r/aaa.txt')
    expect(next.focusPath).toBe('/r/aaa.txt')
  })

  it('moves a folder subtree, including map keys, expansion, fold, and errors', () => {
    const next = remapRenameState(state(), '/r/alpha', '/r/renamed', 'darwin')

    expect(next.nodes['/r/alpha']).toBeUndefined()
    expect(next.nodes['/r/renamed']?.name).toBe('renamed')
    expect(next.nodes['/r/renamed/child.txt']?.parentId).toBe('/r/renamed')
    expect(next.childrenByDir['/r/alpha']).toBeUndefined()
    expect(next.childrenByDir['/r/renamed']).toEqual(['/r/renamed/child.txt'])
    expect([...next.expanded]).toContain('/r/renamed')
    expect([...next.loaded]).toContain('/r/renamed')
    expect([...next.folded]).toContain('/r/renamed')
    expect([...next.preSearchExpanded ?? []]).toContain('/r/renamed')
    expect(next.errors['/r/renamed']).toEqual({ code: 'EACCES', message: 'Nope' } as IpcError)
    expect(next.childrenByDir['/r']).toEqual(['/r/renamed', '/r/beta.txt', '/r/zeta.txt'])
  })

  it('handles a case-only rename without leaving the old key behind', () => {
    const input = state()
    input.nodes['/r/Report.txt'] = node('/r/Report.txt', 'file', '/r')
    input.nodes['/r/zeta.txt'] = node('/r/zeta.txt', 'file', '/r')
    input.selection = new Set(['/r/Report.txt'])
    input.primary = '/r/Report.txt'
    input.anchor = '/r/Report.txt'
    input.focusPath = '/r/Report.txt'

    const next = remapRenameState(input, '/r/Report.txt', '/r/report.txt', 'darwin')
    expect(next.nodes['/r/Report.txt']).toBeUndefined()
    expect(next.nodes['/r/report.txt']?.name).toBe('report.txt')
    expect([...next.selection]).toEqual(['/r/report.txt'])
    expect(next.primary).toBe('/r/report.txt')
  })
})
