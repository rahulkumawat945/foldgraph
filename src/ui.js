/**
 * Explicit render functions for the static shell: toolbar state, welcome,
 * sidebar, breadcrumb, inspector, banner, zoom label, and toast.
 *
 * Views read the snapshot they are given; they never mutate the store.
 */

import { iconSvg } from "./icons.js";
import {
  baseName,
  formatBytes,
  formatDate,
  kindLabel,
  plural,
} from "./format.js";

const PLATFORM_NAMES = {
  macos: "macOS",
  windows: "Windows",
  linux: "Linux",
  web: "Web",
};

const OPERATION_LABELS = {
  move: "Move",
  copy: "Copy",
  rename: "Rename",
  mkdir: "New folder",
  trash: "Move to Trash",
};

const CONFLICT_LABELS = {
  exists: "Already exists",
  caseOnly: "Case-only rename",
  crossVolume: "Cross-volume",
  invalidName: "Invalid name",
};

let toastTimer = null;

/** Platform key used for CSS hooks such as the macOS overlay title bar. */
export function platformKey() {
  const agent = navigator.userAgent;
  if (/Mac/i.test(agent)) return "macos";
  if (/Win/i.test(agent)) return "windows";
  if (/Linux/i.test(agent)) return "linux";
  return "web";
}

/** Human-readable platform name. */
export function platformName() {
  return PLATFORM_NAMES[platformKey()] ?? PLATFORM_NAMES.web;
}

/** Replace every `[data-icon]` placeholder with its static inline SVG. */
export function hydrateIcons() {
  for (const node of document.querySelectorAll("[data-icon]")) {
    const name = node.dataset.icon;
    if (!name) continue;
    const size = Number(node.dataset.iconSize) || 16;
    node.innerHTML = iconSvg(name, size);
  }
}

/**
 * Switch between the welcome and graph layouts.
 * @param {"welcome" | "graph"} view
 */
export function setView(view) {
  const app = document.getElementById("app");
  if (app) app.dataset.view = view;
  const welcome = document.getElementById("welcome");
  if (welcome) welcome.hidden = view !== "welcome";
  if (view === "welcome") showInspector(false);
}

/**
 * Update toolbar controls from the current snapshot.
 * @param {object} options
 */
export function renderToolbar(options) {
  const {
    hasRoot,
    showFiles,
    showHidden,
    theme,
    inspectorOpen,
    busy,
  } = options;

  const files = document.getElementById("btn-files");
  if (files) {
    files.disabled = !hasRoot;
    files.setAttribute("aria-pressed", String(Boolean(showFiles)));
    files.classList.toggle("is-active", Boolean(showFiles));
    files.title = showFiles ? "Hide files" : "Show files";
  }

  const hidden = document.getElementById("btn-hidden");
  if (hidden) {
    hidden.disabled = !hasRoot;
    hidden.setAttribute("aria-pressed", String(Boolean(showHidden)));
    hidden.classList.toggle("is-active", Boolean(showHidden));
    hidden.title = showHidden ? "Hide hidden items" : "Show hidden items";
  }

  const themeButton = document.getElementById("btn-theme");
  if (themeButton) {
    const iconName = theme === "light" ? "sun" : theme === "dark" ? "moon" : "contrast";
    themeButton.innerHTML = iconSvg(iconName, 15);
    themeButton.title =
      theme === "light"
        ? "Appearance: Light. Switch to dark"
        : theme === "dark"
          ? "Appearance: Dark. Switch to system"
          : "Appearance: System. Switch to light";
  }

  const inspector = document.getElementById("btn-inspector");
  if (inspector) {
    inspector.classList.toggle("is-active", Boolean(inspectorOpen));
    inspector.setAttribute("aria-pressed", String(Boolean(inspectorOpen)));
  }

  const search = document.getElementById("search-input");
  if (search) {
    search.disabled = !hasRoot;
    search.placeholder = hasRoot ? "Search" : "Open a folder to search";
  }

  const open = document.getElementById("btn-open");
  if (open) open.disabled = Boolean(busy);
  const welcomeOpen = document.getElementById("btn-open-welcome");
  if (welcomeOpen) welcomeOpen.disabled = Boolean(busy) || options.runtimeAvailable === false;
}

/**
 * Render the welcome state's recents list.
 * @param {object} options
 */
export function renderWelcome(options) {
  const { recents, onOpen, onRecent, runtimeAvailable } = options;
  const list = document.getElementById("welcome-recents");
  if (!list) return;
  list.replaceChildren();

  const openButton = document.getElementById("btn-open-welcome");
  if (openButton) openButton.disabled = runtimeAvailable === false;

  const note = document.getElementById("welcome-runtime");
  if (note) {
    note.hidden = runtimeAvailable !== false;
    note.textContent = runtimeAvailable === false
      ? "The Tauri runtime is not available, so this preview cannot read folders."
      : "";
  }

  if (!recents || recents.length === 0) {
    const empty = document.createElement("p");
    empty.className = "welcome__empty";
    empty.textContent = "Folders you open will appear here.";
    list.appendChild(empty);
    return;
  }

  const heading = document.createElement("h2");
  heading.className = "welcome__recents-title";
  heading.textContent = "Recent folders";
  list.appendChild(heading);

  for (const root of recents.slice(0, 6)) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "welcome-recent";
    button.title = root.path;
    const icon = document.createElement("span");
    icon.className = "welcome-recent__icon";
    icon.innerHTML = iconSvg("folder", 16);
    const label = document.createElement("span");
    label.className = "welcome-recent__label";
    label.textContent = root.name;
    const path = document.createElement("span");
    path.className = "welcome-recent__path";
    path.textContent = root.path;
    button.append(icon, label, path);
    button.addEventListener("click", () => onRecent(root));
    list.appendChild(button);
  }

  const browse = document.createElement("button");
  browse.type = "button";
  browse.className = "welcome-recent welcome-recent--browse";
  browse.innerHTML = `${iconSvg("folder-open", 16)}<span class="welcome-recent__label">Choose another folder…</span>`;
  browse.addEventListener("click", onOpen);
  list.appendChild(browse);
}

/**
 * Render the floating sidebar.
 * @param {object} options
 */
export function renderSidebar(options) {
  const { root, recents, stats, version, status, onRoot, onRecent, onOpen } = options;
  const location = document.getElementById("sidebar-location");
  const recentList = document.getElementById("sidebar-recents");
  const footer = document.getElementById("sidebar-footer");

  if (location) {
    location.replaceChildren();
    if (root) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "sidebar-item sidebar-item--root";
      button.title = root.path;
      button.dataset.dropPath = root.path;
      button.innerHTML = `${iconSvg("folder-open", 16)}<span class="sidebar-item__label"></span>`;
      button.querySelector(".sidebar-item__label").textContent = root.name;
      button.addEventListener("click", () => onRoot(root.path));
      location.appendChild(button);
    } else {
      const empty = document.createElement("p");
      empty.className = "sidebar__empty";
      empty.textContent = "No folder open.";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "sidebar-item sidebar-item--action";
      button.innerHTML = `${iconSvg("folder", 16)}<span class="sidebar-item__label">Open Folder…</span>`;
      button.addEventListener("click", onOpen);
      location.append(empty, button);
    }
  }

  if (recentList) {
    recentList.replaceChildren();
    const items = (recents ?? []).filter((entry) => entry.path !== root?.path);
    if (items.length === 0) {
      const empty = document.createElement("p");
      empty.className = "sidebar__empty";
      empty.textContent = root ? "No other recent folders." : "No recent folders.";
      recentList.appendChild(empty);
    } else {
      for (const entry of items) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "sidebar-item";
        button.title = entry.path;
        button.innerHTML = `${iconSvg("folder", 15)}<span class="sidebar-item__label"></span>`;
        button.querySelector(".sidebar-item__label").textContent = entry.name;
        button.addEventListener("click", () => onRecent(entry));
        recentList.appendChild(button);
      }
    }
  }

  if (footer) {
    footer.replaceChildren();
    const statusLine = document.createElement("span");
    statusLine.className = "sidebar-footer__status";
    statusLine.textContent = status || "Ready";
    footer.appendChild(statusLine);

    if (root) {
      const counts = document.createElement("span");
      counts.className = "sidebar-footer__counts";
      counts.textContent = `${plural(stats.total, "item")} · ${plural(stats.folders, "folder")} loaded`;
      footer.appendChild(counts);

      const path = document.createElement("span");
      path.className = "sidebar-footer__path";
      path.textContent = root.path;
      path.title = root.path;
      footer.appendChild(path);
    }

    if (version) {
      const versionLine = document.createElement("span");
      versionLine.className = "sidebar-footer__version";
      versionLine.textContent = `FoldGraph ${version}`;
      footer.appendChild(versionLine);
    }
  }
}

/**
 * Render the toolbar breadcrumb.
 * @param {{ name: string, path: string }[]} segments
 * @param {(path: string) => void} onNavigate
 */
export function renderBreadcrumb(segments, onNavigate) {
  const list = document.getElementById("breadcrumb-list");
  if (!list) return;
  list.replaceChildren();

  if (!segments || segments.length === 0) {
    const item = document.createElement("li");
    const label = document.createElement("span");
    label.className = "breadcrumb__current";
    label.textContent = "No folder open";
    item.appendChild(label);
    list.appendChild(item);
    return;
  }

  segments.forEach((segment, index) => {
    const item = document.createElement("li");
    item.className = "breadcrumb__item";
    const last = index === segments.length - 1;
    if (last) {
      const current = document.createElement("span");
      current.className = "breadcrumb__current";
      current.textContent = segment.name;
      current.title = segment.path;
      current.dataset.dropPath = segment.path;
      item.appendChild(current);
    } else {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "breadcrumb__link";
      button.textContent = segment.name;
      button.title = segment.path;
      button.dataset.dropPath = segment.path;
      button.addEventListener("click", () => onNavigate(segment.path));
      const chevron = document.createElement("span");
      chevron.className = "breadcrumb__chevron";
      chevron.innerHTML = iconSvg("chevron-right", 13);
      item.append(button, chevron);
    }
    list.appendChild(item);
  });
}

/**
 * Render the inspector body.
 * @param {object} options
 */
export function renderInspector(options) {
  const { node, details, error, loading, iconFor } = options;
  const body = document.getElementById("inspector-body");
  if (!body) return;
  body.replaceChildren();

  if (!node) {
    const empty = document.createElement("div");
    empty.className = "inspector__empty";
    empty.innerHTML = `${iconSvg("inspector", 24)}<p>Select a file or folder to inspect it.</p>`;
    body.appendChild(empty);
    setInspectorActionsEnabled(false);
    return;
  }

  const preview = document.createElement("div");
  preview.className = "inspector__preview";
  const image = document.createElement("img");
  image.className = "inspector__icon";
  image.alt = "";
  image.draggable = false;
  image.width = 40;
  image.height = 40;
  iconFor(node.path, image, node.kind === "folder");
  const name = document.createElement("h3");
  name.className = "inspector__name";
  name.textContent = node.name;
  name.title = node.name;
  const kind = document.createElement("p");
  kind.className = "inspector__kind";
  kind.textContent = kindLabel(node);
  preview.append(image, name, kind);
  body.appendChild(preview);

  const list = document.createElement("dl");
  list.className = "inspector__meta";

  addDefinition(list, "Path", node.path, "mono break");
  const sizeValue =
    node.kind === "folder"
      ? details?.size != null
        ? formatBytes(details.size)
        : "—"
      : formatBytes(details?.size ?? node.size);
  addDefinition(list, "Size", sizeValue, "mono");

  if (node.kind === "folder") {
    const sizeNote = document.createElement("p");
    sizeNote.className = "inspector__note";
    sizeNote.textContent = "Folder size is computed only on request.";
    list.appendChild(sizeNote);
  }

  addDefinition(
    list,
    "Modified",
    formatDate(details?.modifiedAt ?? node.modifiedAt),
    "mono",
  );
  addDefinition(list, "Permissions", loading ? "…" : details?.permissions ?? "—", "mono");

  if (loading && node.isSymlink) {
    addDefinition(list, "Link target", "…", "mono break");
  } else if (details?.symlinkTarget) {
    addDefinition(list, "Link target", details.symlinkTarget, "mono break");
  }

  body.appendChild(list);

  if (error) {
    const problem = document.createElement("p");
    problem.className = "inspector__error";
    problem.innerHTML = `${iconSvg("alert", 13)}<span></span>`;
    problem.querySelector("span").textContent = error;
    body.appendChild(problem);
  }

  setInspectorActionsEnabled(true);
}

function addDefinition(list, label, value, className) {
  const row = document.createElement("div");
  row.className = "inspector__row";
  const term = document.createElement("dt");
  term.textContent = label;
  const detail = document.createElement("dd");
  if (className) detail.className = className;
  detail.textContent = value;
  detail.title = value;
  row.append(term, detail);
  list.appendChild(row);
}

function setInspectorActionsEnabled(enabled) {
  for (const id of ["btn-reveal", "btn-open-item", "btn-copy"]) {
    const button = document.getElementById(id);
    if (button) button.disabled = !enabled;
  }
}

/** Labels for the inspector actions on this platform. */
export function renderInspectorActions() {
  const labels = {
    macos: { reveal: "Reveal in Finder", open: "Open", copy: "Copy Path" },
    windows: { reveal: "Show in Explorer", open: "Open", copy: "Copy Path" },
    linux: { reveal: "Show in Folder", open: "Open", copy: "Copy Path" },
    web: { reveal: "Reveal", open: "Open", copy: "Copy Path" },
  }[platformKey()];
  const reveal = document.getElementById("btn-reveal-label");
  const open = document.getElementById("btn-open-label");
  const copy = document.getElementById("btn-copy-label");
  if (reveal) reveal.textContent = labels.reveal;
  if (open) open.textContent = labels.open;
  if (copy) copy.textContent = labels.copy;
}

/** Show or hide the inspector pane. */
export function showInspector(open) {
  const inspector = document.getElementById("inspector");
  if (inspector) inspector.hidden = !open;
  const app = document.getElementById("app");
  if (app) app.dataset.inspector = open ? "open" : "closed";
}

/** Is the inspector visible? */
export function isInspectorOpen() {
  const inspector = document.getElementById("inspector");
  return Boolean(inspector && !inspector.hidden);
}

/** Update the zoom HUD label. */
export function renderZoom(percent) {
  const label = document.getElementById("zoom-label");
  if (label) label.textContent = `${percent}%`;
}

/** Show a small match count beside the search field, or clear it. */
export function setSearchStatus(text) {
  const status = document.getElementById("search-status");
  if (!status) return;
  status.textContent = text || "";
  status.hidden = !text;
}

/**
 * Show the bottom toast. A second call replaces the message and timer.
 * @param {string} message
 * @param {{ label: string, onClick: () => void } | null} [action]
 * @param {"info" | "error"} [kind]
 */
export function showToast(message, action = null, kind = "info") {
  const toast = document.getElementById("toast");
  const text = document.getElementById("toast-text");
  const actionButton = document.getElementById("toast-action");
  if (!toast || !text || !actionButton) return;

  text.textContent = message;
  toast.classList.toggle("toast--error", kind === "error");
  actionButton.hidden = !action;
  if (action) {
    actionButton.textContent = action.label;
    actionButton.onclick = () => {
      hideToast();
      action.onClick();
    };
  }
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 4200);
}

/** Hide the toast. */
export function hideToast() {
  const toast = document.getElementById("toast");
  if (toast) toast.hidden = true;
  clearTimeout(toastTimer);
}

/**
 * Show the banner with data-driven actions, or hide it with `null`.
 *
 * Pass `banner.actions` for Recovery flows (`Grant Access`, `Dismiss`);
 * without them the root-recovery `Locate`/`Close` pair is used.
 *
 * @param {{ kind: string, message: string, area?: string, actions?: { label: string, primary?: boolean, onClick?: () => void }[] } | null} banner
 * @param {{ onLocate?: () => void, onClose?: () => void }} handlers
 */
export function showBanner(banner, handlers = {}) {
  const element = document.getElementById("banner");
  if (!element) return;
  if (!banner) {
    element.hidden = true;
    return;
  }

  element.replaceChildren();
  element.classList.toggle("banner--permission", banner.kind === "permission");
  const glyph = document.createElement("span");
  glyph.className = "banner__icon";
  const glyphName =
    banner.kind === "missing"
      ? "locate"
      : banner.kind === "permission"
        ? "lock"
        : "alert";
  glyph.innerHTML = iconSvg(glyphName, 15);
  const text = document.createElement("span");
  text.className = "banner__text";
  text.textContent = banner.message;

  const actions =
    Array.isArray(banner.actions) && banner.actions.length > 0
      ? banner.actions
      : [
          { label: "Locate", primary: true, onClick: handlers.onLocate },
          { label: "Close", onClick: handlers.onClose },
        ];

  element.append(glyph, text);
  for (const action of actions) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `banner__button${action.primary ? " banner__button--primary" : ""}`;
    button.textContent = action.label;
    button.addEventListener("click", () => action.onClick?.());
    element.appendChild(button);
  }
  element.hidden = false;
}

/* --------------------------------------------------------------- history */

/**
 * Enable or disable the toolbar undo/redo controls.
 * @param {{ canUndo: boolean, canRedo: boolean, undoLabel?: string, redoLabel?: string }} state
 */
export function renderHistory({ canUndo, canRedo, undoLabel, redoLabel }) {
  const undo = document.getElementById("btn-undo");
  const redo = document.getElementById("btn-redo");
  if (undo) {
    undo.disabled = !canUndo;
    undo.title = canUndo
      ? `${undoLabel ? `Undo ${undoLabel}` : "Undo"} (⌘Z)`
      : "Nothing to undo";
  }
  if (redo) {
    redo.disabled = !canRedo;
    redo.title = canRedo
      ? `${redoLabel ? `Redo ${redoLabel}` : "Redo"} (⇧⌘Z)`
      : "Nothing to redo";
  }
}

/* ---------------------------------------------------------- context menu */

let contextMenuCleanup = null;

/**
 * Show the DOM context menu at a viewport position.
 * @param {{ x: number, y: number, items: { label?: string, shortcut?: string, action?: () => void, disabled?: boolean, separator?: boolean }[] }} options
 */
export function showContextMenu({ x, y, items }) {
  hideContextMenu();
  const menu = document.getElementById("context-menu");
  if (!menu) return;
  menu.replaceChildren();

  for (const item of items) {
    if (item.separator) {
      const separator = document.createElement("div");
      separator.className = "context-menu__separator";
      separator.setAttribute("role", "separator");
      menu.appendChild(separator);
      continue;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "context-menu__item";
    button.setAttribute("role", "menuitem");
    button.disabled = Boolean(item.disabled);
    const label = document.createElement("span");
    label.textContent = item.label;
    button.appendChild(label);
    if (item.shortcut) {
      const shortcut = document.createElement("span");
      shortcut.className = "context-menu__shortcut";
      shortcut.textContent = item.shortcut;
      button.appendChild(shortcut);
    }
    button.addEventListener("click", () => {
      hideContextMenu();
      item.action?.();
    });
    menu.appendChild(button);
  }

  menu.hidden = false;
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;

  const onPointer = (event) => {
    if (!menu.contains(event.target)) hideContextMenu();
  };
  const onKey = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      hideContextMenu();
    }
  };
  const onBlur = () => hideContextMenu();

  // Defer so the pointerdown that opened the menu cannot close it.
  setTimeout(() => {
    if (menu.hidden) return;
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onBlur);
  }, 0);

  contextMenuCleanup = () => {
    document.removeEventListener("pointerdown", onPointer, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", onBlur);
    window.removeEventListener("resize", onBlur);
  };
  menu.querySelector(".context-menu__item:not(:disabled)")?.focus();
}

/** Hide the DOM context menu. */
export function hideContextMenu() {
  const menu = document.getElementById("context-menu");
  if (menu) menu.hidden = true;
  contextMenuCleanup?.();
  contextMenuCleanup = null;
}

/* ------------------------------------------------------------------ sheets */

let sheetState = null;
let sheetWired = false;

function ensureSheetWiring() {
  if (sheetWired) return;
  sheetWired = true;
  document.getElementById("sheet-close")?.addEventListener("click", () => {
    if (sheetState?.dismissible !== false) closeSheet();
  });
  const layer = document.getElementById("sheet-layer");
  layer?.addEventListener("pointerdown", (event) => {
    if (event.target === layer && sheetState?.dismissible !== false) {
      closeSheet();
    }
  });
}

function sheetButton(label, { primary = false, destructive = false, onClick } = {}) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "button button--secondary sheet__button";
  if (primary) button.classList.add("button--primary");
  if (destructive) button.classList.add("button--destructive");
  button.textContent = label;
  button.addEventListener("click", () => onClick?.());
  return button;
}

/**
 * Open the generic modal sheet. Only one sheet exists at a time.
 */
function openSheet({ title, body, footer = [], dismissible = true, onDismiss }) {
  ensureSheetWiring();
  closeSheet();
  const layer = document.getElementById("sheet-layer");
  const titleElement = document.getElementById("sheet-title");
  const bodyElement = document.getElementById("sheet-body");
  const footerElement = document.getElementById("sheet-footer");
  if (!layer || !titleElement || !bodyElement || !footerElement) return null;

  titleElement.textContent = title ?? "";
  bodyElement.replaceChildren();
  if (body) bodyElement.appendChild(body);
  footerElement.replaceChildren(...footer);
  layer.hidden = false;

  const onKey = (event) => {
    if (event.key === "Escape" && dismissible) {
      event.preventDefault();
      event.stopPropagation();
      closeSheet();
    }
  };
  document.addEventListener("keydown", onKey, true);
  sheetState = { dismissible, onDismiss, onKey };
  const focusTarget =
    footer.find((button) => button.classList?.contains("button--primary")) ??
    footer.find((button) => !button.disabled);
  focusTarget?.focus();
  return { body: bodyElement, footer: footerElement };
}

/** Close the generic modal sheet. */
export function closeSheet() {
  const layer = document.getElementById("sheet-layer");
  if (layer) layer.hidden = true;
  if (!sheetState) return;
  const { onDismiss, onKey } = sheetState;
  sheetState = null;
  document.removeEventListener("keydown", onKey, true);
  onDismiss?.();
}

/**
 * A yes/no confirmation. Resolves false for Cancel, Escape, or the close
 * button; true only after the named action is clicked.
 * @returns {Promise<boolean>}
 */
export function showConfirmSheet({
  title,
  message,
  confirmLabel = "Continue",
  cancelLabel = "Cancel",
  destructive = false,
}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      closeSheet();
      resolve(value);
    };
    const body = document.createElement("p");
    body.className = "sheet__message";
    body.textContent = message;
    const footer = [
      sheetButton(cancelLabel, { onClick: () => finish(false) }),
      sheetButton(confirmLabel, {
        primary: true,
        destructive,
        onClick: () => finish(true),
      }),
    ];
    openSheet({
      title,
      body,
      footer,
      dismissible: true,
      onDismiss: () => finish(false),
    });
  });
}

/**
 * Plan review sheet. Every planned step is a source → destination row with
 * operation, bytes, conflict, and warning. Rows with an `exists` conflict can
 * choose Keep Both / Replace / Skip, with Apply to all. Approve resolves with
 * the decisions so the caller re-plans and applies; the sheet never mutates.
 *
 * @param {{ plan: any, onHighlight?: (highlight: { sources: string[], destinations: string[] } | null) => void }} options
 * @returns {Promise<{ approved: boolean, decisions: Map<number, string> }>}
 */
export function showPlanSheet({ plan, onHighlight }) {
  return new Promise((resolve) => {
    let settled = false;
    const steps = plan?.steps ?? [];
    const decisions = new Map();
    for (const index of steps.keys()) decisions.set(index, "keep");
    const existsRows = steps
      .map((step, index) => ({ step, index }))
      .filter((entry) => entry.step.conflict === "exists");
    const invalid = steps.some((step) => step.conflict === "invalidName");

    const finish = (approved) => {
      if (settled) return;
      settled = true;
      onHighlight?.(null);
      closeSheet();
      resolve({ approved, decisions: new Map(decisions) });
    };

    const body = document.createElement("div");
    body.className = "plan-sheet";

    const totalBytes = steps.reduce(
      (sum, step) => sum + (step.sourceBytes ?? 0),
      0,
    );
    const intro = document.createElement("p");
    intro.className = "sheet__message";
    intro.textContent =
      `${plural(steps.length, "step")} planned` +
      (totalBytes > 0 ? ` · ${formatBytes(totalBytes)} involved` : "") +
      ". Nothing is applied until you approve.";
    body.appendChild(intro);

    if (plan?.warnings?.length) {
      const notes = document.createElement("ul");
      notes.className = "sheet__warnings";
      for (const text of plan.warnings.slice(0, 5)) {
        const item = document.createElement("li");
        item.textContent = text;
        notes.appendChild(item);
      }
      body.appendChild(notes);
    }

    const highlightFor = (step) => ({
      sources: step.source ? [step.source] : [],
      destinations: step.destination ? [step.destination] : [],
    });

    let allButtons = new Map();
    if (existsRows.length > 1) {
      const all = document.createElement("div");
      all.className = "plan-all";
      const allLabel = document.createElement("span");
      allLabel.className = "plan-all__label";
      allLabel.textContent = "Apply to all";
      all.appendChild(allLabel);
      for (const [value, label] of [
        ["keep", "Keep Both"],
        ["replace", "Replace"],
        ["skip", "Skip"],
      ]) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "plan-choice";
        button.textContent = label;
        button.addEventListener("click", () => {
          for (const entry of existsRows) setDecision(entry.index, value);
          syncAllButtons();
        });
        allButtons.set(value, button);
        all.appendChild(button);
      }
      body.appendChild(all);
    }

    const list = document.createElement("div");
    list.className = "plan-list";
    /** @type {Map<number, Map<string, HTMLButtonElement>>} */
    const rowButtons = new Map();
    for (const [index, step] of steps.entries()) {
      const row = document.createElement("div");
      row.className = "plan-row";
      row.dataset.index = String(index);
      row.tabIndex = 0;
      if (step.conflict) row.classList.add(`is-${step.conflict}`);

      const main = document.createElement("div");
      main.className = "plan-row__main";

      const head = document.createElement("div");
      head.className = "plan-row__head";
      const operation = document.createElement("span");
      operation.className = "plan-row__operation";
      operation.textContent = OPERATION_LABELS[step.operation?.kind] ?? step.operation?.kind ?? "Change";
      const name = document.createElement("span");
      name.className = "plan-row__name";
      name.textContent =
        baseName(step.source || step.destination) || step.operation?.name || "folder";
      name.title = step.source || step.destination;
      head.append(operation, name);
      if (step.conflict) {
        const badge = document.createElement("span");
        badge.className = "plan-row__badge";
        badge.textContent = CONFLICT_LABELS[step.conflict] ?? step.conflict;
        head.appendChild(badge);
      }
      main.appendChild(head);

      const paths = document.createElement("div");
      paths.className = "plan-row__paths";
      const from = document.createElement("span");
      from.className = "plan-row__path";
      from.textContent = step.source || "New";
      from.title = step.source;
      const arrow = document.createElement("span");
      arrow.className = "plan-row__arrow";
      arrow.textContent = "→";
      const to = document.createElement("span");
      to.className = "plan-row__path";
      to.textContent = step.destination || "Trash";
      to.title = step.destination;
      paths.append(from, arrow, to);
      main.appendChild(paths);

      const meta = document.createElement("div");
      meta.className = "plan-row__meta";
      meta.textContent =
        step.sourceBytes != null
          ? `${formatBytes(step.sourceBytes)} involved`
          : step.operation?.kind === "mkdir"
            ? "New folder"
            : "Folder or link";
      main.appendChild(meta);

      if (step.warning) {
        const warning = document.createElement("p");
        warning.className = "plan-row__warning";
        warning.textContent = step.warning;
        main.appendChild(warning);
      }
      row.appendChild(main);

      if (step.conflict === "exists") {
        const choices = document.createElement("div");
        choices.className = "plan-choice-group";
        const buttons = new Map();
        for (const [value, label] of [
          ["keep", "Keep Both"],
          ["replace", "Replace"],
          ["skip", "Skip"],
        ]) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "plan-choice";
          button.textContent = label;
          button.setAttribute("aria-pressed", String(value === "keep"));
          if (value === "keep") button.classList.add("is-active");
          button.addEventListener("click", () => {
            setDecision(index, value);
            syncAllButtons();
          });
          buttons.set(value, button);
          choices.appendChild(button);
        }
        rowButtons.set(index, buttons);
        row.appendChild(choices);
      }

      const show = () => onHighlight?.(highlightFor(step));
      const clear = () => onHighlight?.(null);
      row.addEventListener("pointerenter", show);
      row.addEventListener("pointerleave", clear);
      row.addEventListener("focusin", show);
      row.addEventListener("focusout", clear);
      list.appendChild(row);
    }
    body.appendChild(list);

    const warning = document.createElement("p");
    warning.className = "sheet__note";
    warning.textContent =
      "Replace is not undoable for the replaced item: it is moved to Trash and can be revealed from there.";
    body.appendChild(warning);

    function setDecision(index, value) {
      decisions.set(index, value);
      const buttons = rowButtons.get(index);
      if (buttons) {
        for (const [key, button] of buttons) {
          button.classList.toggle("is-active", key === value);
          button.setAttribute("aria-pressed", String(key === value));
        }
      }
      warning.classList.toggle(
        "is-visible",
        [...decisions.values()].includes("replace"),
      );
    }

    function syncAllButtons() {
      for (const [value, button] of allButtons) {
        const active = existsRows.every(
          (entry) => decisions.get(entry.index) === value,
        );
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", String(active));
      }
    }

    const approve = sheetButton("Approve", {
      primary: true,
      onClick: () => finish(true),
    });
    if (invalid) {
      approve.disabled = true;
      approve.title = "Fix the invalid name before approving this plan.";
    }
    const footer = [sheetButton("Reject", { onClick: () => finish(false) }), approve];

    openSheet({
      title: "Review plan",
      body,
      footer,
      dismissible: true,
      onDismiss: () => finish(false),
    });
  });
}

/**
 * Read-only journal sheet. `load` is called on open and on Refresh and must
 * return newest-first `JournalEntry` rows; the view never writes.
 * @param {{ load: () => Promise<any[]> }} options
 */
export function showJournalSheet({ load }) {
  let closed = false;
  const body = document.createElement("div");
  body.className = "journal-sheet";
  const intro = document.createElement("p");
  intro.className = "sheet__message";
  intro.textContent =
    "Every attempted step, newest first. The journal is append-only and this view is read-only.";
  const list = document.createElement("div");
  list.className = "journal-list";
  body.append(intro, list);

  const refreshButton = sheetButton("Refresh", {
    onClick: () => {
      void refresh();
    },
  });
  const footer = [
    refreshButton,
    sheetButton("Close", { primary: true, onClick: () => closeSheet() }),
  ];
  openSheet({
    title: "Journal",
    body,
    footer,
    dismissible: true,
    onDismiss: () => {
      closed = true;
    },
  });

  function renderEntries(entries) {
    list.replaceChildren();
    if (!entries || entries.length === 0) {
      const empty = document.createElement("p");
      empty.className = "journal-empty";
      empty.textContent = "No operations have been applied yet.";
      list.appendChild(empty);
      return;
    }

    for (const entry of entries) {
      const row = document.createElement("div");
      row.className = "journal-row";
      if (entry.result === "failed") row.classList.add("is-failed");

      const head = document.createElement("div");
      head.className = "journal-row__head";
      const time = document.createElement("span");
      time.className = "journal-row__time";
      time.textContent = formatJournalTime(entry.timestamp);
      time.title = entry.timestamp ?? "";
      const operation = document.createElement("span");
      operation.className = "journal-row__operation";
      operation.textContent =
        OPERATION_LABELS[entry.operation] ?? entry.operation ?? "Change";
      const result = document.createElement("span");
      result.className = "journal-row__result";
      result.textContent = entry.result ?? "—";
      head.append(time, operation, result);

      const paths = document.createElement("div");
      paths.className = "journal-row__paths";
      paths.textContent = `${entry.source || "—"} → ${entry.destination || "Trash"}`;
      paths.title = paths.textContent;

      const meta = document.createElement("div");
      meta.className = "journal-row__meta";
      const parts = [`Actor: ${entry.actor || "—"}`, `Plan: ${entry.planId || "—"}`];
      if (entry.undoToken) parts.push(`Undo: ${entry.undoToken}`);
      meta.textContent = parts.join(" · ");

      row.append(head, paths, meta);
      if (entry.error) {
        const error = document.createElement("p");
        error.className = "journal-row__error";
        error.textContent = entry.error;
        row.appendChild(error);
      }
      list.appendChild(row);
    }
  }

  async function refresh() {
    if (closed) return;
    refreshButton.disabled = true;
    list.replaceChildren();
    const loading = document.createElement("p");
    loading.className = "journal-empty";
    loading.textContent = "Loading…";
    list.appendChild(loading);
    try {
      const entries = await load();
      if (closed) return;
      renderEntries(entries);
    } catch (error) {
      if (closed) return;
      const note = document.createElement("p");
      note.className = "sheet__message sheet__message--error";
      note.textContent = String(error?.message ?? error);
      list.replaceChildren(note);
    } finally {
      if (!closed) refreshButton.disabled = false;
    }
  }

  void refresh();
}

/** Short local timestamp for the journal; the raw RFC3339 value is the title. */
function formatJournalTime(value) {
  const date = new Date(value ?? "");
  if (Number.isNaN(date.getTime())) return value || "—";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  }).format(date);
}


/**
 * Pick a destination folder for Move To….
 * @param {{ folders: { path: string, name: string, depth: number }[], exclude: Set<string>, currentDir?: string | null }} options
 * @returns {Promise<string | null>}
 */
export function showMoveToSheet({ folders, exclude, currentDir = null }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (path) => {
      if (settled) return;
      settled = true;
      closeSheet();
      resolve(path);
    };

    const body = document.createElement("div");
    body.className = "move-to";
    const list = document.createElement("div");
    list.className = "move-to__list";
    let selectable = 0;
    for (const folder of folders) {
      const blocked = exclude?.has?.(folder.path);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "move-to__item";
      button.disabled = blocked;
      button.style.paddingLeft = `${8 + Math.min(folder.depth, 6) * 14}px`;
      const icon = document.createElement("span");
      icon.className = "move-to__icon";
      icon.innerHTML = iconSvg("folder", 15);
      const name = document.createElement("span");
      name.className = "move-to__name";
      name.textContent = folder.name;
      const path = document.createElement("span");
      path.className = "move-to__path";
      path.textContent = folder.path;
      button.append(icon, name, path);
      if (folder.path === currentDir) {
        button.classList.add("is-current");
        button.title = "Items are already here";
      }
      button.addEventListener("click", () => finish(folder.path));
      list.appendChild(button);
      if (!blocked) selectable += 1;
    }
    body.appendChild(list);
    if (selectable === 0) {
      const empty = document.createElement("p");
      empty.className = "sheet__message";
      empty.textContent = "There is no other loaded folder to move to.";
      body.appendChild(empty);
    }

    const footer = [sheetButton("Cancel", { onClick: () => finish(null) })];
    openSheet({
      title: "Move To…",
      body,
      footer,
      dismissible: true,
      onDismiss: () => finish(null),
    });
  });
}

/* --------------------------------------------------------------- progress */

let activeProgressClose = null;

/**
 * Open the batch progress sheet. Rows follow `plan.steps`; `update` applies
 * `op-progress` events, `finish` summarizes an ApplyResult.
 */
export function openProgress({ plan, onStop }) {
  activeProgressClose?.();
  const layer = document.getElementById("progress-layer");
  const list = document.getElementById("progress-list");
  const title = document.getElementById("progress-title");
  const count = document.getElementById("progress-count");
  const footer = document.getElementById("progress-footer");
  if (!layer || !list || !title || !count || !footer) {
    return {
      update() {},
      finish() {},
      fail() {},
      close() {},
    };
  }

  const rows = new Map();
  list.replaceChildren();
  let completed = 0;
  let failed = 0;
  let stopped = false;
  let closed = false;
  let timer = 0;

  for (const [index, step] of (plan.steps ?? []).entries()) {
    const row = document.createElement("div");
    row.className = "progress-row";
    row.dataset.index = String(index);
    const glyph = document.createElement("span");
    glyph.className = "progress-row__glyph";
    glyph.innerHTML = iconSvg("dot", 12);
    const name = document.createElement("span");
    name.className = "progress-row__name";
    name.textContent = baseName(step.source || step.destination) || "folder";
    name.title = step.source || step.destination;
    const detail = document.createElement("span");
    detail.className = "progress-row__detail";
    const crossVolume =
      step.conflict === "crossVolume" ||
      /cross(es)? volumes|copying, verifying/i.test(step.warning ?? "");
    detail.textContent = crossVolume
      ? "Copies, verifies, then trashes the source"
      : "Waiting";
    row.title = [step.source, step.destination].filter(Boolean).join(" → ");
    row.append(glyph, name, detail);
    list.appendChild(row);
    rows.set(index, { row, glyph, detail, step, crossVolume });
  }

  title.textContent = `Applying ${plan.steps?.length ?? 0} item${plan.steps?.length === 1 ? "" : "s"}…`;
  count.textContent = `0 / ${plan.steps?.length ?? 0}`;

  const stopButton = sheetButton("Stop after current item", {
    onClick: () => {
      if (stopped) return;
      stopped = true;
      stopButton.disabled = true;
      stopButton.textContent = "Stopping after this item…";
      onStop?.();
    },
  });
  footer.replaceChildren(stopButton);

  layer.hidden = false;
  timer = 0;

  const onKey = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };
  document.addEventListener("keydown", onKey, true);

  function setStatus(index, status, error, crossVolume) {
    const row = rows.get(index);
    if (!row) return;
    row.row.classList.toggle("is-completed", status === "completed");
    row.row.classList.toggle("is-failed", status === "failed");
    row.row.classList.toggle("is-skipped", status === "skipped");
    if (status === "completed") {
      row.glyph.innerHTML = iconSvg("check", 12);
      row.detail.textContent =
        crossVolume || row.crossVolume ? "Copied and verified" : "Done";
    } else if (status === "failed") {
      row.glyph.innerHTML = iconSvg("alert", 12);
      row.detail.textContent = error || "Failed";
      row.detail.title = error || "";
      const path = row.step?.source || row.step?.destination || "";
      row.row.title = path ? `${path}\n${error || ""}` : error || "";
    } else if (status === "skipped") {
      row.glyph.innerHTML = iconSvg("minus", 12);
      row.detail.textContent = "Skipped";
    }
  }

  function update(progress) {
    if (closed) return;
    setStatus(progress.index, progress.status, progress.error, progress.crossVolume);
    if (progress.status === "completed") completed += 1;
    if (progress.status === "failed") failed += 1;
    const done = completed + failed;
    count.textContent = `${done} / ${rows.size}`;
  }

  function finish(result) {
    if (closed) return;
    const outcome = result ?? { completed, failed, errors: [] };
    completed = outcome.completed ?? completed;
    failed = outcome.failed ?? failed;
    title.textContent =
      failed > 0
        ? `Finished with ${failed} error${failed === 1 ? "" : "s"}`
        : `Applied ${completed} item${completed === 1 ? "" : "s"}`;
    count.textContent = `${completed + failed} / ${rows.size}`;
    stopButton.disabled = true;
    stopButton.hidden = true;
    const closeButton = sheetButton("Close", {
      primary: true,
      onClick: () => close(),
    });
    footer.replaceChildren(closeButton);
    closeButton.focus();
    if (failed === 0) {
      timer = setTimeout(close, 1200);
    }
  }

  function fail(message) {
    if (closed) return;
    title.textContent = "The batch could not run";
    count.textContent = "";
    stopButton.hidden = true;
    const note = document.createElement("p");
    note.className = "sheet__message sheet__message--error";
    note.textContent = message;
    list.appendChild(note);
    const closeButton = sheetButton("Close", {
      primary: true,
      onClick: () => close(),
    });
    footer.replaceChildren(closeButton);
    closeButton.focus();
  }

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    document.removeEventListener("keydown", onKey, true);
    layer.hidden = true;
    list.replaceChildren();
    footer.replaceChildren();
    if (activeProgressClose === close) activeProgressClose = null;
  }

  activeProgressClose = close;
  return { update, finish, fail, close, wasStopped: () => stopped };
}

/** Disable folder-opening controls while a picker or scan is in flight. */
export function setBusy(busy) {
  const open = document.getElementById("btn-open");
  const welcomeOpen = document.getElementById("btn-open-welcome");
  if (open) open.disabled = busy;
  if (welcomeOpen) welcomeOpen.disabled = busy;
  document.getElementById("app")?.classList.toggle("is-busy", busy);
}

/** Set the window title suffix to the open root name. */
export function setDocumentTitle(name) {
  document.title = name ? `${name} — FoldGraph` : "FoldGraph";
}

/**
 * Sidebar width class helper used by tests and console debugging.
 * @param {string} path
 */
export function displayName(path) {
  return baseName(path);
}
