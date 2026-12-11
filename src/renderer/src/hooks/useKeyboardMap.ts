import { useEffect } from 'react'
import { navigate, type NavigationKey } from '../state/navigation'
import { useGraphStore } from '../state/store'
import { useOperationStore } from '../state/operations'
import { useContextMenuStore } from '../state/context-menu-store'

const NAVIGATION_KEYS: Record<string, NavigationKey> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Home: 'home',
  End: 'end'
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    target.isContentEditable ||
    target.closest('button, a, [role="button"], [role="menuitem"]') !== null
  )
}

/**
 * One window-level keyboard map for the M2 file verbs.
 *
 * Return (main) renames, numpad Enter opens (the DOM cannot tell Return from
 * numpad Enter by `key`, so `code` decides), Space previews in the inspector,
 * Cmd/Ctrl+Delete trashes, Cmd/Ctrl+Shift+N creates a folder, Cmd/Ctrl+C/V use
 * the internal clipboard, and undo/redo keep their accelerators. Arrow keys
 * traverse visible rows. Shortcuts are ignored while an input, rename field,
 * sheet, or context menu owns the keyboard.
 */
export function useKeyboardMap(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isTypingTarget(event.target)) return
      if (event.target instanceof Element && event.target.closest('[role="dialog"]') !== null) return

      const graph = useGraphStore.getState()
      const operations = useOperationStore.getState()
      const menu = useContextMenuStore.getState()

      if (menu.open) {
        if (event.key === 'Escape') menu.close()
        return
      }

      const overlayOpen =
        operations.conflict !== null ||
        operations.trashPrompt !== null ||
        operations.progress?.visible === true

      if (event.key === 'Escape') {
        if (overlayOpen) return
        if (graph.editingPath !== null) {
          event.preventDefault()
          graph.cancelRename()
          return
        }
        if (graph.pendingFolder !== null) {
          event.preventDefault()
          graph.cancelNewFolder()
          return
        }
        if (graph.selection.size > 0) {
          event.preventDefault()
          graph.clearSelection()
        }
        return
      }

      if (overlayOpen || graph.root === null) return

      const busy = operations.phase !== 'idle'

      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault()
        if (graph.primary === null || busy) return
        const kind: 'row' | 'group' = graph.primary === graph.root.path ? 'group' : 'row'
        const element = document.activeElement instanceof HTMLElement ? document.activeElement : null
        const rect = element?.getBoundingClientRect()
        const x = rect !== undefined ? Math.min(rect.left + rect.width / 2, window.innerWidth - 12) : 80
        const y = rect !== undefined ? Math.min(rect.bottom, window.innerHeight - 12) : 80
        useContextMenuStore.getState().openAt({ path: graph.primary, kind }, x, y)
        return
      }

      const modifier = event.metaKey || event.ctrlKey
      if (modifier) {
        const key = event.key.toLowerCase()
        if (key === 'z') {
          event.preventDefault()
          if (event.shiftKey) void operations.redoLast()
          else void operations.undoLast()
          return
        }
        if (key === 'y') {
          event.preventDefault()
          void operations.redoLast()
          return
        }
        if (event.key === 'Delete' || event.key === 'Backspace') {
          event.preventDefault()
          operations.requestTrash()
          return
        }
        if (event.shiftKey && key === 'n') {
          event.preventDefault()
          if (busy) return
          void graph.beginNewFolder()
          return
        }
        if (key === 'c') {
          event.preventDefault()
          operations.copySelection()
          return
        }
        if (key === 'v') {
          event.preventDefault()
          if (busy) return
          void operations.pasteClipboard()
          return
        }
        if (event.shiftKey && key === 'm') {
          event.preventDefault()
          if (busy) return
          void operations.moveSelectionTo('move')
          return
        }
      }

      if (event.key === 'Enter' && event.code === 'Enter' && !event.shiftKey) {
        if (graph.editingPath !== null || graph.pendingFolder !== null) {
          event.preventDefault()
          document.querySelector<HTMLInputElement>('.branch-node--renaming input')?.focus()
          return
        }
        if (graph.primary !== null && !busy) {
          event.preventDefault()
          graph.startRename(graph.primary)
        }
        return
      }
      if (event.key === 'Enter' && event.code === 'NumpadEnter') {
        event.preventDefault()
        if (!busy) void operations.openSelection()
        return
      }
      if (event.key === ' ') {
        if (graph.primary !== null) {
          event.preventDefault()
          graph.toggleInspector()
        }
        return
      }

      const direction = NAVIGATION_KEYS[event.key]
      if (direction !== undefined) {
        event.preventDefault()
        const result = navigate(
          {
            rootPath: graph.root.path,
            nodes: graph.nodes,
            childrenByDir: graph.childrenByDir,
            expanded: graph.expanded,
            folded: graph.folded,
            primary: graph.primary
          },
          direction
        )
        if (result.expand !== undefined) void graph.expandFolder(result.expand)
        if (result.collapse !== undefined) graph.collapseFolder(result.collapse)
        if (result.fold !== undefined) graph.toggleFold(result.fold)
        if (result.unfold !== undefined) graph.toggleFold(result.unfold)
        if (result.primary !== null && result.primary !== graph.primary) {
          graph.select(result.primary, 'single')
        }
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}
