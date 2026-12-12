/**
 * Formatting helpers shared by the shell and the graph. Plain JavaScript,
 * locale-aware, no dependencies.
 */

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB"];

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "heic",
  "heif",
  "tiff",
  "bmp",
  "avif",
  "raw",
  "ico",
]);
const VIDEO_EXTENSIONS = new Set(["mp4", "mov", "m4v", "avi", "mkv", "webm", "wmv"]);
const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "aiff", "m4a", "flac", "ogg", "opus"]);
const ARCHIVE_EXTENSIONS = new Set(["zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "dmg", "iso"]);
const CODE_EXTENSIONS = new Set([
  "js",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "jsx",
  "rs",
  "py",
  "go",
  "rb",
  "java",
  "kt",
  "swift",
  "c",
  "h",
  "cc",
  "cpp",
  "hpp",
  "cs",
  "php",
  "sh",
  "zsh",
  "bash",
  "toml",
  "yaml",
  "yml",
  "xml",
  "html",
  "css",
  "scss",
]);
const DOCUMENT_EXTENSIONS = new Set(["md", "txt", "rtf", "doc", "docx", "pages", "epub"]);
const SPREADSHEET_EXTENSIONS = new Set(["csv", "tsv", "xls", "xlsx", "numbers"]);
const PRESENTATION_EXTENSIONS = new Set(["ppt", "pptx", "key"]);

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
 * Format a millisecond timestamp in the inspector's "Dec 11, 2026 at 1:42 PM"
 * shape, using the platform locale.
 * @param {number} timestampSeconds
 * @param {string} [locale]
 * @returns {string}
 */
export function formatDate(timestampSeconds, locale) {
  if (!Number.isFinite(timestampSeconds)) return "—";
  const date = new Date(timestampSeconds * 1000);
  if (Number.isNaN(date.getTime())) return "—";
  const day = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
  const time = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
  return `${day} at ${time}`;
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

/**
 * Human-readable node kind for the inspector.
 * @param {import("./store.js").NodeDto} node
 * @returns {string}
 */
export function kindLabel(node) {
  if (!node) return "—";
  const extension = extensionOf(node.name);
  if (node.isSymlink) {
    return node.kind === "folder" ? "Symbolic Link to Folder" : "Symbolic Link";
  }
  if (node.kind === "folder") return "Folder";
  if (node.isPackage) {
    return extension === "app" ? "Application" : "Package";
  }
  if (extension === "pdf") return "PDF Document";
  if (extension === "md") return "Markdown Document";
  if (extension === "json") return "JSON Configuration";
  if (extension === "png") return "PNG Image";
  if (IMAGE_EXTENSIONS.has(extension)) return "Image";
  if (VIDEO_EXTENSIONS.has(extension)) return "Video";
  if (AUDIO_EXTENSIONS.has(extension)) return "Audio";
  if (ARCHIVE_EXTENSIONS.has(extension)) return "Archive";
  if (DOCUMENT_EXTENSIONS.has(extension)) return "Document";
  if (SPREADSHEET_EXTENSIONS.has(extension)) return "Spreadsheet";
  if (PRESENTATION_EXTENSIONS.has(extension)) return "Presentation";
  if (CODE_EXTENSIONS.has(extension)) return "Source File";
  if (extension) return `${extension.toUpperCase()} File`;
  return "File";
}

/**
 * Split a path into breadcrumb segments under a root.
 * @param {string} path
 * @param {string} rootPath
 * @returns {{ name: string, path: string }[]}
 */
export function pathSegments(path, rootPath) {
  if (!rootPath) return [];
  const separator = rootPath.includes("\\") && !rootPath.includes("/") ? "\\" : "/";
  const trimmedRoot = rootPath.replace(/[\\/]+$/, "");
  const rootName = trimmedRoot === "" ? rootPath : baseName(trimmedRoot, separator);
  const segments = [{ name: rootName || rootPath, path: trimmedRoot === "" ? rootPath : trimmedRoot }];
  if (!path || path === trimmedRoot || path === rootPath) return segments;

  const normalizedPath = path.replace(/\\/g, separator === "\\" ? "\\" : "/");
  const prefix = trimmedRoot === "" ? separator : `${trimmedRoot}${separator}`;
  if (!normalizedPath.startsWith(prefix)) return segments;

  let current = trimmedRoot;
  for (const part of normalizedPath.slice(prefix.length).split(separator)) {
    if (!part) continue;
    current = `${current}${separator}${part}`;
    segments.push({ name: part, path: current });
  }
  return segments;
}

/**
 * The last path component.
 * @param {string} path
 * @param {string} [separator]
 * @returns {string}
 */
export function baseName(path, separator) {
  const text = String(path ?? "");
  const sep = separator ?? (text.includes("\\") && !text.includes("/") ? "\\" : "/");
  const trimmed = text.replace(/[\\/]+$/, "");
  const index = trimmed.lastIndexOf(sep);
  return index === -1 ? trimmed : trimmed.slice(index + 1);
}

/** The separator style used by a path. */
export function pathSeparator(path) {
  return String(path ?? "").includes("\\") && !String(path ?? "").includes("/")
    ? "\\"
    : "/";
}

/** The parent folder of a path, or `null` for a bare name. */
export function parentPath(path) {
  const text = String(path ?? "");
  const separator = pathSeparator(text);
  const trimmed = text.replace(/[\\/]+$/, "");
  const index = trimmed.lastIndexOf(separator);
  if (index === -1) return null;
  if (index === 0) return separator;
  const head = trimmed.slice(0, index);
  if (/^[A-Za-z]:$/.test(head)) return `${head}${separator}`;
  return head;
}

/** Join a folder and a leaf name using the folder's separator. */
export function joinPath(dir, name) {
  const separator = pathSeparator(dir);
  return String(dir).replace(/[\\/]+$/, "") + separator + String(name);
}

/**
 * Map a command error string to a short human message and a category.
 * @param {unknown} error
 * @returns {{ message: string, kind: "permission" | "missing" | "outside" | "unknown-root" | "other" }}
 */
export function friendlyError(error) {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const detail = raw.replace(/^[a-z_]+:\s*/i, "");
  const lower = detail.toLowerCase();

  if (
    lower.includes("permission denied") ||
    lower.includes("operation not permitted") ||
    lower.includes("access is denied")
  ) {
    return {
      message: "You don’t have permission to read this folder.",
      kind: "permission",
    };
  }
  if (
    lower.includes("unknown root") ||
    lower.includes("root does not exist")
  ) {
    return {
      message: "This folder is no longer open. Choose it again to reload the graph.",
      kind: "unknown-root",
    };
  }
  if (
    lower.includes("does not exist") ||
    lower.includes("not found") ||
    lower.includes("no such file")
  ) {
    return {
      message: "This item no longer exists on disk.",
      kind: "missing",
    };
  }
  if (lower.includes("outside the open root")) {
    return {
      message: "That path is outside the open folder, so FoldGraph won’t touch it.",
      kind: "outside",
    };
  }
  if (lower.includes("symbolic link")) {
    return {
      message: "This folder is a symbolic link, so FoldGraph won’t expand it.",
      kind: "other",
    };
  }
  const firstLine = detail.split("\n")[0].trim();
  return {
    message: firstLine || "Something went wrong.",
    kind: "other",
  };
}

/**
 * True when a listing error looks like a permission failure.
 * @param {string | null | undefined} error
 * @returns {boolean}
 */
export function isPermissionError(error) {
  if (!error) return false;
  return friendlyError(error).kind === "permission";
}

/**
 * Pluralize a count.
 * @param {number} count
 * @param {string} singular
 * @param {string} [plural]
 * @returns {string}
 */
export function plural(count, singular, plural) {
  return `${count} ${count === 1 ? singular : plural ?? `${singular}s`}`;
}

function extensionOf(name) {
  const text = String(name ?? "");
  const dot = text.lastIndexOf(".");
  if (dot <= 0 || dot === text.length - 1) return "";
  return text.slice(dot + 1).toLowerCase();
}
