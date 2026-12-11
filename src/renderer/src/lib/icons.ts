import type { GraphNode } from '@shared/types'

/**
 * Renderer-side cache for OS icons. Only visible rows ask for an icon, and the
 * main process keeps its own bounded cache behind this one.
 */

const MAX_CACHE_ENTRIES = 2_000
const MAX_CONCURRENT_REQUESTS = 8
const cache = new Map<string, string>()
const inflight = new Map<string, Promise<string>>()

let activeRequests = 0
const waiting: (() => void)[] = []

function withSlot<T>(run: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = (): void => {
      activeRequests += 1
      run()
        .then(resolve, reject)
        .finally(() => {
          activeRequests -= 1
          const next = waiting.shift()
          if (next !== undefined) next()
        })
    }
    if (activeRequests < MAX_CONCURRENT_REQUESTS) start()
    else waiting.push(start)
  })
}

function keyFor(rootId: string, node: GraphNode): string {
  return `${rootId}\u0000${node.path}\u0000${node.modifiedAt ?? ''}\u0000${node.size ?? ''}`
}

function remember(key: string, value: string): void {
  if (cache.has(key)) cache.delete(key)
  cache.set(key, value)
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

export function clearRendererIconCache(): void {
  cache.clear()
  inflight.clear()
}

/** Returns an empty string when the OS has no icon for the item. */
export function iconFor(rootId: string, node: GraphNode): Promise<string> {
  const key = keyFor(rootId, node)
  const cached = cache.get(key)
  if (cached !== undefined) return Promise.resolve(cached)

  const pending = inflight.get(key)
  if (pending !== undefined) return pending

  const request = withSlot(() =>
    window.branch
      .icon(rootId, node.path)
      .then((result) => {
        const value = result.ok ? result.value : ''
        if (value.length > 0) remember(key, value)
        return value
      })
      .catch(() => '')
  ).finally(() => {
    inflight.delete(key)
  })

  inflight.set(key, request)
  return request
}
