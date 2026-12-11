/**
 * Custom HTML5 drag image: a fixed 196×28 card that follows the cursor. The
 * browser owns an offscreen copy, so the node is removed on the next frame.
 */
export function setDragGhost(dataTransfer: DataTransfer, label: string): void {
  const ghost = document.createElement('div')
  ghost.className = 'drag-ghost'
  ghost.style.position = 'fixed'
  ghost.style.top = '-1000px'
  ghost.style.left = '-1000px'

  const glyph = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  glyph.setAttribute('width', '13')
  glyph.setAttribute('height', '13')
  glyph.setAttribute('viewBox', '0 0 24 24')
  glyph.setAttribute('fill', 'none')
  glyph.setAttribute('stroke', 'currentColor')
  glyph.setAttribute('stroke-width', '2')
  glyph.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z')
  glyph.appendChild(path)

  const text = document.createElement('span')
  text.textContent = label

  ghost.append(glyph, text)
  document.body.appendChild(ghost)
  dataTransfer.setDragImage(ghost, 98, 14)
  window.setTimeout(() => ghost.remove(), 0)
}
