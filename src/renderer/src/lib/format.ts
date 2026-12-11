import type { GraphNode } from '@shared/types'

export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1_000) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1_000
  let unit = 0
  while (value >= 1_000 && unit < units.length - 1) {
    value /= 1_000
    unit += 1
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2
  return `${value.toFixed(digits)} ${units[unit]}`
}

export function formatDate(iso: string | undefined): string {
  if (iso === undefined) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  }).format(date)
}

const KIND_BY_EXTENSION: Record<string, string> = {
  ts: 'TypeScript Source',
  tsx: 'TypeScript React Source',
  js: 'JavaScript Source',
  jsx: 'JavaScript React Source',
  mjs: 'JavaScript Module',
  cjs: 'JavaScript Module',
  json: 'JSON Configuration',
  md: 'Markdown Document',
  mdx: 'MDX Document',
  txt: 'Plain Text',
  pdf: 'PDF Document',
  png: 'PNG Image',
  jpg: 'JPEG Image',
  jpeg: 'JPEG Image',
  gif: 'GIF Image',
  webp: 'WebP Image',
  svg: 'SVG Vector Image',
  mp4: 'MPEG-4 Movie',
  mov: 'QuickTime Movie',
  mp3: 'MP3 Audio',
  wav: 'WAV Audio',
  zip: 'ZIP Archive',
  tar: 'Tar Archive',
  gz: 'GZip Archive',
  yml: 'YAML Document',
  yaml: 'YAML Document',
  css: 'CSS Stylesheet',
  html: 'HTML Document',
  toml: 'TOML Configuration',
  lock: 'Lock File'
}

/** A Finder-like human label for the inspector's kind row. */
export function kindLabel(node: GraphNode): string {
  if (node.kind === 'folder') return node.isPackage ? 'Package' : 'Folder'
  if (node.isPackage) return 'Package'
  const dot = node.name.lastIndexOf('.')
  if (dot < 0 || dot === node.name.length - 1) return 'File'
  const extension = node.name.slice(dot + 1).toLowerCase()
  return KIND_BY_EXTENSION[extension] ?? `${extension.toUpperCase()} File`
}

export function itemCountLabel(node: GraphNode): string {
  if (node.kind !== 'folder') return '—'
  return node.hasChildren ? 'Folder' : 'Empty folder'
}

export function separatorFor(path: string): string {
  return path.includes('\\') && !path.includes('/') ? '\\' : '/'
}

/** Root-relative breadcrumb segments; the root name itself is the first crumb. */
export function breadcrumbSegments(rootPath: string, targetPath: string | null): string[] {
  if (targetPath === null || targetPath === rootPath) return []
  const separator = separatorFor(targetPath)
  const prefix = rootPath.endsWith(separator) ? rootPath : `${rootPath}${separator}`
  if (!targetPath.startsWith(prefix)) return []
  return targetPath.slice(prefix.length).split(separator).filter((segment) => segment.length > 0)
}
