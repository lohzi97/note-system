import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import { z } from 'zod';
import {
  AuthMessage as AuthMessageSchema,
  ClientMessage as ClientMessageSchema,
  type Asset,
  type ClientMessage,
  type DeleteMessage,
  type Note,
  type PutMessage,
  type ServerMessage,
} from '@notes/protocol';
import { tokensEqual } from './auth';
import type { Logger } from './logger';
import type { NotesService } from './notes-service';

export interface WsHubOptions {
  service: NotesService;
  token: string;
  logger: Logger;
  path?: string;
  heartbeatMs?: number;
  authTimeoutMs?: number;
}

interface Session {
  ws: WebSocket;
  authed: boolean;
  live: boolean;
  closing: boolean;
  missedPongs: number;
  authTimer: NodeJS.Timeout | undefined;
}

const UUID_SCHEMA = z.uuid();

function extractNoteId(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const record = raw as Record<string, unknown>;
  const note = record['note'];
  const candidate =
    record['t'] === 'put' && typeof note === 'object' && note !== null
      ? (note as Record<string, unknown>)['id']
      : record['id'];
  return typeof candidate === 'string' && UUID_SCHEMA.safeParse(candidate).success
    ? candidate
    : undefined;
}

function dataToString(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

export class WsHub {
  private readonly wss = new WebSocketServer({ noServer: true });
  private readonly sessions = new Set<Session>();
  private readonly service: NotesService;
  private readonly token: string;
  private readonly logger: Logger;
  private readonly path: string;
  private readonly authTimeoutMs: number;
  private readonly heartbeat: NodeJS.Timeout;

  constructor(options: WsHubOptions) {
    this.service = options.service;
    this.token = options.token;
    this.logger = options.logger;
    this.path = options.path ?? '/ws';
    this.authTimeoutMs = options.authTimeoutMs ?? 5_000;

    this.wss.on('connection', (ws) => this.onConnection(ws));
    this.wss.on('error', (error) => this.logger.error({ err: error }, 'websocket server error'));

    const heartbeatMs = options.heartbeatMs ?? 30_000;
    this.heartbeat = setInterval(() => this.heartbeatTick(), heartbeatMs);
    this.heartbeat.unref();
  }

  /** Attaches to the raw HTTP server's `upgrade` event; only the configured path is accepted. */
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    let pathname: string;
    try {
      pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
    } catch {
      pathname = '';
    }
    if (pathname !== this.path) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(request, socket, head, (ws) => {
      this.wss.emit('connection', ws, request);
    });
  }

  broadcastAsset(asset: Asset): void {
    const message: ServerMessage = { t: 'asset', asset };
    for (const session of this.sessions) {
      if (session.authed && session.live) this.send(session, message);
    }
  }

  close(): void {
    clearInterval(this.heartbeat);
    for (const session of this.sessions) {
      if (session.authTimer !== undefined) clearTimeout(session.authTimer);
      session.closing = true;
      session.ws.terminate();
    }
    this.sessions.clear();
    this.wss.close();
  }

  private onConnection(ws: WebSocket): void {
    const session: Session = {
      ws,
      authed: false,
      live: false,
      closing: false,
      missedPongs: 0,
      authTimer: undefined,
    };
    this.sessions.add(session);
    session.authTimer = setTimeout(() => {
      if (session.authed || session.closing) return;
      this.send(session, { t: 'auth_error', message: 'authentication timeout' });
      this.closeSession(session, 4401, 'authentication timeout');
    }, this.authTimeoutMs);
    session.authTimer.unref();

    ws.on('message', (data, isBinary) => {
      if (session.closing) return;
      if (isBinary) {
        this.messageError(session, undefined, 'binary frames are not supported');
        return;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(dataToString(data));
      } catch {
        this.messageError(session, undefined, 'invalid JSON');
        return;
      }
      this.handleMessage(session, raw);
    });
    ws.on('pong', () => {
      session.missedPongs = 0;
    });
    ws.on('close', () => {
      if (session.authTimer !== undefined) clearTimeout(session.authTimer);
      session.authTimer = undefined;
      this.sessions.delete(session);
    });
    ws.on('error', () => {
      // A close event follows; the socket is removed there.
    });
  }

  private messageError(session: Session, id: string | undefined, message: string): void {
    this.send(session, id === undefined ? { t: 'error', message } : { t: 'error', id, message });
    if (!session.authed) {
      this.closeSession(session, 4401, 'authentication required');
    }
  }

  private handleMessage(session: Session, raw: unknown): void {
    if (!session.authed) {
      const auth = AuthMessageSchema.safeParse(raw);
      if (!auth.success) {
        this.messageError(session, undefined, 'authentication required');
        return;
      }
      if (!tokensEqual(auth.data.token, this.token)) {
        this.send(session, { t: 'auth_error', message: 'invalid token' });
        this.closeSession(session, 4401, 'authentication failed');
        return;
      }
      session.authed = true;
      if (session.authTimer !== undefined) clearTimeout(session.authTimer);
      session.authTimer = undefined;
      this.send(session, { t: 'auth_ok' });
      return;
    }

    const parsed = ClientMessageSchema.safeParse(raw);
    if (!parsed.success) {
      this.messageError(
        session,
        extractNoteId(raw),
        `invalid message: ${parsed.error.issues[0]?.message ?? 'schema validation failed'}`,
      );
      return;
    }

    const message: ClientMessage = parsed.data;
    try {
      switch (message.t) {
        case 'auth':
          this.send(session, { t: 'error', message: 'already authenticated' });
          break;
        case 'ping':
          this.send(session, { t: 'pong' });
          break;
        case 'sub':
          this.handleSubscribe(session, message.since);
          break;
        case 'put':
          this.handlePut(session, message);
          break;
        case 'delete':
          this.handleDelete(session, message);
          break;
      }
    } catch (error) {
      this.logger.error({ err: error }, 'failed to handle websocket message');
      const id = extractNoteId(raw);
      this.send(
        session,
        id === undefined
          ? { t: 'error', message: 'internal server error' }
          : { t: 'error', id, message: 'internal server error' },
      );
    }
  }

  private handleSubscribe(session: Session, since: number): void {
    const replay = this.service.replay(since);
    if (replay === null) {
      // The client must bootstrap, but keep the session live so changes made while it resyncs
      // are not missed (applying them on top of the snapshot is idempotent).
      this.send(session, { t: 'resync' });
      session.live = true;
      return;
    }
    for (const note of replay) {
      this.send(session, { t: 'change', note });
    }
    session.live = true;
  }

  private handlePut(session: Session, message: PutMessage): void {
    const result = this.service.put(message.note);
    if (result.kind === 'error') {
      this.send(session, result.error);
      return;
    }
    if (result.kind === 'ack') {
      this.send(session, result.ack);
      if (result.change) this.broadcastChange(result.change.note, session);
      return;
    }
    this.send(session, result.conflict);
    this.broadcastChange(result.change.note, session);
  }

  private handleDelete(session: Session, message: DeleteMessage): void {
    const result = this.service.delete(message.id, message.baseRev);
    if (result.kind === 'error') {
      this.send(session, result.error);
      return;
    }
    this.send(session, result.ack);
    if (result.change) this.broadcastChange(result.change.note, session);
  }

  private broadcastChange(note: Note, except: Session): void {
    const message: ServerMessage = { t: 'change', note };
    for (const session of this.sessions) {
      if (session === except || !session.authed || !session.live) continue;
      this.send(session, message);
    }
  }

  private send(session: Session, message: ServerMessage): void {
    if (session.ws.readyState !== WebSocket.OPEN) return;
    session.ws.send(JSON.stringify(message));
  }

  private closeSession(session: Session, code: number, reason: string): void {
    session.closing = true;
    session.live = false;
    try {
      session.ws.close(code, reason);
    } catch {
      session.ws.terminate();
    }
  }

  private heartbeatTick(): void {
    for (const session of this.sessions) {
      if (!session.authed || session.ws.readyState !== WebSocket.OPEN) continue;
      if (session.missedPongs >= 2) {
        session.closing = true;
        session.ws.terminate();
        continue;
      }
      session.missedPongs += 1;
      try {
        session.ws.ping();
      } catch {
        session.closing = true;
        session.ws.terminate();
      }
    }
  }
}
