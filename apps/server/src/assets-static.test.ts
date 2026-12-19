import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Asset } from '@notes/protocol';
import { MAX_ASSET_BYTES } from './notes-service';
import { sha256Hex } from './hashing';
import { TEST_TOKEN, WsClient, startTestServer, type TestServer } from './test-utils';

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

function assetForm(bytes: Uint8Array, type: string, name = 'diagram.png', path?: string): FormData {
  const form = new FormData();
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  form.set('file', new File([copy.buffer], name, { type }));
  if (path !== undefined) form.set('path', path);
  return form;
}

describe('asset upload', () => {
  it('stores a PNG, broadcasts it and serves it with the right headers', async () => {
    const server = await setup();
    const client = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    await WsClient.subscribe(client, 0);

    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const upload = await server.api('/api/v1/assets', {
      method: 'POST',
      body: assetForm(bytes, 'image/png'),
    });
    expect(upload.status).toBe(201);
    const asset = Asset.parse(await upload.json());
    expect(asset.path).toMatch(/^attachments\/\d{4}\/\d{2}\/[0-9a-f-]+\.png$/);
    expect(asset.mime).toBe('image/png');
    expect(asset.hash).toBe(sha256Hex(bytes));
    expect(asset.size).toBe(bytes.byteLength);
    expect(readFileSync(join(server.dataDir, 'vault', ...asset.path.split('/')))).toEqual(
      Buffer.from(bytes),
    );

    const broadcast = await client.waitFor((message) => message.t === 'asset');
    expect(broadcast).toEqual({ t: 'asset', asset });

    const served = await server.api(`/api/v1/assets/${asset.path}`);
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe('image/png');
    expect(served.headers.get('x-content-type-options')).toBe('nosniff');
    expect(served.headers.get('content-disposition')).toBe('inline');
    expect(served.headers.get('content-length')).toBe(String(bytes.byteLength));
    expect(served.headers.get('cache-control')).toBe('private, no-cache');
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(bytes);
    expect((await server.api('/api/v1/bootstrap')).status).toBe(200);

    const immutable = await server.api(`/api/v1/assets/${asset.path}?v=${asset.hash}`);
    expect(immutable.status).toBe(200);
    expect(immutable.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    const wrongVersion = await server.api(`/api/v1/assets/${asset.path}?v=${'0'.repeat(64)}`);
    expect(wrongVersion.headers.get('cache-control')).toBe('private, no-cache');

    const unauthenticated = await server.api(`/api/v1/assets/${asset.path}`, { token: null });
    expect(unauthenticated.status).toBe(401);
  });

  it('accepts an explicit safe path, including spaces once URL-encoded', async () => {
    const server = await setup();
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const upload = await server.api('/api/v1/assets', {
      method: 'POST',
      body: assetForm(bytes, 'image/png', 'photo.png', 'attachments/2026/my photo.png'),
    });
    expect(upload.status).toBe(201);
    const asset = Asset.parse(await upload.json());
    expect(asset.path).toBe('attachments/2026/my photo.png');

    const encoded = asset.path.split('/').map(encodeURIComponent).join('/');
    const served = await server.api(`/api/v1/assets/${encoded}`);
    expect(served.status).toBe(200);
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(bytes);

    // Re-uploading to the same path does not overwrite the existing asset.
    const again = await server.api('/api/v1/assets', {
      method: 'POST',
      body: assetForm(new Uint8Array([9, 9]), 'image/png', 'other.png', asset.path),
    });
    expect(again.status).toBe(409);
  });

  it('rejects unsupported media types, oversize uploads and invalid paths', async () => {
    const server = await setup();
    const bytes = new Uint8Array([1, 2, 3]);

    const unsupported = await server.api('/api/v1/assets', {
      method: 'POST',
      body: assetForm(bytes, 'text/plain', 'notes.txt'),
    });
    expect(unsupported.status).toBe(415);

    const noFile = new FormData();
    noFile.set('path', 'attachments/x.png');
    const missing = await server.api('/api/v1/assets', { method: 'POST', body: noFile });
    expect(missing.status).toBe(400);

    const oversize = await server.api('/api/v1/assets', {
      method: 'POST',
      body: assetForm(new Uint8Array(MAX_ASSET_BYTES + 1), 'image/png', 'huge.png'),
    });
    expect(oversize.status).toBe(413);

    for (const badPath of [
      '../escape.png',
      '/absolute.png',
      'a\\b.png',
      'attachments//x.png',
      'attachments/ok.md',
      '',
    ]) {
      const response = await server.api('/api/v1/assets', {
        method: 'POST',
        body: assetForm(bytes, 'image/png', 'x.png', badPath),
      });
      expect(response.status, `path ${JSON.stringify(badPath)}`).toBe(400);
    }
    expect((await server.api('/api/v1/bootstrap')).status).toBe(200);
  });
});

describe('asset download', () => {
  it('returns 404 for unknown assets and 400 for traversal attempts', async () => {
    const server = await setup();
    const unknown = await server.api('/api/v1/assets/attachments/2026/missing.png');
    expect(unknown.status).toBe(404);
    const traversal = await server.api('/api/v1/assets/..%2F..%2Fetc%2Fpasswd');
    expect(traversal.status).toBe(400);
    const unauthenticated = await server.api('/api/v1/assets/attachments/2026/missing.png', {
      token: null,
    });
    expect(unauthenticated.status).toBe(401);
  });
});

describe('static PWA serving', () => {
  function makeStaticDir(): string {
    const dir = tempDir('notes-static-');
    mkdirSync(join(dir, 'assets'), { recursive: true });
    writeFileSync(join(dir, 'index.html'), '<!doctype html><div id="root">app</div>');
    writeFileSync(join(dir, 'assets', 'index-abc123.js'), 'console.log("app");');
    writeFileSync(join(dir, 'assets', 'index-abc123.css'), 'body { color: red; }');
    writeFileSync(join(dir, 'manifest.webmanifest'), '{"name":"Notes"}');
    return dir;
  }

  it('serves files, caches hashed assets immutably and falls back to index.html for SPA routes', async () => {
    const staticDir = makeStaticDir();
    const server = await setup({ staticDir });

    const root = await fetch(`${server.url}/`);
    expect(root.status).toBe(200);
    expect(root.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(root.headers.get('cache-control')).toBe('no-cache');
    expect(root.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await root.text()).toContain('id="root"');

    const script = await fetch(`${server.url}/assets/index-abc123.js`);
    expect(script.status).toBe(200);
    expect(script.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(script.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await script.text()).toBe('console.log("app");');

    const stylesheet = await fetch(`${server.url}/assets/index-abc123.css`);
    expect(stylesheet.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');

    // Client-side route: no file, no extension -> index.html, never cached.
    const route = await fetch(`${server.url}/notes/3f0c8a1e-7b2d-4c9a-9f3e-6a1b2c3d4e5f`);
    expect(route.status).toBe(200);
    expect(route.headers.get('cache-control')).toBe('no-cache');
    expect(await route.text()).toContain('id="root"');

    // Unhashed top-level files exist but are revalidated.
    const manifest = await fetch(`${server.url}/manifest.webmanifest`);
    expect(manifest.status).toBe(200);
    expect(manifest.headers.get('content-type')).toBe('application/manifest+json; charset=utf-8');
    expect(manifest.headers.get('cache-control')).toBe('no-cache');

    // Missing files are 404, missing hashed assets are never index.html.
    expect((await fetch(`${server.url}/assets/missing-file.js`)).status).toBe(404);
    expect((await fetch(`${server.url}/robots.txt`)).status).toBe(404);
    expect((await fetch(`${server.url}/..%2F..%2Fetc%2Fpasswd`)).status).toBe(404);

    // API and probe routes are not swallowed by the SPA fallback.
    expect((await fetch(`${server.url}/api/v1/nope`)).status).toBe(401);
    expect((await server.api('/api/v1/nope')).status).toBe(404);
    expect((await fetch(`${server.url}/ws`)).status).toBe(404);

    const head = await fetch(`${server.url}/assets/index-abc123.js`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe(
      String(Buffer.byteLength('console.log("app");')),
    );
    expect(await head.text()).toBe('');
  });

  it('returns 404 for non-API routes when the static directory does not exist', async () => {
    const missingDir = join(tmpdir(), `notes-missing-static-${Date.now()}`);
    const server = await setup({ staticDir: missingDir });
    expect((await fetch(`${server.url}/`)).status).toBe(404);
    expect((await fetch(`${server.url}/notes/abc`)).status).toBe(404);
    // The API still works.
    expect((await fetch(`${server.url}/healthz`)).status).toBe(200);
  });
});

describe('readiness', () => {
  it('returns 200 when the data directory is writable and 503 when it is not', async () => {
    const server = await setup();
    const ready = await fetch(`${server.url}/readyz`);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ ready: true });

    chmodSync(server.dataDir, 0o555);
    try {
      const notReady = await fetch(`${server.url}/readyz`);
      expect(notReady.status).toBe(503);
      expect(await notReady.json()).toEqual({ ready: false });
      // Liveness stays green; only readiness reflects storage problems.
      expect((await fetch(`${server.url}/healthz`)).status).toBe(200);
    } finally {
      chmodSync(server.dataDir, 0o755);
    }
    expect((await fetch(`${server.url}/readyz`)).status).toBe(200);
  });
});
