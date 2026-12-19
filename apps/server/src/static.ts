import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Context } from 'hono';
import { extensionOf, mimeForPath } from './mime';

const IMMUTABLE = 'public, max-age=31536000, immutable';
const NO_CACHE = 'no-cache';

function plain(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' },
  });
}

function copyBytes(data: Uint8Array) {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return copy;
}

/**
 * Serves the built PWA from `staticDir`: real files when present, `index.html` for client-side
 * routes, and 404 when the directory (or `index.html`) is missing.
 */
export function createStaticHandler(
  staticDir: string | undefined,
): (c: Context) => Promise<Response> {
  const root = staticDir === undefined ? undefined : resolve(staticDir);
  const indexFile = root === undefined ? undefined : join(root, 'index.html');

  return async (c: Context): Promise<Response> => {
    if (root === undefined || indexFile === undefined) return plain(404, 'Not Found');

    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(c.req.url).pathname);
    } catch {
      return plain(400, 'Bad Request');
    }
    if (pathname.includes('\0') || pathname.includes('\\')) return plain(404, 'Not Found');

    const segments = pathname.split('/').filter((segment) => segment !== '');
    if (segments.some((segment) => segment === '.' || segment === '..')) {
      return plain(404, 'Not Found');
    }
    const relativePath = segments.join('/');
    const filePath = relativePath === '' ? indexFile : join(root, ...segments);
    const inside = relative(root, filePath);
    if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
      return plain(404, 'Not Found');
    }

    const serveFile = async (target: string, cacheControl: string): Promise<Response> => {
      let data: Buffer;
      try {
        const stats = await stat(target);
        if (!stats.isFile()) return plain(404, 'Not Found');
        data = await readFile(target);
      } catch {
        return plain(404, 'Not Found');
      }
      const headers = new Headers({
        'Content-Type': mimeForPath(target),
        'Cache-Control': cacheControl,
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': String(data.byteLength),
      });
      return new Response(c.req.method === 'HEAD' ? null : copyBytes(data), {
        status: 200,
        headers,
      });
    };

    try {
      const stats = await stat(filePath);
      if (stats.isFile()) {
        const cacheControl =
          filePath === indexFile
            ? NO_CACHE
            : relativePath.startsWith('assets/')
              ? IMMUTABLE
              : NO_CACHE;
        return await serveFile(filePath, cacheControl);
      }
      if (stats.isDirectory()) {
        const directoryIndex = join(filePath, 'index.html');
        if (existsSync(directoryIndex)) return await serveFile(directoryIndex, NO_CACHE);
      }
    } catch {
      // Fall through to the SPA fallback.
    }

    // Missing files (anything with an extension in its last segment) are real 404s; all other
    // paths are client-side routes handled by index.html.
    const lastSegment = segments.at(-1) ?? '';
    if (lastSegment.includes('.')) return plain(404, 'Not Found');
    if (!existsSync(indexFile)) return plain(404, 'Not Found');
    return await serveFile(indexFile, NO_CACHE);
  };
}

// Self-hosted updater artifacts under `${NOTES_DATA_DIR}/updates/`. Tauri's updater downloads
// `latest.json` and the installers without any credentials, so this handler stays outside the
// `/api/*` CORS + bearer auth middleware pair.
const UPDATE_CACHE_IMMUTABLE = 'public, max-age=3600';
const UPDATE_EXTENSION_MIME_TYPES: Readonly<Record<string, string>> = {
  json: 'application/json; charset=utf-8',
  gz: 'application/gzip',
  deb: 'application/vnd.debian.binary-package',
  appimage: 'application/vnd.appimage',
  exe: 'application/vnd.microsoft.portable-executable',
  msi: 'application/x-msi',
  dmg: 'application/x-apple-diskimage',
  zip: 'application/zip',
  sig: 'application/pgp-signature',
};

function updateMimeForPath(path: string): string {
  const ext = extensionOf(path);
  return (ext && UPDATE_EXTENSION_MIME_TYPES[ext]) || mimeForPath(path);
}

/**
 * Serves the update feed from `updatesDir`: `latest.json` and the versioned installers. Missing
 * files, directories and any path that would escape the directory are 404s.
 */
export function createUpdatesHandler(
  updatesDir: string | undefined,
): (c: Context) => Promise<Response> {
  const root = updatesDir === undefined ? undefined : resolve(updatesDir);

  return async (c: Context): Promise<Response> => {
    if (root === undefined) return plain(404, 'Not Found');

    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(c.req.url).pathname);
    } catch {
      return plain(400, 'Bad Request');
    }
    if (pathname.includes('\0') || pathname.includes('\\')) return plain(404, 'Not Found');
    if (!pathname.startsWith('/updates/')) return plain(404, 'Not Found');

    const segments = pathname
      .slice('/updates/'.length)
      .split('/')
      .filter((segment) => segment !== '');
    if (segments.length === 0) return plain(404, 'Not Found');
    if (segments.some((segment) => segment === '.' || segment === '..')) {
      return plain(404, 'Not Found');
    }
    const relativePath = segments.join('/');
    const filePath = join(root, ...segments);
    const inside = relative(root, filePath);
    if (inside === '' || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
      return plain(404, 'Not Found');
    }

    let data: Buffer;
    try {
      const stats = await stat(filePath);
      if (!stats.isFile()) return plain(404, 'Not Found');
      data = await readFile(filePath);
    } catch {
      return plain(404, 'Not Found');
    }

    const headers = new Headers({
      'Content-Type': updateMimeForPath(filePath),
      'Cache-Control': relativePath === 'latest.json' ? NO_CACHE : UPDATE_CACHE_IMMUTABLE,
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': String(data.byteLength),
    });
    return new Response(c.req.method === 'HEAD' ? null : copyBytes(data), {
      status: 200,
      headers,
    });
  };
}
