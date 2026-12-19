/** True inside the Tauri webview (desktop or mobile shell), false in a plain browser/PWA. */
export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * True inside the Tauri desktop shell (Linux, Windows, macOS). The mobile webviews count as
 * Tauri too, but the updater and autostart plugins do not exist there.
 */
export function isDesktopTauri(): boolean {
  if (!isTauri()) return false;
  if (typeof navigator === 'undefined') return false;
  return !/Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}
