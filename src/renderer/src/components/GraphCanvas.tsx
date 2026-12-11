import { useEffect, useMemo, useState, type JSX } from 'react'
import {
  AlertTriangle,
  FolderOpen,
  Loader2,
  SearchX,
  X
} from 'lucide-react'
import {
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type NodeTypes,
  type EdgeTypes
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { layoutBranchGroups } from '@core/layout'
import { collectVisibleGroups, findMatches, selectionPathTargets } from '../state/model'
import { useGraphStore } from '../state/store'
import { useContextMenuStore } from '../state/context-menu-store'
import { BranchEdge, type BranchEdgeType } from './BranchEdge'
import { BranchNode, type BranchNodeType } from './BranchNode'
import { EmptyState } from './EmptyState'
import { ZoomHud } from './ZoomHud'

const nodeTypes: NodeTypes = { branch: BranchNode }
const edgeTypes: EdgeTypes = { branch: BranchEdge }

function CanvasShell({ children }: { children: JSX.Element }): JSX.Element {
  return (
    <section className="canvas" aria-label="Directory graph">
      <div className="canvas__dot-grid" aria-hidden="true" />
      {children}
    </section>
  )
}

function WelcomeCanvas(): JSX.Element {
  const chooseFolder = useGraphStore((state) => state.chooseFolder)
  const unavailablePath = useGraphStore((state) => state.unavailablePath)
  return (
    <CanvasShell>
      <div className="canvas__center">
        <EmptyState
          icon={FolderOpen}
          title="Open a folder to begin"
          description="FoldGraph reads directories locally. Pick a folder to see its hierarchy as a foldable graph."
          action={{ label: 'Open Folder…', onClick: () => void chooseFolder() }}
        />
        {unavailablePath !== null && (
          <p className="canvas__note" role="status">
            The last folder is unavailable: <code>{unavailablePath}</code>
          </p>
        )}
      </div>
    </CanvasShell>
  )
}

function LoadingCanvas(): JSX.Element {
  const root = useGraphStore((state) => state.root)
  return (
    <CanvasShell>
      <div className="canvas__center">
        <div className="canvas__loading" role="status">
          <Loader2 className="spin" size={24} aria-hidden="true" />
          <p>Scanning {root?.name ?? 'folder'}…</p>
        </div>
      </div>
    </CanvasShell>
  )
}

function ErrorCanvas(): JSX.Element {
  const error = useGraphStore((state) => state.error)
  const chooseFolder = useGraphStore((state) => state.chooseFolder)
  const reloadRoot = useGraphStore((state) => state.reloadRoot)
  const root = useGraphStore((state) => state.root)
  return (
    <CanvasShell>
      <div className="canvas__center">
        <EmptyState icon={AlertTriangle} title="This folder could not be opened" description={error ?? undefined} />
        <div className="canvas__actions">
          <button type="button" className="button button--primary" onClick={() => void chooseFolder()}>
            Open another folder…
          </button>
          {root !== null && (
            <button type="button" className="button" onClick={() => void reloadRoot()}>
              Try again
            </button>
          )}
        </div>
      </div>
    </CanvasShell>
  )
}

function GraphCanvasInner(): JSX.Element {
  const root = useGraphStore((state) => state.root)
  const nodesById = useGraphStore((state) => state.nodes)
  const childrenByDir = useGraphStore((state) => state.childrenByDir)
  const totals = useGraphStore((state) => state.totals)
  const expanded = useGraphStore((state) => state.expanded)
  const folded = useGraphStore((state) => state.folded)
  const loaded = useGraphStore((state) => state.loaded)
  const loading = useGraphStore((state) => state.loading)
  const errors = useGraphStore((state) => state.errors)
  const pendingFolder = useGraphStore((state) => state.pendingFolder)
  const search = useGraphStore((state) => state.search)
  const primary = useGraphStore((state) => state.primary)
  const animations = useGraphStore((state) => state.animations)
  const fitNonce = useGraphStore((state) => state.fitNonce)
  const focusPath = useGraphStore((state) => state.focusPath)
  const clearFocusPath = useGraphStore((state) => state.clearFocusPath)
  const clearSelection = useGraphStore((state) => state.clearSelection)
  const error = useGraphStore((state) => state.error)
  const setError = useGraphStore((state) => state.setError)
  const inspectorOpen = useGraphStore((state) => state.inspectorOpen)
  const sidebarOpen = useGraphStore((state) => state.sidebarOpen)

  const { fitView, zoomIn, zoomOut } = useReactFlow()
  const [overview, setOverview] = useState(false)

  const rootPath = root?.path ?? null
  const rootId = root?.id ?? ''

  const groups = useMemo(
    () =>
      collectVisibleGroups({
        rootPath,
        nodes: nodesById,
        childrenByDir,
        expanded,
        folded,
        loaded,
        loading,
        errors,
        totals,
        pendingFolder
      }),
    [rootPath, nodesById, childrenByDir, expanded, folded, loaded, loading, errors, totals, pendingFolder]
  )

  const layout = useMemo(
    () =>
      layoutBranchGroups(
        groups.map((group) => ({
          id: group.path,
          parentId: group.parentPath,
          rowIndexInParent: group.rowIndexInParent,
          rowCount: group.rowCount,
          folded: group.folded
        }))
      ),
    [groups]
  )

  const nodes = useMemo<BranchNodeType[]>(() => {
    return groups.map((group) => ({
      id: group.path,
      type: 'branch',
      position: layout.positions[group.path] ?? { x: 0, y: 0 },
      data: {
        group,
        search,
        rootId,
        isRoot: group.parentPath === null
      },
      draggable: false,
      selectable: false,
      connectable: false,
      focusable: false,
      ariaRole: 'group'
    }))
  }, [groups, layout, search, rootId])

  const highlightTargets = useMemo(() => selectionPathTargets(nodesById, primary), [nodesById, primary])

  const edges = useMemo<BranchEdgeType[]>(() => {
    return layout.edges.map((edge) => ({
      id: `edge:${edge.targetGroupId}`,
      source: edge.sourceGroupId,
      target: edge.targetGroupId,
      sourceHandle: `row:${edge.targetGroupId}`,
      targetHandle: 'in',
      type: 'branch',
      data: {
        accent: highlightTargets.has(edge.targetGroupId),
        animations
      },
      selectable: false,
      focusable: false,
      deletable: false
    }))
  }, [layout, highlightTargets, animations])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fitView({ padding: 0.16, duration: 220, maxZoom: 1 })
    }, 90)
    return () => window.clearTimeout(timer)
  }, [rootId, fitNonce, fitView, inspectorOpen, sidebarOpen])

  useEffect(() => {
    if (focusPath === null) return
    const node = nodesById[focusPath]
    if (node === undefined) {
      clearFocusPath()
      return
    }
    const groupPath = node.kind === 'folder' ? node.path : node.parentId
    if (groupPath === null) {
      clearFocusPath()
      return
    }
    const timer = window.setTimeout(() => {
      void fitView({ nodes: [{ id: groupPath }], padding: 2.2, maxZoom: 1, duration: 240 })
      clearFocusPath()
    }, 60)
    return () => window.clearTimeout(timer)
  }, [focusPath, nodesById, fitView, clearFocusPath])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey)) return
      if (event.key === '=' || event.key === '+') {
        event.preventDefault()
        void zoomIn({ duration: 140 })
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault()
        void zoomOut({ duration: 140 })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [zoomIn, zoomOut])

  const matchCount = useMemo(() => findMatches(nodesById, search).length, [nodesById, search])

  return (
    <CanvasShell>
      <div className={`graph-flow${overview ? ' graph-flow--overview' : ''}`}
        onContextMenu={(event) => {
          const target = event.target
          if (!(target instanceof HTMLElement)) return
          if (target.closest('.react-flow__pane') === null) return
          event.preventDefault()
          useGraphStore.getState().clearSelection()
          useContextMenuStore.getState().openAt({ path: null, kind: 'pane' }, event.clientX, event.clientY)
        }}
      >
        <ReactFlow<BranchNodeType, BranchEdgeType>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          minZoom={0.25}
          maxZoom={2}
          fitView
          fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
          onlyRenderVisibleElements
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          selectNodesOnDrag={false}
          panOnDrag
          zoomOnScroll
          zoomOnPinch
          proOptions={{ hideAttribution: true }}
          onPaneClick={clearSelection}
          onMove={(_event, viewport) => {
            const next = viewport.zoom < 0.5
            setOverview((current) => (current === next ? current : next))
          }}
        >
          <MiniMap
            className="minimap"
            position="bottom-right"
            pannable={false}
            zoomable={false}
            nodeColor={() => 'var(--outline-variant)'}
            nodeStrokeColor={() => 'var(--outline)'}
            nodeBorderRadius={2}
            maskColor="color-mix(in srgb, var(--surface) 78%, transparent)"
            ariaLabel="Canvas minimap"
          />
        </ReactFlow>

        <ZoomHud />

        {error !== null && (
          <div className="canvas__error-banner" role="alert">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>{error}</span>
            <button
              type="button"
              className="canvas__error-close"
              aria-label="Dismiss error"
              onClick={() => setError(null)}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        )}

        {search.trim().length > 0 && matchCount === 0 && (
          <div className="canvas__search-hint" role="status">
            <SearchX size={14} aria-hidden="true" />
            No matches in loaded folders — expand more branches.
          </div>
        )}
      </div>
    </CanvasShell>
  )
}

export function GraphCanvas(): JSX.Element {
  const status = useGraphStore((state) => state.status)
  const root = useGraphStore((state) => state.root)
  const error = useGraphStore((state) => state.error)

  if (status === 'welcome' || root === null) {
    if (status === 'error' && error !== null) return <ErrorCanvas />
    return <WelcomeCanvas />
  }
  if (status === 'loading') return <LoadingCanvas />
  if (status === 'error') return <ErrorCanvas />

  return (
    <ReactFlowProvider>
      <GraphCanvasInner />
    </ReactFlowProvider>
  )
}
