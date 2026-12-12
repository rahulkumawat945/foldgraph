/**
 * Boot, events, and the explicit render loop.
 *
 * Every filesystem fact comes from a Tauri command. This module decides what
 * to rebuild (structure) and what to update in place (selection, search,
 * pan/zoom), so typing in the search field never loses focus.
 */

import { createGraphView } from "./graph.js";
import { createDragController } from "./drag.js";
import { createOperations } from "./ops.js";
import * as format from "./format.js";
import * as store from "./store.js";
import * as ui from "./ui.js";

const THEME_KEY = "foldgraph.theme";
const THEME_ORDER = ["light", "dark", "system"];
const SEARCH_DEBOUNCE = 120;

const state = store.state;
const themeMedia = window.matchMedia("(prefers-color-scheme: dark)");

let graph = null;
let drag = null;
let ops = null;
let appVersion = "";
let busy = false;
let detailsToken = 0;
let searchTimer = 0;
let runtimeAvailable = false;
let watchSignature = "";
let focusTimer = 0;
let lastFocusRescan = 0;
let grantPending = false;

/** Per-directory in-flight refresh plus a one-deep dirty queue. */
const listingInflight = new Map();
const listingDirty = new Set();

/** TCC hint shown for this root, cached to keep focus rescans quiet. */
let permissionHintCache = null;
const permissionNotices = new Set();
const permissionDismissed = new Set();

const FOCUS_RESCAN_THROTTLE = 800;
const FOCUS_RESCAN_DELAY = 150;

function invoke(command, args = {}) {
  const call = window.__TAURI__?.core?.invoke;
  if (typeof call !== "function") {
    return Promise.reject(new Error("Tauri runtime is not available"));
  }
  return call(command, args);
}

function rootId() {
  return state.root?.rootId ?? null;
}

function selectedNode() {
  return state.selected ? store.nodeFor(state.selected) : null;
}

/* ------------------------------------------------------------------ boot */

async function boot() {
  runtimeAvailable = typeof window.__TAURI__?.core?.invoke === "function";
  document.documentElement.dataset.platform = ui.platformKey();
  ui.hydrateIcons();
  ui.renderInspectorActions();
  createGraph();
  createFileManagement();
  wireEvents();
  applyTheme(readTheme(), false);

  renderChrome();
  renderWelcomeState();
  void listenExternalDrag();
  void listenFsChanges();

  try {
    const info = await invoke("app_info");
    appVersion = info?.version ?? "";
  } catch {
    appVersion = "";
  }

  try {
    const [current, recents] = await Promise.all([
      invoke("current_root"),
      invoke("recents"),
    ]);
    store.setRecents(recents ?? []);
    if (current) {
      await activateRoot(current);
    } else {
      renderWelcomeState();
    }
  } catch (error) {
    state.status = "Ready";
    renderWelcomeState();
    if (runtimeAvailable) toastError(error);
  }

  renderChrome();
}

function createGraph() {
  graph = createGraphView({
    viewport: document.getElementById("viewport"),
    world: document.getElementById("world"),
    edgeLayer: document.getElementById("edge-layer"),
    groupsLayer: document.getElementById("groups-layer"),
    invoke,
    getRootId: rootId,
    onSelect: (path, event) => handleRowSelect(path, event),
    onToggleExpand: (path, expanded) => toggleExpand(path, expanded),
    onToggleFold: (path) => {
      store.toggleFolded(path);
      renderStructure();
    },
    onRetry: (path) => retryDirectory(path),
    onBackgroundClick: () => {
      if (state.selection.size > 0 || state.selected) clearSelection();
    },
    onRenameRequested: (path) => startRename(path),
    onRenameCommit: (path, value) => commitRename(path, value),
    onRenameCancel: () => cancelEditing(),
    onNewFolderCommit: (dir, value) => commitNewFolder(dir, value),
    onNewFolderCancel: () => cancelEditing(),
    onContextMenu: (path, event) => openContextMenu(path, event),
    onZoomChange: (percent) => ui.renderZoom(percent),
  });
}

function createFileManagement() {
  ops = createOperations({
    invoke,
    getRootId: rootId,
    refreshAfter: (mapping) => refreshAfter(mapping),
    onPlanHighlight: (highlight) => graph?.setPlanHighlight(highlight),
  });
  drag = createDragController({
    viewport: document.getElementById("viewport"),
    groupsLayer: document.getElementById("groups-layer"),
    onDrop: ({ sources, destination, copy }) =>
      ops.moveSelection({ sources, destination, copy }),
    onInvalidDrop: ({ sources, destination }) => {
      const folder = sources.some(
        (source) => destination === source || store.isDescendant(destination, source),
      );
      if (folder) {
        ui.showToast(
          "A folder can’t be moved into itself or one of its own folders.",
          null,
          "error",
        );
      }
    },
    onSpringOpen: (path) => springOpen(path),
    onExternalDrop: ({ dropId, paths, destination, copy }) =>
      ops.importBatch({ dropId, paths, destination, copy }),
    onEnsureSelected: (path) => {
      store.selectOnly(path);
      renderSelection();
      loadDetails(path);
    },
  });
  ops.notifyHistory();
}

async function listenExternalDrag() {
  const listen = window.__TAURI__?.event?.listen;
  if (typeof listen !== "function") return;
  try {
    await listen("external-drag", (event) => {
      drag?.handleExternalEvent(event?.payload);
    });
  } catch {
    // The window simply has no external drop support without the event API.
  }
}

/**
 * Rust emits one coalesced `fs-changed` per changed directory. Re-list only
 * that directory; a root removal routes into the Locate/Close banner through
 * the normal root-failure path.
 */
async function listenFsChanges() {
  const listen = window.__TAURI__?.event?.listen;
  if (typeof listen !== "function") return;
  try {
    await listen("fs-changed", (event) => {
      handleFsChanged(event?.payload);
    });
  } catch {
    // Without the event API the focus rescan is still available.
  }
}

function handleFsChanged(payload) {
  if (!payload || !state.root || payload.rootId !== state.root.rootId) return;
  const dir = payload.dir;
  if (!dir) return;
  if (dir !== state.root.path && !store.isExpanded(dir)) return;
  if (state.blocked.has(dir)) return;
  void refreshDirectory(dir, { force: true }).then((changed) => {
    if (changed && state.root && state.root.rootId === payload.rootId) {
      renderStructure();
      refreshSearchStatus();
      if (state.selected) void loadDetails(state.selected);
    }
  });
}

/* ------------------------------------------------------------- rendering */

/** Rebuild the graph DOM (structure, filters, folded branches changed). */
function renderStructure(options = {}) {
  if (!state.root || !graph) {
    graph?.clear();
    renderChrome();
    return;
  }
  const matches = searchSet();
  const primary = state.selected;
  const tree = store.buildTree();
  graph.render(tree, {
    selection: state.selection,
    primary,
    selectedAncestors: primary
      ? new Set(store.ancestorsOf(primary))
      : new Set(),
    editing: state.editing,
    matches,
    query: state.search,
  });
  if (options.fit) graph.fit();
  renderChrome();
  syncWatches();
}

/** Update chrome around the graph without touching graph structure. */
function renderChrome() {
  const root = state.root;
  const node = selectedNode();
  const viewport = document.getElementById("viewport");
  if (viewport) {
    // Empty canvas targets the open root; folder rows, group headers,
    // breadcrumbs, and the sidebar root override this with their own path.
    if (root) viewport.dataset.dropPath = root.path;
    else delete viewport.dataset.dropPath;
  }

  ui.renderToolbar({
    hasRoot: Boolean(root),
    showFiles: state.filters.showFiles,
    showHidden: state.filters.showHidden,
    theme: state.theme,
    inspectorOpen: ui.isInspectorOpen(),
    busy,
    runtimeAvailable,
  });

  const segments = root
    ? format.pathSegments(state.selected ?? root.path, root.path)
    : [];
  ui.renderBreadcrumb(segments, (path) => selectPath(path, { focus: true }));

  ui.renderSidebar({
    root,
    recents: state.recents,
    stats: store.loadedStats(),
    version: appVersion,
    status: state.status,
    onRoot: (path) => selectPath(path, { focus: true }),
    onRecent: (entry) => openRecent(entry),
    onOpen: () => openViaPicker(),
  });

  ui.renderInspector({
    node,
    details: state.details,
    error: state.detailsError,
    loading: state.detailsLoading,
    iconFor: (path, image, isFolder) => graph?.requestIcon(path, image, isFolder),
  });

  ui.showBanner(state.banner, {
    onLocate: () => openViaPicker(),
    onClose: () => closeCurrentRoot(),
  });
  ui.setView(state.view);
  ui.setDocumentTitle(root?.name ?? null);
}

function renderWelcomeState() {
  state.view = "welcome";
  ui.setView("welcome");
  ui.renderWelcome({
    recents: state.recents,
    onOpen: () => openViaPicker(),
    onRecent: (entry) => openRecent(entry),
    runtimeAvailable,
  });
  ui.showBanner(null, {});
  renderChrome();
}

/* ------------------------------------------------------- selection + edit */

/** Repaint selection without rebuilding the graph. */
function renderSelection() {
  const primary = state.selected;
  graph?.applySelection(
    state.selection,
    primary,
    primary ? new Set(store.ancestorsOf(primary)) : new Set(),
  );
  renderChrome();
}

/** Clear the whole multi-selection. */
function clearSelection() {
  store.clearSelection();
  graph?.applySelection(new Set(), null, new Set());
  renderChrome();
}

/** Click on a row or group header, with Finder-style modifiers. */
function handleRowSelect(path, event = {}) {
  if (!path) {
    clearSelection();
    return;
  }
  const node = store.nodeFor(path);
  if (!node) return;

  if (event.shiftKey) {
    const dir = node.parentId;
    if (
      dir &&
      state.selectionAnchor &&
      store.nodeFor(state.selectionAnchor)?.parentId === dir
    ) {
      store.selectRange(dir, state.selectionAnchor, path);
    } else {
      store.selectOnly(path);
    }
  } else if (event.metaKey || event.ctrlKey) {
    store.toggleSelected(path);
  } else {
    store.selectOnly(path);
  }
  renderSelection();
  if (state.selected) loadDetails(state.selected);
}

/** Open the inline rename editor on one node. */
function startRename(path) {
  const node = store.nodeFor(path);
  if (!node || !state.root || path === state.root.path) return;
  store.revealMatches([node]);
  store.selectOnly(path);
  store.beginEditing({ kind: "rename", path, value: node.name });
  renderStructure();
  loadDetails(path);
}

/** Close the inline editor without doing anything. */
function cancelEditing() {
  store.endEditing();
  renderStructure();
}

/** Commit an inline rename. Invalid names keep the editor open. */
async function commitRename(path, value) {
  const node = store.nodeFor(path);
  const editing = state.editing;
  if (!node || !editing || editing.kind !== "rename") {
    renderStructure();
    return;
  }
  editing.value = value;
  if (value === node.name) {
    cancelEditing();
    return;
  }

  const result = await ops.rename(path, value);
  if (result.ok) {
    store.endEditing();
    renderStructure();
    return;
  }
  if (result.invalidName) {
    editing.error = result.invalidName;
    ui.showToast(result.invalidName, null, "error");
  }
  renderStructure();
}

/**
 * New Folder targets the selected folder, the selected file's folder, or the
 * root.
 */
async function startNewFolder() {
  if (!state.root) return;
  const node = state.selected ? store.nodeFor(state.selected) : null;
  let dir = state.root.path;
  if (node?.kind === "folder") dir = node.path;
  else if (node?.kind === "file" && node.parentId) dir = node.parentId;

  if (store.isFolded(dir)) store.toggleFolded(dir);
  if (dir !== state.root.path && !store.isExpanded(dir)) {
    await toggleExpand(dir, true);
  }
  store.beginEditing({ kind: "new", dir, value: "" });
  renderStructure();
}

/** Commit the inline new-folder name. */
async function commitNewFolder(dir, value) {
  const editing = state.editing;
  if (!editing || editing.kind !== "new") {
    renderStructure();
    return;
  }
  editing.value = value;
  if (!value.trim()) {
    cancelEditing();
    return;
  }
  const result = await ops.createFolder(dir, value);
  if (result.ok) {
    store.endEditing();
    renderStructure();
    return;
  }
  if (result.invalidName) {
    editing.error = result.invalidName;
    ui.showToast(result.invalidName, null, "error");
  }
  renderStructure();
}

/** Spring-load a collapsed group while a drag hovers over it. */
async function springOpen(path) {
  if (!store.nodeFor(path)) return;
  if (store.isFolded(path)) store.toggleFolded(path);
  if (!store.isExpanded(path)) {
    await toggleExpand(path, true);
  } else {
    renderStructure();
  }
}

/* ---------------------------------------------------------- context menu */

function shortcutLabel(key) {
  return ui.platformKey() === "macos" ? `⌘${key}` : `Ctrl+${key}`;
}

/** Right-click menu with the nine T5 actions. */
function openContextMenu(path, event) {
  const node = store.nodeFor(path);
  if (!node || !state.root) return;
  if (!store.isSelected(path)) store.selectOnly(path);
  else store.setSelection([...state.selection], path);
  renderSelection();

  const isRoot = path === state.root.path;
  const multiple = state.selection.size > 1;
  const selection = store.selectedPaths();
  const includesRoot = isRoot || selection.includes(state.root.path);

  ui.showContextMenu({
    x: event.clientX,
    y: event.clientY,
    items: [
      { label: "Open", action: openSelected },
      { label: "Reveal", action: revealSelected },
      { separator: true },
      {
        label: "Rename",
        shortcut: "⏎",
        action: () => startRename(path),
        disabled: isRoot || multiple,
      },
      {
        label: "New Folder",
        shortcut: shortcutLabel("⇧N"),
        action: () => startNewFolder(),
      },
      {
        label: "Copy",
        action: () => ops.copySelection(),
        disabled: includesRoot,
      },
      {
        label: "Move To…",
        action: () => moveSelectionToDialog(),
        disabled: includesRoot,
      },
      {
        label: "Move to Trash",
        action: () => ops.trashSelection(),
        disabled: includesRoot,
      },
      { separator: true },
      { label: "Copy Path", action: copySelectedPath },
      {
        label: "Get Info",
        shortcut: shortcutLabel("I"),
        action: showInfo,
      },
    ],
  });
}

function showInfo() {
  ui.showInspector(true);
  if (state.selected) loadDetails(state.selected);
  renderChrome();
}

async function moveSelectionToDialog() {
  if (!state.root) return;
  const paths = store.selectedPaths().filter(
    (path) => path !== state.root?.path,
  );
  if (paths.length === 0) return;

  const excluded = new Set();
  for (const path of paths) {
    excluded.add(path);
    for (const other of state.nodes.keys()) {
      if (store.isDescendant(other, path)) excluded.add(other);
    }
  }
  const parents = new Set(paths.map((path) => store.parentOf(path)));
  const currentDir = parents.size === 1 ? [...parents][0] : null;
  const folders = store.knownFolders().filter(
    (folder) => !excluded.has(folder.path),
  );
  const choice = await ui.showMoveToSheet({
    folders,
    exclude: excluded,
    currentDir,
  });
  if (choice) await ops.moveSelectionTo(choice);
}

/* -------------------------------------------------------------- refresh */

/**
 * Re-read the graph after a batch, remapping expanded folders and selection
 * through completed moves. Pan/zoom stay where the user left them.
 * @param {{ moves?: { from: string, to: string }[], remove?: string[] }} mapping
 */
async function refreshAfter({ moves = [], remove = [] } = {}) {
  if (!state.root) return;
  const id = state.root.rootId;
  store.reloadAfter(moves);
  store.forgetPaths(remove);

  await loadListing(state.root.path);
  if (!state.root || state.root.rootId !== id) return;

  const expanded = [...state.expanded].filter(
    (dir) => dir !== state.root.path,
  );
  await mapLimit(expanded, 8, async (dir) => {
    const loaded = (await loadListing(dir)).ok;
    if (!loaded && !state.nodes.has(dir)) {
      store.setExpanded(dir, false);
      store.setLoading(dir, false);
    }
  });

  store.pruneSelection();
  if (state.selected) loadDetails(state.selected);
  state.status = state.banner ? "Folder unavailable" : "Ready";
  renderStructure();
}

async function refreshRecents() {
  try {
    const recents = await invoke("recents");
    store.setRecents(recents ?? []);
  } catch {
    // Recents are best-effort; keep whatever we have.
  }
}

/**
 * Load one directory. `patch` refreshes an already-loaded listing in place;
 * `force` bypasses the loaded cache. Returns success and whether the visible
 * graph changed.
 *
 * @param {string} dir
 * @param {{ force?: boolean, patch?: boolean }} [options]
 * @returns {Promise<{ ok: boolean, changed: boolean }>}
 */
async function loadListing(dir, { force = false, patch = false } = {}) {
  const id = rootId();
  if (!id) return { ok: false, changed: false };
  const existing = state.listings.get(dir);
  if (existing?.loaded && !force) return { ok: true, changed: false };

  if (!patch) store.setLoading(dir, true);
  try {
    const listing = await invoke("list_children", { rootId: id, dir });
    if (!state.root || state.root.rootId !== id) return { ok: false, changed: false };
    let changed = true;
    if (patch && state.listings.has(dir)) {
      changed = store.applyListing(dir, listing).changed;
    } else {
      store.setListing(dir, listing);
    }
    if (dir === state.root.path && state.banner?.kind === "missing") {
      state.banner = null;
    }
    return { ok: true, changed };
  } catch (error) {
    if (!state.root || state.root.rootId !== id) return { ok: false, changed: false };
    store.setListingError(dir, String(error));
    if (dir === state.root.path) {
      handleRootError(error);
    } else {
      handleDirectoryError(dir, error);
    }
    return { ok: false, changed: false };
  }
}

/**
 * Refresh one directory, coalescing per-directory requests. A change that
 * arrives while a listing is in flight marks the directory dirty and triggers
 * exactly one follow-up list.
 *
 * @param {string} dir
 * @param {{ force?: boolean }} [options]
 * @returns {Promise<boolean>} whether the visible graph changed
 */
async function refreshDirectory(dir, { force = true } = {}) {
  const pending = listingInflight.get(dir);
  if (pending) {
    if (force) listingDirty.add(dir);
    const outcome = await pending;
    return Boolean(outcome?.changed || !outcome?.ok);
  }

  const task = loadListing(dir, {
    force,
    patch: Boolean(state.listings.get(dir)?.loaded),
  });
  listingInflight.set(dir, task);

  let outcome = { ok: false, changed: false };
  try {
    outcome = await task;
  } finally {
    listingInflight.delete(dir);
  }

  if (listingDirty.delete(dir) && state.root) {
    const again = await refreshDirectory(dir, { force: true });
    outcome.changed = again || outcome.changed;
  }
  // A failed listing still changed what the group should show (its note).
  return outcome.changed || !outcome.ok;
}

/**
 * Re-list the root and every expanded, unblocked directory after a focus or
 * visibility fallback. Patches in place: pan, zoom, and selection survive and
 * `reloadAfter` is never called.
 */
async function rescanExpanded() {
  if (!state.root || document.hidden) return;
  if (state.banner?.kind === "missing") return;
  if (busy || ops?.isBusy()) return;
  const id = state.root.rootId;
  const dirs = [state.root.path];
  for (const dir of [...state.expanded].sort()) {
    if (dir !== state.root.path && !state.blocked.has(dir)) dirs.push(dir);
  }

  let changed = false;
  await mapLimit(dirs, 6, async (dir) => {
    if (!state.root || state.root.rootId !== id) return;
    if (state.blocked.has(dir)) return;
    const updated = await refreshDirectory(dir, { force: true });
    changed = updated || changed;
  });

  if (!state.root || state.root.rootId !== id) return;
  if (!store.state.blocked.has(state.root.path)) {
    state.status = state.banner ? "Folder unavailable" : "Ready";
  }
  if (changed) {
    renderStructure();
    refreshSearchStatus();
  }
  if (state.selected) void loadDetails(state.selected);
  renderChrome();
}

/** Watch exactly the root plus expanded directories that are not blocked. */
function watchedDirs() {
  if (!state.root) return [];
  const dirs = [state.root.path];
  for (const dir of [...state.expanded].sort()) {
    if (dir !== state.root.path && !state.blocked.has(dir)) dirs.push(dir);
  }
  return dirs;
}

/**
 * Tell Rust the new watch set only when the root + expanded signature changed.
 * A failed update clears the signature so the next structural change retries.
 */
function syncWatches(force = false) {
  if (!state.root || !runtimeAvailable) return;
  const id = state.root.rootId;
  const dirs = watchedDirs();
  const signature = `${id}\n${dirs.join("\n")}`;
  if (!force && signature === watchSignature) return;
  watchSignature = signature;
  invoke("watch_dirs", { rootId: id, dirs }).catch(() => {
    if (watchSignature === signature) watchSignature = "";
  });
}

/** Throttled focus/visibility fallback; coalesces bursts of window events. */
function scheduleFocusRescan() {
  if (!state.root || document.hidden) return;
  const now = Date.now();
  if (now - lastFocusRescan < FOCUS_RESCAN_THROTTLE) return;
  lastFocusRescan = now;
  clearTimeout(focusTimer);
  focusTimer = setTimeout(() => {
    focusTimer = 0;
    void rescanExpanded();
  }, FOCUS_RESCAN_DELAY);
}

function onWindowFocus() {
  if (!state.root) return;
  if (grantPending) {
    // Grant Access + a real focus is the only automatic retry path.
    grantPending = false;
    state.blocked = new Set();
    permissionNotices.clear();
    permissionHintCache = null;
    lastFocusRescan = 0;
    clearTimeout(focusTimer);
    focusTimer = 0;
    void rescanExpanded();
    return;
  }
  scheduleFocusRescan();
}

/**
 * Open a root, load its first two levels, and fit the graph.
 * @param {{ rootId: string, path: string, name: string, lastOpenedAt: number }} root
 */
async function activateRoot(root) {
  const previous = state.root;
  // Opening a folder starts a fresh graph: drop any query so the input and
  // match count never describe the previous root.
  if (state.search || document.getElementById("search-input")?.value) {
    clearSearch();
  }
  busy = true;
  ui.setBusy(true);
  state.status = "Loading folder…";
  watchSignature = "";
  permissionHintCache = null;
  permissionNotices.clear();
  permissionDismissed.clear();
  grantPending = false;
  lastFocusRescan = 0;
  clearTimeout(focusTimer);
  focusTimer = 0;
  store.setRoot(root);
  store.setLoading(root.path, true);
  ops?.resetHistory();
  drag?.cancel();
  ui.hideContextMenu();
  graph?.setPlanHighlight(null);
  state.view = "graph";
  ui.setView("graph");
  renderStructure();

  const loaded = (await loadListing(root.path)).ok;
  if (!state.root || state.root.rootId !== root.rootId) {
    busy = false;
    ui.setBusy(false);
    return;
  }
  if (!loaded) {
    state.status = "Folder unavailable";
  } else {
    const folders = store.depthTwoFolders();
    for (const folder of folders) {
      store.setExpanded(folder.path, true);
      store.setLoading(folder.path, true);
    }
    state.status = "Scanning…";
    renderStructure();
    await mapLimit(folders, 8, async (folder) => {
      await loadListing(folder.path);
    });
    state.status = state.banner ? "Folder unavailable" : "Ready";
  }

  renderStructure({ fit: true });
  busy = false;
  ui.setBusy(false);

  if (previous && previous.rootId !== root.rootId) {
    invoke("close_root", { rootId: previous.rootId }).catch(() => {});
  }
}

async function openViaPicker() {
  if (!runtimeAvailable) {
    ui.showToast("The Tauri runtime is not available.", null, "error");
    return;
  }
  if (busy) return;
  busy = true;
  ui.setBusy(true);
  try {
    const info = await invoke("pick_folder");
    if (info) {
      await refreshRecents();
      await activateRoot(info);
    }
  } catch (error) {
    toastError(error);
  } finally {
    busy = false;
    ui.setBusy(false);
    renderChrome();
  }
}

/** @param {{ path: string }} entry */
async function openRecent(entry) {
  if (busy) return;
  busy = true;
  ui.setBusy(true);
  try {
    const info = await invoke("open_root", { path: entry.path });
    await refreshRecents();
    await activateRoot(info);
  } catch (error) {
    const friendly = format.friendlyError(error);
    ui.showToast(friendly.message, null, "error");
    await refreshRecents();
    if (state.root) renderChrome();
    else renderWelcomeState();
  } finally {
    busy = false;
    ui.setBusy(false);
    renderChrome();
  }
}

async function closeCurrentRoot() {
  const root = state.root;
  if (!root) return;
  try {
    await invoke("close_root", { rootId: root.rootId });
  } catch {
    // Closing is best-effort; the registry may already be gone.
  }
  store.clearRoot();
  graph?.clear();
  ops?.resetHistory();
  drag?.cancel();
  ui.hideContextMenu();
  graph?.setPlanHighlight(null);
  watchSignature = "";
  permissionHintCache = null;
  permissionNotices.clear();
  permissionDismissed.clear();
  grantPending = false;
  clearTimeout(focusTimer);
  focusTimer = 0;
  state.status = "Ready";
  ui.setSearchStatus("");
  const input = document.getElementById("search-input");
  if (input) input.value = "";
  await refreshRecents();
  renderWelcomeState();
}

/* ------------------------------------------------------------ navigation */

/**
 * Select a row, breadcrumb segment, or nothing.
 * @param {string | null} path
 * @param {{ focus?: boolean }} [options]
 */
function selectPath(path, options = {}) {
  if (!path) {
    clearSelection();
    return;
  }

  const node = store.nodeFor(path);
  if (!node) return;

  const unfolded = store.revealMatches([node]);
  store.selectOnly(path);
  if (unfolded) {
    renderStructure();
  } else {
    renderSelection();
  }
  if (options.focus) graph?.focusPath(path);
  loadDetails(path);
}

async function loadDetails(path) {
  const token = ++detailsToken;
  if (!state.root) return;
  state.detailsLoading = true;
  renderChrome();

  try {
    const details = await invoke("node_details", {
      rootId: state.root.rootId,
      path,
    });
    if (token !== detailsToken || state.selected !== path) return;
    store.setDetails(details);
  } catch (error) {
    if (token !== detailsToken || state.selected !== path) return;
    store.setDetailsError(format.friendlyError(error).message);
  }
  renderChrome();
}

async function toggleExpand(path, expanded) {
  const node = store.nodeFor(path);
  if (!node || !store.canExpand(node)) return;

  if (!expanded) {
    store.setExpanded(path, false);
    renderStructure();
    return;
  }

  store.setExpanded(path, true);
  if (state.listings.get(path)?.loaded) {
    renderStructure();
    return;
  }

  store.setLoading(path, true);
  state.status = "Scanning…";
  renderStructure();
  await loadListing(path);
  state.status = state.banner ? "Folder unavailable" : "Ready";
  renderStructure();
}

async function retryDirectory(path) {
  // An explicit retry is allowed even for a blocked (permission) directory.
  state.blocked.delete(path);
  store.setLoading(path, true);
  renderStructure();
  await loadListing(path, { force: true });
  state.status = state.banner ? "Folder unavailable" : "Ready";
  renderStructure();
  if (state.selected) loadDetails(state.selected);
}

/* --------------------------------------------------------------- search */

function searchSet() {
  return new Set(store.searchMatches().map((node) => node.path));
}

function scheduleSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(applySearch, SEARCH_DEBOUNCE);
}

function applySearch() {
  if (!state.root) return;
  const input = document.getElementById("search-input");
  const query = input?.value.trim() ?? "";
  store.setSearch(query);

  if (!query) {
    ui.setSearchStatus("");
    renderStructure();
    return;
  }

  store.revealMatches(store.searchMatches());
  renderStructure();

  const matches = store.searchMatches();
  if (matches.length > 0) {
    ui.setSearchStatus(String(matches.length));
    graph?.focusPath(matches[0].path);
    selectPath(matches[0].path);
  } else {
    ui.setSearchStatus("0");
  }
}

function refreshSearchStatus() {
  if (!state.search) {
    ui.setSearchStatus("");
    return;
  }
  const matches = store.searchMatches();
  ui.setSearchStatus(matches.length > 0 ? String(matches.length) : "0");
}

function clearSearch() {
  const input = document.getElementById("search-input");
  if (input) input.value = "";
  store.setSearch("");
  ui.setSearchStatus("");
  renderStructure();
}

/* --------------------------------------------------------------- actions */

async function revealSelected() {
  const node = selectedNode();
  if (!node || !state.root) return;
  try {
    await invoke("reveal", { rootId: state.root.rootId, path: node.path });
  } catch (error) {
    toastError(error);
  }
}

async function openSelected() {
  const node = selectedNode();
  if (!node || !state.root) return;
  try {
    await invoke("open_path", { rootId: state.root.rootId, path: node.path });
  } catch (error) {
    toastError(error);
  }
}

async function copySelectedPath() {
  const paths = store.selectedPaths();
  if (paths.length === 0) return;
  const text = paths.join("\n");
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    copyFallback(text);
  }
  ui.showToast(
    paths.length === 1
      ? "Path copied to the clipboard."
      : `${paths.length} paths copied to the clipboard.`,
  );
}

function copyFallback(text) {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "-1000px";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  try {
    document.execCommand("copy");
  } catch {
    // Nothing else to try without the clipboard permission.
  }
  area.remove();
}

/* ----------------------------------------------------------------- theme */

function readTheme() {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (THEME_ORDER.includes(stored)) return stored;
  } catch {
    // Storage can be unavailable in a hardened webview.
  }
  return "system";
}

function resolveTheme(theme) {
  if (theme === "system") return themeMedia.matches ? "dark" : "light";
  return theme;
}

function applyTheme(theme, persist = true) {
  state.theme = THEME_ORDER.includes(theme) ? theme : "system";
  state.resolvedTheme = resolveTheme(state.theme);
  document.documentElement.dataset.theme = state.resolvedTheme;
  document.documentElement.classList.toggle("theme-dark", state.resolvedTheme === "dark");
  if (persist) {
    try {
      localStorage.setItem(THEME_KEY, state.theme);
    } catch {
      // Non-fatal: the theme still applies for this session.
    }
  }
  renderChrome();
}

function cycleTheme() {
  const index = THEME_ORDER.indexOf(state.theme);
  applyTheme(THEME_ORDER[(index + 1) % THEME_ORDER.length]);
}

/* --------------------------------------------------------------- errors */

function handleRootError(error) {
  const friendly = format.friendlyError(error);
  if (!state.root) return;
  if (friendly.kind === "permission") {
    state.blocked.add(state.root.path);
    syncWatches();
    state.status = "Folder unavailable";
    void offerPermissionHint(state.root.path, friendly.message);
    return;
  }
  if (
    friendly.kind === "unknown-root" ||
    friendly.kind === "missing" ||
    friendly.kind === "outside"
  ) {
    state.banner = {
      kind: "missing",
      message:
        "This folder is no longer available. Locate it again, or close it to pick another.",
    };
    state.status = "Folder unavailable";
    ui.showBanner(state.banner, {
      onLocate: () => openViaPicker(),
      onClose: () => closeCurrentRoot(),
    });
    renderChrome();
    return;
  }
  ui.showToast(friendly.message, null, "error");
}

/** A non-root directory failed; pause automatic rescans and offer TCC help. */
function handleDirectoryError(dir, error) {
  const friendly = format.friendlyError(error);
  if (friendly.kind !== "permission" || !state.root) return;
  state.blocked.add(dir);
  syncWatches();
  void offerPermissionHint(dir, friendly.message);
}

async function requestPermissionHint() {
  const id = rootId();
  if (!id) return null;
  if (permissionHintCache && permissionHintCache.rootId === id) {
    return permissionHintCache.hint;
  }
  try {
    const hint = await invoke("permission_hint", { rootId: id });
    permissionHintCache = { rootId: id, hint: hint ?? null };
    return hint ?? null;
  } catch {
    return null;
  }
}

/**
 * Show the macOS Files-and-Folders hint once per area. Non-TCC permission
 * failures keep the existing toast.
 */
async function offerPermissionHint(dir, fallbackMessage) {
  const hint = await requestPermissionHint();
  if (!hint) {
    ui.showToast(fallbackMessage, null, "error");
    return;
  }
  if (permissionDismissed.has(hint.area) || permissionNotices.has(hint.area)) {
    return;
  }
  permissionNotices.add(hint.area);
  state.banner = {
    kind: "permission",
    area: hint.area,
    message: hint.message,
    actions: [
      {
        label: "Grant Access",
        primary: true,
        onClick: () => grantAccess(hint),
      },
      { label: "Dismiss", onClick: () => dismissPermission(hint) },
    ],
  };
  state.status = "Folder unavailable";
  renderChrome();
}

async function grantAccess(hint) {
  try {
    await invoke("open_privacy_settings");
  } catch (error) {
    toastError(error);
    return;
  }
  grantPending = true;
  state.banner = {
    kind: "permission",
    area: hint.area,
    message:
      "Grant FoldGraph access in System Settings, then click back into this window. FoldGraph retries once.",
    actions: [
      {
        label: "Dismiss",
        onClick: () => {
          state.banner = null;
          renderChrome();
        },
      },
    ],
  };
  renderChrome();
}

function dismissPermission(hint) {
  if (hint?.area) permissionDismissed.add(hint.area);
  state.banner = null;
  renderChrome();
}

function toastError(error) {
  const friendly = format.friendlyError(error);
  if (
    state.root &&
    (friendly.kind === "unknown-root" ||
      (friendly.kind === "missing" && state.selected === state.root.path))
  ) {
    handleRootError(error);
    return;
  }
  ui.showToast(friendly.message, null, "error");
}

/** Open the read-only journal sheet for the whole app. */
function openJournal() {
  if (!runtimeAvailable) {
    ui.showToast("The Tauri runtime is not available.", null, "error");
    return;
  }
  ui.showJournalSheet({ load: () => ops.journal() });
}

/* ----------------------------------------------------------------- events */

function wireEvents() {
  document.getElementById("btn-sidebar")?.addEventListener("click", () => {
    const app = document.getElementById("app");
    const hidden = app.dataset.sidebar === "hidden";
    app.dataset.sidebar = hidden ? "visible" : "hidden";
  });

  document.getElementById("btn-open")?.addEventListener("click", openViaPicker);
  document
    .getElementById("btn-open-welcome")
    ?.addEventListener("click", openViaPicker);

  document.getElementById("btn-files")?.addEventListener("click", () => {
    store.setShowFiles(!state.filters.showFiles);
    renderStructure();
    refreshSearchStatus();
  });

  document.getElementById("btn-hidden")?.addEventListener("click", () => {
    store.setShowHidden(!state.filters.showHidden);
    renderStructure();
    refreshSearchStatus();
  });

  document.getElementById("btn-theme")?.addEventListener("click", cycleTheme);

  document.getElementById("btn-inspector")?.addEventListener("click", () => {
    ui.showInspector(!ui.isInspectorOpen());
    renderChrome();
  });
  document
    .getElementById("btn-close-inspector")
    ?.addEventListener("click", () => {
      ui.showInspector(false);
      renderChrome();
    });

  document.getElementById("search-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
  });
  document
    .getElementById("search-input")
    ?.addEventListener("input", scheduleSearch);

  document
    .getElementById("btn-zoom-in")
    ?.addEventListener("click", () => graph?.zoomBy(1.2));
  document
    .getElementById("btn-zoom-out")
    ?.addEventListener("click", () => graph?.zoomBy(1 / 1.2));
  document.getElementById("btn-fit")?.addEventListener("click", () => graph?.fit());

  document.getElementById("btn-reveal")?.addEventListener("click", revealSelected);
  document
    .getElementById("btn-open-item")
    ?.addEventListener("click", openSelected);
  document.getElementById("btn-copy")?.addEventListener("click", copySelectedPath);
  document.getElementById("btn-undo")?.addEventListener("click", () => ops?.undo());
  document.getElementById("btn-redo")?.addEventListener("click", () => ops?.redo());
  document
    .getElementById("btn-journal")
    ?.addEventListener("click", () => openJournal());

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("focus", onWindowFocus);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) onWindowFocus();
  });
  window.addEventListener("unhandledrejection", (event) => {
    event.preventDefault();
    toastError(event.reason);
  });
  themeMedia.addEventListener("change", () => {
    if (state.theme === "system") applyTheme("system", false);
  });
}

function onKeyDown(event) {
  const meta = event.metaKey || event.ctrlKey;
  const target = event.target;
  const typing =
    target instanceof HTMLElement &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.isContentEditable);
  const key = event.key.toLowerCase();
  const modalOpen =
    document.getElementById("sheet-layer")?.hidden === false ||
    document.getElementById("progress-layer")?.hidden === false;

  if (event.key === "Escape") {
    if (modalOpen || state.editing) return;
    if (document.getElementById("context-menu")?.hidden === false) {
      ui.hideContextMenu();
      return;
    }
    if (typing) return;
    if (state.search) {
      clearSearch();
      document.getElementById("search-input")?.blur();
      return;
    }
    if (ui.isInspectorOpen()) {
      ui.showInspector(false);
      renderChrome();
      return;
    }
    if (state.selection.size > 0 || state.selected) clearSelection();
    return;
  }

  if (modalOpen || typing || state.editing) return;

  if (event.key === "F10" && event.shiftKey) {
    event.preventDefault();
    const path = state.selected;
    if (!path) return;
    const element =
      [...document.querySelectorAll(".file-row")].find(
        (candidate) => candidate.dataset.path === path,
      ) ??
      [...document.querySelectorAll(".dir-group")].find(
        (candidate) => candidate.dataset.path === path,
      )?.querySelector(".dir-group__header");
    const rect = element?.getBoundingClientRect?.() ?? {
      left: window.innerWidth / 2,
      top: window.innerHeight / 2,
      bottom: window.innerHeight / 2,
    };
    openContextMenu(path, {
      clientX: rect.left + 16,
      clientY: rect.bottom,
    });
    return;
  }

  if (meta && !event.shiftKey && key === "z") {
    event.preventDefault();
    ops?.undo();
    return;
  }
  if (
    (meta && event.shiftKey && key === "z") ||
    (event.ctrlKey && !event.metaKey && key === "y")
  ) {
    event.preventDefault();
    ops?.redo();
    return;
  }
  if (meta && event.shiftKey && key === "n") {
    event.preventDefault();
    startNewFolder();
    return;
  }
  if (meta && event.key === "0") {
    event.preventDefault();
    if (state.root) graph?.fit();
    return;
  }
  if (meta && key === "o") {
    event.preventDefault();
    openViaPicker();
    return;
  }
  if (meta && key === "f") {
    event.preventDefault();
    document.getElementById("search-input")?.focus();
    return;
  }
  if (meta && key === "i") {
    event.preventDefault();
    showInfo();
  }
}

/* --------------------------------------------------------------- helpers */

/**
 * Run an async task over items with bounded concurrency.
 * @template T
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T) => Promise<void>} task
 */
async function mapLimit(items, limit, task) {
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) {
        const index = next;
        next += 1;
        await task(items[index]);
      }
    },
  );
  await Promise.all(workers);
}

/*
 * Console helper: the pure layout function and the live store are inspectable
 * from the webview devtools without adding a second data path.
 */
window.foldgraph = {
  state,
  store,
  get graph() {
    return graph;
  },
  tree: () => store.buildTree(),
};

boot();
