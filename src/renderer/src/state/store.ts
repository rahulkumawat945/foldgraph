import { create } from 'zustand'
import type {
  DiskSpaceInfo,
  FavoriteLocation,
  GraphNode,
  IpcError,
  RecentRoot,
  RootInfo,
  ScannedNode,
  StepResult,
  ThemeMode
} from '@shared/types'
import { applyTheme, persistTheme, storedTheme, systemPrefersDark } from '../lib/theme'
import { nextAvailableName, remapPath, remapPaths } from '../lib/paths'
import { findMatches, rangeWithinSiblings, type DirectoryTotals } from './model'
import { isUnderAny, mutationPaths, type MutationDirection } from './mutations'
import { remapRenameState } from './rename'
import type { SettingsPatch } from '@shared/types'

export type AppStatus = 'welcome' | 'loading' | 'ready' | 'error'
export type SelectionMode = 'single' | 'toggle' | 'range'

export type ToastActionKind = 'undo' | 'review' | 'open-trash' | 'reveal-trash'

export interface ToastAction {
  kind: ToastActionKind
  label: string
}

export interface ToastState {
  message: string
  token: number
  actions?: ToastAction[]
}

export interface PendingFolderState {
  parentDir: string
  name: string
}

interface GraphState {
  bootstrapped: boolean
  root: RootInfo | null
  status: AppStatus
  error: string | null
  unavailablePath: string | null
  busy: boolean

  nodes: Record<string, GraphNode>
  childrenByDir: Record<string, string[]>
  totals: Record<string, DirectoryTotals>
  expanded: Set<string>
  loaded: Set<string>
  folded: Set<string>
  loading: Record<string, boolean>
  errors: Record<string, IpcError>

  selection: Set<string>
  primary: string | null
  anchor: string | null

  search: string
  preSearchExpanded: Set<string> | null
  focusPath: string | null

  theme: ThemeMode
  systemDark: boolean
  scanDepth: number
  showFiles: boolean
  showHidden: boolean
  confirmTrash: boolean
  animations: boolean

  recents: RecentRoot[]
  favorites: FavoriteLocation[]
  diskSpace: DiskSpaceInfo | null

  sidebarOpen: boolean
  inspectorOpen: boolean
  /** Path whose name is being edited inline (row or group header). */
  editingPath: string | null
  /** A pending new-folder row; no directory exists until it is confirmed. */
  pendingFolder: PendingFolderState | null
  toast: ToastState | null
  fitNonce: number

  bootstrap(): Promise<void>
  adoptRoot(root: RootInfo): void
  loadInitial(root: RootInfo): Promise<void>
  reloadRoot(): Promise<void>
  chooseFolder(): Promise<void>
  openPath(path: string): Promise<void>
  expandFolder(path: string): Promise<void>
  collapseFolder(path: string): void
  toggleExpandFolder(path: string): void
  toggleFold(path: string): void
  foldDeep(): void
  unfoldAll(): void
  select(path: string, mode?: SelectionMode): void
  clearSelection(): void
  setSearch(query: string): void
  cycleSearch(direction: 1 | -1): void
  setTheme(mode: ThemeMode): void
  setSystemDark(systemDark: boolean): void
  setSetting(patch: SettingsPatch): void
  refreshRecents(): Promise<void>
  refreshDiskSpace(): Promise<void>
  toggleSidebar(): void
  setInspectorOpen(open: boolean): void
  toggleInspector(): void
  requestFit(): void
  clearFocusPath(): void
  startRename(path: string): void
  cancelRename(): void
  /** Apply a successful engine rename to the graph without a rescan. */
  applyRenameRemap(source: string, destination: string): void
  beginNewFolder(): Promise<void>
  cancelNewFolder(): void
  showToast(message: string, actions?: ToastState['actions']): void
  dismissToast(token: number): void
  setError(message: string | null): void
  /** Re-scan after a mutation and remap expansion, fold and selection. */
  refreshAfterMutation(results: readonly StepResult[], direction: MutationDirection): Promise<void>
}

let toastToken = 1

interface GraphData {
  nodes: Record<string, GraphNode>
  childrenByDir: Record<string, string[]>
  totals: Record<string, DirectoryTotals>
  loaded: Set<string>
}

function buildGraphData(tree: ScannedNode): GraphData {
  const nodes: Record<string, GraphNode> = {}
  const childrenByDir: Record<string, string[]> = {}
  const totals: Record<string, DirectoryTotals> = {}
  const loaded = new Set<string>()

  const walk = (node: ScannedNode): void => {
    const { children, total, truncated, ...graphNode } = node

    // `children` is only present for directories the scan actually read.
    const childNodes = (children ?? []) as ScannedNode[]
    const childIds = childNodes.map((child) => child.path)
    if (children !== undefined) {
      childrenByDir[node.path] = childIds
      loaded.add(node.path)
    }
    if (total !== undefined || truncated !== undefined) {
      totals[node.path] = { total: total ?? childIds.length, truncated: truncated ?? false }
    }

    nodes[graphNode.path] = {
      id: graphNode.path,
      rootId: graphNode.rootId,
      parentId: graphNode.parentId,
      path: graphNode.path,
      name: graphNode.name,
      kind: graphNode.kind,
      isSymlink: graphNode.isSymlink,
      isPackage: graphNode.isPackage,
      isHidden: graphNode.isHidden,
      hasChildren: graphNode.hasChildren,
      ...(graphNode.size !== undefined ? { size: graphNode.size } : {}),
      ...(graphNode.modifiedAt !== undefined ? { modifiedAt: graphNode.modifiedAt } : {}),
      ...(graphNode.error !== undefined ? { error: graphNode.error } : {})
    }

    for (const child of childNodes) walk(child)
  }

  walk(tree)
  return { nodes, childrenByDir, totals, loaded }
}

function emptyGraph(): Pick<
  GraphState,
  | 'nodes'
  | 'childrenByDir'
  | 'totals'
  | 'expanded'
  | 'loaded'
  | 'folded'
  | 'loading'
  | 'errors'
  | 'selection'
  | 'primary'
  | 'anchor'
  | 'search'
  | 'preSearchExpanded'
  | 'focusPath'
  | 'editingPath'
  | 'pendingFolder'
> {
  return {
    nodes: {},
    childrenByDir: {},
    totals: {},
    expanded: new Set(),
    loaded: new Set(),
    folded: new Set(),
    loading: {},
    errors: {},
    selection: new Set(),
    primary: null,
    anchor: null,
    search: '',
    preSearchExpanded: null,
    focusPath: null,
    editingPath: null,
    pendingFolder: null
  }
}

function messageFor(cause: unknown): string {
  return cause instanceof Error ? cause.message : 'Something went wrong.'
}

export const useGraphStore = create<GraphState>()((set, get) => {
  let bootstrapPromise: Promise<void> | null = null

  return {
    bootstrapped: false,
    root: null,
    status: 'welcome',
    error: null,
    unavailablePath: null,
    busy: false,

    ...emptyGraph(),

    theme: storedTheme(),
    systemDark: systemPrefersDark(),
    scanDepth: 2,
    showFiles: false,
    showHidden: false,
    confirmTrash: true,
    animations: true,

    recents: [],
    favorites: [],
    diskSpace: null,

    sidebarOpen: true,
    inspectorOpen: false,
    editingPath: null,
    pendingFolder: null,
    toast: null,
    fitNonce: 0,

    bootstrap(): Promise<void> {
      if (bootstrapPromise !== null) return bootstrapPromise

      set({ bootstrapped: true })
      bootstrapPromise = (async () => {
        const mode = storedTheme()
        applyTheme(mode, get().systemDark)
        set({ theme: mode })

        try {
          const result = await window.branch.startup()
          if (!result.ok) {
            set({ status: 'error', error: result.error.message })
            return
          }

          const startup = result.value
          applyTheme(startup.settings.theme, startup.systemDark)
          persistTheme(startup.settings.theme)
          set({
            theme: startup.settings.theme,
            systemDark: startup.systemDark,
            recents: startup.recents,
            favorites: startup.favorites,
            scanDepth: startup.settings.scanDepth,
            showFiles: startup.settings.showFiles,
            showHidden: startup.settings.showHidden,
            confirmTrash: startup.settings.confirmTrash,
            animations: startup.settings.animations,
            unavailablePath: startup.lastRootUnavailablePath
          })

          if (startup.lastRoot === null) {
            set({ status: 'welcome' })
            return
          }

          get().adoptRoot(startup.lastRoot)
          await get().loadInitial(startup.lastRoot)
        } catch (cause) {
          set({ status: 'error', error: messageFor(cause) })
        }
      })()

      return bootstrapPromise
    },

    adoptRoot(root): void {
      set({
        root,
        ...emptyGraph(),
        status: 'loading',
        error: null,
        unavailablePath: null,
        busy: false,
        diskSpace: null
      })
      void get().refreshDiskSpace()
    },

    async loadInitial(root): Promise<void> {
      set({ ...emptyGraph(), status: 'loading', error: null })

      try {
        const result = await window.branch.scanTree({
          rootId: root.id,
          depth: get().scanDepth
        })
        if (get().root?.id !== root.id) return
        if (!result.ok) {
          set({ status: 'error', error: result.error.message })
          return
        }

        const { nodes, childrenByDir, totals, loaded } = buildGraphData(result.value.root)

        // Level-one folders start expanded so their groups show as columns.
        const expanded = new Set<string>([root.path])
        for (const dir of loaded) {
          if (dir !== root.path && nodes[dir]?.parentId === root.path) expanded.add(dir)
        }

        set({ status: 'ready', nodes, childrenByDir, totals, loaded, expanded })
      } catch (cause) {
        if (get().root?.id !== root.id) return
        set({ status: 'error', error: messageFor(cause) })
      }
    },

    async reloadRoot(): Promise<void> {
      const root = get().root
      if (root === null) return
      await get().loadInitial(root)
    },

    async refreshAfterMutation(results, direction): Promise<void> {
      const root = get().root
      if (root === null) return
      const platform = window.branch.platform
      const { mappings, removed } = mutationPaths(results, direction)

      const previous = {
        expanded: new Set(get().expanded),
        folded: new Set(get().folded),
        selection: new Set(get().selection),
        primary: get().primary,
        focusPath: get().focusPath
      }

      const filterRemoved = (values: Iterable<string>): Set<string> => {
        const next = new Set<string>()
        for (const value of values) {
          if (!isUnderAny(value, removed, platform)) next.add(value)
        }
        return next
      }

      const remapAlive = (values: Iterable<string>): Set<string> =>
        filterRemoved(remapPaths(values, mappings, platform))

      try {
        const result = await window.branch.scanTree({
          rootId: root.id,
          depth: get().scanDepth
        })
        if (get().root?.id !== root.id) return
        if (!result.ok) {
          set({ error: result.error.message })
          return
        }

        const data = buildGraphData(result.value.root)

        const expanded = remapAlive(previous.expanded)
        expanded.add(root.path)
        const folded = remapAlive(previous.folded)
        const selection = remapAlive(previous.selection)

        const mappedPrimary = previous.primary === null ? null : remapPath(previous.primary, mappings, platform)
        const primary = mappedPrimary ?? selection.values().next().value ?? null
        const mappedFocus = previous.focusPath === null ? null : remapPath(previous.focusPath, mappings, platform)

        set({
          nodes: data.nodes,
          childrenByDir: data.childrenByDir,
          totals: data.totals,
          loaded: data.loaded,
          expanded,
          folded,
          selection,
          primary,
          anchor: primary,
          focusPath: mappedFocus,
          errors: {}
        })

        // Re-list every directory that was expanded before the mutation so
        // lazily-loaded subtrees at the new paths come back without a reload.
        // Collapsed-but-loaded folders stay collapsed; expanding them later
        // re-lists on demand.
        const reload = remapAlive(previous.expanded)
        reload.add(root.path)
        const ordered = [...reload].sort(
          (a, b) => a.split(/[\\/]/).length - b.split(/[\\/]/).length
        )
        for (const dir of ordered) {
          if (get().root?.id !== root.id) return
          if (data.loaded.has(dir)) continue
          await get().expandFolder(dir)
        }

        // Drop selections that no longer exist after the reload finished.
        const current = get()
        const alive = new Set([...current.selection].filter((path) => current.nodes[path] !== undefined))
        const nextPrimary =
          current.primary !== null && current.nodes[current.primary] !== undefined
            ? current.primary
            : (alive.values().next().value ?? null)
        if (alive.size !== current.selection.size || nextPrimary !== current.primary) {
          set({ selection: alive, primary: nextPrimary, anchor: nextPrimary })
        }
      } catch (cause) {
        set({ error: messageFor(cause) })
      }
    },

    async chooseFolder(): Promise<void> {
      set({ busy: true, error: null })
      try {
        const result = await window.branch.pickFolder()
        if (!result.ok) {
          set({ error: result.error.message })
          return
        }
        if (result.value !== null) {
          get().adoptRoot(result.value)
          await get().loadInitial(result.value)
          await get().refreshRecents()
        }
      } catch (cause) {
        set({ error: messageFor(cause) })
      } finally {
        set({ busy: false })
      }
    },

    async openPath(path): Promise<void> {
      set({ busy: true, error: null })
      try {
        const result = await window.branch.openRoot(path)
        if (!result.ok) {
          set({ error: result.error.message })
          await get().refreshRecents()
          return
        }
        get().adoptRoot(result.value)
        await get().loadInitial(result.value)
        await get().refreshRecents()
      } catch (cause) {
        set({ error: messageFor(cause) })
      } finally {
        set({ busy: false })
      }
    },

    async expandFolder(path): Promise<void> {
      const state = get()
      const root = state.root
      if (root === null) return

      const expanded = new Set(state.expanded)
      expanded.add(path)
      set({ expanded })

      if (state.loaded.has(path) || state.loading[path] === true) return

      set((current) => ({ loading: { ...current.loading, [path]: true } }))
      try {
        const result = await window.branch.listChildren({
          rootId: root.id,
          dirPath: path,
          showFiles: get().showFiles,
          showHidden: get().showHidden
        })
        if (get().root?.id !== root.id) return

        if (!result.ok) {
          set((current) => ({ errors: { ...current.errors, [path]: result.error } }))
          return
        }

        set((current) => {
          const nodes = { ...current.nodes }
          for (const entry of result.value.entries) nodes[entry.id] = entry
          if (result.value.entries.length === 0) {
            const folder = nodes[path]
            if (folder !== undefined) nodes[path] = { ...folder, hasChildren: false }
          }

          const errors = { ...current.errors }
          delete errors[path]

          return {
            nodes,
            childrenByDir: {
              ...current.childrenByDir,
              [path]: result.value.entries.map((entry) => entry.id)
            },
            totals: {
              ...current.totals,
              [path]: { total: result.value.total, truncated: result.value.truncated }
            },
            loaded: new Set(current.loaded).add(path),
            errors
          }
        })
      } catch (cause) {
        set((current) => ({
          errors: {
            ...current.errors,
            [path]: { code: 'INTERNAL_ERROR', message: messageFor(cause) }
          }
        }))
      } finally {
        set((current) => {
          const loading = { ...current.loading }
          delete loading[path]
          return { loading }
        })
      }
    },

    collapseFolder(path): void {
      const expanded = new Set(get().expanded)
      expanded.delete(path)
      set({ expanded })
    },

    toggleExpandFolder(path): void {
      if (get().expanded.has(path)) get().collapseFolder(path)
      else void get().expandFolder(path)
    },

    toggleFold(path): void {
      const folded = new Set(get().folded)
      if (folded.has(path)) folded.delete(path)
      else folded.add(path)
      set({ folded })
    },

    foldDeep(): void {
      const { nodes, folded, root } = get()
      const next = new Set(folded)
      for (const node of Object.values(nodes)) {
        if (node.kind !== 'folder' || node.path === root?.path) continue
        next.add(node.path)
      }
      set({ folded: next })
    },

    unfoldAll(): void {
      set({ folded: new Set() })
    },

    select(path, mode = 'single'): void {
      const state = get()
      const node = state.nodes[path]
      if (node === undefined) return

      if (mode === 'toggle') {
        const selection = new Set(state.selection)
        if (selection.has(path)) selection.delete(path)
        else selection.add(path)
        const primary = selection.has(path) ? path : (Array.from(selection).at(-1) ?? null)
        set({ selection, primary, anchor: primary })
        return
      }

      if (mode === 'range') {
        const siblings = node.parentId === null ? [] : (state.childrenByDir[node.parentId] ?? [])
        const ids = rangeWithinSiblings(siblings, state.anchor, path)
        set({ selection: new Set(ids), primary: path })
        return
      }

      set({ selection: new Set([path]), primary: path, anchor: path })
    },

    clearSelection(): void {
      set({ selection: new Set(), primary: null, anchor: null })
    },

    setSearch(query): void {
      const state = get()
      if (query.trim().length === 0) {
        const expanded = state.preSearchExpanded ?? state.expanded
        set({
          search: '',
          preSearchExpanded: null,
          expanded: new Set(expanded),
          selection: new Set(),
          primary: null,
          anchor: null,
          focusPath: null
        })
        return
      }

      const matches = findMatches(state.nodes, query)
      const needed = new Set<string>()
      for (const match of matches) {
        let cursor: GraphNode | undefined = match
        while (cursor !== undefined && cursor.parentId !== null) {
          needed.add(cursor.parentId)
          cursor = state.nodes[cursor.parentId]
        }
      }

      const expanded = new Set(state.expanded)
      for (const dir of needed) expanded.add(dir)

      const first = matches[0]
      set({
        search: query,
        preSearchExpanded: state.preSearchExpanded ?? state.expanded,
        expanded,
        selection: first === undefined ? new Set() : new Set([first.path]),
        primary: first?.path ?? null,
        anchor: first?.path ?? null,
        focusPath: first?.path ?? null
      })

      for (const dir of needed) {
        if (!state.loaded.has(dir)) void get().expandFolder(dir)
      }
    },

    cycleSearch(direction): void {
      const state = get()
      const matches = findMatches(state.nodes, state.search)
      if (matches.length === 0) return
      const index = matches.findIndex((node) => node.path === state.primary)
      const next = matches[(index + direction + matches.length) % matches.length]
      set({
        selection: new Set([next.path]),
        primary: next.path,
        anchor: next.path,
        focusPath: next.path
      })
    },

    setTheme(mode): void {
      applyTheme(mode, get().systemDark)
      persistTheme(mode)
      set({ theme: mode })
      void window.branch.updateSettings({ theme: mode })
    },

    setSystemDark(systemDark): void {
      set({ systemDark })
      if (get().theme === 'system') applyTheme('system', systemDark)
    },

    setSetting(patch): void {
      set(patch)
      void (async () => {
        const result = await window.branch.updateSettings(patch)
        if (!result.ok) return
        if (patch.showFiles !== undefined || patch.showHidden !== undefined || patch.scanDepth !== undefined) {
          await get().reloadRoot()
        }
      })()
    },

    async refreshRecents(): Promise<void> {
      const result = await window.branch.recents()
      if (result.ok) set({ recents: result.value })
    },

    async refreshDiskSpace(): Promise<void> {
      const root = get().root
      if (root === null) {
        set({ diskSpace: null })
        return
      }
      const result = await window.branch.diskSpace(root.id)
      if (result.ok && get().root?.id === root.id) set({ diskSpace: result.value })
    },

    toggleSidebar(): void {
      set((state) => ({ sidebarOpen: !state.sidebarOpen }))
    },

    setInspectorOpen(open): void {
      set({ inspectorOpen: open })
    },

    toggleInspector(): void {
      set((state) => ({ inspectorOpen: !state.inspectorOpen }))
    },

    requestFit(): void {
      set((state) => ({ fitNonce: state.fitNonce + 1 }))
    },

    clearFocusPath(): void {
      set({ focusPath: null })
    },

    startRename(path): void {
      const state = get()
      const root = state.root
      const node = state.nodes[path]
      if (root === null || node === undefined) return
      if (node.path === root.path) {
        state.showToast("The root folder can't be renamed.")
        return
      }
      set({ editingPath: path, pendingFolder: null })
    },

    cancelRename(): void {
      if (get().editingPath !== null) set({ editingPath: null })
    },

    applyRenameRemap(source, destination): void {
      const state = get()
      if (state.nodes[source] === undefined) return
      const next = remapRenameState(
        {
          nodes: state.nodes,
          childrenByDir: state.childrenByDir,
          totals: state.totals,
          expanded: state.expanded,
          loaded: state.loaded,
          folded: state.folded,
          selection: state.selection,
          errors: state.errors,
          primary: state.primary,
          anchor: state.anchor,
          focusPath: state.focusPath,
          preSearchExpanded: state.preSearchExpanded
        },
        source,
        destination,
        window.branch.platform
      )
      set({ ...next, editingPath: null })
    },

    async beginNewFolder(): Promise<void> {
      const state = get()
      const root = state.root
      if (root === null || state.busy) return

      const primaryNode = state.primary === null ? undefined : state.nodes[state.primary]
      let targetDir = root.path
      if (primaryNode !== undefined) {
        targetDir =
          primaryNode.kind === 'folder' ? primaryNode.path : (primaryNode.parentId ?? root.path)
      }

      if (!state.expanded.has(targetDir) && targetDir !== root.path) {
        await get().expandFolder(targetDir)
      }
      if (get().root?.id !== root.id) return

      const current = get()
      const taken = (current.childrenByDir[targetDir] ?? [])
        .map((id) => current.nodes[id]?.name)
        .filter((name): name is string => name !== undefined)
      const picked = nextAvailableName('untitled folder', true, taken, window.branch.platform)

      const folded = new Set(current.folded)
      folded.delete(targetDir)
      const expanded = new Set(current.expanded)
      expanded.add(targetDir)

      set({
        folded,
        expanded,
        pendingFolder: { parentDir: targetDir, name: picked.name },
        editingPath: null
      })
    },

    cancelNewFolder(): void {
      if (get().pendingFolder !== null) set({ pendingFolder: null })
    },

    showToast(message, actions): void {
      toastToken += 1
      set({
        toast: {
          message,
          token: toastToken,
          ...(actions !== undefined && actions.length > 0 ? { actions } : {})
        }
      })
    },

    dismissToast(token): void {
      if (get().toast?.token === token) set({ toast: null })
    },

    setError(message): void {
      set({ error: message })
    }
  }
})
