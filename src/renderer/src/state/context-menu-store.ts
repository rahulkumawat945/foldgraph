import { create } from 'zustand'
import {
  buildContextMenuItems,
  closeContextMenu,
  moveActive,
  openContextMenu,
  type ContextMenuState,
  type ContextMenuTarget
} from './context-menu'
import { useGraphStore } from './store'
import { useOperationStore } from './operations'

interface ContextMenuStore extends ContextMenuState {
  openAt(target: ContextMenuTarget, x: number, y: number): void
  close(): void
  move(direction: 1 | -1): void
  setActive(index: number): void
}

const closed = closeContextMenu()

export const useContextMenuStore = create<ContextMenuStore>()((set) => ({
  ...closed,

  openAt(target, x, y): void {
    const graph = useGraphStore.getState()
    const operations = useOperationStore.getState()
    const node = target.path === null ? undefined : graph.nodes[target.path]
    const items = buildContextMenuItems({
      target,
      selectionSize: graph.selection.size,
      rootPath: graph.root?.path ?? '',
      targetIsFolder: target.kind === 'group' || node?.kind === 'folder',
      platform: window.branch.platform,
      busy: operations.phase !== 'idle'
    })
    const viewport = {
      width: typeof window === 'undefined' ? 0 : window.innerWidth,
      height: typeof window === 'undefined' ? 0 : window.innerHeight
    }
    set(openContextMenu(target, x, y, items, viewport))
  },

  close(): void {
    set(closed)
  },

  move(direction): void {
    set((state) => moveActive(state, direction))
  },

  setActive(index): void {
    set((state) => ({ ...state, activeIndex: index }))
  }
}))
