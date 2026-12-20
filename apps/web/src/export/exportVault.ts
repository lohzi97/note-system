import { useSettingsStore } from '../settings/settings-store';
import { isDesktopTauri, isTauri } from '../tauri/is-tauri';
import { saveVaultFile } from '../tauri/export';

export const VAULT_EXPORT_PATH = '/api/v1/export';

export type ExportOutcome =
  | { status: 'saved'; filename: string; bytes: number; method: 'download' | 'file' }
  | { status: 'cancelled' }
  | { status: 'error'; error: string };

/** `notes-vault-YYYY-MM-DD.zip` in the user's local time, matching the server's default name. */
export function vaultExportFilename(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `notes-vault-${year}-${month}-${day}.zip`;
}

/** True inside the Android Tauri webview, where WebView downloads may not reach the user. */
export function isAndroidTauri(): boolean {
  return isTauri() && typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
}

export function formatExportSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/** Extracts the filename from `Content-Disposition`, keeping only the basename. */
export function filenameFromContentDisposition(header: string | null): string | null {
  if (header === null) return null;
  const extended = /filename\*=(?:UTF-8'')?([^;]+)/i.exec(header);
  const plain = /filename="([^"]+)"|filename=([^;]+)/i.exec(header);
  const raw = extended?.[1] ?? plain?.[1] ?? plain?.[2];
  if (raw === undefined) return null;
  let name = raw.trim().replace(/^"|"$/g, '');
  try {
    name = decodeURIComponent(name);
  } catch {
    // Not URL-encoded: keep the raw value.
  }
  // A server-supplied path must never pick the download folder.
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = Array.from(base)
    .filter((char) => {
      const code = char.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join('')
    .trim();
  return cleaned === '' ? null : cleaned;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Revoking immediately can cancel the navigation in some browsers; let the download start.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function responseError(response: Response): Promise<string> {
  let message = `HTTP ${response.status}`;
  try {
    const body: unknown = await response.json();
    if (
      typeof body === 'object' &&
      body !== null &&
      'error' in body &&
      typeof (body as { error?: unknown }).error === 'string'
    ) {
      message = (body as { error: string }).error;
    }
  } catch {
    // Non-JSON error body: keep the status line.
  }
  return message;
}

/**
 * Downloads the server's vault archive. Desktop Tauri shells save it through the native dialog
 * and fs plugin; browser/PWA and mobile Tauri webviews use an object-URL anchor download.
 * Android WebViews may not hand that download to the user, so Settings points Android users at
 * the web app instead.
 */
export async function exportVault(): Promise<ExportOutcome> {
  try {
    const state = useSettingsStore.getState();
    const response = await fetch(`${state.resolveBaseUrl()}${VAULT_EXPORT_PATH}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${state.token.trim()}` },
    });
    if (!response.ok) return { status: 'error', error: await responseError(response) };
    const blob = await response.blob();

    if (isDesktopTauri()) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const saved = await saveVaultFile(bytes, vaultExportFilename());
      if (!saved.ok) {
        return saved.cancelled ? { status: 'cancelled' } : { status: 'error', error: saved.error };
      }
      return { status: 'saved', filename: saved.filename, bytes: blob.size, method: 'file' };
    }

    const filename =
      filenameFromContentDisposition(response.headers.get('content-disposition')) ??
      vaultExportFilename();
    downloadBlob(blob, filename);
    return { status: 'saved', filename, bytes: blob.size, method: 'download' };
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}
