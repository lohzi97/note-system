import type { Server } from 'node:http';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { createApp } from './app';
import { openDb } from './db';
import { createLogger, type Logger } from './logger';
import { NotesService } from './notes-service';
import { WsHub } from './ws';

export interface CreateServerOptions {
  dataDir: string;
  token: string;
  staticDir?: string;
  port?: number;
  hostname?: string;
  logger?: Logger;
  heartbeatMs?: number;
  authTimeoutMs?: number;
  /** Clock override, mainly for deterministic tests. */
  now?: () => Date;
}

export interface NotesServer {
  /** The underlying Node HTTP server (also carrying the `/ws` upgrade listener). */
  server: Server;
  /** The port actually bound; use this when `port: 0` was requested. */
  wsPort: number;
  close(): Promise<void>;
}

export async function createServer(options: CreateServerOptions): Promise<NotesServer> {
  if (options.token === '') throw new Error('token must not be empty');

  const dataDir = resolve(options.dataDir);
  mkdirSync(join(dataDir, 'vault'), { recursive: true });
  mkdirSync(join(dataDir, 'db'), { recursive: true });
  mkdirSync(join(dataDir, 'blobs'), { recursive: true });
  mkdirSync(join(dataDir, 'updates'), { recursive: true });

  const logger = options.logger ?? createLogger({ level: 'silent', pretty: false });
  const staticDir = options.staticDir === undefined ? undefined : resolve(options.staticDir);
  if (staticDir !== undefined && !existsSync(staticDir)) {
    logger.warn({ staticDir }, 'static directory does not exist; non-API routes will return 404');
  }

  const db = openDb(join(dataDir, 'db', 'app.db'));
  const service = new NotesService({
    db,
    dataDir,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const hub = new WsHub({
    service,
    token: options.token,
    logger,
    path: '/ws',
    ...(options.heartbeatMs === undefined ? {} : { heartbeatMs: options.heartbeatMs }),
    ...(options.authTimeoutMs === undefined ? {} : { authTimeoutMs: options.authTimeoutMs }),
  });
  const app = createApp({
    service,
    hub,
    token: options.token,
    logger,
    ...(staticDir === undefined ? {} : { staticDir }),
    updatesDir: join(dataDir, 'updates'),
  });

  const hostname = options.hostname ?? '127.0.0.1';
  const port = options.port ?? 0;

  let httpServer: Server | undefined;
  let wsPort = 0;
  try {
    await new Promise<void>((onListening, onError) => {
      const served = serve({ fetch: app.fetch, port, hostname }, (info) => {
        wsPort = info.port;
        onListening();
      });
      httpServer = served as unknown as Server;
      httpServer.once('error', onError);
    });
  } catch (error) {
    hub.close();
    db.close();
    throw error;
  }
  if (httpServer === undefined) throw new Error('HTTP server did not start');
  const server = httpServer;
  server.on('upgrade', (request, socket, head) => hub.handleUpgrade(request, socket, head));

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closing !== undefined) return closing;
    closing = (async () => {
      hub.close();
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections?.();
      });
      db.close();
    })();
    return closing;
  };

  return { server, wsPort, close };
}
