import { SyncEngine, type NoteStore } from '@notes/sync-engine';
import { createClient, websocketUrl } from '../api/client';
import { randomUuid } from '../notes/ids';
import { sha256Hex } from './sha256';
import { WebSocketTransport } from './ws-transport';

export interface WebEngineOptions {
  baseUrl: string;
  token: string;
  store: NoteStore;
  debounceMs?: number;
  uuid?: () => string;
  WebSocketImpl?: typeof WebSocket;
}

/** Wires the platform-independent engine to the browser REST client and WebSocket transport. */
export function createWebEngine(options: WebEngineOptions): SyncEngine {
  const client = createClient({ baseUrl: options.baseUrl, token: options.token });
  const transport = new WebSocketTransport({
    url: websocketUrl(options.baseUrl),
    token: options.token,
    ...(options.WebSocketImpl ? { WebSocketImpl: options.WebSocketImpl } : {}),
  });
  return new SyncEngine({
    transport,
    store: options.store,
    hash: sha256Hex,
    uuid: options.uuid ?? randomUuid,
    bootstrap: (since) => client.bootstrap(since),
    online: () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
    ...(options.debounceMs !== undefined ? { debounceMs: options.debounceMs } : {}),
  });
}
