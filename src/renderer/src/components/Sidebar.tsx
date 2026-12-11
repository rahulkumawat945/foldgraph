import type { JSX } from 'react'
import { Clock, Download, FileText, Folder, HardDrive, Monitor, RefreshCw } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { formatBytes } from '../lib/format'
import { useGraphStore } from '../state/store'

const FAVORITE_ICONS: Record<string, LucideIcon> = {
  Desktop: Monitor,
  Documents: FileText,
  Downloads: Download
}

function pathName(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part.length > 0)
  return parts.at(-1) ?? path
}

export function Sidebar(): JSX.Element {
  const root = useGraphStore((state) => state.root)
  const favorites = useGraphStore((state) => state.favorites)
  const recents = useGraphStore((state) => state.recents)
  const diskSpace = useGraphStore((state) => state.diskSpace)
  const openPath = useGraphStore((state) => state.openPath)
  const refreshRecents = useGraphStore((state) => state.refreshRecents)
  const busy = useGraphStore((state) => state.busy)

  return (
    <nav className="sidebar" aria-label="Locations">
      <section className="sidebar__section">
        <h2 className="sidebar__heading">Favorites</h2>
        {favorites.map((favorite) => {
          const Icon = FAVORITE_ICONS[favorite.label] ?? Folder
          return (
            <button
              key={favorite.path}
              type="button"
              className={`sidebar__row${root?.path === favorite.path ? ' sidebar__row--active' : ''}`}
              onClick={() => void openPath(favorite.path)}
              disabled={busy}
              title={favorite.path}
            >
              <Icon className="sidebar__icon" size={16} strokeWidth={1.7} aria-hidden="true" />
              <span className="sidebar__label">{favorite.label}</span>
            </button>
          )
        })}
      </section>

      <section className="sidebar__section">
        <div className="sidebar__section-head">
          <h2 className="sidebar__heading">Recents</h2>
          {recents.length > 0 && (
            <button
              type="button"
              className="sidebar__action"
              aria-label="Clear recent folders"
              title="Clear recent folders"
              onClick={() => {
                void window.branch.clearRecents().then(() => refreshRecents())
              }}
            >
              Clear
            </button>
          )}
        </div>
        {recents.length === 0 && <p className="sidebar__empty">Folders you open appear here.</p>}
        {recents.map((recent) => (
          <button
            key={recent.path}
            type="button"
            className={`sidebar__row${root?.path === recent.path ? ' sidebar__row--active' : ''}`}
            onClick={() => void openPath(recent.path)}
            disabled={busy}
            title={recent.path}
          >
            <Folder className="sidebar__icon" size={16} strokeWidth={1.7} aria-hidden="true" />
            <span className="sidebar__label">{recent.name}</span>
          </button>
        ))}
        {root !== null && !recents.some((recent) => recent.path === root.path) && (
          <div className="sidebar__row sidebar__row--active" aria-current="true">
            <Folder className="sidebar__icon" size={16} strokeWidth={1.7} aria-hidden="true" />
            <span className="sidebar__label">{root.name}</span>
          </div>
        )}
      </section>

      <div className="sidebar__footer">
        {root === null ? (
          <>
            <Clock size={13} strokeWidth={1.7} aria-hidden="true" />
            <span>No folder open</span>
          </>
        ) : (
          <>
            <HardDrive size={13} strokeWidth={1.7} aria-hidden="true" />
            <div className="sidebar__footer-text">
              <span className="sidebar__volume">{diskSpace?.volumeName ?? pathName(root.path)}</span>
              <span className="sidebar__free">
                {diskSpace === null ? 'Reading volume…' : `${formatBytes(diskSpace.freeBytes)} available`}
              </span>
            </div>
            <button
              type="button"
              className="sidebar__refresh"
              aria-label="Refresh disk space"
              title="Refresh disk space"
              onClick={() => {
                void useGraphStore.getState().refreshDiskSpace()
              }}
            >
              <RefreshCw size={12} strokeWidth={1.8} aria-hidden="true" />
            </button>
          </>
        )}
      </div>
    </nav>
  )
}
