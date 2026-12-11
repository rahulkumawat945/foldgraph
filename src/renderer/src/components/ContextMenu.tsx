import { useEffect, useRef, type JSX } from 'react'
import {
  CONTEXT_MENU_WIDTH,
  type ContextMenuItem
} from '../state/context-menu'
import { useContextMenuStore } from '../state/context-menu-store'
import { useGraphStore } from '../state/store'
import { useOperationStore } from '../state/operations'

function isActivatable(entry: ContextMenuItem | undefined): entry is ContextMenuItem {
  return entry !== undefined && entry.type === 'item' && !entry.disabled
}

/**
 * Custom HTML context menu at the pointer: 180 px, 28 px rows, arrow-key
 * navigation, Enter/Space to activate, Escape or an outside pointer to close.
 * Disabled rows stay visible with their reason as the tooltip.
 */
export function ContextMenu(): JSX.Element | null {
  const state = useContextMenuStore()
  const close = useContextMenuStore((store) => store.close)
  const move = useContextMenuStore((store) => store.move)
  const setActive = useContextMenuStore((store) => store.setActive)
  const menuRef = useRef<HTMLDivElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!state.open) return
    previousFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    menuRef.current?.focus()

    const onPointerDown = (event: PointerEvent): void => {
      if (menuRef.current !== null && event.target instanceof Node && menuRef.current.contains(event.target)) {
        return
      }
      close()
    }
    const onScroll = (): void => close()
    const onBlur = (): void => close()
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('wheel', onScroll, { capture: true, passive: true })
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('wheel', onScroll, true)
      window.removeEventListener('blur', onBlur)
      previousFocus.current?.focus?.()
    }
  }, [state.open, close])

  if (!state.open) return null

  const activate = (index: number): void => {
    const entry = state.items[index]
    if (!isActivatable(entry)) return
    const target = state.target
    close()

    const graph = useGraphStore.getState()
    const operations = useOperationStore.getState()
    switch (entry.id) {
      case 'open':
        void operations.openSelection()
        return
      case 'reveal':
        void operations.revealSelection()
        return
      case 'copy-path':
        void operations.copyPathSelection()
        return
      case 'get-info':
        graph.setInspectorOpen(true)
        return
      case 'rename':
        if (target?.path !== null && target?.path !== undefined) graph.startRename(target.path)
        return
      case 'new-folder':
        void graph.beginNewFolder()
        return
      case 'duplicate':
        void operations.duplicateSelection()
        return
      case 'move-to':
        void operations.moveSelectionTo('move')
        return
      case 'copy-to':
        void operations.moveSelectionTo('copy')
        return
      case 'trash':
        operations.requestTrash()
        return
      case 'selection':
        return
    }
  }

  return (
    <div
      ref={menuRef}
      className="context-menu"
      role="menu"
      tabIndex={-1}
      aria-label="Item actions"
      style={{ left: state.x, top: state.y, width: CONTEXT_MENU_WIDTH }}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          move(1)
        } else if (event.key === 'ArrowUp') {
          event.preventDefault()
          move(-1)
        } else if (event.key === 'Home') {
          event.preventDefault()
          const first = state.items.findIndex((entry) => entry.type === 'item' && !entry.disabled)
          if (first >= 0) setActive(first)
        } else if (event.key === 'End') {
          event.preventDefault()
          for (let index = state.items.length - 1; index >= 0; index -= 1) {
            const entry = state.items[index]
            if (entry.type === 'item' && !entry.disabled) {
              setActive(index)
              break
            }
          }
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          activate(state.activeIndex)
        } else if (event.key === 'Escape' || event.key === 'Tab') {
          event.preventDefault()
          close()
        }
      }}
    >
      {state.items.map((entry, index) =>
        entry.type === 'separator' ? (
          <div key={`separator-${index}`} className="context-menu__separator" role="separator" />
        ) : (
          <button
            key={entry.id}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={[
              'context-menu__item',
              index === state.activeIndex ? 'context-menu__item--active' : '',
              entry.id === 'trash' ? 'context-menu__item--danger' : '',
              entry.id === 'selection' ? 'context-menu__item--label' : ''
            ]
              .filter(Boolean)
              .join(' ')}
            disabled={entry.disabled}
            aria-disabled={entry.disabled}
            title={entry.reason}
            onMouseEnter={() => {
              if (!entry.disabled) setActive(index)
            }}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => activate(index)}
          >
            <span className="context-menu__label">{entry.label}</span>
            {entry.shortcut !== undefined && (
              <span className="context-menu__shortcut" aria-hidden="true">
                {entry.shortcut}
              </span>
            )}
          </button>
        )
      )}
    </div>
  )
}
