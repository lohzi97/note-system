/** True inside the Tauri webview (desktop or mobile shell), false in a plain browser/PWA. */
export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}
