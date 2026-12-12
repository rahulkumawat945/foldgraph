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
  /** @type {string | null} */
  selected: null,
  /** @type {{ permissions: string, symlinkTarget: string | null, size: number | null, modifiedAt: number | null } | null} */
  details: null,
  detailsError: null,
  detailsLoading: false,
  filters: { showFiles: false, showHidden: false },
  search: "",
  theme: "system",
  resolvedTheme: "light",
  /** @type {{ kind: "missing" | "error", message: string } | null} */
  banner: null,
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
  state.details = null;
  state.detailsError = null;
  state.detailsLoading = false;
  state.search = "";
  state.banner = null;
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
  state.details = null;
  state.detailsError = null;
  state.detailsLoading = false;
  state.search = "";
  state.banner = null;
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
  state.details = null;
  state.detailsError = null;
  state.detailsLoading = Boolean(path);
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
