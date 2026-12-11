import { describe, expect, it } from 'vitest'
import type { GraphNode, StepResult } from '../src/shared/types'
import {
  isTrashOnlyResult,
  reversibleCount,
  shouldConfirmTrash,
  TRASH_UNDO_REFUSAL
} from '../src/renderer/src/lib/trash'

function node(path: string, kind: 'file' | 'folder'): GraphNode {
  return {
    id: path,
    rootId: 'root-id',
    parentId: '/r',
    path,
    name: path.slice(path.lastIndexOf('/') + 1),
    kind,
    isSymlink: false,
    isPackage: false,
    isHidden: false,
    hasChildren: kind === 'folder'
  }
}

function done(path: string, op: 'trash' | 'move'): StepResult {
  return {
    status: 'done',
    step: {
      source: path,
      destination: op === 'trash' ? null : '/r/moved',
      conflict: null,
      operation:
        op === 'trash'
          ? { op: 'trash', path }
          : { op: 'move', source: path, destinationDir: '/r/moved' }
    }
  }
}

describe('trash confirmation rules', () => {
  it('asks when the setting is on, for a folder, or for a multi-selection', () => {
    const file = node('/r/a.txt', 'file')
    const folder = node('/r/dir', 'folder')

    expect(shouldConfirmTrash([file], true)).toBe(true)
    expect(shouldConfirmTrash([file], false)).toBe(false)
    expect(shouldConfirmTrash([folder], false)).toBe(true)
    expect(shouldConfirmTrash([file, node('/r/b.txt', 'file')], false)).toBe(true)
    expect(shouldConfirmTrash([], true)).toBe(false)
  })

  it('recognizes a trash-only batch and counts reversible steps', () => {
    expect(isTrashOnlyResult({ completed: [done('/r/a', 'trash')], failed: [], skipped: [] })).toBe(true)
    expect(
      isTrashOnlyResult({
        completed: [done('/r/a', 'trash'), done('/r/b', 'move')],
        failed: [],
        skipped: []
      })
    ).toBe(false)
    expect(isTrashOnlyResult({ completed: [], failed: [], skipped: [] })).toBe(false)

    const result = {
      planId: 'p',
      undoToken: 't',
      completed: [done('/r/a', 'trash'), done('/r/b', 'move')],
      failed: [],
      skipped: []
    }
    expect(reversibleCount(result)).toBe(1)
  })

  it('explains why undo cannot restore trashed items', () => {
    expect(TRASH_UNDO_REFUSAL).toMatch(/Trash can't be undone/)
    expect(TRASH_UNDO_REFUSAL).toMatch(/Finder or Explorer/)
  })
})
