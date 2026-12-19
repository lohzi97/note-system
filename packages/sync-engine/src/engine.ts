import type {
  AckMessage,
  BootstrapResponse,
  ClientMessage,
  ConflictMessage,
  ErrorMessage,
  Note,
  NoteSummary,
  ServerMessage,
} from '@notes/protocol';
import type { NoteStore } from './store';

export type SyncStatus = 'idle' | 'connecting' | 'live' | 'syncing' | 'offline' | 'error';

export interface TransportCloseInfo {
  code?: number;
  reason?: string;
}

export interface TransportHandlers {
  onMessage(message: ServerMessage): void;
  onClose(info: TransportCloseInfo): void;
  onError(message: string): void;
}

/**
 * Wire between the engine and the server. The transport owns the authentication frame: it sends
 * `{ t: 'auth', token }` as soon as the socket opens. A closed transport can be reopened.
 */
export interface Transport {
  open(handlers: TransportHandlers): void;
  send(message: ClientMessage): void;
  close(): void;
}

export type TimerHandle = unknown;

export interface TimerApi {
  setTimeout(callback: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
  now(): number;
}

export type SyncEvent =
  | { type: 'status'; status: SyncStatus }
  | { type: 'notesChanged' }
  | { type: 'remoteChange'; note: Note }
  | { type: 'conflict'; id: string; conflictId: string; path: string }
  | { type: 'error'; message: string; id?: string }
  | { type: 'assetsChanged' };

export interface SyncEngineOptions {
  transport: Transport;
  /** Full snapshot when called without `since`, delta (notes with rev > since) otherwise. */
  bootstrap(since?: number): Promise<BootstrapResponse>;
  store: NoteStore;
  hash(content: string): Promise<string>;
  timers?: TimerApi;
  debounceMs?: number;
  /** Reports connectivity; defaults to always online so the engine stays DOM-free. */
  online?: () => boolean;
  /** Jitter source in [0, 1); injected for deterministic tests. */
  random?: () => number;
  uuid?: () => string;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  maxPutRetries?: number;
}

type InFlight =
  | { kind: 'put'; baseRev: number; content: string; path: string; hash: string }
  | { kind: 'delete'; baseRev: number };

const utf8Length = (text: string): number => new TextEncoder().encode(text).byteLength;

function isoNow(timers: TimerApi): string {
  return new Date(timers.now()).toISOString();
}

function titleFromPath(path: string): string {
  const base = path.slice(path.lastIndexOf('/') + 1);
  return base.toLowerCase().endsWith('.md') ? base.slice(0, -3) : base;
}

function summaryToTombstone(summary: NoteSummary): Note {
  return { ...summary, content: '' };
}

export class SyncEngine {
  readonly #transport: Transport;
  readonly #bootstrap: (since?: number) => Promise<BootstrapResponse>;
  readonly #store: NoteStore;
  readonly #hash: (content: string) => Promise<string>;
  readonly #timers: TimerApi;
  readonly #debounceMs: number;
  readonly #online: () => boolean;
  readonly #random: () => number;
  readonly #uuid: () => string;
  readonly #baseBackoffMs: number;
  readonly #maxBackoffMs: number;
  readonly #maxPutRetries: number;

  readonly #listeners = new Set<(event: SyncEvent) => void>();
  readonly #dirtyIds = new Set<string>();
  readonly #inFlight = new Map<string, InFlight>();
  readonly #pendingTimers = new Map<string, TimerHandle>();
  readonly #due = new Set<string>();
  readonly #retryTimers = new Map<string, TimerHandle>();
  readonly #retryCounts = new Map<string, number>();

  #queue: Promise<void> = Promise.resolve();
  #status: SyncStatus = 'idle';
  #stopped = true;
  #fatal = false;
  #sessionActive = false;
  #awaitingPong = false;
  #live = false;
  #syncing = false;
  #attempts = 0;
  #retryDelayMs: number | undefined;
  #lastSyncedAt: number | undefined;
  #reconnectHandle: TimerHandle | undefined;
  #cursor: number | undefined;

  constructor(options: SyncEngineOptions) {
    this.#transport = options.transport;
    this.#bootstrap = options.bootstrap;
    this.#store = options.store;
    this.#hash = options.hash;
    this.#timers = options.timers ?? {
      setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
      clearTimeout: (handle) =>
        globalThis.clearTimeout(handle as Parameters<typeof globalThis.clearTimeout>[0]),
      now: () => Date.now(),
    };
    this.#debounceMs = options.debounceMs ?? 800;
    this.#online = options.online ?? (() => true);
    this.#random = options.random ?? (() => Math.random());
    this.#uuid = options.uuid ?? (() => globalThis.crypto.randomUUID());
    this.#baseBackoffMs = options.baseBackoffMs ?? 1_000;
    this.#maxBackoffMs = options.maxBackoffMs ?? 30_000;
    this.#maxPutRetries = options.maxPutRetries ?? 5;
  }

  // ---------------------------------------------------------------------------
  // Public surface

  get status(): SyncStatus {
    return this.#status;
  }

  get pendingCount(): number {
    return this.#dirtyIds.size;
  }

  get lastSyncedAt(): number | undefined {
    return this.#lastSyncedAt;
  }

  /** Delay of the reconnect attempt currently scheduled, while the engine is waiting to retry. */
  get retryDelayMs(): number | undefined {
    return this.#retryDelayMs;
  }

  subscribe(listener: (event: SyncEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** Begins connecting. Safe to call again after {@link stop}. */
  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    this.#fatal = false;
    this.#attempts = 0;
    this.#retryDelayMs = undefined;
    this.#cursor = undefined;
    void this.#enqueue(async () => {
      const dirty = await this.#store.getDirty();
      this.#dirtyIds.clear();
      for (const note of dirty) this.#dirtyIds.add(note.id);
      this.#refreshStatus();
    });
    this.#connect();
  }

  stop(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#fatal = false;
    this.#sessionActive = false;
    this.#live = false;
    this.#awaitingPong = false;
    this.#syncing = false;
    this.#retryDelayMs = undefined;
    if (this.#reconnectHandle !== undefined) {
      this.#timers.clearTimeout(this.#reconnectHandle);
      this.#reconnectHandle = undefined;
    }
    for (const [id, handle] of this.#pendingTimers) {
      this.#timers.clearTimeout(handle);
      this.#pendingTimers.delete(id);
    }
    for (const [id, handle] of this.#retryTimers) {
      this.#timers.clearTimeout(handle);
      this.#retryTimers.delete(id);
    }
    this.#due.clear();
    this.#inFlight.clear();
    this.#transport.close();
    this.#refreshStatus();
  }

  /** The browser reported that it is back online: retry immediately instead of waiting out backoff. */
  handleOnline(): void {
    if (this.#stopped || this.#fatal || this.#sessionActive) return;
    if (!this.#online()) return;
    if (this.#reconnectHandle !== undefined) {
      this.#timers.clearTimeout(this.#reconnectHandle);
      this.#reconnectHandle = undefined;
    }
    this.#attempts = 0;
    this.#retryDelayMs = undefined;
    this.#connect();
  }

  /**
   * The browser reported that it went offline: drop the socket (if any), cancel a scheduled
   * reconnect and wait for {@link handleOnline} before connecting again.
   */
  handleOffline(): void {
    if (this.#stopped || this.#fatal) return;
    if (this.#online()) return;
    if (this.#reconnectHandle !== undefined) {
      this.#timers.clearTimeout(this.#reconnectHandle);
      this.#reconnectHandle = undefined;
    }
    this.#retryDelayMs = undefined;
    if (this.#sessionActive) this.#handleDisconnect({});
    this.#refreshStatus();
  }

  /** Writes a local edit and debounces the put. */
  edit(id: string, content: string, meta?: { title?: string }): Promise<void> {
    return this.#enqueue(() => this.#applyEdit(id, content, meta));
  }

  /**
   * Creates a new local note (rev 0, baseRev 0) and queues its first put. `meta.id` lets the
   * caller embed the note id in the content's frontmatter before the note is created.
   */
  create(path: string, content: string, meta?: { title?: string; id?: string }): Promise<Note> {
    return this.#enqueue(() => this.#applyCreate(path, content, meta));
  }

  /** Renames/moves a note: a put of the current content at the new path, based on the current rev. */
  move(id: string, newPath: string, options?: { content?: string; title?: string }): Promise<void> {
    return this.#enqueue(() => this.#applyMove(id, newPath, options));
  }

  /** Deletes a synced note (tombstone) or drops a never-synced note locally without a message. */
  delete(id: string): Promise<void> {
    return this.#enqueue(() => this.#applyDelete(id));
  }

  /** Restores a local tombstone by putting its preserved content back at the same path. */
  restore(id: string): Promise<void> {
    return this.#enqueue(() => this.#applyRestore(id));
  }

  /** Sends every pending put/delete immediately. No-op until the session is live. */
  flush(): Promise<void> {
    return this.#enqueue(() => this.#flushAll());
  }

  /** Pulls server changes since the cursor (delta bootstrap). */
  pull(): Promise<void> {
    return this.#enqueue(() => this.#pullDelta());
  }

  // ---------------------------------------------------------------------------
  // Queue and events

  #enqueue<T>(task: () => Promise<T> | T): Promise<T> {
    const run = this.#queue.then(task, task).catch((error: unknown) => {
      this.#reportError(error);
      return undefined as T;
    });
    this.#queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  #emit(event: SyncEvent): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener(event);
      } catch {
        // A misbehaving listener must not break the engine.
      }
    }
  }

  #reportError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.#emit({ type: 'error', message });
  }

  #error(message: string, id?: string): void {
    this.#emit(id === undefined ? { type: 'error', message } : { type: 'error', message, id });
  }

  #refreshStatus(): void {
    const next = this.#computeStatus();
    if (next === this.#status) return;
    this.#status = next;
    if (next === 'live') this.#lastSyncedAt = this.#timers.now();
    this.#emit({ type: 'status', status: next });
  }

  #computeStatus(): SyncStatus {
    if (this.#stopped) return 'idle';
    if (this.#fatal) return 'error';
    if (!this.#sessionActive) return this.#online() ? 'connecting' : 'offline';
    if (this.#syncing) return 'syncing';
    if (!this.#live) return 'connecting';
    if (this.#inFlight.size > 0 || this.#dirtyIds.size > 0) return 'syncing';
    return 'live';
  }

  // ---------------------------------------------------------------------------
  // Connection lifecycle

  #connect(): void {
    if (this.#stopped || this.#sessionActive) return;
    if (!this.#online()) {
      this.#retryDelayMs = undefined;
      this.#refreshStatus();
      return;
    }
    this.#sessionActive = true;
    this.#live = false;
    this.#awaitingPong = false;
    this.#retryDelayMs = undefined;
    this.#refreshStatus();
    try {
      this.#transport.open({
        onMessage: (message) => {
          void this.#enqueue(() => this.#handleMessage(message));
        },
        onClose: (info) => {
          void this.#enqueue(() => this.#handleDisconnect(info));
        },
        onError: (message) => {
          void this.#enqueue(() => this.#handleTransportError(message));
        },
      });
    } catch (error) {
      this.#reportError(error);
      this.#handleDisconnect({});
    }
  }

  #handleDisconnect(info: TransportCloseInfo): void {
    if (!this.#sessionActive) return;
    this.#sessionActive = false;
    this.#live = false;
    this.#awaitingPong = false;
    this.#inFlight.clear();
    this.#transport.close();
    if (this.#stopped) {
      this.#refreshStatus();
      return;
    }
    if (info.code === 4401) {
      // The server rejected the token even if the auth_error frame never arrived.
      this.#failFatal('authentication failed');
      return;
    }
    if (!this.#online()) {
      this.#retryDelayMs = undefined;
      this.#refreshStatus();
      return;
    }
    this.#scheduleReconnect();
  }

  #handleTransportError(message: string): void {
    this.#error(message);
    if (this.#sessionActive) this.#handleDisconnect({});
    else this.#refreshStatus();
  }

  #scheduleReconnect(): void {
    if (this.#stopped || this.#fatal) return;
    this.#attempts += 1;
    const delay = this.#backoffDelay(this.#attempts);
    this.#retryDelayMs = delay;
    this.#reconnectHandle = this.#timers.setTimeout(() => {
      this.#reconnectHandle = undefined;
      void this.#enqueue(() => {
        this.#connect();
      });
    }, delay);
    this.#refreshStatus();
  }

  #backoffDelay(attempt: number): number {
    const base = Math.min(this.#maxBackoffMs, this.#baseBackoffMs * 2 ** (attempt - 1));
    const jitter = 0.75 + 0.5 * this.#random();
    return Math.max(1, Math.round(base * jitter));
  }

  #failFatal(message: string): void {
    this.#fatal = true;
    this.#sessionActive = false;
    this.#live = false;
    this.#awaitingPong = false;
    this.#inFlight.clear();
    this.#retryDelayMs = undefined;
    if (this.#reconnectHandle !== undefined) {
      this.#timers.clearTimeout(this.#reconnectHandle);
      this.#reconnectHandle = undefined;
    }
    this.#error(message);
    this.#transport.close();
    this.#refreshStatus();
  }

  // ---------------------------------------------------------------------------
  // Inbound server messages

  async #handleMessage(message: ServerMessage): Promise<void> {
    switch (message.t) {
      case 'auth_ok':
        await this.#handleAuthOk();
        break;
      case 'auth_error':
        this.#failFatal(message.message);
        break;
      case 'pong':
        await this.#handlePong();
        break;
      case 'ack':
        await this.#handleAck(message);
        break;
      case 'conflict':
        await this.#handleConflict(message);
        break;
      case 'change':
        await this.#handleChange(message.note);
        break;
      case 'asset':
        await this.#store.putAsset(message.asset);
        this.#emit({ type: 'assetsChanged' });
        break;
      case 'resync':
        await this.#resync();
        break;
      case 'error':
        await this.#handleServerError(message);
        break;
    }
  }

  async #handleAuthOk(): Promise<void> {
    if (!this.#sessionActive || this.#live || this.#awaitingPong) return;
    let cursor = await this.#getCursor();
    if (cursor === 0) {
      this.#syncing = true;
      this.#refreshStatus();
      try {
        const snapshot = await this.#bootstrap(undefined);
        await this.#applyBootstrap(snapshot, true);
      } catch (error) {
        this.#syncing = false;
        this.#reportError(error);
        this.#handleDisconnect({});
        return;
      } finally {
        this.#syncing = false;
      }
      if (!this.#sessionActive) {
        this.#refreshStatus();
        return;
      }
      cursor = await this.#getCursor();
    }
    this.#transport.send({ t: 'sub', since: cursor });
    this.#transport.send({ t: 'ping' });
    this.#awaitingPong = true;
    this.#refreshStatus();
  }

  async #handlePong(): Promise<void> {
    if (!this.#awaitingPong) return;
    this.#awaitingPong = false;
    this.#live = true;
    this.#attempts = 0;
    this.#retryDelayMs = undefined;
    await this.#flushAll();
    this.#refreshStatus();
  }

  async #resync(): Promise<void> {
    this.#syncing = true;
    this.#refreshStatus();
    try {
      // The socket is already live on the server; changes that arrive during this await are
      // queued behind this task and applied after the snapshot.
      const snapshot = await this.#bootstrap(undefined);
      await this.#applyBootstrap(snapshot, true);
    } catch (error) {
      this.#reportError(error);
    } finally {
      this.#syncing = false;
      this.#refreshStatus();
    }
  }

  async #handleChange(note: Note): Promise<void> {
    const applied = await this.#applyIncoming(note);
    await this.#advanceCursor(note.rev);
    if (applied) {
      this.#emit({ type: 'remoteChange', note });
      this.#emit({ type: 'notesChanged' });
      this.#refreshStatus();
    }
  }

  async #handleAck(message: AckMessage): Promise<void> {
    const inFlight = this.#inFlight.get(message.id);
    this.#inFlight.delete(message.id);
    await this.#advanceCursor(message.rev);
    const local = await this.#store.getNote(message.id);
    if (local) {
      if (inFlight?.kind === 'put') {
        const changedSinceSend =
          local.deletedAt !== null ||
          local.content !== inFlight.content ||
          local.path !== inFlight.path;
        if (!changedSinceSend) {
          await this.#store.markSynced(message.id, message.rev, message.hash, message.content);
          this.#dirtyIds.delete(message.id);
          this.#retryCounts.delete(message.id);
        } else {
          // Newer local edits are waiting; keep them dirty, rebase them on the accepted revision.
          await this.#store.acknowledge(message.id, message.rev, message.hash);
        }
      } else if (inFlight?.kind === 'delete') {
        if (local.deletedAt !== null) {
          await this.#store.markSynced(message.id, message.rev, message.hash);
          this.#dirtyIds.delete(message.id);
          this.#retryCounts.delete(message.id);
        } else {
          await this.#store.acknowledge(message.id, message.rev, message.hash);
        }
      } else if (!this.#dirtyIds.has(message.id)) {
        await this.#store.markSynced(message.id, message.rev, message.hash, message.content);
      } else {
        await this.#store.acknowledge(message.id, message.rev, message.hash);
      }
      await this.#pumpNote(message.id);
    }
    this.#emit({ type: 'notesChanged' });
    this.#refreshStatus();
  }

  async #handleConflict(message: ConflictMessage): Promise<void> {
    const inFlight = this.#inFlight.get(message.id);
    this.#inFlight.delete(message.id);
    this.#retryCounts.delete(message.id);
    await this.#advanceCursor(message.rev);
    const local = await this.#store.getNote(message.id);
    const hasNewerLocalEdit =
      local !== undefined &&
      inFlight?.kind === 'put' &&
      local.deletedAt === null &&
      (local.content !== inFlight.content || local.path !== inFlight.path);
    if (!hasNewerLocalEdit) {
      await this.#store.applyRemote(message.serverNote);
      this.#dirtyIds.delete(message.id);
      this.#due.delete(message.id);
      const timer = this.#pendingTimers.get(message.id);
      if (timer !== undefined) {
        this.#timers.clearTimeout(timer);
        this.#pendingTimers.delete(message.id);
      }
    }
    this.#emit({
      type: 'conflict',
      id: message.id,
      conflictId: message.conflict.id,
      path: message.conflict.path,
    });
    // The server does not echo the conflict copy to its origin; pull it before returning.
    await this.#pullDelta();
    if (hasNewerLocalEdit) await this.#pumpNote(message.id);
    this.#emit({ type: 'notesChanged' });
    this.#refreshStatus();
  }

  async #handleServerError(message: ErrorMessage): Promise<void> {
    this.#error(message.message, message.id);
    if (message.id === undefined) return;
    const id = message.id;
    this.#inFlight.delete(id);
    const local = await this.#store.getNote(id);
    if (!local || !this.#dirtyIds.has(id)) {
      this.#refreshStatus();
      return;
    }
    if (local.deletedAt !== null) {
      await this.#pullDelta();
      const after = await this.#store.getNote(id);
      if (after !== undefined && this.#dirtyIds.has(id) && after.deletedAt !== null) {
        // The server refused the delete and has no newer state for the note: drop the local tombstone.
        await this.#store.deleteLocal(id);
        this.#dirtyIds.delete(id);
        this.#emit({ type: 'notesChanged' });
      }
    } else {
      const attempts = (this.#retryCounts.get(id) ?? 0) + 1;
      this.#retryCounts.set(id, attempts);
      if (attempts <= this.#maxPutRetries && !this.#retryTimers.has(id)) {
        const delay = Math.min(this.#maxBackoffMs, 2_000 * 2 ** (attempts - 1));
        const handle = this.#timers.setTimeout(() => {
          this.#retryTimers.delete(id);
          void this.#enqueue(async () => {
            if (!this.#dirtyIds.has(id) || this.#inFlight.has(id)) return;
            await this.#pullDelta();
            if (this.#dirtyIds.has(id) && !this.#inFlight.has(id) && this.#live) {
              await this.#sendNote(id);
            }
            this.#refreshStatus();
          });
        }, delay);
        this.#retryTimers.set(id, handle);
      }
    }
    this.#refreshStatus();
  }

  // ---------------------------------------------------------------------------
  // Applying server state

  async #applyIncoming(note: Note): Promise<boolean> {
    const local = await this.#store.getNote(note.id);
    if (local && this.#dirtyIds.has(note.id)) {
      const localDeleted = local.deletedAt !== null;
      const incomingDeleted = note.deletedAt !== null;
      const sameState =
        !localDeleted &&
        !incomingDeleted &&
        local.content === note.content &&
        local.path === note.path;
      if (!sameState) {
        if (!localDeleted && incomingDeleted) {
          // A dirty local edit versus a remote delete: keep the local text; its put will conflict.
          return false;
        }
        if (!localDeleted && !incomingDeleted) {
          // Two edits: the local one stays and its put resolves the conflict server-side.
          return false;
        }
        // A pending local delete loses to a remote edit; a tombstone versus tombstone is adopted.
      }
    }
    await this.#store.applyRemote(note);
    this.#dirtyIds.delete(note.id);
    this.#due.delete(note.id);
    this.#retryCounts.delete(note.id);
    const timer = this.#pendingTimers.get(note.id);
    if (timer !== undefined) {
      this.#timers.clearTimeout(timer);
      this.#pendingTimers.delete(note.id);
    }
    return true;
  }

  async #applyBootstrap(snapshot: BootstrapResponse, full: boolean): Promise<void> {
    let changed = false;
    if (full) {
      const present = new Set<string>();
      for (const note of snapshot.notes) {
        present.add(note.id);
        if (await this.#applyIncoming(note)) changed = true;
      }
      for (const summary of snapshot.tombstones) {
        present.add(summary.id);
        if (await this.#applyIncoming(summaryToTombstone(summary))) changed = true;
      }
      for (const local of await this.#store.listAll()) {
        if (present.has(local.id)) continue;
        if (this.#dirtyIds.has(local.id)) continue;
        await this.#store.deleteLocal(local.id);
        changed = true;
      }
    } else {
      for (const note of snapshot.notes) {
        if (await this.#applyIncoming(note)) changed = true;
      }
      for (const summary of snapshot.tombstones) {
        if (await this.#applyIncoming(summaryToTombstone(summary))) changed = true;
      }
    }
    for (const asset of snapshot.assets) {
      await this.#store.putAsset(asset);
    }
    if (snapshot.assets.length > 0) this.#emit({ type: 'assetsChanged' });
    await this.#setCursor(snapshot.serverRev);
    if (changed) this.#emit({ type: 'notesChanged' });
  }

  async #pullDelta(): Promise<void> {
    this.#syncing = true;
    this.#refreshStatus();
    try {
      const cursor = await this.#getCursor();
      let snapshot: BootstrapResponse;
      try {
        snapshot = await this.#bootstrap(cursor);
      } catch (error) {
        this.#reportError(error);
        return;
      }
      await this.#applyBootstrap(snapshot, snapshot.reset === true);
    } finally {
      this.#syncing = false;
      this.#refreshStatus();
    }
  }

  // ---------------------------------------------------------------------------
  // Outbound local operations

  async #applyEdit(id: string, content: string, meta?: { title?: string }): Promise<void> {
    const note = await this.#store.getNote(id);
    if (!note) return;
    const updated: Note = {
      ...note,
      content,
      size: utf8Length(content),
      updatedAt: isoNow(this.#timers),
      deletedAt: null,
      ...(meta?.title !== undefined ? { title: meta.title } : {}),
    };
    await this.#store.upsertLocal(updated, note.rev);
    this.#dirtyIds.add(id);
    this.#scheduleDebounce(id);
    this.#refreshStatus();
  }

  async #applyCreate(
    path: string,
    content: string,
    meta?: { title?: string; id?: string },
  ): Promise<Note> {
    const now = isoNow(this.#timers);
    const id = meta?.id ?? this.#uuid();
    const hash = await this.#hash(content);
    const note: Note = {
      id,
      path,
      title: meta?.title ?? titleFromPath(path),
      rev: 0,
      hash,
      size: utf8Length(content),
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      content,
    };
    await this.#store.upsertLocal(note, 0);
    this.#dirtyIds.add(id);
    this.#scheduleDebounce(id);
    this.#emit({ type: 'notesChanged' });
    this.#refreshStatus();
    return note;
  }

  async #applyMove(
    id: string,
    newPath: string,
    options?: { content?: string; title?: string },
  ): Promise<void> {
    const note = await this.#store.getNote(id);
    if (!note) return;
    const content = options?.content ?? note.content;
    const updated: Note = {
      ...note,
      path: newPath,
      content,
      size: utf8Length(content),
      updatedAt: isoNow(this.#timers),
      ...(options?.title !== undefined ? { title: options.title } : {}),
    };
    await this.#store.upsertLocal(updated, note.rev);
    this.#dirtyIds.add(id);
    this.#clearDebounce(id);
    await this.#pumpNow(id);
    this.#emit({ type: 'notesChanged' });
    this.#refreshStatus();
  }

  async #applyDelete(id: string): Promise<void> {
    const note = await this.#store.getNote(id);
    if (!note) return;
    if (note.rev === 0 && !this.#inFlight.has(id)) {
      this.#clearDebounce(id);
      this.#dirtyIds.delete(id);
      await this.#store.deleteLocal(id);
      this.#emit({ type: 'notesChanged' });
      this.#refreshStatus();
      return;
    }
    const now = isoNow(this.#timers);
    const tombstone: Note = { ...note, deletedAt: now, updatedAt: now, size: 0 };
    await this.#store.upsertLocal(tombstone, note.rev);
    this.#dirtyIds.add(id);
    this.#clearDebounce(id);
    await this.#pumpNow(id);
    this.#emit({ type: 'notesChanged' });
    this.#refreshStatus();
  }

  async #applyRestore(id: string): Promise<void> {
    const note = await this.#store.getNote(id);
    if (!note || note.deletedAt === null) return;
    const updated: Note = {
      ...note,
      deletedAt: null,
      updatedAt: isoNow(this.#timers),
      size: utf8Length(note.content),
    };
    await this.#store.upsertLocal(updated, note.rev);
    this.#dirtyIds.add(id);
    this.#clearDebounce(id);
    await this.#pumpNow(id);
    this.#emit({ type: 'notesChanged' });
    this.#refreshStatus();
  }

  #scheduleDebounce(id: string): void {
    this.#clearDebounce(id);
    const handle = this.#timers.setTimeout(() => {
      this.#pendingTimers.delete(id);
      void this.#enqueue(() => this.#pumpNote(id));
    }, this.#debounceMs);
    this.#pendingTimers.set(id, handle);
  }

  #clearDebounce(id: string): void {
    const handle = this.#pendingTimers.get(id);
    if (handle !== undefined) {
      this.#timers.clearTimeout(handle);
      this.#pendingTimers.delete(id);
    }
  }

  /** Sends the note right away when possible; otherwise marks it due for after the in-flight op. */
  async #pumpNow(id: string): Promise<void> {
    if (this.#inFlight.has(id)) {
      this.#due.add(id);
      return;
    }
    if (this.#live) await this.#sendNote(id);
  }

  /** After a response settles, sends again only when the debounce already elapsed or none is pending. */
  async #pumpNote(id: string): Promise<void> {
    if (this.#inFlight.has(id) || !this.#live || !this.#dirtyIds.has(id)) return;
    if (!this.#due.has(id) && this.#pendingTimers.has(id)) return;
    this.#due.delete(id);
    await this.#sendNote(id);
  }

  async #flushAll(): Promise<void> {
    if (!this.#live) return;
    for (const id of [...this.#dirtyIds]) {
      this.#clearDebounce(id);
      this.#retryTimers.delete(id);
      if (this.#inFlight.has(id)) {
        this.#due.add(id);
        continue;
      }
      await this.#sendNote(id);
    }
    this.#refreshStatus();
  }

  async #sendNote(id: string): Promise<void> {
    if (!this.#live || this.#inFlight.has(id)) {
      if (this.#inFlight.has(id)) this.#due.add(id);
      return;
    }
    const note = await this.#store.getNote(id);
    if (!note) {
      this.#dirtyIds.delete(id);
      return;
    }
    const baseRev = (await this.#store.getBaseRev(id)) ?? note.rev;
    if (note.deletedAt !== null) {
      const inFlight: InFlight = { kind: 'delete', baseRev };
      this.#inFlight.set(id, inFlight);
      this.#transport.send({ t: 'delete', id, baseRev });
    } else {
      const hash = await this.#hash(note.content);
      if (!this.#live || this.#inFlight.has(id)) {
        if (this.#inFlight.has(id)) this.#due.add(id);
        return;
      }
      const inFlight: InFlight = {
        kind: 'put',
        baseRev,
        content: note.content,
        path: note.path,
        hash,
      };
      this.#inFlight.set(id, inFlight);
      this.#transport.send({
        t: 'put',
        note: { id, path: note.path, content: note.content, baseRev, hash },
      });
    }
    this.#refreshStatus();
  }

  // ---------------------------------------------------------------------------
  // Cursor

  async #getCursor(): Promise<number> {
    if (this.#cursor === undefined) {
      this.#cursor = await this.#store.getCursor();
    }
    return this.#cursor;
  }

  async #setCursor(rev: number): Promise<void> {
    if (this.#cursor === rev) return;
    this.#cursor = rev;
    await this.#store.setCursor(rev);
  }

  async #advanceCursor(rev: number): Promise<void> {
    const current = await this.#getCursor();
    if (rev > current) await this.#setCursor(rev);
  }
}
