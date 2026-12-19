import { afterEach, describe, expect, it } from 'vitest';
import { TEST_TOKEN, startTestServer, type TestServer } from './test-utils';

const ALLOWED_ORIGINS = [
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
  'capacitor://localhost',
];

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup !== undefined) await cleanup();
  }
});

async function setup(): Promise<TestServer> {
  const server = await startTestServer();
  cleanups.push(() => server.cleanup());
  return server;
}

function preflight(
  server: TestServer,
  path: string,
  origin: string,
  method = 'GET',
): Promise<Response> {
  return fetch(`${server.url}${path}`, {
    method: 'OPTIONS',
    headers: {
      origin,
      'access-control-request-method': method,
      'access-control-request-headers': 'authorization',
    },
  });
}

function apiGet(
  server: TestServer,
  path: string,
  options: { origin?: string; token?: string | null } = {},
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (options.origin !== undefined) headers['origin'] = options.origin;
  const token = options.token === undefined ? TEST_TOKEN : options.token;
  if (token !== null) headers['authorization'] = `Bearer ${token}`;
  return fetch(`${server.url}${path}`, { headers });
}

describe('CORS for Tauri/Capacitor webviews', () => {
  it.each(ALLOWED_ORIGINS)(
    'answers preflight from %s with 204 and reflects the origin',
    async (origin) => {
      const server = await setup();
      for (const [path, method] of [
        ['/api/v1/bootstrap', 'GET'],
        ['/api/v1/assets', 'POST'],
      ] as const) {
        const response = await preflight(server, path, origin, method);
        expect(response.status, `${method} ${path}`).toBe(204);
        expect(response.headers.get('access-control-allow-origin')).toBe(origin);
        expect(response.headers.get('access-control-allow-origin')).not.toBe('*');
        expect(response.headers.get('access-control-allow-methods')?.split(',')).toEqual(
          expect.arrayContaining(['GET', 'POST', 'OPTIONS']),
        );
        const allowedHeaders = response.headers
          .get('access-control-allow-headers')
          ?.split(',')
          .map((header) => header.trim().toLowerCase());
        expect(allowedHeaders).toEqual(expect.arrayContaining(['authorization', 'content-type']));
        expect(response.headers.get('access-control-max-age')).toBe('86400');
        expect(response.headers.get('access-control-allow-credentials')).toBeNull();
      }
    },
  );

  it('adds the CORS headers to authenticated responses and exposes the download headers', async () => {
    const server = await setup();
    const origin = 'http://tauri.localhost';

    // Unauthenticated request from an allowed origin still gets the ACAO header so the webview
    // can read the 401 response, but the API is not opened up.
    const unauthorized = await apiGet(server, '/api/v1/bootstrap', { origin, token: null });
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get('access-control-allow-origin')).toBe(origin);

    const response = await apiGet(server, '/api/v1/bootstrap', { origin });
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe(origin);
    expect(response.headers.get('access-control-expose-headers')).toBe(
      'Content-Disposition,Content-Length',
    );
    expect(response.headers.get('access-control-allow-credentials')).toBeNull();
    expect(await response.json()).toMatchObject({ serverRev: 0, notes: [], tombstones: [] });

    // The origin is reflected verbatim, per request.
    const other = await apiGet(server, '/api/v1/bootstrap', { origin: 'tauri://localhost' });
    expect(other.status).toBe(200);
    expect(other.headers.get('access-control-allow-origin')).toBe('tauri://localhost');
  });

  it('never sends an ACAO header to foreign origins and still requires the token', async () => {
    const server = await setup();
    const evil = 'https://evil.example';

    const options = await preflight(server, '/api/v1/bootstrap', evil);
    expect(options.status).toBe(204);
    expect(options.headers.get('access-control-allow-origin')).toBeNull();

    const withoutToken = await apiGet(server, '/api/v1/bootstrap', { origin: evil, token: null });
    expect(withoutToken.status).toBe(401);
    expect(withoutToken.headers.get('access-control-allow-origin')).toBeNull();

    const withToken = await apiGet(server, '/api/v1/bootstrap', { origin: evil });
    expect(withToken.status).toBe(200);
    expect(withToken.headers.get('access-control-allow-origin')).toBeNull();

    // A request without an Origin header (same-origin PWA, curl) works and gets no CORS headers.
    const sameOrigin = await apiGet(server, '/api/v1/bootstrap');
    expect(sameOrigin.status).toBe(200);
    expect(sameOrigin.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('does not add CORS headers to non-API routes', async () => {
    const server = await setup();
    const health = await fetch(`${server.url}/healthz`, {
      headers: { origin: 'http://tauri.localhost' },
    });
    expect(health.status).toBe(200);
    expect(health.headers.get('access-control-allow-origin')).toBeNull();
  });
});
