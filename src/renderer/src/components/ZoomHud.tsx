import type { JSX } from 'react'
import { Minus, Plus, Scan } from 'lucide-react'
import { useReactFlow, useViewport } from '@xyflow/react'

export function ZoomHud(): JSX.Element {
  const { zoom } = useViewport()
  const { zoomIn, zoomOut, fitView } = useReactFlow()

  return (
    <div className="zoom-hud" role="group" aria-label="Zoom controls">
      <button
        type="button"
        className="zoom-hud__button"
        aria-label="Zoom out"
        title="Zoom out"
        onClick={() => void zoomOut({ duration: 140 })}
      >
        <Minus size={15} strokeWidth={2} aria-hidden="true" />
      </button>
      <span className="zoom-hud__label" aria-live="polite">
        {Math.round(zoom * 100)}%
      </span>
      <button
        type="button"
        className="zoom-hud__button"
        aria-label="Zoom in"
        title="Zoom in"
        onClick={() => void zoomIn({ duration: 140 })}
      >
        <Plus size={15} strokeWidth={2} aria-hidden="true" />
      </button>
      <span className="zoom-hud__divider" aria-hidden="true" />
      <button
        type="button"
        className="zoom-hud__fit"
        aria-label="Fit graph to window"
        title="Fit graph to window"
        onClick={() => void fitView({ padding: 0.18, duration: 200 })}
      >
        <Scan size={14} strokeWidth={1.8} aria-hidden="true" />
        <span>Fit</span>
      </button>
    </div>
  )
}
