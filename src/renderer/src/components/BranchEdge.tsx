import type { JSX } from 'react'
import { getBezierPath, type Edge, type EdgeProps } from '@xyflow/react'

export interface BranchEdgeData extends Record<string, unknown> {
  accent: boolean
  animations: boolean
}

export type BranchEdgeType = Edge<BranchEdgeData, 'branch'>

export function BranchEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data
}: EdgeProps<BranchEdgeType>): JSX.Element {
  const [path] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    curvature: 0.5
  })

  const accent = data?.accent === true
  const animated = data?.animations === true && accent

  return (
    <g className={`branch-edge${accent ? ' branch-edge--accent' : ''}${animated ? ' branch-edge--animated' : ''}`}>
      <path
        id={id}
        className="branch-edge__path"
        d={path}
        fill="none"
        stroke={accent ? 'var(--accent)' : 'var(--outline-variant)'}
        strokeWidth={accent ? 1.5 : 1.35}
        strokeOpacity={accent ? 0.75 : 0.4}
      />
      <circle cx={sourceX} cy={sourceY} r={2.2} fill="var(--accent)" opacity={accent ? 0.95 : 0.55} />
    </g>
  )
}
