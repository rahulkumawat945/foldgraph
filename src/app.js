/**
 * Boot the FoldGraph shell: platform hooks, store subscription, and the one
 * Rust call the scaffold makes (`app_info`). All filesystem work stays in Rust.
 */

import { createGraphSurface } from "./graph.js";
import { setAppInfo, setStatus, state, subscribe } from "./store.js";
import { platformKey, renderStatus, renderWelcome } from "./ui.js";

const workspace = document.getElementById("workspace");

/**
 * Render the current view and status bar.
 * @param {typeof state} current
 */
function render(current) {
  const view =
    current.view === "graph" ? createGraphSurface() : renderWelcome();
  workspace.replaceChildren(view);
  renderStatus(current);
}

function tauriInvoke() {
  const invoke = window.__TAURI__?.core?.invoke;
  return typeof invoke === "function" ? invoke : null;
}

async function loadAppInfo() {
  const invoke = tauriInvoke();
  if (!invoke) return null;

  try {
    return await invoke("app_info");
  } catch (error) {
    console.error("app_info failed:", error);
    return null;
  }
}

async function boot() {
  const platform = platformKey();
  document.documentElement.dataset.platform = platform;

  subscribe(render);
  render(state);

  const appInfo = await loadAppInfo();
  if (appInfo) {
    setAppInfo(appInfo);
  } else {
    setStatus("Preview — Tauri runtime not detected");
  }
}

boot();
