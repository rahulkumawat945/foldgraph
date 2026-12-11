import { memo, useMemo, type JSX } from 'react'
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react'
import {
  ChevronRight,
  EyeOff,
  Link2,
  Loader2,
  Lock,
  Minus,
  Package,
  Plus
} from 'lucide-react'
import type { GraphNode } from '@shared/types'
import { matchesQuery } from '../state/model'
import type { GroupModel } from '../state/model'
import { useGraphStore } from '../state/store'
import { FileIcon } from './FileIcon'

export interface BranchNodeData extends Record<string, unknown> {
  group: GroupModel
  search: string
  rootId: string
  isRoot: boolean
}

export type BranchNodeType = Node<BranchNodeData, 'branch'>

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
  const toggleFold = useGraphStore((state) => state.toggleFold)
  const toggleExpandFolder = useGraphStore((state) => state.toggleExpandFolder)
  const expanded = useGraphStore((state) => state.expanded)

  const selectionSignature = useGraphStore((state) => selectionSignatureFor(state.selection, group))
  const selected = useMemo(() => new Set(selectionSignature.split('\n')), [selectionSignature])

  const isGroupSelected = group.path === group.node.path && selected.has(group.path)
  const count = group.rows.length

  return (
    <div
      className={`branch-node${group.folded ? ' branch-node--folded' : ''}${isRoot ? ' branch-node--root' : ''}`}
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
        className={`branch-node__header${isGroupSelected ? ' branch-node__header--selected' : ''}`}
        role="button"
        tabIndex={0}
        aria-label={`${group.node.name}, ${count} items`}
        onClick={(event) => {
          event.stopPropagation()
          select(group.path, event.metaKey || event.ctrlKey ? 'toggle' : 'single')
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            select(group.path, 'single')
          }
        }}
      >
        <span className="branch-node__title">
          <FileIcon rootId={rootId} node={group.node} size={13} />
          <span className="branch-node__name" title={group.node.path}>
            {group.node.name}
          </span>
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
            const classes = [
              'branch-row',
              isSelected ? 'branch-row--selected' : '',
              !isSelected && isExpanded ? 'branch-row--expanded' : '',
              matches ? 'branch-row--match' : '',
              dimmed ? 'branch-row--dimmed' : ''
            ]
              .filter(Boolean)
              .join(' ')

            return (
              <div
                key={row.path}
                className={classes}
                role="treeitem"
                aria-selected={isSelected}
                aria-expanded={isFolder && row.hasChildren ? isExpanded : undefined}
                title={row.path}
                onClick={(event) => {
                  event.stopPropagation()
                  select(
                    row.path,
                    event.metaKey || event.ctrlKey ? 'toggle' : event.shiftKey ? 'range' : 'single'
                  )
                }}
                onDoubleClick={(event) => {
                  event.stopPropagation()
                  if (isFolder && row.hasChildren) toggleExpandFolder(row.path)
                }}
              >
                <span className="branch-row__main">
                  <FileIcon rootId={rootId} node={row} size={16} />
                  <span className="branch-row__name">{row.name}</span>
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
        {!group.folded && group.synthetic !== null && <SyntheticRow group={group} />}
      </div>
    </div>
  )
})
