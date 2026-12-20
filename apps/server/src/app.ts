import { readFile } from 'node:fs/promises';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { HealthResponse } from '@notes/protocol';
import { bearerToken, tokensEqual } from './auth';
import type { Logger } from './logger';
import { MAX_ASSET_BYTES, type NotesService } from './notes-service';
import type { WsHub } from './ws';
import { createStaticHandler, createUpdatesHandler } from './static';
import { isInlineMimeType, mimeForPath } from './mime';

export const VERSION = '0.0.0';

// Tauri (Android/Windows: http://tauri.localhost, Linux/macOS: tauri://localhost) and Capacitor
// webviews call the API cross-origin. Only these origins are reflected; anything else gets no
// Access-Control-Allow-Origin header (never `*`).
const CORS_ALLOWED_ORIGINS = new Set([
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
  'capacitor://localhost',
]);

export interface AppDependencies {
  service: NotesService;
  hub: WsHub;
  token: string;
  logger: Logger;
  staticDir?: string;
  /** Directory served at `/updates/*` (the Tauri updater feed); defaults to no feed. */
  updatesDir?: string;
}

function copyBytes(data: Uint8Array) {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return copy;
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

export function createApp(deps: AppDependencies): Hono {
  const app = new Hono();
  const { service, hub, token, logger } = deps;
  const staticHandler = createStaticHandler(deps.staticDir);
  const updatesHandler = createUpdatesHandler(deps.updatesDir);
  const healthBody = () => HealthResponse.parse({ status: 'ok', version: VERSION });

  app.onError((error, c) => {
    logger.error({ err: error, method: c.req.method, path: c.req.path }, 'request failed');
    return c.json({ error: 'internal server error' }, 500);
  });

  app.get('/healthz', (c) => c.json(healthBody()));
  app.get('/readyz', (c) => {
    const ready = service.isReady();
    return c.json({ ready }, ready ? 200 : 503);
  });

  // CORS must run before auth: preflight OPTIONS requests carry no Authorization header.
  app.use(
    '/api/*',
    cors({
      origin: (origin) => (CORS_ALLOWED_ORIGINS.has(origin) ? origin : undefined),
      allowMethods: ['GET', 'POST', 'OPTIONS'],
      allowHeaders: ['Authorization', 'Content-Type'],
      exposeHeaders: ['Content-Disposition', 'Content-Length'],
      maxAge: 86400,
      credentials: false,
    }),
  );

  // Everything under /api requires the personal bearer token.
  app.use('/api/*', async (c, next) => {
    const provided = bearerToken(c.req.header('authorization'));
    if (provided === undefined || !tokensEqual(provided, token)) {
      return c.json({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': 'Bearer' });
    }
    await next();
  });

  // The updater feed is public: the Tauri updater downloads it without credentials, and it is
  // deliberately registered before the `/api/*` middleware pair (which never matches this path).
  app.on(['GET', 'HEAD'], '/updates/*', (c) => updatesHandler(c));

  app.get('/api/v1/health', (c) => c.json(healthBody()));

  app.get('/api/v1/bootstrap', (c) => {
    const sinceParam = c.req.query('since');
    let since: number | undefined;
    if (sinceParam !== undefined && sinceParam !== '') {
      if (!/^\d+$/.test(sinceParam)) return c.json({ error: 'invalid since' }, 400);
      since = Number(sinceParam);
      if (!Number.isSafeInteger(since)) return c.json({ error: 'invalid since' }, 400);
    }
    return c.json(since === undefined ? service.bootstrap() : service.bootstrap(since));
  });

  app.get('/api/v1/notes/:id/history', (c) => {
    const history = service.noteHistory(c.req.param('id'));
    if (!history) return c.json({ error: 'not found' }, 404);
    return c.json(history);
  });

  app.get('/api/v1/notes/:id/revisions/:rev', (c) => {
    const revParam = c.req.param('rev');
    if (!/^\d+$/.test(revParam)) return c.json({ error: 'invalid rev' }, 400);
    const rev = Number(revParam);
    if (!Number.isSafeInteger(rev)) return c.json({ error: 'invalid rev' }, 400);
    const revision = service.noteRevision(c.req.param('id'), rev);
    if (!revision) return c.json({ error: 'not found' }, 404);
    return c.json(revision);
  });

  app.get('/api/v1/export', () => {
    const { filename, data } = service.exportVault();
    return new Response(copyBytes(data), {
      status: 200,
      headers: new Headers({
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': String(data.byteLength),
      }),
    });
  });

  app.post('/api/v1/assets', async (c) => {
    const declaredLength = Number(c.req.header('content-length') ?? '');
    if (Number.isFinite(declaredLength) && declaredLength > MAX_ASSET_BYTES + 1024 * 1024) {
      return c.json({ error: 'asset exceeds the 25 MB limit' }, 413);
    }
    let form: Record<string, string | File>;
    try {
      form = await c.req.parseBody();
    } catch {
      return c.json({ error: 'invalid multipart body' }, 400);
    }
    const file = form['file'];
    const pathField = form['path'];
    if (!(file instanceof File)) {
      return c.json({ error: 'multipart field "file" is required' }, 400);
    }
    if (pathField !== undefined && typeof pathField !== 'string') {
      return c.json({ error: 'multipart field "path" must be a string' }, 400);
    }
    if (file.size > MAX_ASSET_BYTES) {
      return c.json({ error: 'asset exceeds the 25 MB limit' }, 413);
    }
    const data = new Uint8Array(await file.arrayBuffer());
    const result = service.createAsset(
      pathField === undefined
        ? { data, mime: file.type }
        : { data, mime: file.type, path: pathField },
    );
    if (result.kind === 'error') {
      return c.json({ error: result.message }, result.status);
    }
    hub.broadcastAsset(result.asset);
    return c.json(result.asset, 201);
  });

  app.get('/api/v1/assets/*', async (c) => {
    const pathname = new URL(c.req.url).pathname;
    const encoded = pathname.slice('/api/v1/assets/'.length);
    let decoded: string;
    try {
      decoded = decodeURIComponent(encoded);
    } catch {
      return c.json({ error: 'invalid path encoding' }, 400);
    }
    let row;
    try {
      row = service.findAsset(decoded);
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : 'invalid path' }, 400);
    }
    if (!row) return c.json({ error: 'not found' }, 404);

    let bytes: Buffer;
    try {
      bytes = await readFile(service.assetFilePath(row.path));
    } catch (error) {
      if (isEnoent(error)) return c.json({ error: 'not found' }, 404);
      throw error;
    }

    const contentType = mimeForPath(row.path);
    const headers = new Headers({
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': isInlineMimeType(contentType) ? 'inline' : 'attachment',
      'Cache-Control':
        c.req.query('v') === row.hash
          ? 'private, max-age=31536000, immutable'
          : 'private, no-cache',
      'Content-Length': String(bytes.byteLength),
    });
    return new Response(copyBytes(bytes), { status: 200, headers });
  });

  app.notFound((c) => c.json({ error: 'not found' }, 404));

  app.on(['GET', 'HEAD'], '*', (c) => {
    const pathname = new URL(c.req.url).pathname;
    if (
      pathname === '/api' ||
      pathname.startsWith('/api/') ||
      pathname === '/ws' ||
      pathname === '/healthz' ||
      pathname === '/readyz' ||
      pathname === '/updates' ||
      pathname.startsWith('/updates/')
    ) {
      return c.json({ error: 'not found' }, 404);
    }
    return staticHandler(c);
  });

  return app;
}
