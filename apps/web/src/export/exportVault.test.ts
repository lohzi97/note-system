import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultServerUrl, useSettingsStore } from '../settings/settings-store';
import {
  exportVault,
  filenameFromContentDisposition,
  formatExportSize,
  isAndroidTauri,
  vaultExportFilename,
} from './exportVault';

const pluginMocks = vi.hoisted(() => ({
  save: vi.fn(),
  writeFile: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({ save: pluginMocks.save }));
vi.mock('@tauri-apps/plugin-fs', () => ({ writeFile: pluginMocks.writeFile }));

const DESKTOP_USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36';
const ANDROID_USER_AGENT =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Mobile Safari/537.36';

interface FakeResponseOptions {
  status?: number;
  disposition?: string | null;
  blob?: Blob;
  errorBody?: unknown;
}

function fakeResponse(options: FakeResponseOptions = {}): Response {
  const status = options.status ?? 200;
  const blob = options.blob ?? new Blob(['zip-bytes'], { type: 'application/zip' });
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === 'content-disposition' ? (options.disposition ?? null) : null,
    },
    blob: async () => blob,
    json: async () => options.errorBody ?? { error: 'not found' },
  } as unknown as Response;
}

function enterTauri(userAgent: string): void {
  Object.defineProperty(window, '__TAURI_INTERNALS__', {
    value: {},
    configurable: true,
    writable: true,
  });
  Object.defineProperty(navigator, 'userAgent', { value: userAgent, configurable: true });
}

function bytesOf(value: string): number[] {
  return Array.from(value, (char) => char.charCodeAt(0));
}

let fetchMock: ReturnType<typeof vi.fn>;
let createObjectURL: ReturnType<typeof vi.fn>;
let revokeObjectURL: ReturnType<typeof vi.fn>;
let anchorDownloads: { href: string; download: string }[];
let clickSpy: ReturnType<typeof vi.spyOn>;
let originalUserAgent = '';
let originalCreateObjectURL: unknown;
let originalRevokeObjectURL: unknown;

type ObjectUrlApi = {
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
};

beforeEach(() => {
  originalUserAgent = navigator.userAgent;
  originalCreateObjectURL = (URL as unknown as ObjectUrlApi).createObjectURL;
  originalRevokeObjectURL = (URL as unknown as ObjectUrlApi).revokeObjectURL;

  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  createObjectURL = vi.fn(() => 'blob:mock-download');
  revokeObjectURL = vi.fn();
  (URL as unknown as ObjectUrlApi).createObjectURL = createObjectURL;
  (URL as unknown as ObjectUrlApi).revokeObjectURL = revokeObjectURL;
  anchorDownloads = [];
  clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    anchorDownloads.push({ href: this.href, download: this.download });
  });
  pluginMocks.save.mockReset();
  pluginMocks.writeFile.mockReset();
  useSettingsStore.setState({ serverUrl: 'https://notes.example.com/', token: ' secret-token ' });
});

afterEach(() => {
  vi.unstubAllGlobals();
  clickSpy.mockRestore();
  Object.defineProperty(navigator, 'userAgent', {
    value: originalUserAgent,
    configurable: true,
  });
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  const urlApi = URL as unknown as ObjectUrlApi;
  if (originalCreateObjectURL === undefined) delete urlApi.createObjectURL;
  else urlApi.createObjectURL = originalCreateObjectURL as (blob: Blob) => string;
  if (originalRevokeObjectURL === undefined) delete urlApi.revokeObjectURL;
  else urlApi.revokeObjectURL = originalRevokeObjectURL as (url: string) => void;
  useSettingsStore.setState({ serverUrl: defaultServerUrl(), token: '' });
});

describe('vault export helpers', () => {
  it('derives the default filename from the local date', () => {
    expect(vaultExportFilename(new Date(2026, 11, 20))).toBe('notes-vault-2026-12-20.zip');
    expect(vaultExportFilename(new Date(2027, 0, 5))).toBe('notes-vault-2027-01-05.zip');
  });

  it('formats byte sizes for the confirmation', () => {
    expect(formatExportSize(0)).toBe('0 B');
    expect(formatExportSize(512)).toBe('512 B');
    expect(formatExportSize(1024)).toBe('1.0 KB');
    expect(formatExportSize(1536)).toBe('1.5 KB');
    expect(formatExportSize(10 * 1024)).toBe('10 KB');
    expect(formatExportSize(1024 * 1024)).toBe('1.0 MB');
  });

  it('reads a filename from Content-Disposition without trusting a path', () => {
    expect(
      filenameFromContentDisposition('attachment; filename="notes-vault-2026-12-20.zip"'),
    ).toBe('notes-vault-2026-12-20.zip');
    expect(filenameFromContentDisposition("attachment; filename*=UTF-8''notes%20vault.zip")).toBe(
      'notes vault.zip',
    );
    expect(filenameFromContentDisposition('attachment; filename="../../escape.zip"')).toBe(
      'escape.zip',
    );
    expect(filenameFromContentDisposition('attachment')).toBeNull();
    expect(filenameFromContentDisposition(null)).toBeNull();
  });
});

describe('exporting from the web app', () => {
  it('fetches the archive with the bearer token and downloads it', async () => {
    fetchMock.mockResolvedValue(
      fakeResponse({
        disposition: 'attachment; filename="notes-vault-2026-12-20.zip"',
        blob: new Blob(['zip-bytes'], { type: 'application/zip' }),
      }),
    );

    const outcome = await exportVault();

    expect(fetchMock).toHaveBeenCalledWith('https://notes.example.com/api/v1/export', {
      method: 'GET',
      headers: { Authorization: 'Bearer secret-token' },
    });
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(anchorDownloads).toEqual([
      { href: 'blob:mock-download', download: 'notes-vault-2026-12-20.zip' },
    ]);
    expect(outcome).toEqual({
      status: 'saved',
      filename: 'notes-vault-2026-12-20.zip',
      bytes: 9,
      method: 'download',
    });
    expect(pluginMocks.save).not.toHaveBeenCalled();
    expect(pluginMocks.writeFile).not.toHaveBeenCalled();
  });

  it('falls back to the dated filename when the response has no disposition', async () => {
    fetchMock.mockResolvedValue(fakeResponse());

    const outcome = await exportVault();

    expect(outcome.status).toBe('saved');
    if (outcome.status !== 'saved') throw new Error('expected a saved outcome');
    expect(outcome.filename).toMatch(/^notes-vault-\d{4}-\d{2}-\d{2}\.zip$/);
    expect(anchorDownloads).toHaveLength(1);
    expect(anchorDownloads[0]?.download).toBe(outcome.filename);
  });

  it('reports a server error inline without downloading anything', async () => {
    fetchMock.mockResolvedValue(
      fakeResponse({ status: 401, errorBody: { error: 'unauthorized' } }),
    );

    await expect(exportVault()).resolves.toEqual({ status: 'error', error: 'unauthorized' });
    expect(anchorDownloads).toHaveLength(0);
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('reports a network failure', async () => {
    fetchMock.mockRejectedValue(new Error('Failed to fetch'));

    await expect(exportVault()).resolves.toEqual({
      status: 'error',
      error: 'Failed to fetch',
    });
  });
});

describe('exporting from the desktop shell', () => {
  it('saves through the native dialog and fs plugin', async () => {
    enterTauri(DESKTOP_USER_AGENT);
    const blob = new Blob(['zip-bytes'], { type: 'application/zip' });
    fetchMock.mockResolvedValue(
      fakeResponse({ disposition: 'attachment; filename="ignored.zip"', blob }),
    );
    pluginMocks.save.mockResolvedValue('/home/me/Downloads/vault.zip');
    pluginMocks.writeFile.mockResolvedValue(undefined);

    const outcome = await exportVault();

    expect(pluginMocks.save).toHaveBeenCalledWith({
      defaultPath: expect.stringMatching(/^notes-vault-\d{4}-\d{2}-\d{2}\.zip$/),
      filters: [{ name: 'Zip archive', extensions: ['zip'] }],
    });
    expect(pluginMocks.writeFile).toHaveBeenCalledTimes(1);
    const [path, written] = pluginMocks.writeFile.mock.calls[0] ?? [];
    expect(path).toBe('/home/me/Downloads/vault.zip');
    expect(Array.from(written as Uint8Array)).toEqual(bytesOf('zip-bytes'));
    expect(outcome).toEqual({
      status: 'saved',
      filename: 'vault.zip',
      bytes: blob.size,
      method: 'file',
    });
    expect(anchorDownloads).toEqual([]);
  });

  it('treats a cancelled dialog as a no-op', async () => {
    enterTauri(DESKTOP_USER_AGENT);
    fetchMock.mockResolvedValue(fakeResponse());
    pluginMocks.save.mockResolvedValue(null);

    await expect(exportVault()).resolves.toEqual({ status: 'cancelled' });
    expect(pluginMocks.writeFile).not.toHaveBeenCalled();
    expect(anchorDownloads).toEqual([]);
  });

  it('reports a write failure from the fs plugin', async () => {
    enterTauri(DESKTOP_USER_AGENT);
    fetchMock.mockResolvedValue(fakeResponse());
    pluginMocks.save.mockResolvedValue('/home/me/Downloads/vault.zip');
    pluginMocks.writeFile.mockRejectedValue(new Error('fs.write_file not allowed'));

    await expect(exportVault()).resolves.toEqual({
      status: 'error',
      error: 'fs.write_file not allowed',
    });
  });
});

describe('exporting from the Android shell', () => {
  it('falls back to the browser download and flags the Android hint', async () => {
    enterTauri(ANDROID_USER_AGENT);
    fetchMock.mockResolvedValue(
      fakeResponse({ disposition: 'attachment; filename="notes-vault-2026-12-20.zip"' }),
    );

    expect(isAndroidTauri()).toBe(true);
    const outcome = await exportVault();

    expect(outcome).toMatchObject({ status: 'saved', method: 'download' });
    expect(anchorDownloads).toHaveLength(1);
    expect(pluginMocks.save).not.toHaveBeenCalled();
    expect(pluginMocks.writeFile).not.toHaveBeenCalled();
  });
});
