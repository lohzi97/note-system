import { describe, expect, it, vi } from 'vitest';
import { createClient, websocketUrl } from './client';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('api client', () => {
  it('derives the WebSocket URL from the base URL', () => {
    expect(websocketUrl('http://127.0.0.1:8787/')).toBe('ws://127.0.0.1:8787/ws');
    expect(websocketUrl('https://notes.lohzi.com')).toBe('wss://notes.lohzi.com/ws');
  });

  it('sends the bearer token on health and bootstrap requests', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      if (String(input).includes('/health')) {
        return jsonResponse({ status: 'ok', version: '1.2.3' });
      }
      return jsonResponse({ serverRev: 4, notes: [], tombstones: [], assets: [] });
    });
    const client = createClient({
      baseUrl: 'http://localhost:8787/',
      token: 'secret',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(await client.health()).toEqual({ status: 'ok', version: '1.2.3' });
    const snapshot = await client.bootstrap();
    expect(snapshot.serverRev).toBe(4);
    await client.bootstrap(9);

    expect(calls.map((call) => call.url)).toEqual([
      'http://localhost:8787/api/v1/health',
      'http://localhost:8787/api/v1/bootstrap',
      'http://localhost:8787/api/v1/bootstrap?since=9',
    ]);
    for (const call of calls) {
      expect((call.init?.headers as Record<string, string>).Authorization).toBe('Bearer secret');
    }
    expect(client.wsUrl()).toBe('ws://localhost:8787/ws');
  });

  it('surfaces server error messages as ApiError', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: 'unauthorized' }, 401));
    const client = createClient({
      baseUrl: 'https://notes.example.com',
      token: 'bad',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.health()).rejects.toMatchObject({ status: 401, message: 'unauthorized' });
  });

  it('builds encoded asset URLs and fetches assets with auth', async () => {
    const fetchImpl = vi.fn(
      async () => new Response(new Blob(['png'], { type: 'image/png' }), { status: 200 }),
    );
    const client = createClient({
      baseUrl: 'http://localhost:8787',
      token: 'secret',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(client.assetUrl('IT/FVM (Flutter)/img 1.png', 'abc')).toBe(
      'http://localhost:8787/api/v1/assets/IT/FVM%20(Flutter)/img%201.png?v=abc',
    );
    const blob = await client.fetchAsset('IT/FVM (Flutter)/img 1.png', 'abc');
    expect(blob).toBeInstanceOf(Blob);
    const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer secret');
  });

  it('uploads assets as multipart form data with an optional path', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        {
          id: 'a0000000-0000-4000-8000-000000000001',
          path: 'attachments/2026/12/x.png',
          hash: 'c'.repeat(64),
          size: 3,
          mime: 'image/png',
        },
        201,
      ),
    );
    const client = createClient({
      baseUrl: 'http://localhost:8787',
      token: 'secret',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const file = new File(['png'], 'x.png', { type: 'image/png' });
    const asset = await client.uploadAsset(file);
    expect(asset.path).toBe('attachments/2026/12/x.png');
    const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.method).toBe('POST');
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get('file')).toBeInstanceOf(File);
  });
});
