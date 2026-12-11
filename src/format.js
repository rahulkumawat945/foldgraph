/**
 * Formatting helpers shared by the shell and the views that follow.
 * Plain JavaScript, locale-aware, no dependencies.
 */

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB"];

/**
 * Format a byte count with binary units (1 KB = 1024 B).
 * @param {number} bytes
 * @param {string} [locale]
 * @returns {string}
 */
export function formatBytes(bytes, locale) {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;

  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }

  const digits = value >= 10 ? 0 : 1;
  const formatted = new Intl.NumberFormat(locale, {
    maximumFractionDigits: digits,
  }).format(value);
  return `${formatted} ${BYTE_UNITS[unit]}`;
}

/**
 * Format a millisecond timestamp with the platform locale.
 * @param {number} timestamp
 * @param {string} [locale]
 * @returns {string}
 */
export function formatDate(timestamp, locale) {
  if (!Number.isFinite(timestamp)) return "—";
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(timestamp));
}

/**
 * Truncate a name in the middle, keeping the start and extension visible.
 * @param {string} name
 * @param {number} [max]
 * @returns {string}
 */
export function truncateMiddle(name, max = 32) {
  const text = String(name ?? "");
  if (max <= 1) return text.slice(0, Math.max(0, max));
  if (text.length <= max) return text;

  const keep = max - 1;
  const head = Math.ceil(keep / 2);
  const tail = Math.floor(keep / 2);
  return `${text.slice(0, head)}…${text.slice(text.length - tail)}`;
}
