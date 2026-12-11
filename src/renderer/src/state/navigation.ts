import type { GraphNode } from '@shared/types'

/**
 * Pure keyboard traversal for the visible graph (M2 minimal map).
 *
 * Up/Down move within the selected group's rows, Home/End jump to the first or
 * last sibling, Left collapses/unfolds or moves to the parent, Right
 * unfolds/expands or enters the first child. Full tree navigation is M4.1.
 */

export type NavigationKey = 'up' | 'down' | 'left' | 'right' | 'home' | 'end'

export interface NavigationInput {
  rootPath: string
  nodes: Record<string, GraphNode>
  childrenByDir: Record<string, string[]>
  expanded: ReadonlySet<string>
  folded: ReadonlySet<string>
  primary: string | null
}

export interface NavigationResult {
  primary: string | null
  /** Set when the key should expand/collapse a folder in the same action. */
  expand?: string
  collapse?: string
  fold?: string
  unfold?: string
}

function groupFor(input: NavigationInput, path: string): string {
  if (path === input.rootPath) return input.rootPath
  const node = input.nodes[path]
  return node?.parentId ?? input.rootPath
}

function rowsOf(input: NavigationInput, groupPath: string): string[] {
  if (input.folded.has(groupPath)) return []
  return input.childrenByDir[groupPath] ?? []
}

function folderWithChildren(input: NavigationInput, path: string): boolean {
  const node = input.nodes[path]
  if (node === undefined || node.kind !== 'folder') return false
  if (input.folded.has(path)) return true
  const children = input.childrenByDir[path]
  return children !== undefined ? children.length > 0 : node.hasChildren
}

export function navigate(input: NavigationInput, key: NavigationKey): NavigationResult {
  const primary = input.primary
  if (primary === null) {
    const first = rowsOf(input, input.rootPath)[0] ?? input.rootPath
    return { primary: first }
  }

  const node = input.nodes[primary]
  if (node === undefined) return { primary: null }

  const groupPath = groupFor(input, primary)
  const siblings = rowsOf(input, groupPath)
  const index = siblings.indexOf(primary)

  switch (key) {
    case 'up': {
      if (index <= 0) return { primary }
      return { primary: siblings[index - 1] }
    }
    case 'down': {
      if (index < 0 || index >= siblings.length - 1) return { primary }
      return { primary: siblings[index + 1] }
    }
    case 'home': {
      return { primary: siblings[0] ?? primary }
    }
    case 'end': {
      return { primary: siblings.at(-1) ?? primary }
    }
    case 'left': {
      if (node.kind === 'folder') {
        if (input.expanded.has(primary)) return { primary, collapse: primary }
        if (input.folded.has(primary)) return { primary, unfold: primary }
      }
      if (groupPath === primary) return { primary }
      return { primary: groupPath }
    }
    case 'right': {
      if (node.kind !== 'folder') return { primary }
      if (input.folded.has(primary)) return { primary, unfold: primary }
      if (!input.expanded.has(primary)) {
        if (folderWithChildren(input, primary) || input.childrenByDir[primary] !== undefined) {
          return { primary, expand: primary }
        }
        return { primary }
      }
      const firstChild = rowsOf(input, primary)[0]
      return { primary: firstChild ?? primary }
    }
  }
}
