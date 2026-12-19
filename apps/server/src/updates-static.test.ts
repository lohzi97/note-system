import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestServer, type TestServer } from './test-utils';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup !== undefined) await cleanup();
  }
});

async function setup(overrides: Parameters<typeof startTestServer>[0] = {}): Promise<TestServer> {
  const server = await startTestServer(overrides);
  cleanups.push(() => server.cleanup());
  return server;
}

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeUpdateFile(server: TestServer, relativePath: string, content: string): void {
  const target = join(server.dataDir, 'updates', ...relativePath.split('/'));
  mkdirSync(join(target, '..'), { recursive: true });
  writeFileSync(target, content);
}

const LATEST = JSON.stringify({
  version: '0.2.0',
  pub_date: '2026-12-19T12:00:00Z',
  notes: 'test',
  platforms: {
    'linux-x86_64': {
      signature: 'sig',
      url: 'https://notes.lohzi.com/updates/0.2.0/Notes_0.2.0_amd64.AppImage.tar.gz',
    },
  },
});

describe('update feed', () => {
  it('serves latest.json and versioned artifacts without the bearer token', async () => {
    const server = await setup();
    writeUpdateFile(server, 'latest.json', LATEST);
    writeUpdateFile(server, '0.2.0/Notes_0.2.0_amd64.AppImage.tar.gz', 'archive-bytes');
    writeUpdateFile(server, '0.2.0/Notes_0.2.0_amd64.AppImage.tar.gz.sig', 'signature');

    const latest = await server.api('/updates/latest.json', {
      token: null,
      headers: { authorization: 'Bearer wrong-token' },
    });
    expect(latest.status).toBe(200);
    expect(latest.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(latest.headers.get('cache-control')).toBe('no-cache');
    expect(latest.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await latest.text()).toBe(LATEST);

    const archive = await server.api('/updates/0.2.0/Notes_0.2.0_amd64.AppImage.tar.gz', {
      token: null,
    });
    expect(archive.status).toBe(200);
    expect(archive.headers.get('content-type')).toBe('application/gzip');
    expect(archive.headers.get('cache-control')).toBe('public, max-age=3600');
    expect(archive.headers.get('content-length')).toBe(String('archive-bytes'.length));
    expect(await archive.text()).toBe('archive-bytes');

    const signature = await server.api('/updates/0.2.0/Notes_0.2.0_amd64.AppImage.tar.gz.sig', {
      token: null,
    });
    expect(signature.status).toBe(200);
    expect(signature.headers.get('content-type')).toBe('application/pgp-signature');
    expect(signature.headers.get('cache-control')).toBe('public, max-age=3600');

    const head = await server.api('/updates/0.2.0/Notes_0.2.0_amd64.AppImage.tar.gz', {
      token: null,
      method: 'HEAD',
    });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe(String('archive-bytes'.length));
    expect(await head.text()).toBe('');
  });

  it('maps updater artifact extensions to MIME types', async () => {
    const server = await setup();
    const expected: Record<string, string> = {
      '0.2.0/notes_0.2.0_amd64.deb': 'application/vnd.debian.binary-package',
      '0.2.0/Notes_0.2.0_amd64.AppImage': 'application/vnd.appimage',
      '0.2.0/Notes_0.2.0_x64-setup.exe': 'application/vnd.microsoft.portable-executable',
      '0.2.0/Notes_0.2.0_x64_en-US.msi': 'application/x-msi',
      '0.2.0/Notes_0.2.0_x64.dmg': 'application/x-apple-diskimage',
      '0.2.0/Notes.app.tar.gz': 'application/gzip',
      '0.2.0/notes-0.2.0.zip': 'application/zip',
      '0.2.0/Notes_0.2.0_x64.app.tar.gz.sig': 'application/pgp-signature',
    };
    for (const [relativePath, mime] of Object.entries(expected)) {
      writeUpdateFile(server, relativePath, 'x');
      const response = await server.api(`/updates/${relativePath}`, { token: null });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe(mime);
      expect(response.headers.get('cache-control')).toBe('public, max-age=3600');
    }
  });

  it('returns 404 for missing files, directories and path traversal attempts', async () => {
    const server = await setup();
    writeUpdateFile(server, 'latest.json', LATEST);
    writeFileSync(join(server.dataDir, 'secret.txt'), 'outside the feed');

    for (const path of [
      '/updates/missing.json',
      '/updates/0.2.0/',
      '/updates/..%2f..%2fetc%2fpasswd',
      '/updates/0.2.0/%2e%2e/%2e%2e/etc/passwd',
      '/updates/..%5c..%5csecret.txt',
      '/updates/%2e%2e',
      '/updates/',
    ]) {
      const response = await server.api(path, { token: null });
      expect(response.status, path).toBe(404);
      expect(await response.text(), path).not.toContain('outside the feed');
    }
  });

  it('keeps /updates out of the PWA static fallback and leaves /api auth untouched', async () => {
    const staticDir = tempDir('notes-static-');
    writeFileSync(join(staticDir, 'index.html'), '<!doctype html><title>app</title>');
    const server = await setup({ staticDir });
    writeUpdateFile(server, 'latest.json', LATEST);

    const bare = await server.api('/updates', { token: null });
    expect(bare.status).toBe(404);
    expect(await bare.text()).not.toContain('<title>app</title>');
    const nested = await server.api('/updates/nope', { token: null });
    expect(nested.status).toBe(404);
    const pwa = await server.api('/', { token: null });
    expect(pwa.status).toBe(200);
    expect(await pwa.text()).toContain('<title>app</title>');

    const api = await server.api('/api/v1/health', { token: null });
    expect(api.status).toBe(401);
  });
});
