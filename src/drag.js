/**
 * Pointer drag for internal rows and the window drop-in overlay.
 *
 * HTML5 drag-and-drop is deliberately not used: Tauri's external drop is a
 * window event, and pointer events give deterministic hit-testing for folder
 * rows, group headers, breadcrumbs, and the sidebar root. The drop session is
 * module-level, so a structural rerender mid-drag (spring-loading) cannot
 * cancel it.
 */

import * as store from "./store.js";
import { baseName } from "./format.js";
import { fallbackIconUrl } from "./icons.js";

const DRAG_THRESHOLD = 4;
const SPRING_DELAY = 600;

/**
 * @param {object} options
 * @param {HTMLElement} options.viewport
 * @param {HTMLElement} options.groupsLayer
 * @param {(selection: { sources: string[], destination: string, copy: boolean }) => void} options.onDrop
 * @param {(selection: { sources: string[], destination: string }) => void} options.onInvalidDrop
 * @param {(path: string) => void} options.onSpringOpen
 * @param {(selection: { dropId: string, paths: string[], destination: string, copy: boolean }) => void} options.onExternalDrop
 * @param {(path: string, event: PointerEvent) => void} options.onEnsureSelected
 */
export function createDragController({
  viewport,
  groupsLayer,
  onDrop,
  onInvalidDrop,
  onSpringOpen,
  onExternalDrop,
  onEnsureSelected,
}) {
  const ghost = document.getElementById("drag-ghost");
  const ghostIcon = document.getElementById("drag-ghost-icon");
  const ghostLabel = document.getElementById("drag-ghost-label");
  const ghostMode = document.getElementById("drag-ghost-mode");

  /** @type {null | {
   *   kind: "internal" | "external",
   *   pointerId: number | null,
   *   startX: number,
   *   startY: number,
   *   armed: boolean,
   *   active: boolean,
   *   sources: string[],
   *   primary: string | null,
   *   copy: boolean,
   *   target: { path: string, element: HTMLElement } | null,
   *   rejected: string | null,
   *   springTimer: number,
   *   springPath: string | null,
   *   dropId: string | null,
   *   paths: string[],
   * }} */
  let session = null;
  let altHeld = false;

  function currentRoot() {
    return store.state.root?.path ?? null;
  }

  function showGhost(x, y, label, copy, isFolder = false) {
    if (!ghost) return;
    ghost.hidden = false;
    ghost.style.left = `${x + 14}px`;
    ghost.style.top = `${y + 12}px`;
    if (ghostLabel) ghostLabel.textContent = label;
    if (ghostMode) {
      ghostMode.hidden = !copy;
      ghostMode.textContent = "Copy";
    }
    if (ghostIcon) {
      ghostIcon.src = fallbackIconUrl(isFolder);
    }
  }

  function hideGhost() {
    if (ghost) ghost.hidden = true;
  }

  function positionGhost(x, y) {
    if (!ghost || ghost.hidden) return;
    ghost.style.left = `${x + 14}px`;
    ghost.style.top = `${y + 12}px`;
  }

  function nodeFor(path) {
    return path === currentRoot() ? store.rootNode() : store.nodeFor(path);
  }

  function isFolder(path) {
    const node = nodeFor(path);
    return Boolean(node) && node.kind === "folder";
  }

  /**
   * Resolve the folder under a viewport point. A file row wins over the group
   * beneath it: dropping on a file is invalid, never a group drop.
   */
  function targetAt(clientX, clientY) {
    const element = document.elementFromPoint(clientX, clientY);
    if (!element) return null;

    const row = element.closest(".file-row");
    if (row) {
      const path = row.dataset.dropPath;
      if (!path || !isFolder(path)) return null;
      return { path, element: row };
    }

    const holder = element.closest("[data-drop-path]");
    if (!holder) return null;
    const path = holder.dataset.dropPath;
    if (!path || !isFolder(path)) return null;
    return { path, element: holder };
  }

  function paintTarget(target) {
    for (const element of groupsLayer.querySelectorAll(".is-drop-target")) {
      element.classList.remove("is-drop-target");
    }
    for (const element of document.querySelectorAll(
      ".breadcrumb__link.is-drop-target, .breadcrumb__current.is-drop-target, .sidebar-item.is-drop-target",
    )) {
      element.classList.remove("is-drop-target");
    }
    if (target?.element?.isConnected) {
      target.element.classList.add("is-drop-target");
    }
  }

  function clearSpringTimer() {
    if (session?.springTimer) {
      clearTimeout(session.springTimer);
      session.springTimer = 0;
    }
    if (session) session.springPath = null;
  }

  function markSources(sources, dragging) {
    for (const element of groupsLayer.querySelectorAll(".is-dragging")) {
      element.classList.remove("is-dragging");
    }
    if (!dragging) return;
    for (const path of sources) {
      const row = groupsLayer.querySelector(
        `.file-row[data-path="${cssEscape(path)}"]`,
      );
      const group = groupsLayer.querySelector(
        `.dir-group[data-path="${cssEscape(path)}"]`,
      );
      row?.classList.add("is-dragging");
      group?.classList.add("is-dragging");
    }
  }

  function cssEscape(value) {
    if (window.CSS?.escape) return window.CSS.escape(value);
    return String(value).replace(/["\\]/g, "\\$&");
  }

  /** Validate an internal drop, including descendant and same-folder rules. */
  function validateInternal(path, sources, copy) {
    if (!path || !isFolder(path)) return false;
    if (sources.some((source) => source === path)) return false;
    if (sources.some((source) => store.isDescendant(path, source))) return false;
    if (!copy) {
      const parents = sources.map((source) => store.nodeFor(source)?.parentId);
      if (parents.every((parent) => parent === path)) return false;
    }
    return true;
  }

  function springLoad(target) {
    if (!session || !target) return;
    if (target.path === currentRoot()) return;
    const node = store.nodeFor(target.path);
    if (!node || node.kind !== "folder") return;
    const folded = store.isFolded(target.path);
    const expanded = store.isExpanded(target.path);
    if (expanded && !folded) return;
    if (node.hasChildren === false) return;
    if (session.springPath === target.path) return;
    clearSpringTimer();
    session.springPath = target.path;
    session.springTimer = setTimeout(() => {
      if (!session || session.springPath !== target.path) return;
      session.springTimer = 0;
      onSpringOpen(target.path);
    }, SPRING_DELAY);
  }

  function updateTarget(clientX, clientY) {
    if (!session) return;
    let target = targetAt(clientX, clientY);
    let rejected = null;
    if (session.kind === "internal") {
      if (target && !validateInternal(target.path, session.sources, session.copy)) {
        if (
          session.sources.some(
            (source) =>
              target.path === source || store.isDescendant(target.path, source),
          )
        ) {
          rejected = target.path;
        }
        target = null;
      }
    }
    session.rejected = rejected;
    if (
      session.target?.path !== target?.path ||
      session.target?.element !== target?.element
    ) {
      paintTarget(target);
      session.target = target;
      clearSpringTimer();
    }
    springLoad(target);
  }

  function updateCopy(copy) {
    if (!session || session.copy === copy) return;
    session.copy = copy;
    if (session.kind === "external") {
      ghostMode.hidden = !copy;
      ghostMode.textContent = "Copy";
      if (session.paths.length === 1) {
        showGhost(
          session.position?.x ?? 0,
          session.position?.y ?? 0,
          baseName(session.paths[0]) || "1 item",
          copy,
          false,
        );
      }
    } else {
      if (ghostMode) {
        ghostMode.hidden = !copy;
        ghostMode.textContent = "Copy";
      }
    }
    updateTarget(session.lastX ?? 0, session.lastY ?? 0);
  }

  /* ------------------------------------------------------------- internal */

  function onPointerDown(event) {
    if (event.button !== 0 || session) return;
    if (event.target.closest("button, input, .inline-editor, .group-note__retry")) {
      return;
    }
    const row = event.target.closest(".file-row");
    const group = event.target.closest(".dir-group");
    if (!row && !group) return;
    const rawPath = row?.dataset.path ?? group?.dataset.path;
    if (!rawPath) return;
    const root = currentRoot();
    if (!root || rawPath === root) return;

    const modifier = event.metaKey || event.ctrlKey || event.shiftKey;
    if (!modifier && !store.isSelected(rawPath)) {
      onEnsureSelected(rawPath, event);
    }

    session = {
      kind: "internal",
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      armed: false,
      active: false,
      sources: [rawPath],
      primary: rawPath,
      copy: event.altKey || altHeld,
      target: null,
      rejected: null,
      springTimer: 0,
      springPath: null,
      dropId: null,
      paths: [],
      position: null,
    };
    window.addEventListener("pointermove", onWindowPointerMove, true);
    window.addEventListener("pointerup", onWindowPointerUp, true);
    window.addEventListener("pointercancel", onWindowPointerUp, true);
  }

  function beginInternalDrag(event) {
    if (!session) return;
    const origin = session.sources[0];
    const selected = store.selectedPaths();
    const primary = store.state.selected;
    let sources = store.isSelected(origin)
      ? selected
      : [origin];
    if (sources.length === 0) sources = [origin];
    sources = sources.filter((path) => path !== currentRoot());
    if (sources.length === 0) {
      cleanup();
      return;
    }

    session.armed = true;
    session.active = true;
    session.sources = sources;
    session.primary = sources.length === 1 ? sources[0] : primary;
    session.copy = event.altKey || altHeld;
    document.body.classList.add("is-dragging");
    viewport.classList.add("is-dragging");
    markSources(sources, true);

    const only = sources.length === 1 ? store.nodeFor(sources[0]) : null;
    const label = only ? only.name : `${sources.length} items`;
    showGhost(
      event.clientX,
      event.clientY,
      label,
      session.copy,
      Boolean(only && only.kind === "folder"),
    );
    if (only && ghostIcon) {
      ghostIcon.src = fallbackIconUrl(only.kind === "folder");
    }
    updateTarget(event.clientX, event.clientY);
  }

  function onWindowPointerMove(event) {
    if (!session || session.kind !== "internal") return;
    session.lastX = event.clientX;
    session.lastY = event.clientY;
    if (!session.active) {
      const dx = event.clientX - session.startX;
      const dy = event.clientY - session.startY;
      if (dx * dx + dy * dy < DRAG_THRESHOLD * DRAG_THRESHOLD) return;
      beginInternalDrag(event);
      return;
    }
    event.preventDefault();
    positionGhost(event.clientX, event.clientY);
    updateCopy(event.altKey || altHeld);
    updateTarget(event.clientX, event.clientY);
  }

  function onWindowPointerUp(event) {
    if (!session) return;
    if (session.kind !== "internal") return;
    if (session.pointerId !== null && event.pointerId !== session.pointerId) {
      return;
    }
    if (session.active) event.preventDefault();
    const finished = session;
    const target = finished.active && finished.target ? finished.target.path : null;
    const rejected = finished.active ? finished.rejected : null;
    const sources = finished.active ? finished.sources : [];
    const copy = finished.copy;
    const moved = finished.active;
    cleanup({ suppressClick: moved });
    if (moved && target && sources.length > 0) {
      onDrop({ sources, destination: target, copy });
    } else if (moved && !target && rejected) {
      onInvalidDrop?.({ sources, destination: rejected });
    }
  }

  /* ------------------------------------------------------------- external */

  /**
   * Feed one `external-drag` event from the Tauri window.
   *
   * `position` is already in webview CSS pixels: the backend converts the
   * platform's native units once (AppKit points on macOS, physical pixels on
   * Windows). `copy` is the native Option/Alt state read at drop time, which
   * the renderer cannot observe while Finder owns the keyboard; `null` falls
   * back to the renderer-tracked Alt key.
   * @param {{ phase: string, dropId: string | null, paths: string[], position: { x: number, y: number } | null, copy: boolean | null }} payload
   */
  function handleExternalEvent(payload) {
    if (!payload || typeof payload.phase !== "string") return;
    if (payload.phase === "leave") {
      cleanup();
      return;
    }

    const position = payload.position
      ? { x: payload.position.x, y: payload.position.y }
      : session?.position ?? null;
    const nativeCopy =
      typeof payload.copy === "boolean" ? payload.copy : null;

    if (payload.phase === "enter") {
      cleanup();
      const paths = dedupe(payload.paths ?? []);
      session = {
        kind: "external",
        pointerId: null,
        startX: 0,
        startY: 0,
        lastX: position?.x ?? 0,
        lastY: position?.y ?? 0,
        armed: true,
        active: true,
        sources: [],
        primary: null,
        copy: nativeCopy ?? altHeld,
        target: null,
        rejected: null,
        springTimer: 0,
        springPath: null,
        dropId: payload.dropId ?? null,
        paths,
        position,
      };
      const label =
        paths.length === 1 ? baseName(paths[0]) || "1 item" : `${paths.length} items`;
      showGhost(position?.x ?? 0, position?.y ?? 0, label, session.copy, false);
      updateTarget(position?.x ?? 0, position?.y ?? 0);
      return;
    }

    if (!session || session.kind !== "external") return;
    if (payload.phase === "over") {
      session.position = position;
      session.lastX = position?.x ?? session.lastX;
      session.lastY = position?.y ?? session.lastY;
      if (position) positionGhost(position.x, position.y);
      updateCopy(nativeCopy ?? altHeld);
      updateTarget(session.lastX, session.lastY);
      return;
    }

    if (payload.phase === "drop") {
      const finished = session;
      session.position = position;
      session.lastX = position?.x ?? session.lastX;
      session.lastY = position?.y ?? session.lastY;
      updateTarget(session.lastX, session.lastY);
      const paths = dedupe(payload.paths ?? finished.paths);
      const target = session.target?.path ?? null;
      const dropId = payload.dropId ?? finished.dropId;
      const copy = nativeCopy ?? altHeld;
      cleanup();
      if (target && dropId && paths.length > 0) {
        onExternalDrop({ dropId, paths, destination: target, copy });
      }
    }
  }

  function dedupe(paths) {
    const seen = new Set();
    const unique = [];
    for (const path of paths) {
      if (typeof path !== "string" || seen.has(path)) continue;
      seen.add(path);
      unique.push(path);
    }
    return unique;
  }

  /* --------------------------------------------------------------- shared */

  function onKeyDown(event) {
    if (event.key === "Alt") {
      altHeld = true;
      if (session?.active) updateCopy(true);
      return;
    }
    if (event.key === "Escape" && session) {
      event.preventDefault();
      event.stopPropagation();
      cleanup({ suppressClick: session.active });
    }
  }

  function onKeyUp(event) {
    if (event.key === "Alt") {
      altHeld = false;
      if (session?.active) updateCopy(false);
    }
  }

  function onWindowBlur() {
    altHeld = false;
    cleanup();
  }

  function cleanup({ suppressClick = false } = {}) {
    if (session) {
      clearSpringTimer();
      for (const element of groupsLayer.querySelectorAll(".is-drop-target")) {
        element.classList.remove("is-drop-target");
      }
      for (const element of document.querySelectorAll(
        ".breadcrumb__link.is-drop-target, .breadcrumb__current.is-drop-target, .sidebar-item.is-drop-target",
      )) {
        element.classList.remove("is-drop-target");
      }
      markSources([], false);
      document.body.classList.remove("is-dragging");
      viewport.classList.remove("is-dragging");
    }
    session = null;
    hideGhost();
    window.removeEventListener("pointermove", onWindowPointerMove, true);
    window.removeEventListener("pointerup", onWindowPointerUp, true);
    window.removeEventListener("pointercancel", onWindowPointerUp, true);

    if (suppressClick) {
      const swallow = (event) => {
        event.preventDefault();
        event.stopPropagation();
        window.removeEventListener("click", swallow, true);
      };
      window.addEventListener("click", swallow, true);
      setTimeout(() => {
        window.removeEventListener("click", swallow, true);
      }, 0);
    }
  }

  groupsLayer.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("blur", onWindowBlur);

  return {
    handleExternalEvent,
    cancel: cleanup,
    isDragging: () => Boolean(session?.active),
    destroy() {
      cleanup();
      groupsLayer.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onWindowBlur);
    },
  };
}
