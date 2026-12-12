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
      item.appendChild(current);
    } else {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "breadcrumb__link";
      button.textContent = segment.name;
      button.title = segment.path;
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
 * Show the root-recovery banner, or hide it with `null`.
 * @param {{ kind: string, message: string } | null} banner
 * @param {{ onLocate: () => void, onClose: () => void }} handlers
 */
export function showBanner(banner, handlers = {}) {
  const element = document.getElementById("banner");
  if (!element) return;
  if (!banner) {
    element.hidden = true;
    return;
  }

  element.replaceChildren();
  const glyph = document.createElement("span");
  glyph.className = "banner__icon";
  glyph.innerHTML = iconSvg(banner.kind === "missing" ? "locate" : "alert", 15);
  const text = document.createElement("span");
  text.className = "banner__text";
  text.textContent = banner.message;

  const locate = document.createElement("button");
  locate.type = "button";
  locate.className = "banner__button banner__button--primary";
  locate.textContent = "Locate";
  locate.addEventListener("click", () => handlers.onLocate?.());

  const close = document.createElement("button");
  close.type = "button";
  close.className = "banner__button";
  close.textContent = "Close";
  close.addEventListener("click", () => handlers.onClose?.());

  element.append(glyph, text, locate, close);
  element.hidden = false;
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
