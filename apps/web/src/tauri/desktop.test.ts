import { afterEach, describe, expect, it } from 'vitest';
import {
  applyCloseToTray,
  getAutostartEnabled,
  setAutostartEnabled,
  setTrayStatus,
  syncTrayLabel,
} from './desktop';
import { isDesktopTauri } from './is-tauri';

describe('tray sync label', () => {
  it('maps every sync status to a short tray line', () => {
    expect(syncTrayLabel({ status: 'live', pendingCount: 0 })).toBe('Sync: Live');
    expect(syncTrayLabel({ status: 'syncing', pendingCount: 3 })).toBe('Sync: Syncing…');
    expect(syncTrayLabel({ status: 'connecting', pendingCount: 0 })).toBe('Sync: Reconnecting…');
    expect(syncTrayLabel({ status: 'offline', pendingCount: 0 })).toBe('Sync: Offline');
    expect(syncTrayLabel({ status: 'offline', pendingCount: 2 })).toBe('Sync: Offline (2 pending)');
    expect(syncTrayLabel({ status: 'error', pendingCount: 0 })).toBe('Sync: Error');
    expect(syncTrayLabel({ status: 'idle', pendingCount: 0 })).toBe('Sync: Idle');
  });
});

describe('desktop helpers outside Tauri', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  });

  it('treats a plain browser as neither Tauri nor desktop', async () => {
    expect(isDesktopTauri()).toBe(false);
    await expect(setTrayStatus('Sync: Live')).resolves.toBeUndefined();
    await expect(applyCloseToTray(true)).resolves.toBeUndefined();
    await expect(getAutostartEnabled()).resolves.toBeNull();
    await expect(setAutostartEnabled(true)).resolves.toEqual({
      ok: false,
      error: 'not running in the desktop app',
    });
  });

  it('does not treat a mobile webview as desktop', () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: {},
      configurable: true,
      writable: true,
    });
    const original = navigator.userAgent;
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36',
      configurable: true,
    });
    try {
      expect(isDesktopTauri()).toBe(false);
    } finally {
      Object.defineProperty(navigator, 'userAgent', { value: original, configurable: true });
    }
  });
});
