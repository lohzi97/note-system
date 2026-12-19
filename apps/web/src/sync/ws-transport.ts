import { isServerMessage, type ClientMessage } from '@notes/protocol';
import type { Transport, TransportHandlers } from '@notes/sync-engine';

export interface WebSocketTransportOptions {
  /** Full ws:// or wss:// URL of the sync endpoint (including `/ws`). */
  url: string;
  token: string;
  WebSocketImpl?: typeof WebSocket;
}

const OPEN = 1;

/**
 * WebSocket implementation of the engine transport. It sends the auth frame itself as soon as the
 * socket opens; the engine reacts to `auth_ok` with `sub` + `ping`. Unknown or malformed frames
 * are ignored so protocol additions never break old clients.
 */
export class WebSocketTransport implements Transport {
  readonly #url: string;
  readonly #token: string;
  readonly #WebSocketImpl: typeof WebSocket | undefined;
  #socket: WebSocket | undefined;

  constructor(options: WebSocketTransportOptions) {
    this.#url = options.url;
    this.#token = options.token;
    this.#WebSocketImpl = options.WebSocketImpl;
  }

  open(handlers: TransportHandlers): void {
    this.close();
    const Impl = this.#WebSocketImpl ?? globalThis.WebSocket;
    if (!Impl) {
      handlers.onError('WebSocket is not available in this environment');
      return;
    }
    let socket: WebSocket;
    try {
      socket = new Impl(this.#url);
    } catch (error) {
      handlers.onError(error instanceof Error ? error.message : String(error));
      return;
    }
    this.#socket = socket;
    let failed = false;

    socket.onopen = () => {
      if (this.#socket !== socket) return;
      try {
        socket.send(JSON.stringify({ t: 'auth', token: this.#token }));
      } catch (error) {
        failed = true;
        handlers.onError(error instanceof Error ? error.message : String(error));
      }
    };
    socket.onmessage = (event: MessageEvent) => {
      if (this.#socket !== socket || typeof event.data !== 'string') return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        return;
      }
      if (isServerMessage(parsed)) handlers.onMessage(parsed);
    };
    socket.onerror = () => {
      if (this.#socket !== socket || failed) return;
      failed = true;
      handlers.onError('WebSocket connection error');
    };
    socket.onclose = (event: CloseEvent) => {
      if (this.#socket !== socket) return;
      this.#socket = undefined;
      handlers.onClose({ code: event.code, reason: event.reason });
    };
  }

  send(message: ClientMessage): void {
    const socket = this.#socket;
    if (!socket || socket.readyState !== OPEN) return;
    try {
      socket.send(JSON.stringify(message));
    } catch {
      // The close event will drive the reconnect.
    }
  }

  close(): void {
    const socket = this.#socket;
    this.#socket = undefined;
    if (!socket) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    try {
      socket.close(1000, 'client closing');
    } catch {
      // Already closing or never opened.
    }
  }
}
