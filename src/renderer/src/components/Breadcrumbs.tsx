import type { DragEvent, JSX } from 'react'
import { ChevronRight } from 'lucide-react'
import { breadcrumbSegments, separatorFor } from '../lib/format'
import { useGraphStore } from '../state/store'
import { useOperationStore } from '../state/operations'

interface BreadcrumbsProps {
  rootPath: string
  rootName: string
  primaryPath: string | null
}

export function Breadcrumbs({ rootPath, rootName, primaryPath }: BreadcrumbsProps): JSX.Element {
  const select = useGraphStore((state) => state.select)
  const nodes = useGraphStore((state) => state.nodes)
  const canDropOn = useOperationStore((state) => state.canDropOn)
  const setDropTarget = useOperationStore((state) => state.setDropTarget)
  const dropOnDirectory = useOperationStore((state) => state.dropOnDirectory)
  const drag = useOperationStore((state) => state.drag)
  const separator = separatorFor(rootPath)
  const segments = breadcrumbSegments(rootPath, primaryPath)

  const crumbs: { label: string; path: string }[] = [{ label: rootName, path: rootPath }]
  let cursor = rootPath
  for (const segment of segments) {
    cursor = `${cursor}${cursor.endsWith(separator) ? '' : separator}${segment}`
    crumbs.push({ label: segment, path: cursor })
  }

  const dragProps = (crumb: { path: string }) => ({
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!canDropOn(crumb.path)) return
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = event.altKey ? 'copy' : 'move'
      setDropTarget({ path: crumb.path, kind: 'breadcrumb' })
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (event.relatedTarget instanceof HTMLElement && event.currentTarget.contains(event.relatedTarget)) return
      setDropTarget(null)
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      event.preventDefault()
      event.stopPropagation()
      const copy = event.altKey
      void dropOnDirectory(crumb.path, copy)
    }
  })

  const isTarget = (crumb: { path: string }): boolean =>
    drag?.over?.kind === 'breadcrumb' && drag.over.path === crumb.path

  return (
    <nav className="breadcrumbs" aria-label="Breadcrumb">
      <ol className="breadcrumbs__list">
        {crumbs.map((crumb, index) => {
          const isLast = index === crumbs.length - 1
          return (
            <li
              key={crumb.path}
              className={`breadcrumbs__item${isTarget(crumb) ? ' breadcrumbs__item--drop-target' : ''}`}
              {...dragProps(crumb)}
            >
              {isLast ? (
                <span className="breadcrumbs__current" aria-current="page" title={crumb.path}>
                  {crumb.label}
                </span>
              ) : (
                <button
                  type="button"
                  className="breadcrumbs__link"
                  title={crumb.path}
                  onClick={() => {
                    if (nodes[crumb.path] !== undefined) select(crumb.path, 'single')
                  }}
                >
                  {crumb.label}
                </button>
              )}
              {!isLast && <ChevronRight size={12} strokeWidth={1.8} aria-hidden="true" />}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
