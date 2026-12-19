import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import {
  ServerMessage as ServerMessageSchema,
  type ClientMessage,
  type ServerMessage,
} from '@notes/protocol';
import { createServer, type CreateServerOptions, type NotesServer } from './server';

export const TEST_TOKEN = 'test-token-0123456789abcdef';

export interface TestServer extends NotesServer {
  dataDir: string;
  url: string;
  api(path: string, init?: RequestInit & { token?: string | null }): Promise<Response>;
  cleanup(): Promise<void>;
}

export async function startTestServer(
  overrides: Partial<CreateServerOptions> = {},
): Promise<TestServer> {
  const dataDir = mkdtempSync(join(tmpdir(), 'notes-server-test-'));
  const server = await createServer({
    dataDir,
    token: TEST_TOKEN,
    port: 0,
    hostname: '127.0.0.1',
    ...overrides,
  });
  const url = `http://127.0.0.1:${server.wsPort}`;
  return {
    ...server,
    dataDir,
    url,
    api: (path, init) => {
      const { token: providedToken, ...requestInit } = init ?? {};
      const headers = new Headers(requestInit.headers);
      const token = providedToken === undefined ? TEST_TOKEN : providedToken;
      if (token !== null) headers.set('authorization', `Bearer ${token}`);
      return fetch(`${url}${path}`, { ...requestInit, headers });
    },
    cleanup: async () => {
      await server.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

type WaitPredicate = (message: ServerMessage) => boolean;

interface Waiter {
  predicate: WaitPredicate;
  resolve: (message: ServerMessage) => void;
}

export class WsClient {
  readonly ws: WebSocket;
  readonly closed: Promise<{ code: number; reason: string }>;
  private readonly inbox: ServerMessage[] = [];
  private readonly waiters: Waiter[] = [];

  private constructor(port: number) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    this.ws.on('message', (data) => {
      this.push(ServerMessageSchema.parse(JSON.parse(String(data))));
    });
    this.ws.on('error', () => {
      // Tests observe failures through `closed` or a wait timeout.
    });
    this.closed = new Promise((resolve) => {
      this.ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() }));
    });
  }

  static async connect(port: number): Promise<WsClient> {
    const client = new WsClient(port);
    await new Promise<void>((resolve, reject) => {
      if (client.ws.readyState === WebSocket.OPEN) {
        resolve();
        return;
      }
      client.ws.once('open', () => resolve());
      client.ws.once('error', reject);
    });
    return client;
  }

  static async connectAuthed(port: number, token: string): Promise<WsClient> {
    const client = await WsClient.connect(port);
    client.send({ t: 'auth', token });
    await client.waitFor((message) => message.t === 'auth_ok');
    return client;
  }

  /** Subscribes and waits until the server has processed the subscription (proved by a pong). */
  static async subscribe(client: WsClient, since: number): Promise<void> {
    client.send({ t: 'sub', since });
    client.send({ t: 'ping' });
    await client.waitFor((message) => message.t === 'pong');
  }

  send(message: ClientMessage): void {
    this.ws.send(JSON.stringify(message));
  }

  sendRaw(message: unknown): void {
    this.ws.send(JSON.stringify(message));
  }

  pending(): ServerMessage[] {
    return [...this.inbox];
  }

  waitFor(predicate: WaitPredicate, timeoutMs = 2_000): Promise<ServerMessage> {
    const index = this.inbox.findIndex(predicate);
    if (index >= 0) {
      const [found] = this.inbox.splice(index, 1);
      return Promise.resolve(found as ServerMessage);
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        predicate,
        resolve: (message) => {
          clearTimeout(timer);
          resolve(message);
        },
      };
      const timer = setTimeout(() => {
        const position = this.waiters.indexOf(waiter);
        if (position >= 0) this.waiters.splice(position, 1);
        reject(new Error('timed out waiting for a websocket message'));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  async expectNoMessage(predicate: WaitPredicate, timeoutMs = 150): Promise<void> {
    const index = this.inbox.findIndex(predicate);
    if (index >= 0) throw new Error('received an unexpected websocket message');
    await new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        predicate,
        resolve: (message) => {
          clearTimeout(timer);
          reject(new Error(`received an unexpected websocket message: ${message.t}`));
        },
      };
      const timer = setTimeout(() => {
        const position = this.waiters.indexOf(waiter);
        if (position >= 0) this.waiters.splice(position, 1);
        resolve();
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  close(): void {
    this.ws.close();
  }

  private push(message: ServerMessage): void {
    this.inbox.push(message);
    for (let index = 0; index < this.waiters.length;) {
      const waiter = this.waiters[index];
      if (waiter === undefined) break;
      const position = this.inbox.findIndex(waiter.predicate);
      if (position === -1) {
        index += 1;
        continue;
      }
      const [found] = this.inbox.splice(position, 1);
      this.waiters.splice(index, 1);
      waiter.resolve(found as ServerMessage);
    }
  }
}
