import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SETTINGS_STORAGE_KEY,
  defaultMirrorDir,
  defaultServerUrl,
  isTauriRuntime,
  useSettingsStore,
} from './settings-store';

function stored(): Record<string, unknown> {
  const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

function enterTauri(): void {
  Object.defineProperty(window, '__TAURI_INTERNALS__', {
    value: {},
    configurable: true,
    writable: true,
  });
}

function leaveTauri(): void {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
}

describe('settings store', () => {
  beforeEach(() => {
    leaveTauri();
    window.localStorage.clear();
    useSettingsStore.setState({
      serverUrl: defaultServerUrl(),
      token: '',
      mirrorEnabled: false,
      mirrorDir: '',
      closeToTray: false,
      tokenBackend: 'localStorage',
      keychainReason: null,
    });
  });

  afterEach(() => {
    leaveTauri();
    window.localStorage.clear();
  });

  it('defaults the desktop mirror off in browser storage', () => {
    const state = useSettingsStore.getState();
    expect(state.mirrorEnabled).toBe(false);
    expect(state.mirrorDir).toBe('');
    expect(state.tokenBackend).toBe('localStorage');
    expect(state.keychainReason).toBeNull();
  });

  it('persists the mirror toggle and folder next to the server URL', () => {
    useSettingsStore
      .getState()
      .setSettings({ serverUrl: 'https://notes.example.com', token: 'tok' });
    useSettingsStore.getState().setMirror({ enabled: true, dir: '/home/me/Notes' });

    expect(useSettingsStore.getState().mirrorEnabled).toBe(true);
    expect(useSettingsStore.getState().mirrorDir).toBe('/home/me/Notes');
    expect(stored()).toEqual({
      serverUrl: 'https://notes.example.com',
      token: 'tok',
      mirrorEnabled: true,
      mirrorDir: '/home/me/Notes',
    });

    useSettingsStore.getState().setMirror({ enabled: false });
    expect(useSettingsStore.getState().mirrorEnabled).toBe(false);
    expect(useSettingsStore.getState().mirrorDir).toBe('/home/me/Notes');
    expect(stored()).toMatchObject({ mirrorEnabled: false, mirrorDir: '/home/me/Notes' });
  });

  it('keeps the desktop fields when the token changes', () => {
    useSettingsStore.getState().setMirror({ enabled: true, dir: '/home/me/Notes' });
    useSettingsStore.getState().setSettings({ token: 'new-token' });
    expect(stored()).toMatchObject({
      mirrorEnabled: true,
      mirrorDir: '/home/me/Notes',
      token: 'new-token',
    });
  });

  it('persists the close-to-tray toggle and keeps it across other updates', () => {
    useSettingsStore.getState().setCloseToTray(true);
    expect(useSettingsStore.getState().closeToTray).toBe(true);
    expect(stored()).toEqual({
      serverUrl: defaultServerUrl(),
      mirrorEnabled: false,
      mirrorDir: '',
      closeToTray: true,
    });

    useSettingsStore.getState().setSettings({ token: 'tok' });
    expect(useSettingsStore.getState().closeToTray).toBe(true);
    expect(stored()).toMatchObject({ token: 'tok', closeToTray: true });

    useSettingsStore.getState().setMirror({ enabled: true, dir: '/home/me/Notes' });
    expect(useSettingsStore.getState().closeToTray).toBe(true);
    expect(stored()).toMatchObject({ mirrorEnabled: true, closeToTray: true });

    useSettingsStore.getState().setCloseToTray(false);
    expect(useSettingsStore.getState().closeToTray).toBe(false);
    expect(stored()).not.toHaveProperty('closeToTray');
  });

  it('hydrates a keychain token without writing browser storage', () => {
    useSettingsStore.getState().hydrateToken('keychain-token', 'keychain');
    const state = useSettingsStore.getState();
    expect(state.token).toBe('keychain-token');
    expect(state.tokenBackend).toBe('keychain');
    expect(state.keychainReason).toBeNull();
    expect(stored()).toEqual({});
  });

  it('records why the keychain was unavailable', () => {
    useSettingsStore.getState().hydrateToken('local-token', 'localStorage', 'no session bus');
    expect(useSettingsStore.getState().tokenBackend).toBe('localStorage');
    expect(useSettingsStore.getState().keychainReason).toBe('no session bus');
  });

  it('uses the hosted hub in Tauri and has no mirror folder outside it', async () => {
    enterTauri();
    expect(isTauriRuntime()).toBe(true);
    expect(defaultServerUrl()).toBe('https://notes.lohzi.com');
    leaveTauri();
    expect(isTauriRuntime()).toBe(false);
    await expect(defaultMirrorDir()).resolves.toBe('');
  });
});
