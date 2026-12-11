import { describe, expect, it } from 'vitest'
import type { GraphNode, OperationPlan, PlannedStep, StepResult } from '../src/shared/types'
import {
  baseName,
  dedupeDragSources,
  dirName,
  isPathWithin,
  nextAvailableName,
  remapPath,
  splitFileExtension
} from '../src/renderer/src/lib/paths'
import {
  applyOutcomeMessage,
  buildResolvedOperations,
  canReplaceStep,
  plannedDestinationName
} from '../src/renderer/src/lib/operations'
import { mutationPaths } from '../src/renderer/src/state/mutations'

function step(overrides: Partial<PlannedStep> & Pick<PlannedStep, 'operation'>): PlannedStep {
  return {
    source: '/root/a/file.txt',
    destination: '/root/b/file.txt',
    conflict: null,
    ...overrides
  }
}

function plan(steps: PlannedStep[]): OperationPlan {
  return {
    planId: 'plan-1',
    rootId: 'root-1',
    rootPath: '/root',
    actor: 'user',
    steps,
    warnings: [],
    createdAt: 0,
    expiresAt: 1,
    snapshot: []
  }
}

function node(path: string, kind: 'file' | 'folder', hasChildren = false): GraphNode {
  return {
    id: path,
    rootId: 'root-1',
    parentId: '/root',
    path,
    name: baseName(path),
    kind,
    isSymlink: false,
    isPackage: false,
    isHidden: false,
    hasChildren
  }
}

describe('renderer path helpers', () => {
  it('splits names and paths on both separators', () => {
    expect(baseName('/root/alpha/report.txt')).toBe('report.txt')
    expect(baseName('C:\\Users\\me\\alpha')).toBe('alpha')
    expect(dirName('/root/alpha/report.txt')).toBe('/root/alpha')
    expect(dirName('C:\\Users\\me\\alpha')).toBe('C:\\Users\\me')
    expect(splitFileExtension('Report.pdf')).toEqual({ base: 'Report', extension: '.pdf' })
    expect(splitFileExtension('.env')).toEqual({ base: '.env', extension: '' })
  })

  it('checks containment without treating a sibling prefix as a child', () => {
    expect(isPathWithin('/root/alpha', '/root/alpha/nested')).toBe(true)
    expect(isPathWithin('/root/alpha', '/root/alpha')).toBe(false)
    expect(isPathWithin('/root/alpha', '/root/alphabet')).toBe(false)
    expect(isPathWithin('C:\\Root', 'c:\\root\\Alpha', 'win32')).toBe(true)
    expect(isPathWithin('C:\\Root', 'C:\\Other', 'win32')).toBe(false)
  })

  it('remaps a path and its descendants through the longest matching mapping', () => {
    expect(remapPath('/root/alpha/file.txt', [{ from: '/root/alpha', to: '/root/beta/gamma' }])).toBe(
      '/root/beta/gamma/file.txt'
    )
    expect(
      remapPath('/root/alpha/nested/deep/file.txt', [
        { from: '/root/alpha', to: '/root/beta' },
        { from: '/root/alpha/nested', to: '/root/moved/nested' }
      ])
    ).toBe('/root/moved/nested/deep/file.txt')
    expect(remapPath('/root/untouched', [{ from: '/root/alpha', to: '/root/beta' }])).toBe('/root/untouched')
  })

  it('dedupes drag sources and drops descendants of an already-dragged folder', () => {
    expect(
      dedupeDragSources([
        '/root/alpha',
        '/root/alpha/nested',
        '/root/beta',
        '/root/alpha'
      ])
    ).toEqual(['/root/alpha', '/root/beta'])
    expect(dedupeDragSources(['/root/alpha/nested/file.txt', '/root/beta'])).toEqual([
      '/root/alpha/nested/file.txt',
      '/root/beta'
    ])
  })

  it('generates Finder-style Keep Both names and advances the counter', () => {
    const taken = new Set(['Report.pdf'])
    expect(nextAvailableName('Report.pdf', false, taken)).toEqual({ name: 'Report 2.pdf', counter: 2 })
    expect(nextAvailableName('Report.pdf', false, ['Report.pdf', 'Report 2.pdf'])).toEqual({
      name: 'Report 3.pdf',
      counter: 3
    })
    expect(nextAvailableName('Folder', true, ['Folder'])).toEqual({ name: 'Folder 2', counter: 2 })
    expect(nextAvailableName('Report.pdf', false, ['REPORT.PDF'], 'win32')).toEqual({
      name: 'Report 2.pdf',
      counter: 2
    })
    expect(nextAvailableName('Report.pdf', false, ['Report.pdf'], 'darwin', 4)).toEqual({
      name: 'Report 4.pdf',
      counter: 4
    })
  })
})

describe('conflict resolution helpers', () => {
  const moveStep = step({
    source: '/root/source/report.txt',
    destination: '/root/target/report.txt',
    conflict: 'exists',
    operation: { op: 'move', source: '/root/source/report.txt', destinationDir: '/root/target' }
  })
  const skipStep = step({
    source: '/root/source/other.txt',
    destination: '/root/target/other.txt',
    conflict: null,
    operation: { op: 'move', source: '/root/source/other.txt', destinationDir: '/root/target' }
  })

  it('keeps non-conflicting steps, applies Keep Both names, and drops skipped steps', () => {
    const operations = buildResolvedOperations(plan([moveStep, skipStep]), [
      { source: moveStep.source, choice: 'keep-both', destinationName: 'report 2.txt' },
      { source: skipStep.source, choice: 'skip' }
    ])
    expect(operations).toEqual([
      {
        op: 'move',
        source: moveStep.source,
        destinationDir: '/root/target',
        destinationName: 'report 2.txt'
      }
    ])
  })

  it('marks Replace explicitly and never as the default', () => {
    const operations = buildResolvedOperations(plan([moveStep]), [
      { source: moveStep.source, choice: 'replace' }
    ])
    expect(operations).toEqual([
      {
        op: 'move',
        source: moveStep.source,
        destinationDir: '/root/target',
        overwrite: true
      }
    ])
  })

  it('offers Replace for the destination item, in both directions', () => {
    const nodes: Record<string, GraphNode> = {
      '/root/target/report.txt': node('/root/target/report.txt', 'file'),
      '/root/target/full': node('/root/target/full', 'folder', true),
      '/root/target/empty': node('/root/target/empty', 'folder', false),
      '/root/source/full': node('/root/source/full', 'folder', true),
      '/root/source/empty': node('/root/source/empty', 'folder', false)
    }

    // Destination is a file: replace is offered even when the source is a
    // non-empty folder (the old lookup used the source and hid this).
    expect(canReplaceStep(moveStep, nodes)).toBe(true)
    expect(
      canReplaceStep(
        step({
          source: '/root/source/full',
          destination: '/root/target/report.txt',
          operation: { op: 'move', source: '/root/source/full', destinationDir: '/root/target' },
          conflict: 'exists'
        }),
        nodes
      )
    ).toBe(true)

    // Destination is a non-empty folder: replace is hidden even when the
    // source is a file (the old lookup offered it and the engine refused).
    expect(
      canReplaceStep(
        step({
          source: '/root/source/report.txt',
          destination: '/root/target/full',
          operation: { op: 'move', source: '/root/source/report.txt', destinationDir: '/root/target' },
          conflict: 'exists'
        }),
        nodes
      )
    ).toBe(false)

    // Destination is an empty folder: replace is offered.
    expect(
      canReplaceStep(
        step({
          source: '/root/source/report.txt',
          destination: '/root/target/empty',
          operation: { op: 'move', source: '/root/source/report.txt', destinationDir: '/root/target' },
          conflict: 'exists'
        }),
        nodes
      )
    ).toBe(true)

    // A destination the graph has not loaded stays ineligible.
    expect(
      canReplaceStep(
        step({
          source: '/root/source/report.txt',
          destination: '/root/target/unloaded',
          operation: { op: 'move', source: '/root/source/report.txt', destinationDir: '/root/target' },
          conflict: 'exists'
        }),
        nodes
      )
    ).toBe(false)
  })

  it('derives the planned destination name and reports outcome text', () => {
    expect(plannedDestinationName(moveStep)).toBe('report.txt')
    expect(
      plannedDestinationName(
        step({
          source: '/root/a/Report.pdf',
          operation: { op: 'copy', source: '/root/a/Report.pdf', destinationDir: '/root/b' }
        })
      )
    ).toBe('Report.pdf')
    expect(applyOutcomeMessage('Moved', 5, 0, 0, 5)).toBe('Moved 5 items')
    expect(applyOutcomeMessage('Moved', 1, 0, 0, 1, 'a.txt', 'beta')).toBe('Moved a.txt to beta')
    expect(applyOutcomeMessage('Moved', 2, 1, 0, 3)).toBe('1 of 3 items failed')
    expect(applyOutcomeMessage('Copied', 2, 0, 3, 5)).toBe('Stopped after 2 of 5 items')
  })
})

describe('mutation remapping', () => {
  const result = (source: string, destination: string): StepResult => ({
    status: 'done',
    step: {
      source,
      destination,
      conflict: null,
      operation: { op: 'move', source, destinationDir: dirName(destination) }
    }
  })

  it('maps a forward move source to its destination and marks the old path removed', () => {
    const paths = mutationPaths([result('/root/a/file.txt', '/root/b/file.txt')], 'forward')
    expect(paths.mappings).toEqual([{ from: '/root/a/file.txt', to: '/root/b/file.txt' }])
    expect(paths.removed).toEqual(['/root/a/file.txt'])
  })

  it('swaps endpoints for an undo and removes a copied destination', () => {
    const paths = mutationPaths([result('/root/a/file.txt', '/root/b/file.txt')], 'backward')
    expect(paths.mappings).toEqual([{ from: '/root/b/file.txt', to: '/root/a/file.txt' }])
    expect(paths.removed).toEqual(['/root/b/file.txt'])

    const copy: StepResult = {
      status: 'done',
      step: {
        source: '/root/a/file.txt',
        destination: '/root/b/file.txt',
        conflict: null,
        operation: { op: 'copy', source: '/root/a/file.txt', destinationDir: '/root/b' }
      }
    }
    expect(mutationPaths([copy], 'backward').removed).toEqual(['/root/b/file.txt'])
    expect(mutationPaths([copy], 'forward').mappings).toEqual([])
  })
})
