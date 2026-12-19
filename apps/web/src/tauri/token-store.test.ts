import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from './invoke';
import {
  SETTINGS_STORAGE_KEY,
  clearToken,
  getToken,
  isKeychainAvailable,
  setToken,
} from './token-store';

vi.mock('./invoke', () => ({ invoke: vi.fn() }));

const invokeMock = invoke as unknown as ReturnType<typeof vi.fn>;

function mockInvoke(handler: (command: string, args?: unknown) => unknown): void {
  invokeMock.mockImplementation(async (command: string, args?: unknown) => handler(command, args));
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

function writeRecord(record: Record<string, unknown>): void {
  window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(record));
}

function storedRecord(): Record<string, unknown> {
  const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

describe('token store', () => {
  beforeEach(() => {
    leaveTauri();
    window.localStorage.clear();
    invokeMock.mockReset();
  });

  afterEach(() => {
    leaveTauri();
    window.localStorage.clear();
  });

  it('falls back to browser storage outside Tauri without invoking commands', async () => {
    writeRecord({ serverUrl: 'https://notes.example.com', token: 'legacy' });

    await expect(isKeychainAvailable()).resolves.toEqual({
      available: false,
      reason: 'not running in the desktop app',
    });
    await expect(getToken()).resolves.toEqual({
      token: 'legacy',
      backend: 'localStorage',
      reason: 'not running in the desktop app',
    });
    await expect(setToken('next')).resolves.toEqual({
      backend: 'localStorage',
      reason: 'not running in the desktop app',
    });
    expect(storedRecord()).toEqual({ serverUrl: 'https://notes.example.com', token: 'next' });

    await clearToken();
    expect(storedRecord()).toEqual({ serverUrl: 'https://notes.example.com' });
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('reads, writes and clears the token through the keychain when it is available', async () => {
    enterTauri();
    mockInvoke((command) => {
      if (command === 'keychain_available') return true;
      if (command === 'keychain_load') return 'secret';
      if (command === 'keychain_save' || command === 'keychain_clear') return null;
      throw new Error(`unexpected command ${command}`);
    });
    writeRecord({ serverUrl: 'https://notes.example.com', token: 'stale' });

    await expect(isKeychainAvailable()).resolves.toEqual({ available: true });
    await expect(getToken()).resolves.toEqual({ token: 'secret', backend: 'keychain' });
    // The keychain wins: any stale copy in browser storage is removed.
    expect(storedRecord()).toEqual({ serverUrl: 'https://notes.example.com' });

    await expect(setToken('fresh')).resolves.toEqual({ backend: 'keychain' });
    expect(invokeMock).toHaveBeenCalledWith('keychain_save', { token: 'fresh' });
    expect(storedRecord()).toEqual({ serverUrl: 'https://notes.example.com' });

    await clearToken();
    expect(invokeMock).toHaveBeenCalledWith('keychain_clear');
    expect(storedRecord()).toEqual({ serverUrl: 'https://notes.example.com' });
  });

  it('falls back to browser storage when the keychain is unavailable', async () => {
    enterTauri();
    const reason = 'Could not access platform secure storage: no session bus';
    mockInvoke((command) => {
      if (command === 'keychain_available') return false;
      if (command === 'keychain_load') throw new Error(reason);
      throw new Error(`unexpected command ${command}`);
    });
    writeRecord({ serverUrl: 'https://notes.example.com', token: 'fallback' });

    await expect(isKeychainAvailable()).resolves.toEqual({ available: false, reason });
    await expect(getToken()).resolves.toEqual({
      token: 'fallback',
      backend: 'localStorage',
      reason,
    });
    await expect(setToken('saved')).resolves.toEqual({ backend: 'localStorage', reason });
    expect(storedRecord()).toEqual({ serverUrl: 'https://notes.example.com', token: 'saved' });
    expect(invokeMock).not.toHaveBeenCalledWith('keychain_save', expect.anything());
  });

  it('falls back to browser storage when a keychain call fails', async () => {
    enterTauri();
    mockInvoke((command) => {
      if (command === 'keychain_available') return true;
      if (command === 'keychain_load' || command === 'keychain_save') {
        throw new Error('keyring is locked');
      }
      throw new Error(`unexpected command ${command}`);
    });
    writeRecord({ serverUrl: 'https://notes.example.com', token: 'fallback' });

    await expect(getToken()).resolves.toEqual({
      token: 'fallback',
      backend: 'localStorage',
      reason: 'keyring is locked',
    });
    await expect(setToken('saved')).resolves.toEqual({
      backend: 'localStorage',
      reason: 'keyring is locked',
    });
    expect(storedRecord()).toEqual({ serverUrl: 'https://notes.example.com', token: 'saved' });
  });

  it('migrates a browser-stored token into an empty keychain', async () => {
    enterTauri();
    const saves: unknown[] = [];
    mockInvoke((command, args) => {
      if (command === 'keychain_available') return true;
      if (command === 'keychain_load') return null;
      if (command === 'keychain_save') {
        saves.push(args);
        return null;
      }
      throw new Error(`unexpected command ${command}`);
    });
    writeRecord({ serverUrl: 'https://notes.example.com', token: 'legacy' });

    await expect(getToken()).resolves.toEqual({ token: 'legacy', backend: 'keychain' });
    expect(saves).toEqual([{ token: 'legacy' }]);
    expect(storedRecord()).toEqual({ serverUrl: 'https://notes.example.com' });
  });

  it('reports an empty keychain as no token', async () => {
    enterTauri();
    mockInvoke((command) => {
      if (command === 'keychain_available') return true;
      if (command === 'keychain_load') return null;
      throw new Error(`unexpected command ${command}`);
    });

    await expect(getToken()).resolves.toEqual({ token: '', backend: 'keychain' });
  });
});
