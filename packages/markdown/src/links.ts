/**
 * Link-target helpers shared by the preview and any other consumer that maps
 * markdown links onto vault paths. Pure string logic, no DOM.
 */

const SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/**
 * True when a markdown link target is a path inside the vault rather than an
 * external URL, a fragment-only link, a root-absolute path or a protocol-relative
 * URL. `mailto:`, `data:`, `tel:` and friends are not relative.
 */
export function isRelativeTarget(target: string): boolean {
  const trimmed = target.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/') || trimmed.startsWith('#') || trimmed.startsWith('\\')) return false;
  if (SCHEME_PATTERN.test(trimmed)) return false;
  return true;
}

/**
 * Resolve a relative markdown link target against the folder of the current note
 * (`basePath`, `""` for the vault root) and return a normalised vault-relative POSIX
 * path.
 *
 * - Query (`?v=1`) and fragment (`#heading`) parts are dropped.
 * - Percent-encoding is decoded after the query is stripped, so `%3F` stays part of
 *   the filename.
 * - `.` and `..` segments are resolved; a target that would escape the vault root is
 *   rejected (`null`).
 * - External URLs, root-absolute paths and fragment-only targets return `null`, so
 *   callers can leave them untouched.
 */
export function resolveRelativeLink(basePath: string, target: string): string | null {
  if (!isRelativeTarget(target)) return null;

  let path = target.trim();
  const cut = path.search(/[?#]/);
  if (cut >= 0) path = path.slice(0, cut);
  if (!path) return null;

  try {
    path = decodeURIComponent(path);
  } catch {
    return null;
  }
  if (!path || path.startsWith('/')) return null;

  const segments: string[] = [];
  const parts = [...basePath.split('/'), ...path.split('/')];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(part);
  }
  return segments.length > 0 ? segments.join('/') : null;
}
