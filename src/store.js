/**
 * The single module-level store: plain state plus selectors.
 * No DOM, no subscriptions, no state library. `app.js` decides when to render.
 *
 * @typedef {object} NodeDto
 * @property {string} id
 * @property {string | null} parentId
 * @property {string} name
 * @property {string} path
 * @property {"folder" | "file"} kind
 * @property {boolean} isSymlink
 * @property {boolean} isPackage
 * @property {boolean} isHidden
 * @property {boolean | null} hasChildren
 * @property {number | null} childCount
 * @property {number | null} size
 * @property {number | null} modifiedAt
 * @property {string | null} error
 */

/**
 * @typedef {object} Listing
 * @property {string[]} paths
 * @property {number} total
 * @property {boolean} truncated
 * @property {string | null} error
 * @property {boolean} loaded
 */

export const state = {
  /** @type {"welcome" | "graph"} */
  view: "welcome",
  /** @type {{ rootId: string, path: string, name: string, lastOpenedAt: number } | null} */
  root: null,
  /** @type {{ rootId: string, path: string, name: string, lastOpenedAt: number }[]} */
  recents: [],
  /** @type {Map<string, NodeDto>} */
  nodes: new Map(),
  /** @type {Map<string, Listing>} */
  listings: new Map(),
  /** @type {Set<string>} */
  expanded: new Set(),
  /** @type {Set<string>} */
  folded: new Set(),
  /** @type {Set<string>} */
  loading: new Set(),
  /** Primary selection: the row the inspector and breadcrumb follow. */
  /** @type {string | null} */
  selected: null,
  /** @type {Set<string>} */
  selection: new Set(),
  /** Ancestor used for Shift-click ranges. @type {string | null} */
  selectionAnchor: null,
  /** One inline editor at a time: rename or new folder. @type {{ kind: "rename" | "new", path?: string, dir: string, value?: string } | null} */
  editing: null,
  /** @type {{ permissions: string, symlinkTarget: string | null, size: number | null, modifiedAt: number | null } | null} */
  details: null,
  detailsError: null,
  detailsLoading: false,
  filters: { showFiles: false, showHidden: false },
  search: "",
  theme: "system",
  resolvedTheme: "light",
  /** @type {{ kind: "missing" | "permission" | "error", message: string, area?: string, actions?: { label: string, primary?: boolean, onClick: () => void }[] } | null} */
  banner: null,
  /** Directories whose automatic refresh is paused after a permission failure. @type {Set<string>} */
  blocked: new Set(),
  status: "Starting…",
  /** @type {{ name: string, version: string } | null} */
  app: null,
};

/** @param {{ name: string, version: string }} app */
export function setApp(app) {
  state.app = app;
}

/** @param {string} status */
export function setStatus(status) {
  state.status = status;
}

/** @param {any[]} recents */
export function setRecents(recents) {
  state.recents = Array.isArray(recents) ? recents : [];
}

/**
 * Start a fresh graph for a root. Clears every loaded node and view state.
 * @param {{ rootId: string, path: string, name: string, lastOpenedAt: number }} root
 */
export function setRoot(root) {
  state.root = root;
  state.view = "graph";
  state.nodes = new Map();
  state.listings = new Map();
  state.expanded = new Set();
  state.folded = new Set();
  state.loading = new Set();
  state.selected = null;
  state.selection = new Set();
  state.selectionAnchor = null;
  state.editing = null;
  state.details = null;
  state.detailsError = null;
  state.detailsLoading = false;
  state.search = "";
  state.banner = null;
  state.blocked = new Set();
  state.nodes.set(root.path, rootNode());
}

/** Drop the open root and show the welcome state. */
export function clearRoot() {
  state.root = null;
  state.view = "welcome";
  state.nodes = new Map();
  state.listings = new Map();
  state.expanded = new Set();
  state.folded = new Set();
  state.loading = new Set();
  state.selected = null;
  state.selection = new Set();
  state.selectionAnchor = null;
  state.editing = null;
  state.details = null;
  state.detailsError = null;
  state.detailsLoading = false;
  state.search = "";
  state.banner = null;
  state.blocked = new Set();
}

/** @returns {NodeDto | null} */
export function rootNode() {
  if (!state.root) return null;
  return {
    id: state.root.path,
    parentId: null,
    name: state.root.name,
    path: state.root.path,
    kind: "folder",
    isSymlink: false,
    isPackage: false,
    isHidden: state.root.name.startsWith("."),
    hasChildren: null,
    childCount: null,
    size: null,
    modifiedAt: null,
    error: null,
  };
}

/**
 * Store one directory listing and index its nodes by path.
 * @param {string} dir
 * @param {{ nodes: NodeDto[], total: number, truncated: boolean }} listing
 */
export function setListing(dir, listing) {
  const paths = [];
  for (const node of listing.nodes ?? []) {
    state.nodes.set(node.path, node);
    paths.push(node.path);
  }
  state.listings.set(dir, {
    paths,
    total: listing.total ?? paths.length,
    truncated: Boolean(listing.truncated),
    error: null,
    loaded: true,
  });
  state.loading.delete(dir);
}

/**
 * Record a listing failure. The group stays visible with a retry state.
 * @param {string} dir
 * @param {string} error
 */
export function setListingError(dir, error) {
  state.listings.set(dir, {
    paths: [],
    total: 0,
    truncated: false,
    error,
    loaded: false,
  });
  state.loading.delete(dir);
}

/** @param {string} dir @param {boolean} loading */
export function setLoading(dir, loading) {
  if (loading) state.loading.add(dir);
  else state.loading.delete(dir);
}

const NODE_FIELDS = [
  "id",
  "parentId",
  "name",
  "path",
  "kind",
  "isSymlink",
  "isPackage",
  "isHidden",
  "hasChildren",
  "childCount",
  "size",
  "modifiedAt",
  "error",
];

function sameNode(left, right) {
  return NODE_FIELDS.every((field) => left[field] === right[field]);
}

/**
 * Apply a fresh listing to one already-loaded directory without rebuilding the
 * graph. Unchanged node objects are kept; paths that vanished drop their whole
 * loaded subtree, expansion, selection, and details.
 *
 * @param {string} dir
 * @param {{ nodes: NodeDto[], total: number, truncated: boolean }} listing
 * @returns {{ changed: boolean, removed: string[] }} `changed` is true when the
 *   visible structure or a displayed node fact changed.
 */
export function applyListing(dir, listing) {
  const previous = state.listings.get(dir);
  const nodes = listing.nodes ?? [];
  const nextPaths = nodes.map((node) => node.path);
  const nextSet = new Set(nextPaths);
  const removed = [];

  for (const path of previous?.paths ?? []) {
    if (!nextSet.has(path)) {
      removed.push(path);
      forgetSubtree(path);
    }
  }

  let changed = !previous?.loaded;
  if (
    previous?.paths.length !== nextPaths.length ||
    previous?.paths.some((path, index) => path !== nextPaths[index]) ||
    previous?.total !== (listing.total ?? nextPaths.length) ||
    previous?.truncated !== Boolean(listing.truncated)
  ) {
    changed = true;
  }

  for (const node of nodes) {
    const old = state.nodes.get(node.path);
    if (!old || !sameNode(old, node)) {
      state.nodes.set(node.path, node);
      changed = true;
    }
  }

  state.listings.set(dir, {
    paths: nextPaths,
    total: listing.total ?? nextPaths.length,
    truncated: Boolean(listing.truncated),
    error: null,
    loaded: true,
  });
  state.loading.delete(dir);
  pruneSelection();
  return { changed, removed };
}

/**
 * Drop one path and every loaded descendant from nodes, listings, view state,
 * selection, and details. The parent listing is expected to be refreshed
 * separately; this only removes data.
 * @param {string | null | undefined} path
 */
export function forgetSubtree(path) {
  if (!path) return;

  for (const key of [...state.nodes.keys()]) {
    if (key === path || isDescendant(key, path)) state.nodes.delete(key);
  }
  for (const key of [...state.listings.keys()]) {
    if (key === path || isDescendant(key, path)) state.listings.delete(key);
  }
  for (const set of [state.expanded, state.folded, state.loading, state.blocked]) {
    for (const item of [...set]) {
      if (item === path || isDescendant(item, path)) set.delete(item);
    }
  }
  for (const item of [...state.selection]) {
    if (item === path || isDescendant(item, path)) state.selection.delete(item);
  }
  if (state.selected && (state.selected === path || isDescendant(state.selected, path))) {
    state.selected = null;
    state.details = null;
    state.detailsError = null;
    state.detailsLoading = false;
  }
  if (
    state.selectionAnchor &&
    (state.selectionAnchor === path || isDescendant(state.selectionAnchor, path))
  ) {
    state.selectionAnchor = null;
  }
  if (
    state.editing &&
    (state.editing.path === path ||
      state.editing.dir === path ||
      isDescendant(state.editing.dir, path))
  ) {
    state.editing = null;
  }
}

/** @param {string} path */
export function nodeFor(path) {
  return state.nodes.get(path) ?? null;
}

/** @param {string} path */
export function isExpanded(path) {
  return state.expanded.has(path);
}

/** @param {string} path @param {boolean} expanded */
export function setExpanded(path, expanded) {
  if (expanded) state.expanded.add(path);
  else state.expanded.delete(path);
}

/** @param {string} path */
export function isFolded(path) {
  return state.folded.has(path);
}

/** @param {string} path */
export function toggleFolded(path) {
  if (state.folded.has(path)) state.folded.delete(path);
  else state.folded.add(path);
}

/** Whether a row can lazily load children. Symlinks and packages never do. */
export function canExpand(node) {
  return Boolean(node) && node.kind === "folder" && !node.isSymlink && !node.isPackage;
}

/**
 * Children of a directory that pass the current filters.
 * @param {string} dir
 * @returns {NodeDto[]}
 */
export function childrenOf(dir) {
  const listing = state.listings.get(dir);
  const result = [];
  if (!listing) return result;
  const query = state.search.trim().toLowerCase();
  for (const path of listing.paths) {
    const node = state.nodes.get(path);
    if (!node) continue;
    // Search overrides the visibility filters for matching rows, so a query
    // can find a file or hidden item without toggling anything first.
    if (passesFilters(node) || (query && node.name.toLowerCase().includes(query))) {
      result.push(node);
    }
  }
  return result;
}

/** @param {NodeDto} node */
export function passesFilters(node) {
  if (!state.filters.showHidden && node.isHidden) return false;
  if (!state.filters.showFiles && node.kind === "file") return false;
  return true;
}

/** @param {string} path */
export function select(path) {
  state.selected = path;
  state.selection = path ? new Set([path]) : new Set();
  state.selectionAnchor = path;
  resetDetails();
}

function resetDetails() {
  state.details = null;
  state.detailsError = null;
  state.detailsLoading = Boolean(state.selected);
}

/** True when `path` belongs to the current multi-selection. */
export function isSelected(path) {
  return state.selection.has(path);
}

/** Replace the selection with one row. */
export function selectOnly(path) {
  state.selection = path ? new Set([path]) : new Set();
  state.selected = path ?? null;
  state.selectionAnchor = path ?? null;
  resetDetails();
}

/** Cmd/Ctrl-click: add or remove one row without disturbing the rest. */
export function toggleSelected(path) {
  if (state.selection.has(path)) {
    state.selection.delete(path);
    if (state.selected === path) {
      state.selected = [...state.selection].pop() ?? null;
    }
  } else {
    state.selection.add(path);
    state.selected = path;
  }
  state.selectionAnchor = path;
  resetDetails();
}

/**
 * Shift-click: select every visible sibling between the anchor and `path`.
 * Falls back to a single selection when the anchor is not a sibling.
 */
export function selectRange(dir, anchor, path) {
  const siblings = childrenOf(dir);
  const from = siblings.findIndex((node) => node.path === anchor);
  const to = siblings.findIndex((node) => node.path === path);
  if (from === -1 || to === -1) {
    selectOnly(path);
    return;
  }
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  state.selection = new Set(siblings.slice(start, end + 1).map((node) => node.path));
  state.selected = path;
  state.selectionAnchor = anchor;
  resetDetails();
}

/** Replace the selection with a known set of paths. */
export function setSelection(paths, primary = null) {
  state.selection = new Set(paths ?? []);
  state.selected =
    primary && state.selection.has(primary)
      ? primary
      : ([...state.selection][0] ?? null);
  state.selectionAnchor = state.selected;
  resetDetails();
}

/** Clear every selected row. */
export function clearSelection() {
  state.selection = new Set();
  state.selected = null;
  state.selectionAnchor = null;
  resetDetails();
}

/**
 * The selected paths a batch should act on: existing rows only, with a
 * selected folder's descendants removed so a folder and its child never move
 * twice in one plan.
 */
export function selectedPaths() {
  const paths = [...state.selection].filter(
    (path) => state.nodes.has(path) || path === state.root?.path,
  );
  return paths.filter(
    (path) =>
      !paths.some(
        (other) => other !== path && isDescendant(path, other),
      ),
  );
}

/** Drop selections that no longer exist, and nested duplicates. */
export function pruneSelection() {
  const pruned = new Set(selectedPaths());
  for (const path of [...state.selection]) {
    if (!pruned.has(path)) state.selection.delete(path);
  }
  if (state.selected && !state.selection.has(state.selected)) {
    state.selected = [...state.selection].pop() ?? null;
  }
  if (state.selectionAnchor && !state.nodes.has(state.selectionAnchor)) {
    state.selectionAnchor = state.selected;
  }
}

/** Remove paths that a batch sent to Trash from every view-state set. */
export function forgetPaths(paths) {
  for (const path of paths ?? []) {
    state.selection.delete(path);
    state.expanded.delete(path);
    state.folded.delete(path);
    if (state.selected === path) state.selected = null;
    if (state.selectionAnchor === path) state.selectionAnchor = null;
  }
}

/** @param {any | null} details */
export function setDetails(details) {
  state.details = details;
  state.detailsLoading = false;
  state.detailsError = null;
}

/** @param {string} error */
export function setDetailsError(error) {
  state.details = null;
  state.detailsLoading = false;
  state.detailsError = error;
}

/** @param {boolean} showFiles */
export function setShowFiles(showFiles) {
  state.filters.showFiles = Boolean(showFiles);
}

/** @param {boolean} showHidden */
export function setShowHidden(showHidden) {
  state.filters.showHidden = Boolean(showHidden);
}

/** @param {string} query */
export function setSearch(query) {
  state.search = query;
}

/**
 * Parent directory of a loaded node.
 * @param {string} path
 * @returns {string | null}
 */
export function parentOf(path) {
  if (!state.root) return null;
  if (path === state.root.path) return null;
  return state.nodes.get(path)?.parentId ?? null;
}

/**
 * Folder paths from the root down to `path` (exclusive of `path` when it is a
 * file; inclusive when it is a folder).
 * @param {string} path
 * @returns {string[]}
 */
export function ancestorsOf(path) {
  const chain = [];
  let current = path;
  const guard = new Set();
  while (current && !guard.has(current)) {
    guard.add(current);
    chain.push(current);
    current = parentOf(current);
  }
  return chain.reverse();
}

/** True when `path` is strictly inside the folder `ancestor`. */
export function isDescendant(path, ancestor) {
  if (!path || !ancestor || path === ancestor) return false;
  const separator =
    ancestor.includes("\\") && !ancestor.includes("/") ? "\\" : "/";
  const prefix = ancestor.endsWith(separator) ? ancestor : `${ancestor}${separator}`;
  return path.startsWith(prefix);
}

/** Start an inline rename or new-folder editor. */
export function beginEditing(editing) {
  state.editing = editing;
}

/** Close the inline editor without touching the filesystem. */
export function endEditing() {
  state.editing = null;
}

/** Folders used by Move To…: the root plus every loaded folder. */
export function knownFolders() {
  if (!state.root) return [];
  const folders = [
    { path: state.root.path, name: state.root.name, depth: 0 },
  ];
  for (const [path, node] of state.nodes) {
    if (path === state.root.path || node.kind !== "folder") continue;
    folders.push({ path, name: node.name, depth: ancestorsOf(path).length - 1 });
  }
  folders.sort(
    (left, right) =>
      left.depth - right.depth || left.name.localeCompare(right.name),
  );
  return folders;
}

/**
 * Forget everything read from disk after a batch, remapping the view state
 * through completed moves. Callers re-list the root and expanded folders.
 * @param {{ from: string, to: string }[]} moves
 */
export function reloadAfter(moves = []) {
  if (!state.root) return;
  const remap = (path) => {
    let next = path;
    for (const move of moves) {
      if (!move?.from || !move?.to || move.from === move.to) continue;
      if (next === move.from) next = move.to;
      else if (isDescendant(next, move.from)) {
        next = `${move.to}${next.slice(move.from.length)}`;
      }
    }
    return next;
  };
  const remapSet = (set) => new Set([...set].map(remap));

  state.expanded = remapSet(state.expanded);
  state.folded = remapSet(state.folded);
  state.selection = remapSet(state.selection);
  state.selected = state.selected ? remap(state.selected) : null;
  state.selectionAnchor = state.selectionAnchor
    ? remap(state.selectionAnchor)
    : null;
  state.nodes = new Map();
  state.nodes.set(state.root.path, rootNode());
  state.listings = new Map();
  state.loading = new Set();
  state.editing = null;
  resetDetails();
}

/**
 * Build the visible tree consumed by the layout.
 *
 * Folders contribute a group only when they are expanded and not folded
 * underneath. A folded group contributes its header and nothing else.
 * @returns {any | null}
 */
export function buildTree() {
  if (!state.root) return null;
  const seen = new Set();
  return buildGroup(state.root.path, 0, seen);
}

function buildGroup(dir, depth, seen) {
  const node = nodeFor(dir);
  if (!node || seen.has(dir)) return null;
  seen.add(dir);
  const listing = state.listings.get(dir) ?? null;
  const rows = childrenOf(dir).map((child) => ({
    node: child,
    expanded: canExpand(child) && state.expanded.has(child.path),
  }));
  const group = {
    path: dir,
    node,
    depth,
    rows,
    listing,
    loading: state.loading.has(dir),
    error: listing?.error ?? null,
    folded: state.folded.has(dir),
    total: listing?.total ?? node.childCount ?? rows.length,
    truncated: listing?.truncated ?? false,
    children: [],
  };
  if (group.folded) return group;
  group.children = rows
    .filter((row) => row.expanded && canExpand(row.node))
    .map((row) => buildGroup(row.node.path, depth + 1, seen))
    .filter(Boolean);
  return group;
}

/**
 * Depth-first walk over every loaded, filter-visible node. Order is stable:
 * Rust returns siblings sorted by name, and loaded subtrees are visited in
 * that order even while folded.
 * @param {(node: NodeDto) => void} visit
 */
export function walkLoaded(visit) {
  if (!state.root) return;
  const seen = new Set();
  const walk = (dir) => {
    if (seen.has(dir)) return;
    seen.add(dir);
    for (const child of childrenOf(dir)) {
      visit(child);
      if (child.kind === "folder" && canExpand(child) && state.listings.has(child.path)) {
        walk(child.path);
      }
    }
  };
  walk(state.root.path);
}

/**
 * Loaded names matching the search query, in tree order.
 * @returns {NodeDto[]}
 */
export function searchMatches() {
  const query = state.search.trim().toLowerCase();
  if (!query) return [];
  const matches = [];
  walkLoaded((node) => {
    if (node.name.toLowerCase().includes(query)) matches.push(node);
  });
  return matches;
}

/**
 * Unfold and expand every ancestor of each match so the match becomes visible.
 * @param {NodeDto[]} matches
 * @returns {boolean} true when the structure changed
 */
export function revealMatches(matches) {
  let changed = false;
  for (const match of matches) {
    let dir = parentOf(match.path);
    const guard = new Set();
    while (dir && !guard.has(dir)) {
      guard.add(dir);
      if (state.folded.has(dir)) {
        state.folded.delete(dir);
        changed = true;
      }
      if (dir !== state.root?.path && !state.expanded.has(dir)) {
        state.expanded.add(dir);
        changed = true;
      }
      dir = parentOf(dir);
    }
  }
  return changed;
}

/** Loaded node/folder/file totals, excluding the synthetic root node. */
export function loadedStats() {
  let files = 0;
  let folders = 0;
  for (const [path, node] of state.nodes) {
    if (path === state.root?.path) continue;
    if (node.kind === "folder") folders += 1;
    else files += 1;
  }
  return { total: files + folders, files, folders };
}

/**
 * Collect folders that should be expanded for the initial depth-2 view.
 * @returns {NodeDto[]}
 */
export function depthTwoFolders() {
  if (!state.root) return [];
  const folders = [];
  for (const node of childrenOf(state.root.path)) {
    if (!canExpand(node)) continue;
    if (node.hasChildren === false) continue;
    folders.push(node);
  }
  return folders;
}
