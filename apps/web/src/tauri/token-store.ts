import { invoke } from './invoke';
import { isTauri } from './is-tauri';

/** localStorage key shared by the settings store and the token fallback. */
export const SETTINGS_STORAGE_KEY = 'note-system.settings';

export type TokenBackend = 'keychain' | 'localStorage';

export interface KeychainStatus {
  available: boolean;
  reason?: string;
}

export interface TokenStatus {
  backend: TokenBackend;
  reason?: string;
}

export interface LoadedToken extends TokenStatus {
  token: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Reads the settings JSON from localStorage; an absent or malformed value yields `{}`. */
export function readSettingsRecord(): Record<string, unknown> {
  try {
    if (typeof window === 'undefined') return {};
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    return parsed as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function writeSettingsRecord(record: Record<string, unknown>): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(record));
  } catch {
    // Storage disabled: settings last for the session only.
  }
}

export function readFallbackToken(): string {
  const record = readSettingsRecord();
  return typeof record.token === 'string' ? record.token : '';
}

export function writeFallbackToken(token: string): void {
  const record = readSettingsRecord();
  if (token === '') delete record.token;
  else record.token = token;
  writeSettingsRecord(record);
}

export function clearFallbackToken(): void {
  writeFallbackToken('');
}

/**
 * Checks whether the OS keychain can be used. Only the Tauri shell has the Rust commands;
 * a browser/PWA always falls back to localStorage.
 */
export async function isKeychainAvailable(): Promise<KeychainStatus> {
  if (!isTauri()) return { available: false, reason: 'not running in the desktop app' };
  try {
    const available = await invoke('keychain_available');
    if (available === true) return { available: true };
  } catch (error) {
    return { available: false, reason: errorMessage(error) };
  }
  // The boolean probe failed; ask the load command for the human-readable reason.
  try {
    await invoke('keychain_load');
  } catch (error) {
    return { available: false, reason: errorMessage(error) };
  }
  return { available: false, reason: 'system keychain is not available' };
}

function withReason<T extends TokenStatus>(status: T, reason: string | undefined): T {
  if (reason === undefined) return status;
  return { ...status, reason };
}

/** Loads the token from the OS keychain when available, otherwise from localStorage. */
export async function getToken(): Promise<LoadedToken> {
  const status = await isKeychainAvailable();
  if (status.available) {
    try {
      const stored = await invoke('keychain_load');
      if (typeof stored === 'string' && stored !== '') {
        // A keychain token wins over any copy left in browser storage by an older build.
        clearFallbackToken();
        return { token: stored, backend: 'keychain' };
      }
      const fallback = readFallbackToken();
      if (fallback !== '') {
        try {
          await invoke('keychain_save', { token: fallback });
          clearFallbackToken();
          return { token: fallback, backend: 'keychain' };
        } catch {
          return { token: fallback, backend: 'localStorage' };
        }
      }
      return { token: '', backend: 'keychain' };
    } catch (error) {
      return {
        token: readFallbackToken(),
        backend: 'localStorage',
        reason: errorMessage(error),
      };
    }
  }
  return withReason({ token: readFallbackToken(), backend: 'localStorage' }, status.reason);
}

/** Persists the token in the OS keychain when available, otherwise in localStorage. */
export async function setToken(token: string): Promise<TokenStatus> {
  const status = await isKeychainAvailable();
  if (status.available) {
    try {
      if (token === '') await invoke('keychain_clear');
      else await invoke('keychain_save', { token });
      clearFallbackToken();
      return { backend: 'keychain' };
    } catch (error) {
      writeFallbackToken(token);
      return { backend: 'localStorage', reason: errorMessage(error) };
    }
  }
  writeFallbackToken(token);
  return withReason({ backend: 'localStorage' }, status.reason);
}

/** Removes the token from both the keychain (when Tauri) and localStorage. */
export async function clearToken(): Promise<void> {
  if (isTauri()) {
    try {
      await invoke('keychain_clear');
    } catch {
      // Keychain unavailable: the browser-storage copy is still cleared below.
    }
  }
  clearFallbackToken();
}
