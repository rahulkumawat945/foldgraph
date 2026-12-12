/**
 * Inline SVG chrome icons.
 *
 * Chrome icons live here so the app ships no remote icon font. File and folder
 * icons still come from Rust (`get_icon`); the two fallbacks below are shown
 * only when that command fails. Every string in this module is static markup —
 * never build an icon from a file name.
 */

const PATHS = {
  sidebar:
    '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z"/>',
  contrast:
    '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17Z" fill="currentColor" stroke="none" opacity=".22"/>',
  inspector:
    '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M15 4v16"/>',
  folder:
    '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.2c.7 0 1.3.3 1.8.8l1.2 1.2h6.8A2.5 2.5 0 0 1 21 9.5v8A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5Z"/>',
  "folder-open":
    '<path d="M3 9.5V7.5A2.5 2.5 0 0 1 5.5 5h3.2c.7 0 1.3.3 1.8.8l1.2 1.2h6.8A2.5 2.5 0 0 1 21 9.5v1"/><path d="M3.4 10h17.9a1.2 1.2 0 0 1 1.16 1.5l-1.5 6.2A2.5 2.5 0 0 1 18.5 20h-13a2.5 2.5 0 0 1-2.43-1.97l-1.4-5.7A1.2 1.2 0 0 1 2.83 10Z"/>',
  file: '<path d="M14 3H6.5A2.5 2.5 0 0 0 4 5.5v13A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5V9Z"/><path d="M14 3v6h6"/>',
  "chevron-right": '<path d="m9.5 6 6 6-6 6"/>',
  "chevron-down": '<path d="m6 9.5 6 6 6-6"/>',
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  "unfold-more": '<path d="m8 9 4-4 4 4M8 15l4 4 4-4"/>',
  "unfold-less": '<path d="m8 5.5 4 4 4-4M8 18.5l4-4 4 4"/>',
  fit: '<path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/>',
  reveal:
    '<path d="M13.5 4H5.5A2.5 2.5 0 0 0 3 6.5v12A2.5 2.5 0 0 0 5.5 21h12a2.5 2.5 0 0 0 2.5-2.5v-8"/><path d="M14 3h7v7"/><path d="m11 13 9.5-9.5"/>',
  open: '<path d="M14 4h6v6"/><path d="M20 4 10.5 13.5"/><path d="M18 14.5v4A2.5 2.5 0 0 1 15.5 21h-9A2.5 2.5 0 0 1 4 18.5v-9A2.5 2.5 0 0 1 6.5 7h4"/>',
  copy: '<rect x="9" y="9" width="11" height="12" rx="2.2"/><path d="M16 5.5A2.5 2.5 0 0 0 13.5 3h-8A2.5 2.5 0 0 0 3 5.5v9A2.5 2.5 0 0 0 5.5 17"/>',
  link: '<path d="M10.5 13.5a4 4 0 0 0 5.7 0l3-3a4 4 0 1 0-5.7-5.7l-1.6 1.6"/><path d="M13.5 10.5a4 4 0 0 0-5.7 0l-3 3a4 4 0 1 0 5.7 5.7l1.6-1.6"/>',
  package:
    '<path d="m12 3 8.5 4.5v9L12 21l-8.5-4.5v-9Z"/><path d="M3.5 7.5 12 12l8.5-4.5M12 12v9"/>',
  "eye-off":
    '<path d="M4 4l16 16"/><path d="M10.6 6.3A9.8 9.8 0 0 1 12 6.2c5 0 8.5 4.1 9.5 5.8a13 13 0 0 1-3 3.5"/><path d="M6.5 7.5A13.4 13.4 0 0 0 2.5 12c1 1.7 4.5 5.8 9.5 5.8a9.7 9.7 0 0 0 4.2-.95"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  lock: '<rect x="4.5" y="10" width="15" height="10.5" rx="2.2"/><path d="M8 10V7.5a4 4 0 0 1 8 0V10"/>',
  cloud: '<path d="M7 18.5h9.5a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 6.4 9.5 4.5 4.5 0 0 0 7 18.5Z"/>',
  alert:
    '<path d="M10.4 4.2 2.9 17.2A2 2 0 0 0 4.6 20h14.8a2 2 0 0 0 1.7-2.8L13.6 4.2a1.85 1.85 0 0 0-3.2 0Z"/><path d="M12 9v4.5M12 17h.01"/>',
  refresh:
    '<path d="M20 11a8 8 0 1 0-2.2 5.5"/><path d="M20 4.5V11h-6.5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  locate:
    '<circle cx="12" cy="12" r="7"/><path d="M12 2.5V5M12 19v2.5M2.5 12H5M19 12h2.5"/><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  dot: '<circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/>',
  spinner:
    '<path d="M12 3a9 9 0 1 0 9 9" stroke-linecap="round"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-2"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h2"/>',
  trash:
    '<path d="M4 7h16"/><path d="M9.5 7 10 4h4l.5 3"/><path d="m6.5 7 1 13h9l1-13"/><path d="M10 11v5M14 11v5"/>',
  "folder-plus":
    '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.2c.7 0 1.3.3 1.8.8l1.2 1.2h6.8A2.5 2.5 0 0 1 21 9.5v8A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5Z"/><path d="M12 11v6M9 14h6"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.8h.01"/>',
  menu: '<circle cx="5.5" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.2" fill="currentColor" stroke="none"/>',
  "move-to":
    '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.2c.7 0 1.3.3 1.8.8l1.2 1.2h6.8A2.5 2.5 0 0 1 21 9.5v8A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5Z"/><path d="M8 14h7M12 10.5 15.5 14 12 17.5"/>',
  rename:
    '<path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17Z"/><path d="M13.5 6.5l3 3"/>',
  journal:
    '<path d="M6 3h12a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 18 21H6a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 6 3Z"/><path d="M8.5 7.5h7M8.5 12h7M8.5 16.5h4"/>',
};

/**
 * Build an icon as a safe static SVG string.
 * @param {keyof typeof PATHS | string} name
 * @param {number} [size]
 * @param {string} [extraClass]
 * @returns {string}
 */
export function iconSvg(name, size = 16, extraClass = "") {
  const body = PATHS[name] ?? PATHS.file;
  const cls = extraClass ? `icon ${extraClass}` : "icon";
  return `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

/**
 * An `<img>`-shaped icon value for a fallback file/folder glyph.
 * Kept as a data URL so every row uses the same `<img>` code path.
 * @param {boolean} isFolder
 * @returns {string}
 */
export function fallbackIconUrl(isFolder) {
  const body = isFolder
    ? '<path d="M2 5.5A2.5 2.5 0 0 1 4.5 3h4.2c.7 0 1.3.3 1.8.8l1.6 1.7h7.4A2.5 2.5 0 0 1 22 8v11.5A2.5 2.5 0 0 1 19.5 22h-15A2.5 2.5 0 0 1 2 19.5Z" fill="#3B99FC" fill-opacity=".24"/><path d="M2 8.5A2.5 2.5 0 0 1 4.5 6h15A2.5 2.5 0 0 1 22 8.5v11A2.5 2.5 0 0 1 19.5 22h-15A2.5 2.5 0 0 1 2 19.5Z" fill="#3B99FC"/>'
    : '<path d="M5 2.5h8.5L19 8v13.5H5Z" fill="#8E8E93" fill-opacity=".18"/><path d="M13.5 2.5 19 8h-5.5Z" fill="#8E8E93" fill-opacity=".4"/><path d="M5 2.5h8.5L19 8v13.5H5Z" fill="none" stroke="#8E8E93" stroke-width="1.4" stroke-linejoin="round"/>';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24">${body}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
