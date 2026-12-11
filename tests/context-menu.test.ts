import { describe, expect, it } from 'vitest'
import {
  buildContextMenuItems,
  clampMenuPosition,
  estimatedMenuHeight,
  firstEnabledIndex,
  moveActive,
  nextEnabledIndex,
  openContextMenu,
  type ContextMenuBuildInput,
  type ContextMenuItem
} from '../src/renderer/src/state/context-menu'

const base: ContextMenuBuildInput = {
  target: { path: '/root/report.txt', kind: 'row' },
  selectionSize: 1,
  rootPath: '/root',
  targetIsFolder: false,
  platform: 'darwin',
  busy: false
}

function entry(items: ContextMenuItem[], id: string): ContextMenuItem {
  const found = items.find((item) => item.id === id)
  if (found === undefined) throw new Error(`missing menu item ${id}`)
  return found
}

describe('context menu item builder', () => {
  it('offers every action for a single file', () => {
    const items = buildContextMenuItems(base)
    const ids = items.filter((item) => item.type === 'item').map((item) => item.id)
    expect(ids).toEqual([
      'open',
      'reveal',
      'copy-path',
      'get-info',
      'rename',
      'new-folder',
      'duplicate',
      'move-to',
      'copy-to',
      'trash'
    ])
    expect(items.filter((item) => item.type === 'separator')).toHaveLength(3)
    expect(entry(items, 'trash').shortcut).toBe('⌘Delete')
    expect(entry(items, 'rename').shortcut).toBe('Return')
  })

  it('uses Ctrl labels off macOS', () => {
    const items = buildContextMenuItems({ ...base, platform: 'win32' })
    expect(entry(items, 'trash').shortcut).toBe('Ctrl+Delete')
    expect(entry(items, 'new-folder').shortcut).toBe('Ctrl+Shift+N')
  })

  it('hides Rename and Get Info for a multi-selection and shows the count', () => {
    const items = buildContextMenuItems({ ...base, selectionSize: 3 })
    expect(items.some((item) => item.id === 'rename')).toBe(false)
    expect(items.some((item) => item.id === 'get-info')).toBe(false)
    expect(entry(items, 'selection').label).toBe('3 items')
    expect(entry(items, 'open').disabled).toBe(true)
    expect(entry(items, 'open').reason).toMatch(/one item/i)
  })

  it('disables destructive actions on the root with a reason', () => {
    const items = buildContextMenuItems({
      ...base,
      target: { path: '/root', kind: 'group' },
      targetIsFolder: true
    })
    expect(entry(items, 'rename').disabled).toBe(true)
    expect(entry(items, 'rename').reason).toMatch(/root/i)
    expect(entry(items, 'trash').disabled).toBe(true)
    expect(entry(items, 'trash').reason).toMatch(/root/i)
    expect(entry(items, 'duplicate').disabled).toBe(true)
  })

  it('keeps actions visible but disabled on the empty pane', () => {
    const items = buildContextMenuItems({
      ...base,
      target: { path: null, kind: 'pane' },
      selectionSize: 0
    })
    expect(entry(items, 'open').disabled).toBe(true)
    expect(entry(items, 'open').reason).toMatch(/select an item/i)
    expect(entry(items, 'trash').disabled).toBe(true)
    expect(entry(items, 'new-folder').disabled).toBe(false)
  })

  it('disables everything while a batch is running', () => {
    const items = buildContextMenuItems({ ...base, busy: true })
    expect(entry(items, 'new-folder').disabled).toBe(true)
    expect(entry(items, 'new-folder').reason).toMatch(/wait/i)
  })
})

describe('context menu reducer', () => {
  it('clamps the menu inside the viewport', () => {
    expect(clampMenuPosition(700, 500, 180, 260, 800, 600)).toEqual({ x: 614, y: 334 })
    expect(clampMenuPosition(-20, -20, 180, 260, 800, 600)).toEqual({ x: 6, y: 6 })
  })

  it('opens at the pointer with the first enabled item active', () => {
    const items = buildContextMenuItems(base)
    const state = openContextMenu({ path: '/root/report.txt', kind: 'row' }, 40, 60, items, {
      width: 800,
      height: 600
    })
    expect(state.open).toBe(true)
    expect(state.x).toBe(40)
    expect(state.y).toBe(60)
    expect(state.activeIndex).toBe(firstEnabledIndex(items))
  })

  it('wraps arrow traversal around separators and disabled rows', () => {
    const items = buildContextMenuItems({ ...base, selectionSize: 3 })
    const first = firstEnabledIndex(items)
    expect(items[first]?.id).toBe('reveal')

    const next = nextEnabledIndex(items, first, 1)
    expect(items[next]?.id).toBe('copy-path')

    const skippedSeparator = nextEnabledIndex(items, next, 1)
    expect(items[skippedSeparator]?.id).toBe('new-folder')

    const wrapped = nextEnabledIndex(items, items.length - 1, 1)
    expect(wrapped).toBe(first)

    const state = openContextMenu({ path: '/root/report.txt', kind: 'row' }, 10, 10, items, {
      width: 800,
      height: 600
    })
    expect(moveActive(state, 1).activeIndex).toBe(next)
  })

  it('estimates a non-trivial menu height', () => {
    const single = buildContextMenuItems(base)
    expect(estimatedMenuHeight(single)).toBeGreaterThan(200)
  })
})
