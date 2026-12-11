import { memo, useEffect, useMemo, useRef, useState, type DragEvent, type JSX, type MouseEvent } from 'react'
import { Handle, Position, type Node as FlowNode, type NodeProps } from '@xyflow/react'
import {
  ChevronRight,
  EyeOff,
  Folder,
  Link2,
  Loader2,
  Lock,
  Minus,
  Package,
  Plus
} from 'lucide-react'
import type { GraphNode } from '@shared/types'
import { setDragGhost } from '../lib/drag'
import { matchesQuery } from '../state/model'
import type { GroupModel } from '../state/model'
import { useGraphStore } from '../state/store'
import { useOperationStore } from '../state/operations'
import { useContextMenuStore } from '../state/context-menu-store'
import { FileIcon } from './FileIcon'
import { RenameField } from './RenameField'

export interface BranchNodeData extends Record<string, unknown> {
  group: GroupModel
  search: string
  rootId: string
  isRoot: boolean
}

export type BranchNodeType = FlowNode<BranchNodeData, 'branch'>

function selectionSignatureFor(selection: ReadonlySet<string>, group: GroupModel): string {
  const parts: string[] = []
  if (selection.has(group.path)) parts.push(group.path)
  for (const row of group.rows) {
    if (selection.has(row.path)) parts.push(row.path)
  }
  return parts.join('\n')
}

function rowBadges(row: GraphNode): JSX.Element | null {
  const badges: { key: string; label: string; icon: JSX.Element }[] = []
  if (row.isSymlink) badges.push({ key: 'symlink', label: 'Symbolic link', icon: <Link2 size={11} /> })
  if (row.isPackage) badges.push({ key: 'package', label: 'Package', icon: <Package size={11} /> })
  if (row.isHidden) badges.push({ key: 'hidden', label: 'Hidden item', icon: <EyeOff size={11} /> })
  if (row.error !== undefined) badges.push({ key: 'error', label: row.error.message, icon: <Lock size={11} /> })
  if (badges.length === 0) return null
  return (
    <span className="branch-row__badges">
      {badges.map((badge) => (
        <span key={badge.key} className="branch-row__badge" title={badge.label} aria-label={badge.label}>
          {badge.icon}
        </span>
      ))}
    </span>
  )
}

function SyntheticRow({ group }: { group: GroupModel }): JSX.Element {
  const error = useGraphStore((state) => state.errors[group.path])

  if (group.synthetic === 'loading') {
    return (
      <div className="branch-row branch-row--note" role="treeitem" aria-disabled="true">
        <Loader2 className="branch-row__spinner" size={13} aria-hidden="true" />
        <span>Loading…</span>
      </div>
    )
  }

  if (group.synthetic === 'error') {
    return (
      <div className="branch-row branch-row--note branch-row--error" role="treeitem" aria-disabled="true" title={error?.path}>
        <Lock size={13} aria-hidden="true" />
        <span>{error?.code === 'PERMISSION_DENIED' ? 'Permission denied' : (error?.message ?? 'Unreadable folder')}</span>
      </div>
    )
  }

  if (group.synthetic === 'truncated') {
    return (
      <div className="branch-row branch-row--note" role="treeitem" aria-disabled="true">
        <span>
          Showing {group.rows.length} of {group.syntheticTotal ?? 'many'}
        </span>
      </div>
    )
  }

  return (
    <div className="branch-row branch-row--note" role="treeitem" aria-disabled="true">
      <span>Empty folder</span>
    </div>
  )
}

export const BranchNode = memo(function BranchNode({ data }: NodeProps<BranchNodeType>): JSX.Element {
  const { group, search, rootId, isRoot } = data
  const select = useGraphStore((state) => state.select)
  const startRename = useGraphStore((state) => state.startRename)
  const editingPath = useGraphStore((state) => state.editingPath)
  const pendingFolder = useGraphStore((state) => state.pendingFolder)
  const cancelNewFolder = useGraphStore((state) => state.cancelNewFolder)
  const toggleFold = useGraphStore((state) => state.toggleFold)
  const toggleExpandFolder = useGraphStore((state) => state.toggleExpandFolder)
  const expandFolder = useGraphStore((state) => state.expandFolder)
  const expanded = useGraphStore((state) => state.expanded)
  const rename = useOperationStore((state) => state.rename)
  const createFolder = useOperationStore((state) => state.createFolder)

  const drag = useOperationStore((state) => state.drag)
  const beginDrag = useOperationStore((state) => state.beginDrag)
  const setDropTarget = useOperationStore((state) => state.setDropTarget)
  const canDropOn = useOperationStore((state) => state.canDropOn)
  const dropOnDirectory = useOperationStore((state) => state.dropOnDirectory)
  const endDrag = useOperationStore((state) => state.endDrag)

  const [springPath, setSpringPath] = useState<string | null>(null)
  const springTimer = useRef<number | null>(null)

  const selectionSignature = useGraphStore((state) => selectionSignatureFor(state.selection, group))
  const selected = useMemo(() => new Set(selectionSignature.split('\n')), [selectionSignature])

  const isGroupSelected = group.path === group.node.path && selected.has(group.path)
  const count = group.rows.length

  const clearSpring = (): void => {
    if (springTimer.current !== null) {
      window.clearTimeout(springTimer.current)
      springTimer.current = null
    }
    setSpringPath(null)
  }

  useEffect(
    () => () => {
      if (springTimer.current !== null) window.clearTimeout(springTimer.current)
    },
    []
  )

  const dragSourcesFor = (path: string): string[] => {
    const state = useGraphStore.getState()
    if (state.selection.has(path)) return [...state.selection]
    state.select(path, 'single')
    return [path]
  }

  const openMenu = (event: MouseEvent<HTMLElement>, path: string, kind: 'row' | 'group'): void => {
    event.preventDefault()
    event.stopPropagation()
    const state = useGraphStore.getState()
    if (!state.selection.has(path)) state.select(path, 'single')
    useContextMenuStore.getState().openAt({ path, kind }, event.clientX, event.clientY)
  }

  const startDrag = (event: DragEvent<HTMLElement>, path: string, label: string): void => {
    const sources = dragSourcesFor(path)
    beginDrag(sources)
    event.dataTransfer.effectAllowed = 'copyMove'
    event.dataTransfer.setData('text/plain', sources.join('\n'))
    setDragGhost(event.dataTransfer, sources.length > 1 ? `${sources.length} items` : label)
    event.stopPropagation()
  }

  const leaveTarget = (event: DragEvent<HTMLElement>): void => {
    const related = event.relatedTarget
    if (related instanceof HTMLElement && event.currentTarget.contains(related)) return
    setDropTarget(null)
    if (event.currentTarget.getAttribute('data-spring') === 'true') clearSpring()
  }

  const groupDropClass =
    drag?.over !== null && drag?.over?.kind === 'group' && drag.over.path === group.path ? ' branch-node--drop-target' : ''
  const editingInGroup =
    editingPath === group.path || group.rows.some((row) => row.path === editingPath)
  const pendingHere = pendingFolder !== null && pendingFolder.parentDir === group.path

  return (
    <div
      className={`branch-node${group.folded ? ' branch-node--folded' : ''}${isRoot ? ' branch-node--root' : ''}${groupDropClass}${editingInGroup || pendingHere ? ' branch-node--renaming' : ''}`}
      role="group"
      aria-label={`${group.node.name}, ${count} items`}
    >
      <Handle
        type="target"
        position={Position.Left}
        id="in"
        className="branch-handle branch-handle--target"
        style={{ top: 14 }}
        isConnectable={false}
      />
      <div
        className={`branch-node__header nodrag nopan${isGroupSelected ? ' branch-node__header--selected' : ''}`}
        role="button"
        tabIndex={0}
        draggable
        aria-label={`${group.node.name}, ${count} items`}
        onClick={(event) => {
          event.stopPropagation()
          select(group.path, event.metaKey || event.ctrlKey ? 'toggle' : 'single')
        }}
        onContextMenu={(event) => openMenu(event, group.path, 'group')}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return
          if (event.key === 'Enter') {
            event.preventDefault()
            event.stopPropagation()
            startRename(group.path)
          } else if (event.key === ' ') {
            event.preventDefault()
            select(group.path, 'single')
          }
        }}
        onDragStart={(event) => startDrag(event, group.path, group.node.name)}
        onDragEnd={() => {
          clearSpring()
          endDrag()
        }}
        onDragOver={(event) => {
          if (!canDropOn(group.path)) return
          event.preventDefault()
          event.stopPropagation()
          event.dataTransfer.dropEffect = event.altKey ? 'copy' : 'move'
          setDropTarget({ path: group.path, kind: 'group' })
        }}
        onDragLeave={leaveTarget}
        onDrop={(event) => {
          event.preventDefault()
          event.stopPropagation()
          clearSpring()
          const copy = event.altKey
          void dropOnDirectory(group.path, copy)
        }}
      >
        <span className="branch-node__title">
          <FileIcon rootId={rootId} node={group.node} size={13} />
          {editingPath === group.path ? (
            <RenameField
              initialName={group.node.name}
              kind="folder"
              ariaLabel={`Rename ${group.node.name}`}
              onCommit={(name) => rename(group.path, name)}
              onCancel={() => useGraphStore.getState().cancelRename()}
            />
          ) : (
            <span className="branch-node__name" title={group.node.path}>
              {group.node.name}
            </span>
          )}
        </span>
        <span className="branch-node__meta">
          <span className="branch-node__count" title={`${count} items`}>
            {count}
          </span>
          <button
            type="button"
            className="branch-node__fold"
            aria-label={`${group.folded ? 'Expand' : 'Collapse'} ${group.node.name} branch`}
            title={group.folded ? 'Expand branch' : 'Collapse branch'}
            onClick={(event) => {
              event.stopPropagation()
              toggleFold(group.path)
            }}
          >
            {group.folded ? <Plus size={13} strokeWidth={2.2} /> : <Minus size={13} strokeWidth={2.2} />}
          </button>
        </span>
      </div>

      <div className="branch-node__body" role="tree" aria-label={`${group.node.name} contents`}>
        {!group.folded &&
          group.rows.map((row) => {
            const isSelected = selected.has(row.path)
            const isFolder = row.kind === 'folder'
            const isExpanded = isFolder && expanded.has(row.path)
            const matches = search.length > 0 && matchesQuery(row.name, search)
            const dimmed = search.length > 0 && !matches
            const isDropTarget = drag?.over?.kind === 'row' && drag.over.path === row.path
            const springEligible =
              isFolder &&
              row.hasChildren &&
              !isExpanded &&
              !row.isPackage &&
              row.error === undefined
            const classes = [
              'branch-row',
              'nodrag',
              'nopan',
              isSelected ? 'branch-row--selected' : '',
              !isSelected && isExpanded ? 'branch-row--expanded' : '',
              matches ? 'branch-row--match' : '',
              dimmed ? 'branch-row--dimmed' : '',
              isDropTarget ? 'branch-row--drop-target' : '',
              springPath === row.path ? 'branch-row--spring' : ''
            ]
              .filter(Boolean)
              .join(' ')

            return (
              <div
                key={row.path}
                className={classes}
                role="treeitem"
                tabIndex={0}
                aria-selected={isSelected}
                aria-expanded={isFolder && row.hasChildren ? isExpanded : undefined}
                title={row.path}
                draggable
                data-spring={springPath === row.path ? 'true' : undefined}
                onClick={(event) => {
                  event.stopPropagation()
                  select(
                    row.path,
                    event.metaKey || event.ctrlKey ? 'toggle' : event.shiftKey ? 'range' : 'single'
                  )
                }}
                onContextMenu={(event) => openMenu(event, row.path, 'row')}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    event.stopPropagation()
                    if (!isSelected) select(row.path, 'single')
                    startRename(row.path)
                  }
                }}
                onDoubleClick={(event) => {
                  event.stopPropagation()
                  if (isFolder && row.hasChildren) toggleExpandFolder(row.path)
                }}
                onDragStart={(event) => startDrag(event, row.path, row.name)}
                onDragEnd={() => {
                  clearSpring()
                  endDrag()
                }}
                onDragOver={(event) => {
                  if (!isFolder || !canDropOn(row.path)) return
                  event.preventDefault()
                  event.stopPropagation()
                  event.dataTransfer.dropEffect = event.altKey ? 'copy' : 'move'
                  setDropTarget({ path: row.path, kind: 'row' })

                  if (springEligible && springPath !== row.path) {
                    clearSpring()
                    setSpringPath(row.path)
                    springTimer.current = window.setTimeout(() => {
                      springTimer.current = null
                      setSpringPath(null)
                      void expandFolder(row.path)
                    }, 600)
                  }
                }}
                onDragLeave={leaveTarget}
                onDrop={(event) => {
                  if (!isFolder) return
                  event.preventDefault()
                  event.stopPropagation()
                  clearSpring()
                  const copy = event.altKey
                  void dropOnDirectory(row.path, copy)
                }}
              >
                <span className="branch-row__main">
                  <FileIcon rootId={rootId} node={row} size={16} />
                  {editingPath === row.path ? (
                    <RenameField
                      initialName={row.name}
                      kind={row.kind}
                      selectBaseName
                      ariaLabel={`Rename ${row.name}`}
                      onCommit={(name) => rename(row.path, name)}
                      onCancel={() => useGraphStore.getState().cancelRename()}
                    />
                  ) : (
                    <span className="branch-row__name">{row.name}</span>
                  )}
                </span>
                <span className="branch-row__trailing">
                  {rowBadges(row)}
                  {isFolder && row.hasChildren && (
                    <button
                      type="button"
                      className={`branch-row__chevron${isExpanded ? ' branch-row__chevron--open' : ''}`}
                      aria-label={`${isExpanded ? 'Collapse' : 'Expand'} ${row.name}`}
                      title={isExpanded ? 'Collapse folder' : 'Expand folder'}
                      onClick={(event) => {
                        event.stopPropagation()
                        toggleExpandFolder(row.path)
                      }}
                    >
                      <ChevronRight size={14} strokeWidth={1.9} />
                    </button>
                  )}
                </span>
                {isFolder && row.hasChildren && (
                  <Handle
                    type="source"
                    position={Position.Right}
                    id={`row:${row.path}`}
                    className="branch-handle branch-handle--source"
                    style={{ right: 0 }}
                    isConnectable={false}
                  />
                )}
              </div>
            )
          })}
        {!group.folded && pendingFolder !== null && pendingFolder.parentDir === group.path && (
          <div className="branch-row branch-row--pending nodrag nopan" role="treeitem" aria-label="New folder name">
            <span className="branch-row__main">
              <Folder size={16} aria-hidden="true" />
              <RenameField
                initialName={pendingFolder.name}
                kind="folder"
                ariaLabel="New folder name"
                onCommit={(name) => createFolder(group.path, name)}
                onCancel={cancelNewFolder}
              />
            </span>
          </div>
        )}
        {!group.folded && group.synthetic !== null && <SyntheticRow group={group} />}
      </div>
    </div>
  )
})
