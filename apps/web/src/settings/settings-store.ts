import { homeDir, join } from '@tauri-apps/api/path';
import { create } from 'zustand';
import { createClient, normalizeBaseUrl } from '../api/client';
import { isTauri } from '../tauri/is-tauri';
import {
  SETTINGS_STORAGE_KEY,
  readFallbackToken,
  readSettingsRecord,
  setToken,
  writeFallbackToken,
  writeSettingsRecord,
  type TokenBackend,
} from '../tauri/token-store';

export { SETTINGS_STORAGE_KEY };
export type { TokenBackend };

export const REMOTE_SERVER_URL = 'https://notes.lohzi.com';

export function isTauriRuntime(): boolean {
  return isTauri();
}

/** Default server: the page origin for the PWA, the hosted hub for the Tauri shell. */
export function defaultServerUrl(): string {
  if (isTauriRuntime()) return REMOTE_SERVER_URL;
  if (typeof window === 'undefined') return REMOTE_SERVER_URL;
  return window.location.origin;
}

/** Default mirror folder (`$HOME/Notes`) inside the Tauri shell; empty in a browser. */
export async function defaultMirrorDir(): Promise<string> {
  if (!isTauriRuntime()) return '';
  try {
    return await join(await homeDir(), 'Notes');
  } catch {
    return '';
  }
}

function looksLocal(hostPort: string): boolean {
  const host = hostPort.replace(/^\[|\]$/g, '').split(':')[0] ?? '';
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local')
  );
}

/**
 * Normalises a user-entered server address: adds http(s):// when missing (http for local hosts),
 * strips a trailing slash and ignores an empty value in favour of the default.
 */
export function resolveBaseUrl(input: string, fallback: string = defaultServerUrl()): string {
  const trimmed = input.trim();
  if (trimmed === '') return normalizeBaseUrl(fallback);
  let candidate = trimmed;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    const scheme = looksLocal(candidate.split('/')[0] ?? '') ? 'http' : 'https';
    candidate = `${scheme}://${candidate}`;
  }
  try {
    const url = new URL(candidate);
    const path = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '');
    return normalizeBaseUrl(`${url.origin}${path}`);
  } catch {
    return normalizeBaseUrl(trimmed);
  }
}

export type ConnectionResult = { ok: true; version: string } | { ok: false; error: string };

export async function testConnection(input: {
  serverUrl: string;
  token: string;
}): Promise<ConnectionResult> {
  try {
    const client = createClient({
      baseUrl: resolveBaseUrl(input.serverUrl),
      token: input.token.trim(),
    });
    const health = await client.health();
    return { ok: true, version: health.version };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export interface SettingsState {
  serverUrl: string;
  token: string;
  /** Desktop only: mirror the vault into `mirrorDir` as plain files. Off by default. */
  mirrorEnabled: boolean;
  mirrorDir: string;
  /** Desktop only: closing the window hides it to the tray instead of quitting. Off by default. */
  closeToTray: boolean;
  tokenBackend: TokenBackend;
  /** Why the system keychain is unavailable, when `tokenBackend` fell back to localStorage. */
  keychainReason: string | null;
  setSettings(next: { serverUrl?: string; token?: string }): void;
  setMirror(next: { enabled?: boolean; dir?: string }): void;
  setCloseToTray(enabled: boolean): void;
  /** Applies a token loaded from storage at startup without writing it back. */
  hydrateToken(token: string, backend: TokenBackend, reason?: string | null): void;
  resolveBaseUrl(): string;
  testConnection(): Promise<ConnectionResult>;
}

interface StoredSettings {
  serverUrl: string;
  token: string;
  mirrorEnabled: boolean;
  mirrorDir: string;
  closeToTray: boolean;
}

function readStoredSettings(): StoredSettings {
  const fallback = defaultServerUrl();
  const record = readSettingsRecord();
  return {
    serverUrl: typeof record.serverUrl === 'string' ? record.serverUrl : fallback,
    token: readFallbackToken(),
    mirrorEnabled: record.mirrorEnabled === true,
    mirrorDir: typeof record.mirrorDir === 'string' ? record.mirrorDir : '',
    closeToTray: record.closeToTray === true,
  };
}

function writeStoredSettings(next: {
  serverUrl: string;
  mirrorEnabled: boolean;
  mirrorDir: string;
  closeToTray: boolean;
}): void {
  const record = readSettingsRecord();
  record.serverUrl = next.serverUrl;
  record.mirrorEnabled = next.mirrorEnabled;
  record.mirrorDir = next.mirrorDir;
  // Omitted while off so the stored record keeps its existing shape for the default state.
  if (next.closeToTray) record.closeToTray = true;
  else delete record.closeToTray;
  writeSettingsRecord(record);
}

function persistToken(token: string): void {
  if (!isTauri()) {
    writeFallbackToken(token);
    return;
  }
  void setToken(token).then((status) => {
    useSettingsStore.setState({
      tokenBackend: status.backend,
      keychainReason: status.reason ?? null,
    });
  });
}

const initial = readStoredSettings();

export const useSettingsStore = create<SettingsState>((set, get) => ({
  serverUrl: initial.serverUrl,
  token: initial.token,
  mirrorEnabled: initial.mirrorEnabled,
  mirrorDir: initial.mirrorDir,
  closeToTray: initial.closeToTray,
  tokenBackend: isTauri() ? 'keychain' : 'localStorage',
  keychainReason: null,

  setSettings(next): void {
    const current = get();
    const serverUrl = next.serverUrl !== undefined ? next.serverUrl : current.serverUrl;
    const token = next.token !== undefined ? next.token.trim() : current.token;
    writeStoredSettings({
      serverUrl,
      mirrorEnabled: current.mirrorEnabled,
      mirrorDir: current.mirrorDir,
      closeToTray: current.closeToTray,
    });
    set({ serverUrl, token });
    if (next.token !== undefined) persistToken(token);
  },

  setMirror(next): void {
    const current = get();
    const mirrorEnabled = next.enabled !== undefined ? next.enabled : current.mirrorEnabled;
    const mirrorDir = next.dir !== undefined ? next.dir : current.mirrorDir;
    writeStoredSettings({
      serverUrl: current.serverUrl,
      mirrorEnabled,
      mirrorDir,
      closeToTray: current.closeToTray,
    });
    set({ mirrorEnabled, mirrorDir });
  },

  setCloseToTray(enabled): void {
    const current = get();
    writeStoredSettings({
      serverUrl: current.serverUrl,
      mirrorEnabled: current.mirrorEnabled,
      mirrorDir: current.mirrorDir,
      closeToTray: enabled,
    });
    set({ closeToTray: enabled });
  },

  hydrateToken(token, backend, reason): void {
    set({ token, tokenBackend: backend, keychainReason: reason ?? null });
  },

  resolveBaseUrl(): string {
    return resolveBaseUrl(get().serverUrl);
  },

  testConnection(): Promise<ConnectionResult> {
    return testConnection({ serverUrl: get().serverUrl, token: get().token });
  },
}));
