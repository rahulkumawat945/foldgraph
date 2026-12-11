/**
 * Pure path helpers for the renderer.
 *
 * The renderer never imports Node's `path` module. These helpers only compare
 * and remap strings that came from the main process, so they are safe in a
 * sandboxed browser context and testable without Electron.
 */

export type PathPlatform = string

export function separatorFor(platform: PathPlatform = 'darwin'): '/' | '\\' {
  return platform === 'win32' ? '\\' : '/'
}

export function isCaseInsensitiveFs(platform: PathPlatform): boolean {
  return platform === 'win32'
}

/** Strip trailing separators except for a filesystem root (`/` or `C:\`). */
export function normalizePath(target: string, platform: PathPlatform = 'darwin'): string {
  if (target.length === 0) return target
  const separator = separatorFor(platform)
  let end = target.length
  while (end > 1 && (target[end - 1] === '/' || target[end - 1] === '\\')) end -= 1
  const trimmed = target.slice(0, end)
  if (/^[A-Za-z]:$/.test(trimmed)) return `${trimmed}${separator}`
  return trimmed
}

export function baseName(target: string, platform: PathPlatform = 'darwin'): string {
  const normalized = normalizePath(target, platform)
  const parts = normalized.split(/[\\/]/).filter((part) => part.length > 0)
  return parts.at(-1) ?? normalized
}

export function dirName(target: string, platform: PathPlatform = 'darwin'): string {
  const normalized = normalizePath(target, platform)
  const index = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'))
  if (index < 0) return '.'
  if (index === 0) return normalized.slice(0, 1)
  return normalized.slice(0, index)
}

export function joinPath(directory: string, name: string, platform: PathPlatform = 'darwin'): string {
  const separator = separatorFor(platform)
  const normalized = normalizePath(directory, platform)
  if (normalized.endsWith('/') || normalized.endsWith('\\')) return `${normalized}${name}`
  return `${normalized}${separator}${name}`
}

function comparable(value: string, platform: PathPlatform): string {
  return isCaseInsensitiveFs(platform) ? value.toLowerCase() : value
}

export function isSamePath(a: string, b: string, platform: PathPlatform = 'darwin'): boolean {
  return comparable(normalizePath(a, platform), platform) === comparable(normalizePath(b, platform), platform)
}

/** True when `candidate` is strictly inside `parent` (not equal). */
export function isPathWithin(
  parent: string,
  candidate: string,
  platform: PathPlatform = 'darwin'
): boolean {
  const parentNorm = comparable(normalizePath(parent, platform), platform)
  const candidateNorm = comparable(normalizePath(candidate, platform), platform)
  if (candidateNorm === parentNorm) return false
  const separator = separatorFor(platform)
  const prefix = parentNorm.endsWith(separator) ? parentNorm : `${parentNorm}${separator}`
  return candidateNorm.startsWith(prefix)
}

export function isPathOrWithin(
  parent: string,
  candidate: string,
  platform: PathPlatform = 'darwin'
): boolean {
  return isSamePath(parent, candidate, platform) || isPathWithin(parent, candidate, platform)
}

export interface PathMapping {
  from: string
  to: string
}

/**
 * Rewrite a path through the first matching mapping. Mappings are applied
 * longest-source-first so a nested move cannot shadow its ancestor's move.
 */
export function remapPath(
  target: string,
  mappings: readonly PathMapping[],
  platform: PathPlatform = 'darwin'
): string {
  const ordered = [...mappings].sort((a, b) => b.from.length - a.from.length)
  for (const mapping of ordered) {
    if (isSamePath(mapping.from, target, platform)) return mapping.to
    if (isPathWithin(mapping.from, target, platform)) {
      const separator = separatorFor(platform)
      const source = normalizePath(mapping.from, platform)
      const destination = normalizePath(mapping.to, platform)
      const relative = normalizePath(target, platform).slice(source.length)
      const suffix = relative.startsWith('/') || relative.startsWith('\\') ? relative.slice(1) : relative
      return destination.endsWith(separator) ? `${destination}${suffix}` : `${destination}${separator}${suffix}`
    }
  }
  return target
}

export function remapPaths(
  values: Iterable<string>,
  mappings: readonly PathMapping[],
  platform: PathPlatform = 'darwin'
): Set<string> {
  const mapped = new Set<string>()
  for (const value of values) mapped.add(remapPath(value, mappings, platform))
  return mapped
}

/**
 * Dragging a folder and one of its descendants is redundant; keep the shallow
 * entry. Order is preserved so "the item the user grabbed" stays first.
 */
export function dedupeDragSources(
  sources: Iterable<string>,
  platform: PathPlatform = 'darwin'
): string[] {
  const unique: string[] = []
  const seen = new Set<string>()
  for (const source of sources) {
    const key = comparable(normalizePath(source, platform), platform)
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(source)
  }

  return unique.filter(
    (candidate) =>
      !unique.some(
        (other) => other !== candidate && isPathWithin(other, candidate, platform)
      )
  )
}

/** Split `Report.pdf` into `Report` + `.pdf`; dotfiles stay whole. */
export function splitFileExtension(name: string): { base: string; extension: string } {
  const index = name.lastIndexOf('.')
  if (index <= 0 || index === name.length - 1) return { base: name, extension: '' }
  return { base: name.slice(0, index), extension: name.slice(index) }
}

export function nameWithSuffix(name: string, isDirectory: boolean, counter: number): string {
  if (counter <= 1) return name
  const { base, extension } = isDirectory ? { base: name, extension: '' } : splitFileExtension(name)
  return `${base} ${counter}${extension}`
}

/**
 * Finder-style "Keep Both" name: `Report.pdf` → `Report 2.pdf`,
 * `Folder` → `Folder 2`. Case-insensitive filesystems compare lowercased.
 * Returns the starting counter so a later collision can advance one step
 * instead of stacking suffixes (`Report 2 2.pdf`).
 */
export function nextAvailableName(
  name: string,
  isDirectory: boolean,
  taken: Iterable<string>,
  platform: PathPlatform = 'darwin',
  startCounter = 2
): { name: string; counter: number } {
  const caseInsensitive = isCaseInsensitiveFs(platform)
  const takenSet = new Set<string>()
  for (const entry of taken) takenSet.add(caseInsensitive ? entry.toLowerCase() : entry)

  const isTaken = (candidate: string): boolean =>
    takenSet.has(caseInsensitive ? candidate.toLowerCase() : candidate)

  if (startCounter <= 2 && !isTaken(name)) return { name, counter: 0 }

  const { base, extension } = isDirectory ? { base: name, extension: '' } : splitFileExtension(name)
  for (let counter = Math.max(2, startCounter); counter < 10_000; counter += 1) {
    const candidate = `${base} ${counter}${extension}`
    if (!isTaken(candidate)) return { name: candidate, counter }
  }
  return { name: `${base} ${Date.now()}${extension}`, counter: 10_000 }
}
