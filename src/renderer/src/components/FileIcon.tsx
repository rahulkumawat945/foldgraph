import { useEffect, useState, type JSX } from 'react'
import { File as FileGlyph, Folder, Package } from 'lucide-react'
import type { GraphNode } from '@shared/types'
import { iconFor } from '../lib/icons'

interface FileIconProps {
  rootId: string
  node: GraphNode
  size: number
}

/**
 * Real OS icon when `app.getFileIcon` returns one, otherwise a bundled lucide
 * glyph. Never renders a broken image.
 */
export function FileIcon({ rootId, node, size }: FileIconProps): JSX.Element {
  const [source, setSource] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setSource(null)
    void iconFor(rootId, node).then((value) => {
      if (!cancelled && value.length > 0) setSource(value)
    })
    return () => {
      cancelled = true
    }
  }, [rootId, node])

  if (source !== null) {
    return (
      <img
        className="file-icon"
        src={source}
        width={size}
        height={size}
        alt=""
        aria-hidden="true"
        draggable={false}
      />
    )
  }

  const Glyph = node.isPackage ? Package : node.kind === 'folder' ? Folder : FileGlyph
  return (
    <Glyph
      className={`file-icon file-icon--glyph file-icon--${node.kind}`}
      size={size}
      strokeWidth={1.7}
      aria-hidden="true"
    />
  )
}
