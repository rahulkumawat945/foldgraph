import type { JSX } from 'react'
import { Copy, ExternalLink, FolderSearch, X } from 'lucide-react'
import type { GraphNode } from '@shared/types'
import { formatBytes, formatDate, kindLabel } from '../lib/format'
import { useGraphStore } from '../state/store'
import { FileIcon } from './FileIcon'
import { IconButton } from './IconButton'

function totalKnownSize(nodes: GraphNode[]): number | undefined {
  let total = 0
  let known = false
  for (const node of nodes) {
    if (node.kind === 'file' && node.size !== undefined) {
      total += node.size
      known = true
    }
  }
  return known ? total : undefined
}

export function Inspector(): JSX.Element {
  const root = useGraphStore((state) => state.root)
  const nodes = useGraphStore((state) => state.nodes)
  const childrenByDir = useGraphStore((state) => state.childrenByDir)
  const selection = useGraphStore((state) => state.selection)
  const primary = useGraphStore((state) => state.primary)
  const setInspectorOpen = useGraphStore((state) => state.setInspectorOpen)
  const showToast = useGraphStore((state) => state.showToast)

  if (root === null) {
    return (
      <aside className="inspector" aria-label="Inspector">
        <div className="inspector__head">
          <span className="inspector__eyebrow">Inspector</span>
          <IconButton icon={X} label="Close inspector" iconSize={13} onClick={() => setInspectorOpen(false)} />
        </div>
        <p className="inspector__empty">Select an item to inspect it.</p>
      </aside>
    )
  }

  const selectedNodes = Array.from(selection)
    .map((path) => nodes[path])
    .filter((node): node is GraphNode => node !== undefined)
  const primaryNode = primary !== null ? nodes[primary] : selectedNodes[0]

  const copyPaths = async (targets: GraphNode[]): Promise<void> => {
    let copied = 0
    for (const target of targets.slice(0, 50)) {
      const result = await window.branch.copyPath(root.id, target.path)
      if (result.ok) copied += 1
    }
    showToast(copied === 1 ? 'Copied path' : `Copied ${copied} paths`)
  }

  const revealAll = async (targets: GraphNode[]): Promise<void> => {
    let revealed = 0
    for (const target of targets.slice(0, 10)) {
      const result = await window.branch.revealItem(root.id, target.path)
      if (result.ok) revealed += 1
    }
    showToast(revealed > 0 ? 'Revealed in Finder' : 'Could not reveal the selection')
  }

  return (
    <aside className="inspector" aria-label="File inspector">
      <div className="inspector__head">
        <span className="inspector__eyebrow">Inspector</span>
        <IconButton icon={X} label="Close inspector" iconSize={13} onClick={() => setInspectorOpen(false)} />
      </div>

      {primaryNode === undefined ? (
        <p className="inspector__empty">Select an item to inspect it.</p>
      ) : selectedNodes.length > 1 ? (
        <>
          <div className="inspector__preview">
            <span className="inspector__multi-icon" aria-hidden="true">
              {selectedNodes.length}
            </span>
            <div className="inspector__identity">
              <h3 className="inspector__name">{selectedNodes.length} items selected</h3>
              <p className="inspector__kind">Known size {formatBytes(totalKnownSize(selectedNodes))}</p>
            </div>
          </div>
          <dl className="inspector__meta">
            <div className="inspector__row">
              <dt>Selection</dt>
              <dd>{selectedNodes.length} items</dd>
            </div>
            <div className="inspector__row">
              <dt>Files</dt>
              <dd>{selectedNodes.filter((node) => node.kind === 'file').length}</dd>
            </div>
            <div className="inspector__row">
              <dt>Folders</dt>
              <dd>{selectedNodes.filter((node) => node.kind === 'folder').length}</dd>
            </div>
          </dl>
          <div className="inspector__actions">
            <button type="button" className="inspector__action" onClick={() => void revealAll(selectedNodes)}>
              <ExternalLink size={13} aria-hidden="true" />
              Reveal all
            </button>
            <button type="button" className="inspector__action" onClick={() => void copyPaths(selectedNodes)}>
              <Copy size={13} aria-hidden="true" />
              Copy paths
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="inspector__preview">
            <FileIcon rootId={root.id} node={primaryNode} size={46} />
            <div className="inspector__identity">
              <h3 className="inspector__name" title={primaryNode.name}>
                {primaryNode.name}
              </h3>
              <p className="inspector__kind">{kindLabel(primaryNode)}</p>
            </div>
          </div>

          <dl className="inspector__meta">
            <div className="inspector__field">
              <dt>Path</dt>
              <dd className="inspector__path">{primaryNode.path}</dd>
            </div>
            <div className="inspector__row">
              <dt>Size</dt>
              <dd>{primaryNode.kind === 'file' ? formatBytes(primaryNode.size) : '—'}</dd>
            </div>
            <div className="inspector__row">
              <dt>Modified</dt>
              <dd>{formatDate(primaryNode.modifiedAt)}</dd>
            </div>
            <div className="inspector__row">
              <dt>Kind</dt>
              <dd>{kindLabel(primaryNode)}</dd>
            </div>
            {primaryNode.kind === 'folder' && (
              <div className="inspector__row">
                <dt>Loaded items</dt>
                <dd>{childrenByDir[primaryNode.path]?.length ?? (primaryNode.hasChildren ? '—' : 0)}</dd>
              </div>
            )}
            {primaryNode.isSymlink && (
              <div className="inspector__row">
                <dt>Symlink</dt>
                <dd>Yes</dd>
              </div>
            )}
          </dl>

          <div className="inspector__actions">
            <button type="button" className="inspector__action" onClick={() => void revealAll([primaryNode])}>
              <FolderSearch size={13} aria-hidden="true" />
              Reveal in Finder
            </button>
            <button type="button" className="inspector__action" onClick={() => void copyPaths([primaryNode])}>
              <Copy size={13} aria-hidden="true" />
              Copy Path
            </button>
          </div>
        </>
      )}

      <p className="inspector__footnote">Folder size calculation and Open arrive with the operations milestone.</p>
    </aside>
  )
}
