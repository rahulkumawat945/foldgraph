/**
 * Module-level store for the shell: one state object, explicit mutators, and a
 * tiny subscription list. No state library.
 */

const listeners = new Set();

export const state = {
  /** @type {"welcome" | "graph"} */
  view: "welcome",
  status: "Starting…",
  /** @type {{ name: string, version: string } | null} */
  app: null,
  /** @type {string | null} */
  root: null,
};

/**
 * Subscribe to state changes. Returns an unsubscribe function.
 * @param {(state: typeof state) => void} listener
 * @returns {() => void}
 */
export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit() {
  for (const listener of listeners) listener(state);
}

/**
 * Record identity returned by the Rust `app_info` command.
 * @param {{ name: string, version: string }} app
 */
export function setAppInfo(app) {
  state.app = app;
  state.status = "Rust core online";
  emit();
}

/** @param {string} status */
export function setStatus(status) {
  state.status = status;
  emit();
}

/**
 * Point the shell at an open root. Folder scanning lands in M1, so today this
 * only flips the view.
 * @param {string | null} root
 */
export function setRoot(root) {
  state.root = root;
  state.view = root ? "graph" : "welcome";
  emit();
}
