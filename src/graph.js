/**
 * Graph layout, DOM rendering, edges, and the pan/zoom viewport.
 *
 * Layout is a pure function of the visible tree: post-order measurement,
 * top-down placement, one group card per directory, one row per visible child.
 * Structural changes rebuild the DOM; selection, search, and pan/zoom only
 * touch classes or the single transform on `#world`.
 */

import { fallbackIconUrl, iconSvg } from "./icons.js";
import { formatBytes, friendlyError, isPermissionError } from "./format.js";

export const COLUMN_WIDTH = 204;
export const COLUMN_PITCH = 290;
export const HEADER_HEIGHT = 28;
export const ROW_HEIGHT = 28;
export const GROUP_PADDING = 4;
export const SIBLING_GAP = 12;
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 2;
export const OVERVIEW_ZOOM = 0.5;
export const ROW_INSET = 4;

const ICON_CONCURRENCY = 8;

/**
 * The visible tree node shape produced by `store.buildTree`.
 * @typedef {object} GroupModel
 * @property {string} path
 * @property {any} node
 * @property {number} depth
 * @property {{ node: any, expanded: boolean }[]} rows
 * @property {any | null} listing
 * @property {boolean} folded
 * @property {boolean} loading
 * @property {string | null} error
 * @property {number} total
 * @property {boolean} truncated
 * @property {GroupModel[]} children
 */

/**
 * Measure and place the whole visible tree.
 * @param {GroupModel | null} tree
 * @param {{ kind: "rename" | "new", dir: string, path?: string } | null} [editing]
 */
export function computeLayout(tree, editing = null) {
  if (!tree) {
    return { width: 0, height: 0, groups: [], rows: [], edges: [] };
  }
  const measured = measure(tree, editing);
  const groups = [];
  const rows = [];
  const edges = [];
  place(measured, 0, 0, groups, rows, edges);

  let width = 0;
  let height = 0;
  for (const group of groups) {
    width = Math.max(width, group.x + COLUMN_WIDTH);
    height = Math.max(height, group.y + group.height);
  }
  return { width, height, groups, rows, edges };
}

function measure(group, editing) {
  const rows = group.rows.length;
  const note = noteFor(group);
  const editorSlot = editing?.kind === "new" && editing.dir === group.path;
  const slots = rows + (note ? 1 : 0) + (editorSlot ? 1 : 0);
  const ownHeight = group.folded
    ? HEADER_HEIGHT
    : HEADER_HEIGHT + GROUP_PADDING * 2 + slots * ROW_HEIGHT;

  const children = [];
  let subtreeHeight = ownHeight;
  if (!group.folded) {
    let previousBottom = 0;
    for (const child of group.children) {
      const childMeasure = measure(child, editing);
      const rowIndex = group.rows.findIndex((row) => row.node.path === child.path);
      const anchor = HEADER_HEIGHT + GROUP_PADDING + Math.max(rowIndex, 0) * ROW_HEIGHT;
      const top =
        children.length === 0 ? anchor : Math.max(anchor, previousBottom + SIBLING_GAP);
      childMeasure.relTop = top;
      previousBottom = top + childMeasure.subtreeHeight;
      subtreeHeight = Math.max(subtreeHeight, previousBottom);
      children.push(childMeasure);
    }
  }

  return { group, ownHeight, subtreeHeight, children, relTop: 0 };
}

function place(measured, x, y, groups, rows, edges) {
  const group = measured.group;
  groups.push({ ...group, x, y, width: COLUMN_WIDTH, height: measured.ownHeight });

  if (group.folded) return;

  group.rows.forEach((row, index) => {
    rows.push({
      node: row.node,
      dir: group.path,
      expanded: row.expanded,
      x: x + ROW_INSET,
      y: y + HEADER_HEIGHT + GROUP_PADDING + index * ROW_HEIGHT,
      width: COLUMN_WIDTH - ROW_INSET * 2,
      height: ROW_HEIGHT,
    });
  });

  for (const child of measured.children) {
    const rowIndex = group.rows.findIndex((row) => row.node.path === child.group.path);
    edges.push({
      from: group.path,
      childPath: child.group.path,
      x1: x + COLUMN_WIDTH - ROW_INSET,
      y1:
        y +
        HEADER_HEIGHT +
        GROUP_PADDING +
        Math.max(rowIndex, 0) * ROW_HEIGHT +
        ROW_HEIGHT / 2,
      x2: x + COLUMN_PITCH,
      y2: y + child.relTop + HEADER_HEIGHT / 2,
    });
    place(child, x + COLUMN_PITCH, y + child.relTop, groups, rows, edges);
  }
}

/**
 * A one-line state in place of rows: loading, empty, filtered, or an error.
 * @param {GroupModel} group
 */
export function noteFor(group) {
  if (group.error) {
    const friendly = friendlyError(group.error);
    return {
      kind: isPermissionError(group.error) ? "permission" : "error",
      text: isPermissionError(group.error) ? "Permission denied" : friendly.message,
      retry: true,
    };
  }
  if (!group.listing?.loaded) {
    if (group.loading) return { kind: "loading", text: "Loading…", retry: false };
    return { kind: "empty", text: "Not loaded", retry: true };
  }
  if (group.rows.length === 0) {
    if (group.total > 0) {
      return { kind: "filtered", text: "No items match the filters", retry: false };
    }
    return { kind: "empty", text: "Empty folder", retry: false };
  }
  return null;
}

/**
 * Create the graph view on the static shell.
 *
 * @param {object} options
 * @param {HTMLElement} options.viewport
 * @param {HTMLElement} options.world
 * @param {SVGElement} options.edgeLayer
 * @param {HTMLElement} options.groupsLayer
 * @param {(command: string, args?: object) => Promise<any>} options.invoke
 * @param {() => string | null} options.getRootId
 * @param {(path: string, event?: MouseEvent | KeyboardEvent) => void} options.onSelect
 * @param {(path: string, expanded: boolean) => void} options.onToggleExpand
 * @param {(path: string) => void} options.onToggleFold
 * @param {(dir: string) => void} options.onRetry
 * @param {() => void} options.onBackgroundClick
 * @param {(path: string) => void} [options.onRenameRequested]
 * @param {(path: string, value: string) => void} [options.onRenameCommit]
 * @param {() => void} [options.onRenameCancel]
 * @param {(dir: string, value: string) => void} [options.onNewFolderCommit]
 * @param {() => void} [options.onNewFolderCancel]
 * @param {(path: string, event: MouseEvent) => void} [options.onContextMenu]
 * @param {(percent: number) => void} [options.onZoomChange]
 */
export function createGraphView(options) {
  const {
    viewport,
    world,
    edgeLayer,
    groupsLayer,
    invoke,
    getRootId,
    onSelect,
    onToggleExpand,
    onToggleFold,
    onRetry,
    onBackgroundClick,
    onRenameRequested,
    onRenameCommit,
    onRenameCancel,
    onNewFolderCommit,
    onNewFolderCancel,
    onContextMenu,
    onZoomChange,
  } = options;

  let layout = { width: 0, height: 0, groups: [], rows: [], edges: [] };
  let scale = 1;
  let pan = { x: 44, y: 40 };
  let isPanning = false;
  let panStart = { x: 0, y: 0 };
  let moved = false;

  /** @type {Map<string, HTMLElement>} */
  const rowElements = new Map();
  /** @type {Map<string, HTMLElement>} */
  const groupElements = new Map();
  /** @type {{ path: SVGPathElement, dot: SVGCircleElement, childPath: string }[]} */
  let edgeElements = [];
  let selectedPath = null;
  let selectedPaths = new Set();
  let selectedAncestors = new Set();
  let editing = null;
  let matchPaths = new Set();
  let searchQuery = "";
  let planSources = new Set();
  let planDestinations = new Set();

  // Icon loading: bounded concurrency, one cache, fallbacks never break a row.
  const iconCache = new Map();
  const iconFailed = new Set();
  /** @type {Map<string, Set<HTMLImageElement>>} */
  const iconWaiters = new Map();
  const iconQueue = [];
  const iconQueued = new Set();
  let iconActive = 0;

  function requestIcon(path, image, isFolder) {
    const cached = iconCache.get(path);
    if (cached) {
      image.src = cached;
      return;
    }
    image.src = fallbackIconUrl(isFolder);
    if (iconFailed.has(path)) return;
    let waiters = iconWaiters.get(path);
    if (!waiters) {
      waiters = new Set();
      iconWaiters.set(path, waiters);
    }
    waiters.add(image);
    if (!iconQueued.has(path)) {
      iconQueued.add(path);
      iconQueue.push(path);
      pumpIcons();
    }
  }

  function pumpIcons() {
    while (iconActive < ICON_CONCURRENCY && iconQueue.length > 0) {
      const path = iconQueue.shift();
      iconQueued.delete(path);
      const rootId = getRootId();
      if (!rootId) continue;
      iconActive += 1;
      invoke("get_icon", { rootId, path })
        .then((url) => {
          if (typeof url !== "string" || !url.startsWith("data:")) return;
          iconCache.set(path, url);
          for (const image of iconWaiters.get(path) ?? []) image.src = url;
        })
        .catch(() => {
          // Keep the inline fallback and remember the failure so a structural
          // rebuild does not queue the same doomed request again.
          iconFailed.add(path);
        })
        .finally(() => {
          iconWaiters.delete(path);
          iconActive -= 1;
          pumpIcons();
        });
    }
  }

  function onPointerDown(event) {
    if (event.button !== 0) return;
    if (event.target.closest(".dir-group, button, a, input, .welcome, .banner")) return;
    isPanning = true;
    moved = false;
    panStart = { x: event.clientX - pan.x, y: event.clientY - pan.y };
    viewport.classList.add("is-panning");
    try {
      viewport.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic pointers and some webviews refuse capture; panning still works.
    }
  }

  function onPointerMove(event) {
    if (!isPanning) return;
    const nextX = event.clientX - panStart.x;
    const nextY = event.clientY - panStart.y;
    if (Math.abs(nextX - pan.x) > 2 || Math.abs(nextY - pan.y) > 2) moved = true;
    pan = { x: nextX, y: nextY };
    applyTransform();
  }

  function onPointerUp(event) {
    if (!isPanning) return;
    isPanning = false;
    viewport.classList.remove("is-panning");
    try {
      viewport.releasePointerCapture?.(event.pointerId);
    } catch {
      // Capture is released implicitly after pointerup in most engines.
    }
    if (!moved) onBackgroundClick();
  }

  function onWheel(event) {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      const factor = Math.exp(-event.deltaY * 0.0025);
      zoomAt(event.clientX, event.clientY, factor);
      return;
    }
    event.preventDefault();
    pan = { x: pan.x - event.deltaX, y: pan.y - event.deltaY };
    applyTransform();
  }

  function zoomAt(clientX, clientY, factor) {
    const rect = viewport.getBoundingClientRect();
    const pointX = clientX - rect.left;
    const pointY = clientY - rect.top;
    const next = clampScale(scale * factor);
    if (next === scale) return;
    pan = {
      x: pointX - ((pointX - pan.x) * next) / scale,
      y: pointY - ((pointY - pan.y) * next) / scale,
    };
    scale = next;
    applyTransform();
  }

  function clampScale(value) {
    return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
  }

  function applyTransform() {
    world.style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${scale})`;
    world.classList.toggle("is-overview", scale < OVERVIEW_ZOOM);
    onZoomChange?.(Math.round(scale * 100));
  }

  function fit() {
    const rect = viewport.getBoundingClientRect();
    const width = Math.max(layout.width, 1);
    const height = Math.max(layout.height, 1);
    const padding = 56;
    const fitScale = Math.min(
      1,
      (rect.width - padding * 2) / width,
      (rect.height - padding * 2) / height,
    );
    scale = clampScale(fitScale);
    pan = {
      x: (rect.width - width * scale) / 2,
      y: (rect.height - height * scale) / 2,
    };
    applyTransform();
  }

  function zoomBy(factor) {
    const rect = viewport.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, factor);
  }

  function focusPath(path) {
    const row = layout.rows.find((entry) => entry.node.path === path);
    const group = layout.groups.find((entry) => entry.path === path);
    if (!row && !group) return false;
    const centerX = row ? row.x + row.width / 2 : group.x + COLUMN_WIDTH / 2;
    const centerY = row
      ? row.y + ROW_HEIGHT / 2
      : group.y + HEADER_HEIGHT / 2;
    const rect = viewport.getBoundingClientRect();
    pan = {
      x: rect.width / 2 - centerX * scale,
      y: rect.height / 2 - centerY * scale,
    };
    applyTransform();
    return true;
  }

  function render(tree, renderOptions = {}) {
    layout = computeLayout(tree, renderOptions.editing ?? null);
    // A structural rerender replaces any inline editor; mark the old input so
    // its blur handler does not turn the rebuild into an accidental commit.
    for (const input of groupsLayer.querySelectorAll(".inline-editor")) {
      input.dataset.detached = "true";
    }
    selectedPaths =
      renderOptions.selection instanceof Set
        ? new Set(renderOptions.selection)
        : new Set(renderOptions.selection ?? []);
    selectedPath =
      renderOptions.primary !== undefined
        ? renderOptions.primary
        : selectedPath;
    selectedAncestors = renderOptions.selectedAncestors ?? selectedAncestors;
    editing = renderOptions.editing ?? null;
    matchPaths = renderOptions.matches ?? matchPaths;
    searchQuery = renderOptions.query ?? searchQuery;

    world.style.width = `${Math.max(layout.width, 1)}px`;
    world.style.height = `${Math.max(layout.height, 1)}px`;
    edgeLayer.setAttribute("width", String(Math.max(layout.width, 1)));
    edgeLayer.setAttribute("height", String(Math.max(layout.height, 1)));
    edgeLayer.setAttribute("viewBox", `0 0 ${Math.max(layout.width, 1)} ${Math.max(layout.height, 1)}`);

    rowElements.clear();
    groupElements.clear();

    const groupFragment = document.createDocumentFragment();
    for (const group of layout.groups) {
      const element = buildGroupElement(group);
      groupElements.set(group.path, element);
      groupFragment.appendChild(element);
    }
    groupsLayer.replaceChildren(groupFragment);

    const edgeFragment = document.createDocumentFragment();
    edgeElements = [];
    for (const edge of layout.edges) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      const control = (edge.x2 - edge.x1) * 0.5;
      path.setAttribute(
        "d",
        `M ${edge.x1} ${edge.y1} C ${edge.x1 + control} ${edge.y1}, ${edge.x2 - control} ${edge.y2}, ${edge.x2} ${edge.y2}`,
      );
      path.setAttribute("class", "edge");

      const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      dot.setAttribute("cx", String(edge.x1));
      dot.setAttribute("cy", String(edge.y1));
      dot.setAttribute("r", "2.2");
      dot.setAttribute("class", "edge-dot");

      edgeFragment.appendChild(path);
      edgeFragment.appendChild(dot);
      edgeElements.push({ path, dot, childPath: edge.childPath });
    }
    edgeLayer.replaceChildren(edgeFragment);

    applySelection(selectedPaths, selectedPath, selectedAncestors);
    applySearch(searchQuery, matchPaths);
    applyPlanHighlight();
    applyTransform();
  }

  function buildGroupElement(group) {
    const section = document.createElement("section");
    section.className = "dir-group";
    if (group.folded) section.classList.add("is-folded");
    section.dataset.path = group.path;
    section.dataset.dropPath = group.path;
    section.style.left = `${group.x}px`;
    section.style.top = `${group.y}px`;
    section.style.width = `${COLUMN_WIDTH}px`;

    const header = document.createElement("header");
    header.className = "dir-group__header";
    header.tabIndex = 0;
    header.setAttribute("role", "treeitem");
    header.setAttribute("aria-label", group.node.name);

    const title = document.createElement("div");
    title.className = "dir-group__title";
    const icon = document.createElement("img");
    icon.className = "node-icon";
    icon.alt = "";
    icon.draggable = false;
    icon.width = 14;
    icon.height = 14;
    requestIcon(group.path, icon, true);
    if (editing?.kind === "rename" && editing.path === group.path) {
      title.append(
        icon,
        buildEditor({
          kind: "rename",
          value: editing.value ?? group.node.name,
          error: editing.error,
          onCommit: (value) => onRenameCommit?.(group.path, value),
          onCancel: () => onRenameCancel?.(),
        }),
      );
    } else {
      const name = document.createElement("span");
      name.className = "dir-group__name";
      name.textContent = group.node.name;
      name.title = group.path;
      title.append(icon, name);
    }

    const meta = document.createElement("div");
    meta.className = "dir-group__meta";
    const count = document.createElement("span");
    count.className = "dir-group__count";
    count.textContent = group.loading && !group.listing?.loaded ? "…" : String(group.total);
    count.title = `${group.total} items`;
    if (group.truncated) count.classList.add("is-truncated");

    const fold = document.createElement("button");
    fold.type = "button";
    fold.className = "icon-button icon-button--tiny dir-group__fold";
    fold.setAttribute("aria-label", group.folded ? `Expand ${group.node.name}` : `Minimize ${group.node.name}`);
    fold.title = group.folded ? "Expand group" : "Minimize group";
    fold.innerHTML = iconSvg(group.folded ? "unfold-more" : "minus", 14);
    fold.addEventListener("click", (event) => {
      event.stopPropagation();
      onToggleFold(group.path);
    });
    meta.append(count, fold);
    header.append(title, meta);

    header.addEventListener("click", (event) => {
      if (event.target.closest("button, input")) return;
      onSelect(group.path, event);
    });
    header.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onSelect(group.path, event);
      } else if (event.key === "F2") {
        event.preventDefault();
        onRenameRequested?.(group.path);
      }
    });
    header.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onContextMenu?.(group.path, event);
    });
    section.addEventListener("contextmenu", (event) => {
      if (event.target.closest(".file-row")) return;
      event.preventDefault();
      onContextMenu?.(group.path, event);
    });

    section.appendChild(header);

    const body = document.createElement("div");
    body.className = "dir-group__body";
    for (const row of group.rows) body.appendChild(buildRowElement(row, group));
    if (editing?.kind === "new" && editing.dir === group.path) {
      body.appendChild(buildNewFolderRow(group));
    }
    const note = noteFor(group);
    if (note) body.appendChild(buildNoteElement(note, group));
    section.appendChild(body);

    if (selectedPaths.has(group.path)) section.classList.add("is-selected");
    if (group.path === selectedPath) section.classList.add("is-primary");
    return section;
  }

  /**
   * A row-shaped inline editor for rename and new folder. The input lives in
   * the rebuilt DOM; a structural rerender recreates and refocuses it.
   */
  function buildEditor({ kind, value, error, onCommit, onCancel }) {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "inline-editor";
    input.value = value ?? "";
    input.spellcheck = false;
    input.autocomplete = "off";
    if (error) {
      input.classList.add("is-invalid");
      input.title = error;
    }
    input.setAttribute("aria-label", kind === "new" ? "New folder name" : "Name");
    let finished = false;

    const finish = (commit) => {
      if (finished) return;
      finished = true;
      if (input.dataset.detached === "true") return;
      const next = input.value;
      if (commit && next !== value) onCommit(next);
      else if (commit) onCancel();
      else onCancel();
    };

    input.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Enter") {
        event.preventDefault();
        finish(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
      }
    });
    input.addEventListener("blur", () => finish(true));
    input.addEventListener("pointerdown", (event) => event.stopPropagation());
    input.addEventListener("click", (event) => event.stopPropagation());
    input.addEventListener("dblclick", (event) => event.stopPropagation());

    requestAnimationFrame(() => {
      if (!input.isConnected) return;
      input.focus();
      input.select();
    });
    return input;
  }

  function buildNewFolderRow(group) {
    const row = document.createElement("div");
    row.className = "file-row file-row--editor";
    const image = document.createElement("img");
    image.className = "node-icon";
    image.alt = "";
    image.draggable = false;
    image.width = 15;
    image.height = 15;
    image.src = fallbackIconUrl(true);
    const input = buildEditor({
      kind: "new",
      value: editing?.value ?? "",
      onCommit: (value) => onNewFolderCommit?.(group.path, value),
      onCancel: () => onNewFolderCancel?.(),
    });
    row.append(image, input);
    return row;
  }

  function buildRowElement(row, group) {
    const node = row.node;
    const element = document.createElement("div");
    element.className = "file-row";
    element.dataset.path = node.path;
    element.tabIndex = 0;
    element.setAttribute("role", "treeitem");
    element.setAttribute("aria-label", node.name);
    if (node.kind === "folder") element.classList.add("is-folder");
    if (node.kind === "folder") element.dataset.dropPath = node.path;
    if (row.expanded) element.classList.add("is-expanded");

    const lead = document.createElement("div");
    lead.className = "file-row__lead";
    const image = document.createElement("img");
    image.className = "node-icon";
    image.alt = "";
    image.draggable = false;
    image.width = 15;
    image.height = 15;
    requestIcon(node.path, image, node.kind === "folder");
    if (editing?.kind === "rename" && editing.path === node.path) {
      lead.append(
        image,
        buildEditor({
          kind: "rename",
          value: editing.value ?? node.name,
          error: editing.error,
          onCommit: (value) => onRenameCommit?.(node.path, value),
          onCancel: () => onRenameCancel?.(),
        }),
      );
    } else {
      const name = document.createElement("span");
      name.className = "file-row__name";
      name.textContent = node.name;
      name.title = `${node.name}\n${node.path}`;
      lead.append(image, name);
    }

    const tail = document.createElement("div");
    tail.className = "file-row__tail";
    const badges = document.createElement("div");
    badges.className = "file-row__badges";
    addBadges(badges, node);
    tail.appendChild(badges);

    if (node.kind === "folder" && !node.isSymlink && !node.isPackage) {
      const chevron = document.createElement("button");
      chevron.type = "button";
      chevron.className = "icon-button icon-button--tiny file-row__chevron";
      chevron.setAttribute(
        "aria-label",
        row.expanded ? `Collapse ${node.name}` : `Expand ${node.name}`,
      );
      chevron.title = row.expanded ? "Collapse" : "Expand";
      chevron.innerHTML = iconSvg("chevron-right", 14);
      chevron.addEventListener("click", (event) => {
        event.stopPropagation();
        onToggleExpand(node.path, !row.expanded);
      });
      tail.appendChild(chevron);
    }

    element.append(lead, tail);
    element.addEventListener("click", (event) => {
      if (event.target.closest("button, input")) return;
      onSelect(node.path, event);
    });
    element.addEventListener("dblclick", (event) => {
      if (event.target.closest("button, input")) return;
      if (node.kind === "folder" && !node.isSymlink && !node.isPackage) {
        onToggleExpand(node.path, !row.expanded);
      }
    });
    element.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onContextMenu?.(node.path, event);
    });
    element.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        onSelect(node.path, event);
        onRenameRequested?.(node.path);
      } else if (event.key === " ") {
        event.preventDefault();
        onSelect(node.path, event);
      } else if (event.key === "F2") {
        event.preventDefault();
        onRenameRequested?.(node.path);
      }
    });

    rowElements.set(node.path, element);
    if (selectedPaths.has(node.path)) element.classList.add("is-selected");
    if (node.path === selectedPath) element.classList.add("is-primary");
    return element;
  }

  function buildNoteElement(note, group) {
    const element = document.createElement("div");
    element.className = `group-note group-note--${note.kind}`;
    element.setAttribute("role", "note");

    const glyph = document.createElement("span");
    glyph.className = "group-note__icon";
    glyph.innerHTML = iconSvg(
      note.kind === "permission" ? "lock" : note.kind === "loading" ? "spinner" : "folder-open",
      13,
    );
    if (note.kind === "loading") glyph.classList.add("is-spinning");

    const text = document.createElement("span");
    text.className = "group-note__text";
    text.textContent = note.text;
    text.title = note.kind === "error" || note.kind === "permission" ? group.error ?? note.text : note.text;

    element.append(glyph, text);

    if (note.retry) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "icon-button icon-button--tiny group-note__retry";
      retry.setAttribute("aria-label", `Retry loading ${group.node.name}`);
      retry.title = "Retry";
      retry.innerHTML = iconSvg("refresh", 13);
      retry.addEventListener("click", (event) => {
        event.stopPropagation();
        onRetry(group.path);
      });
      element.appendChild(retry);
    }

    return element;
  }

  function addBadges(container, node) {
    const add = (name, label) => {
      const badge = document.createElement("span");
      badge.className = `badge badge--${name}`;
      badge.title = label;
      badge.setAttribute("aria-label", label);
      badge.innerHTML = iconSvg(name === "symlink" ? "link" : name, 12);
      container.appendChild(badge);
    };

    if (node.isSymlink) add("symlink", "Symbolic link");
    if (node.isPackage) add("package", "Package");
    if (node.isHidden) add("hidden", "Hidden");
    if (isPermissionError(node.error)) add("lock", "Permission denied");
    if (node.name.endsWith(".icloud")) add("cloud", "Cloud placeholder");
  }

  function applySelection(
    paths,
    primary = selectedPath,
    ancestors = selectedPath ? selectedAncestors : new Set(),
  ) {
    selectedPaths =
      paths instanceof Set ? new Set(paths) : new Set(paths ?? []);
    selectedPath = primary ?? null;
    selectedAncestors = ancestors instanceof Set ? ancestors : new Set(ancestors ?? []);
    for (const [rowPath, element] of rowElements) {
      element.classList.toggle("is-selected", selectedPaths.has(rowPath));
      element.classList.toggle("is-primary", rowPath === selectedPath);
    }
    for (const [groupPath, element] of groupElements) {
      element.classList.toggle("is-selected", selectedPaths.has(groupPath));
      element.classList.toggle("is-primary", groupPath === selectedPath);
    }
    for (const edge of edgeElements) {
      const active = Boolean(selectedPath) && selectedAncestors.has(edge.childPath);
      edge.path.classList.toggle("is-active", active);
      edge.dot.classList.toggle("is-active", active);
    }
  }

  function applySearch(query, matches = new Set()) {
    searchQuery = query ?? "";
    matchPaths = matches instanceof Set ? matches : new Set(matches ?? []);
    for (const [path, element] of rowElements) {
      element.classList.toggle("is-match", matchPaths.has(path));
      element.classList.toggle("is-dimmed", Boolean(searchQuery) && !matchPaths.has(path));
    }
  }

  /**
   * Ring the source and destination nodes of one Plan Sheet row. Only visible
   * nodes are marked, and a structural render reapplies the same sets; nothing
   * here changes selection, folding, or expansion.
   * @param {{ sources?: string[], destinations?: string[] } | null} highlight
   */
  function setPlanHighlight(highlight) {
    planSources = new Set(highlight?.sources ?? []);
    planDestinations = new Set(highlight?.destinations ?? []);
    applyPlanHighlight();
  }

  function applyPlanHighlight() {
    for (const [path, element] of rowElements) {
      element.classList.toggle("is-plan-source", planSources.has(path));
      element.classList.toggle("is-plan-destination", planDestinations.has(path));
    }
    for (const [path, element] of groupElements) {
      element.classList.toggle("is-plan-source", planSources.has(path));
      element.classList.toggle("is-plan-destination", planDestinations.has(path));
    }
  }

  function clear() {
    layout = { width: 0, height: 0, groups: [], rows: [], edges: [] };
    rowElements.clear();
    groupElements.clear();
    edgeElements = [];
    planSources = new Set();
    planDestinations = new Set();
    groupsLayer.replaceChildren();
    edgeLayer.replaceChildren();
  }

  viewport.addEventListener("pointerdown", onPointerDown);
  viewport.addEventListener("pointermove", onPointerMove);
  viewport.addEventListener("pointerup", onPointerUp);
  viewport.addEventListener("pointercancel", onPointerUp);
  viewport.addEventListener("wheel", onWheel, { passive: false });

  return {
    render,
    clear,
    fit,
    zoomBy,
    focusPath,
    applySelection,
    applySearch,
    setPlanHighlight,
    requestIcon,
    getZoom: () => scale,
    getBounds: () => ({ width: layout.width, height: layout.height }),
    hasPath: (path) => rowElements.has(path) || groupElements.has(path),
    destroy() {
      viewport.removeEventListener("pointerdown", onPointerDown);
      viewport.removeEventListener("pointermove", onPointerMove);
      viewport.removeEventListener("pointerup", onPointerUp);
      viewport.removeEventListener("pointercancel", onPointerUp);
      viewport.removeEventListener("wheel", onWheel);
    },
  };
}

/**
 * A short, inspectable description of a node row. Used by the console helper
 * and as a sanity check that layout input stays plain data.
 * @param {any} row
 */
export function rowSummary(row) {
  const size = row.node.size == null ? "" : ` · ${formatBytes(row.node.size)}`;
  return `${row.node.name}${size}`;
}
