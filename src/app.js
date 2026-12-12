/**
 * Boot, events, and the explicit render loop.
 *
 * Every filesystem fact comes from a Tauri command. This module decides what
 * to rebuild (structure) and what to update in place (selection, search,
 * pan/zoom), so typing in the search field never loses focus.
 */

import { createGraphView } from "./graph.js";
import * as format from "./format.js";
import * as store from "./store.js";
import * as ui from "./ui.js";

const THEME_KEY = "foldgraph.theme";
const THEME_ORDER = ["light", "dark", "system"];
const SEARCH_DEBOUNCE = 120;

const state = store.state;
const themeMedia = window.matchMedia("(prefers-color-scheme: dark)");

let graph = null;
let appVersion = "";
let busy = false;
let detailsToken = 0;
let searchTimer = 0;
let runtimeAvailable = false;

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
  wireEvents();
  applyTheme(readTheme(), false);

  renderChrome();
  renderWelcomeState();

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
    onSelect: (path) => selectPath(path),
    onToggleExpand: (path, expanded) => toggleExpand(path, expanded),
    onToggleFold: (path) => {
      store.toggleFolded(path);
      renderStructure();
    },
    onRetry: (path) => retryDirectory(path),
    onBackgroundClick: () => {
      if (state.selected) selectPath(null);
    },
    onZoomChange: (percent) => ui.renderZoom(percent),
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
  const selected = state.selected;
  const tree = store.buildTree();
  graph.render(tree, {
    selected,
    selectedAncestors: selected ? new Set(store.ancestorsOf(selected)) : new Set(),
    matches,
    query: state.search,
  });
  if (options.fit) graph.fit();
  renderChrome();
}

/** Update chrome around the graph without touching graph structure. */
function renderChrome() {
  const root = state.root;
  const node = selectedNode();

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

/* --------------------------------------------------------------- loading */

async function refreshRecents() {
  try {
    const recents = await invoke("recents");
    store.setRecents(recents ?? []);
  } catch {
    // Recents are best-effort; keep whatever we have.
  }
}

/**
 * Load one directory if it is not already loaded.
 * @param {string} dir
 * @returns {Promise<boolean>} success
 */
async function loadListing(dir) {
  const id = rootId();
  if (!id) return false;
  const existing = state.listings.get(dir);
  if (existing?.loaded) return true;

  store.setLoading(dir, true);
  try {
    const listing = await invoke("list_children", { rootId: id, dir });
    if (!state.root || state.root.rootId !== id) return false;
    store.setListing(dir, listing);
    if (dir === state.root.path) state.banner = null;
    return true;
  } catch (error) {
    if (!state.root || state.root.rootId !== id) return false;
    store.setListingError(dir, String(error));
    if (dir === state.root.path) {
      handleRootError(error);
    }
    return false;
  }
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
  store.setRoot(root);
  store.setLoading(root.path, true);
  state.view = "graph";
  ui.setView("graph");
  renderStructure();

  const loaded = await loadListing(root.path);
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
    store.select(null);
    graph?.applySelection(null, new Set());
    renderChrome();
    return;
  }

  const node = store.nodeFor(path);
  if (!node) return;

  const unfolded = store.revealMatches([node]);
  store.select(path);
  if (unfolded) {
    renderStructure();
  } else {
    graph?.applySelection(path, new Set(store.ancestorsOf(path)));
    renderChrome();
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
  store.setLoading(path, true);
  renderStructure();
  await loadListing(path);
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
  const node = selectedNode();
  if (!node) return;
  try {
    await navigator.clipboard.writeText(node.path);
  } catch {
    copyFallback(node.path);
  }
  ui.showToast("Path copied to the clipboard.");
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

/* ---------------------------------------------------------------- errors */

function handleRootError(error) {
  const friendly = format.friendlyError(error);
  if (!state.root) return;
  if (friendly.kind === "permission") {
    ui.showToast(friendly.message, null, "error");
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

  window.addEventListener("keydown", onKeyDown);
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
    (target.tagName === "INPUT" || target.tagName === "TEXTAREA");

  if (meta && event.key === "0") {
    event.preventDefault();
    if (state.root) graph?.fit();
    return;
  }
  if (meta && event.key.toLowerCase() === "o") {
    event.preventDefault();
    openViaPicker();
    return;
  }
  if (meta && event.key.toLowerCase() === "f") {
    event.preventDefault();
    document.getElementById("search-input")?.focus();
    return;
  }
  if (event.key === "Escape") {
    if (state.search) {
      clearSearch();
      document.getElementById("search-input")?.blur();
    } else if (!typing) {
      if (ui.isInspectorOpen()) {
        ui.showInspector(false);
        renderChrome();
      } else if (state.selected) {
        selectPath(null);
      }
    }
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
