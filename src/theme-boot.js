/**
 * Apply the persisted appearance before first paint so the window never
 * flashes the wrong theme. `app.js` owns the live switching logic; this file
 * only seeds the document from localStorage + the OS preference.
 */
(() => {
  const ORDER = ["light", "dark", "system"];
  let theme = "system";
  try {
    const stored = localStorage.getItem("foldgraph.theme");
    if (ORDER.includes(stored)) theme = stored;
  } catch {
    // Storage can be unavailable; fall back to the system preference.
  }
  const dark =
    theme === "dark" ||
    (theme === "system" &&
      window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  const resolved = dark ? "dark" : "light";
  document.documentElement.dataset.theme = resolved;
  document.documentElement.classList.toggle("theme-dark", dark);
})();
