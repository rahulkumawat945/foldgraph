/**
 * Explicit render functions for the shell: the welcome state and the status
 * bar. Views read from the store snapshot passed in; they never mutate it.
 */

import { state } from "./store.js";

const PLATFORM_NAMES = {
  macos: "macOS",
  windows: "Windows",
  linux: "Linux",
  web: "Web",
};

/** Platform key used for CSS hooks such as the macOS overlay title bar. */
export function platformKey() {
  const agent = navigator.userAgent;
  if (/Mac/i.test(agent)) return "macos";
  if (/Win/i.test(agent)) return "windows";
  if (/Linux/i.test(agent)) return "linux";
  return "web";
}

/** Human-readable platform name for the status bar. */
export function platformName() {
  return PLATFORM_NAMES[platformKey()] ?? PLATFORM_NAMES.web;
}

/**
 * Build the welcome view: product title, empty-state copy, and the inert
 * Open Folder control. No filesystem access happens here.
 * @returns {HTMLElement}
 */
export function renderWelcome() {
  const section = document.createElement("section");
  section.className = "welcome";
  section.setAttribute("aria-labelledby", "welcome-title");
  section.innerHTML = `
    <p class="welcome__eyebrow">Tauri 2 · Rust core</p>
    <h1 class="welcome__title" id="welcome-title">FoldGraph</h1>
    <p class="welcome__lede">
      See a folder as an interactive graph — fold branches, open folders, and
      reorganize files right on the canvas.
    </p>
    <p class="welcome__copy">
      This build is the new shell. The folder picker, scanner, and graph arrive
      with M1; nothing on this screen touches the filesystem.
    </p>
    <button
      class="button button--primary"
      type="button"
      disabled
      title="Folder scanning lands with M1"
    >
      Open Folder…
    </button>
    <p class="welcome__note">
      Folder access is Rust-only. The renderer only calls Tauri commands.
    </p>
  `;
  return section;
}

/**
 * Update the status bar from the current store snapshot.
 * @param {typeof state} current
 */
export function renderStatus(current) {
  const message = document.getElementById("status-message");
  const version = document.getElementById("status-version");
  const platform = document.getElementById("status-platform");

  if (message) message.textContent = current.status;
  if (version) {
    version.textContent = current.app ? `v${current.app.version}` : "";
  }
  if (platform) platform.textContent = platformName();
}
