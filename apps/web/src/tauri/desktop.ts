import type { SyncStatus } from '@notes/sync-engine';
import { disable, enable, isEnabled } from '@tauri-apps/plugin-autostart';
import { invoke } from './invoke';
import { isDesktopTauri } from './is-tauri';

export interface TraySyncState {
  status: SyncStatus;
  pendingCount: number;
  retryDelayMs?: number | undefined;
}

/** Short status line shown in the tray menu's disabled "Sync status" item. */
export function syncTrayLabel(sync: TraySyncState): string {
  switch (sync.status) {
    case 'live':
      return 'Sync: Live';
    case 'syncing':
      return 'Sync: Syncing…';
    case 'connecting':
      return 'Sync: Reconnecting…';
    case 'offline':
      return sync.pendingCount > 0
        ? `Sync: Offline (${sync.pendingCount} pending)`
        : 'Sync: Offline';
    case 'error':
      return 'Sync: Error';
    default:
      return 'Sync: Idle';
  }
}

let lastTrayStatus = '';

/** Updates the tray's sync status item. No-op outside the desktop shell. */
export async function setTrayStatus(text: string): Promise<void> {
  if (!isDesktopTauri() || text === lastTrayStatus) return;
  lastTrayStatus = text;
  try {
    await invoke('set_tray_status', { text });
  } catch {
    // The tray may be unavailable (no appindicator host); the status bar still shows sync state.
    lastTrayStatus = '';
  }
}

/** Tells the Rust shell whether closing the main window should hide it to the tray. */
export async function applyCloseToTray(enabled: boolean): Promise<void> {
  if (!isDesktopTauri()) return;
  try {
    await invoke('set_close_to_tray', { enabled });
  } catch {
    // Older shells or a missing tray: closing keeps its default (quit) behaviour.
  }
}

/** Reads the OS login-autostart flag; `null` when unavailable or not running on desktop. */
export async function getAutostartEnabled(): Promise<boolean | null> {
  if (!isDesktopTauri()) return null;
  try {
    return await isEnabled();
  } catch {
    return null;
  }
}

export interface AutostartResult {
  ok: boolean;
  error?: string;
}

/** Enables or disables launch-at-login; returns the error message on failure. */
export async function setAutostartEnabled(enabled: boolean): Promise<AutostartResult> {
  if (!isDesktopTauri()) return { ok: false, error: 'not running in the desktop app' };
  try {
    if (enabled) await enable();
    else await disable();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
