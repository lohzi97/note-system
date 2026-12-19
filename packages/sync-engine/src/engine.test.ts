import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Asset,
  BootstrapResponse,
  ClientMessage,
  Note,
  NoteSummary,
  ServerMessage,
} from '@notes/protocol';
import {
  SyncEngine,
  type SyncEvent,
  type SyncStatus,
  type TimerApi,
  type Transport,
  type TransportHandlers,
} from './engine';
import { MemoryNoteStore } from './memory-store';

// ---------------------------------------------------------------------------
// Helpers

function digest(text: string): string {
  let h1 = 2166136261;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 16777619) >>> 0;
    h2 = Math.imul(h2 + code + 1, 2246822519) >>> 0;
  }
  const hex = `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
  return `${hex}${hex}${hex}${hex}`;
}

const EMPTY_HASH = digest('');

function fakeHash(text: string): Promise<string> {
  return Promise.resolve(digest(text));
}

const timers: TimerApi = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) =>
    globalThis.clearTimeout(handle as Parameters<typeof globalThis.clearTimeout>[0]),
  now: () => Date.now(),
};

function makeNote(overrides: Partial<Note> = {}): Note {
  const content = overrides.content ?? '# Hello\n';
  return {
    id: '3f0c8a1e-7b2d-4c9a-9f3e-6a1b2c3d4e5f',
    path: 'notes/hello.md',
    title: 'Hello',
    rev: 1,
    hash: digest(content),
    size: new TextEncoder().encode(content).byteLength,
    createdAt: '2026-12-19T00:00:00.000Z',
    updatedAt: '2026-12-19T00:00:00.000Z',
    deletedAt: null,
    content,
    ...overrides,
  };
}

function makeTombstone(note: Note, rev: number, at = '2026-12-19T01:00:00.000Z'): Note {
  return { ...note, rev, hash: EMPTY_HASH, size: 0, updatedAt: at, deletedAt: at, content: '' };
}

function emptySnapshot(overrides: Partial<BootstrapResponse> = {}): BootstrapResponse {
  return { serverRev: 0, notes: [], tombstones: [], assets: [], ...overrides };
}

async function microtasks(rounds = 100): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

async function drain(): Promise<void> {
  await microtasks(120);
  await vi.advanceTimersByTimeAsync(0);
  await microtasks(120);
}

class ManualTransport implements Transport {
  handlers: TransportHandlers | undefined;
  sent: ClientMessage[] = [];
  openCount = 0;
  closeCount = 0;

  open(handlers: TransportHandlers): void {
    this.handlers = handlers;
    this.sent = [];
    this.openCount += 1;
  }

  send(message: ClientMessage): void {
    this.sent.push(message);
  }

  close(): void {
    this.closeCount += 1;
  }

  emit(message: ServerMessage): void {
    this.handlers?.onMessage(message);
  }

  drop(code = 1006): void {
    this.handlers?.onClose({ code });
  }

  fail(message = 'network error'): void {
    this.handlers?.onError(message);
  }
}

interface Harness {
  engine: SyncEngine;
  store: MemoryNoteStore;
  transport: ManualTransport;
  events: SyncEvent[];
  bootstrapCalls: (number | undefined)[];
  statuses: SyncStatus[];
  conflicts: Extract<SyncEvent, { type: 'conflict' }>[];
  remoteChanges: Note[];
  errors: string[];
}

interface HarnessOptions {
  cursor?: number;
  notes?: Note[];
  bootstrap?: (since?: number) => Promise<BootstrapResponse>;
  online?: () => boolean;
  debounceMs?: number;
  random?: () => number;
}

async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const store = new MemoryNoteStore();
  if (options.cursor !== undefined) await store.setCursor(options.cursor);
  for (const note of options.notes ?? []) await store.applyRemote(note);
  const transport = new ManualTransport();
  const events: SyncEvent[] = [];
  const bootstrapCalls: (number | undefined)[] = [];
  let uuidCounter = 0;
  const engine = new SyncEngine({
    transport,
    store,
    hash: fakeHash,
    timers,
    debounceMs: options.debounceMs ?? 800,
    random: options.random ?? (() => 0.5),
    uuid: () => `00000000-0000-4000-8000-${String((uuidCounter += 1)).padStart(12, '0')}`,
    bootstrap: async (since) => {
      bootstrapCalls.push(since);
      return options.bootstrap ? options.bootstrap(since) : emptySnapshot();
    },
    ...(options.online ? { online: options.online } : {}),
  });
  engine.subscribe((event) => events.push(event));
  const harness: Harness = {
    engine,
    store,
    transport,
    events,
    bootstrapCalls,
    statuses: [],
    conflicts: [],
    remoteChanges: [],
    errors: [],
  };
  engine.subscribe((event) => {
    if (event.type === 'status') harness.statuses.push(event.status);
    if (event.type === 'conflict') harness.conflicts.push(event);
    if (event.type === 'remoteChange') harness.remoteChanges.push(event.note);
    if (event.type === 'error') harness.errors.push(event.message);
  });
  return harness;
}

/** Runs auth_ok → sub+ping → pong so the harness ends up live. */
async function goLive(harness: Harness): Promise<void> {
  const before = harness.transport.openCount;
  await drain();
  expect(harness.transport.openCount).toBeGreaterThanOrEqual(before);
  harness.transport.emit({ t: 'auth_ok' });
  await drain();
  harness.transport.emit({ t: 'pong' });
  await drain();
  expect(harness.engine.status).toBe('live');
}

function sentOfType<T extends ClientMessage['t']>(
  transport: ManualTransport,
  type: T,
): Extract<ClientMessage, { t: T }>[] {
  return transport.sent.filter(
    (message): message is Extract<ClientMessage, { t: T }> => message.t === type,
  );
}

// ---------------------------------------------------------------------------
// Deterministic protocol tests

describe('SyncEngine protocol', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-19T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('authenticates, subscribes from the stored cursor and goes live on the pong barrier', async () => {
    const harness = await createHarness({ cursor: 7 });
    harness.engine.start();
    expect(harness.engine.status).toBe('connecting');
    expect(harness.transport.openCount).toBe(1);
    await drain();

    harness.transport.emit({ t: 'auth_ok' });
    await drain();
    expect(harness.transport.sent).toEqual([{ t: 'sub', since: 7 }, { t: 'ping' }]);
    expect(harness.engine.status).toBe('connecting');

    harness.transport.emit({ t: 'pong' });
    await drain();
    expect(harness.engine.status).toBe('live');
    expect(harness.engine.lastSyncedAt).toBe(Date.now());
    expect(harness.engine.retryDelayMs).toBeUndefined();
    expect(harness.bootstrapCalls).toEqual([]);
  });

  it('runs a full bootstrap on first run, applies notes and assets, then subscribes from serverRev', async () => {
    const asset: Asset = {
      id: 'a0000000-0000-4000-8000-000000000001',
      path: 'attachments/a.png',
      hash: digest('png'),
      size: 3,
      mime: 'image/png',
    };
    const note = makeNote({ rev: 2, content: '# First\n', hash: digest('# First\n') });
    const tomb = makeTombstone(makeNote({ id: 'b0000000-0000-4000-8000-000000000002' }), 3);
    const harness = await createHarness({
      cursor: 0,
      bootstrap: async () =>
        emptySnapshot({
          serverRev: 3,
          notes: [note],
          tombstones: [
            {
              id: tomb.id,
              path: tomb.path,
              title: tomb.title,
              rev: tomb.rev,
              hash: tomb.hash,
              size: tomb.size,
              createdAt: tomb.createdAt,
              updatedAt: tomb.updatedAt,
              deletedAt: tomb.deletedAt,
            } satisfies NoteSummary,
          ],
          assets: [asset],
        }),
    });
    harness.engine.start();
    await drain();
    harness.transport.emit({ t: 'auth_ok' });
    await drain();

    expect(harness.bootstrapCalls).toEqual([undefined]);
    expect(await harness.store.getNote(note.id)).toEqual(note);
    expect(await harness.store.getNote(tomb.id)).toMatchObject({ deletedAt: tomb.deletedAt });
    expect(await harness.store.listAssets()).toEqual([asset]);
    expect(await harness.store.getCursor()).toBe(3);
    expect(await harness.store.getDirty()).toEqual([]);
    expect(harness.transport.sent).toEqual([{ t: 'sub', since: 3 }, { t: 'ping' }]);
    expect(harness.engine.status).toBe('connecting');

    harness.transport.emit({ t: 'pong' });
    await drain();
    expect(harness.engine.status).toBe('live');
  });

  it('schedules a reconnect when the first bootstrap fails', async () => {
    let fail = true;
    const harness = await createHarness({
      bootstrap: async () => {
        if (fail) throw new Error('boom');
        return emptySnapshot({ serverRev: 1 });
      },
    });
    harness.engine.start();
    await drain();
    harness.transport.emit({ t: 'auth_ok' });
    await drain();
    expect(harness.errors).toContain('boom');
    expect(harness.transport.sent).toEqual([]);
    expect(harness.engine.status).toBe('connecting');
    fail = false;
    await vi.advanceTimersByTimeAsync(1000);
    await drain();
    expect(harness.transport.openCount).toBe(2);
    harness.transport.emit({ t: 'auth_ok' });
    await drain();
    expect(harness.bootstrapCalls).toEqual([undefined, undefined]);
    expect(harness.transport.sent).toEqual([{ t: 'sub', since: 1 }, { t: 'ping' }]);
    harness.transport.emit({ t: 'pong' });
    await drain();
    expect(harness.engine.status).toBe('live');
  });

  it('stops reconnecting after auth_error', async () => {
    const harness = await createHarness();
    harness.engine.start();
    await drain();
    harness.transport.emit({ t: 'auth_error', message: 'invalid token' });
    await drain();
    expect(harness.engine.status).toBe('error');
    expect(harness.errors).toEqual(['invalid token']);
    await vi.advanceTimersByTimeAsync(600_000);
    await drain();
    expect(harness.transport.openCount).toBe(1);
    expect(harness.engine.status).toBe('error');
  });

  it('puts an edited note after the debounce and clears dirty on ack', async () => {
    const note = makeNote({ rev: 4 });
    const snapshot = { ...note };
    const harness = await createHarness({
      cursor: 4,
      notes: [snapshot],
      bootstrap: async () => emptySnapshot({ serverRev: 4 }),
    });
    harness.engine.start();
    await goLive(harness);

    const next = '# Hello\n\nEdited\n';
    await harness.engine.edit(note.id, next);
    expect(harness.engine.pendingCount).toBe(1);
    expect(harness.engine.status).toBe('syncing');
    await vi.advanceTimersByTimeAsync(799);
    expect(sentOfType(harness.transport, 'put')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await drain();

    const puts = sentOfType(harness.transport, 'put');
    expect(puts).toEqual([
      {
        t: 'put',
        note: { id: note.id, path: note.path, content: next, baseRev: 4, hash: digest(next) },
      },
    ]);
    expect((await harness.store.getNote(note.id))?.rev).toBe(4);
    expect(await harness.store.getBaseRev(note.id)).toBe(4);
    expect((await harness.store.getDirty()).map((n) => n.id)).toEqual([note.id]);

    harness.transport.emit({ t: 'ack', id: note.id, rev: 5, hash: digest(next) });
    await drain();
    const stored = await harness.store.getNote(note.id);
    expect(stored).toMatchObject({ rev: 5, hash: digest(next), content: next });
    expect(await harness.store.getDirty()).toEqual([]);
    expect(await harness.store.getBaseRev(note.id)).toBe(5);
    expect(await harness.store.getCursor()).toBe(5);
    expect(harness.engine.pendingCount).toBe(0);
    expect(harness.engine.status).toBe('live');
    expect(harness.engine.lastSyncedAt).toBe(Date.now());
  });

  it('coalesces five edits inside one debounce window into a single put', async () => {
    const note = makeNote({ rev: 4 });
    const harness = await createHarness({
      cursor: 4,
      notes: [note],
      bootstrap: async () => emptySnapshot({ serverRev: 4 }),
    });
    harness.engine.start();
    await goLive(harness);

    let content = '# Hello\n';
    for (let i = 0; i < 5; i += 1) {
      content += `line ${i}\n`;
      await harness.engine.edit(note.id, content);
      await vi.advanceTimersByTimeAsync(100);
    }
    await vi.advanceTimersByTimeAsync(800);
    await drain();

    const puts = sentOfType(harness.transport, 'put');
    expect(puts).toHaveLength(1);
    expect(puts[0]?.note.content).toBe(content);
    expect(puts[0]?.note.baseRev).toBe(4);
  });

  it('replaces local content when an ack carries rewritten content', async () => {
    const note = makeNote({ rev: 1 });
    const harness = await createHarness({
      cursor: 1,
      notes: [note],
      bootstrap: async () => emptySnapshot({ serverRev: 1 }),
    });
    harness.engine.start();
    await goLive(harness);

    await harness.engine.edit(note.id, 'no frontmatter\n');
    await harness.engine.flush();
    const rewritten = '---\nid: 3f0c8a1e-7b2d-4c9a-9f3e-6a1b2c3d4e5f\n---\nno frontmatter\n';
    harness.transport.emit({
      t: 'ack',
      id: note.id,
      rev: 2,
      hash: digest(rewritten),
      content: rewritten,
    });
    await drain();

    const stored = await harness.store.getNote(note.id);
    expect(stored?.content).toBe(rewritten);
    expect(stored?.hash).toBe(digest(rewritten));
    expect(stored?.size).toBe(new TextEncoder().encode(rewritten).byteLength);
    expect(await harness.store.getDirty()).toEqual([]);
  });

  it('keeps edits made while a put is in flight dirty and sends them after the ack', async () => {
    const note = makeNote({ rev: 1 });
    const harness = await createHarness({
      cursor: 1,
      notes: [note],
      bootstrap: async () => emptySnapshot({ serverRev: 1 }),
    });
    harness.engine.start();
    await goLive(harness);

    await harness.engine.edit(note.id, 'first');
    await harness.engine.flush();
    expect(sentOfType(harness.transport, 'put')).toHaveLength(1);

    await harness.engine.edit(note.id, 'second');
    await vi.advanceTimersByTimeAsync(800);
    await drain();
    // Still one put in flight for the same note.
    expect(sentOfType(harness.transport, 'put')).toHaveLength(1);

    harness.transport.emit({ t: 'ack', id: note.id, rev: 2, hash: digest('first') });
    await drain();
    const stored = await harness.store.getNote(note.id);
    expect(stored?.content).toBe('second');
    expect(stored?.rev).toBe(2);
    expect(await harness.store.getBaseRev(note.id)).toBe(2);
    expect((await harness.store.getDirty()).map((n) => n.id)).toEqual([note.id]);

    const puts = sentOfType(harness.transport, 'put');
    expect(puts).toHaveLength(2);
    expect(puts[1]?.note).toEqual({
      id: note.id,
      path: note.path,
      content: 'second',
      baseRev: 2,
      hash: digest('second'),
    });
    harness.transport.emit({ t: 'ack', id: note.id, rev: 3, hash: digest('second') });
    await drain();
    expect(await harness.store.getDirty()).toEqual([]);
    expect(harness.engine.status).toBe('live');
  });

  it('applies incoming changes and tombstones, advancing the cursor monotonically', async () => {
    const note = makeNote({ rev: 1 });
    const harness = await createHarness({
      cursor: 1,
      notes: [note],
      bootstrap: async () => emptySnapshot({ serverRev: 1 }),
    });
    harness.engine.start();
    await goLive(harness);

    const remote = makeNote({
      id: note.id,
      rev: 3,
      content: '# From elsewhere\n',
      hash: digest('# From elsewhere\n'),
      updatedAt: '2026-12-19T12:01:00.000Z',
    });
    harness.transport.emit({ t: 'change', note: remote });
    await drain();
    expect(await harness.store.getNote(note.id)).toEqual(remote);
    expect(await harness.store.getCursor()).toBe(3);
    expect(harness.remoteChanges).toHaveLength(1);
    expect(harness.remoteChanges[0]?.content).toBe('# From elsewhere\n');

    const tombstone = makeTombstone(note, 5);
    harness.transport.emit({ t: 'change', note: tombstone });
    await drain();
    const stored = await harness.store.getNote(note.id);
    expect(stored?.deletedAt).toBe('2026-12-19T01:00:00.000Z');
    expect(stored?.content).toBe('');
    expect(await harness.store.getCursor()).toBe(5);
    // An older revision never moves the cursor backwards.
    harness.transport.emit({ t: 'change', note: { ...note, rev: 2 } });
    await drain();
    expect(await harness.store.getCursor()).toBe(5);
  });

  it('keeps a dirty local edit when a remote change arrives, then resolves the conflict', async () => {
    const note = makeNote({ rev: 1 });
    const copyId = 'c0000000-0000-4000-8000-000000000009';
    const serverNote = makeNote({
      id: note.id,
      rev: 2,
      content: '# Server wins\n',
      hash: digest('# Server wins\n'),
      updatedAt: '2026-12-19T12:02:00.000Z',
    });
    const copy = makeNote({
      id: copyId,
      path: 'notes/hello (conflict 2026-12-19 12-02).md',
      title: 'hello (conflict 2026-12-19 12-02)',
      rev: 3,
      content: '# Local text\n',
      hash: digest('# Local text\n'),
    });
    const harness = await createHarness({
      cursor: 1,
      notes: [note],
      bootstrap: async (since) => {
        if (since === undefined) return emptySnapshot({ serverRev: 3 });
        return emptySnapshot({
          serverRev: 3,
          notes: since < 2 ? [serverNote, copy] : since < 3 ? [copy] : [],
        });
      },
    });
    harness.engine.start();
    await goLive(harness);

    await harness.engine.edit(note.id, '# Local text\n');
    // A remote edit arrives while our local edit is still dirty: local text is kept.
    harness.transport.emit({ t: 'change', note: serverNote });
    await drain();
    expect((await harness.store.getNote(note.id))?.content).toBe('# Local text\n');
    expect(harness.remoteChanges).toEqual([]);
    expect(await harness.store.getCursor()).toBe(2);

    await harness.engine.flush();
    const puts = sentOfType(harness.transport, 'put');
    expect(puts).toHaveLength(1);
    expect(puts[0]?.note.baseRev).toBe(1);

    harness.transport.emit({
      t: 'conflict',
      id: note.id,
      rev: 2,
      serverNote,
      conflict: { id: copyId, path: copy.path },
    });
    await drain();

    expect(await harness.store.getNote(note.id)).toEqual(serverNote);
    expect(await harness.store.getNote(copyId)).toEqual(copy);
    expect(await harness.store.getDirty()).toEqual([]);
    expect(await harness.store.getCursor()).toBe(3);
    expect(harness.conflicts).toEqual([
      { type: 'conflict', id: note.id, conflictId: copyId, path: copy.path },
    ]);
    expect(harness.engine.pendingCount).toBe(0);
    expect(harness.engine.status).toBe('live');
    expect(harness.bootstrapCalls).toEqual([2]);
  });

  it('deletes a never-synced note locally without sending anything', async () => {
    const harness = await createHarness({ cursor: 5 });
    harness.engine.start();
    await goLive(harness);

    const created = await harness.engine.create('notes/fresh.md', '# Fresh\n');
    await harness.engine.delete(created.id);
    await vi.advanceTimersByTimeAsync(2_000);
    await drain();

    expect(await harness.store.getNote(created.id)).toBeUndefined();
    expect(harness.transport.sent.filter((m) => m.t === 'put' || m.t === 'delete')).toEqual([]);
    expect(await harness.store.getDirty()).toEqual([]);
    expect(harness.engine.status).toBe('live');
  });

  it('deletes a synced note with a delete message, keeps a tombstone and restores it', async () => {
    const note = makeNote({ rev: 3, content: '# Keep me\n', hash: digest('# Keep me\n') });
    const harness = await createHarness({
      cursor: 3,
      notes: [note],
      bootstrap: async () => emptySnapshot({ serverRev: 3 }),
    });
    harness.engine.start();
    await goLive(harness);

    await harness.engine.delete(note.id);
    expect(sentOfType(harness.transport, 'delete')).toEqual([
      { t: 'delete', id: note.id, baseRev: 3 },
    ]);
    harness.transport.emit({ t: 'ack', id: note.id, rev: 4, hash: EMPTY_HASH });
    await drain();

    const tombstone = await harness.store.getNote(note.id);
    expect(tombstone?.deletedAt).not.toBeNull();
    expect(tombstone?.content).toBe('# Keep me\n');
    expect(await harness.store.getDirty()).toEqual([]);
    expect(await harness.store.getCursor()).toBe(4);
    expect(harness.engine.status).toBe('live');

    await harness.engine.restore(note.id);
    const puts = sentOfType(harness.transport, 'put');
    expect(puts).toHaveLength(1);
    expect(puts[0]?.note).toEqual({
      id: note.id,
      path: note.path,
      content: '# Keep me\n',
      baseRev: 4,
      hash: digest('# Keep me\n'),
    });
    harness.transport.emit({ t: 'ack', id: note.id, rev: 5, hash: digest('# Keep me\n') });
    await drain();
    expect((await harness.store.getNote(note.id))?.deletedAt).toBeNull();
    expect(await harness.store.getDirty()).toEqual([]);
  });

  it('moves a note with a put at the new path based on the current rev', async () => {
    const note = makeNote({ rev: 3 });
    const harness = await createHarness({
      cursor: 3,
      notes: [note],
      bootstrap: async () => emptySnapshot({ serverRev: 3 }),
    });
    harness.engine.start();
    await goLive(harness);

    const nextContent = '---\ntitle: Renamed\n---\n# Hello\n';
    await harness.engine.move(note.id, 'archive/renamed.md', {
      content: nextContent,
      title: 'renamed',
    });
    const puts = sentOfType(harness.transport, 'put');
    expect(puts).toEqual([
      {
        t: 'put',
        note: {
          id: note.id,
          path: 'archive/renamed.md',
          content: nextContent,
          baseRev: 3,
          hash: digest(nextContent),
        },
      },
    ]);
    expect(await harness.store.getNote(note.id)).toMatchObject({
      path: 'archive/renamed.md',
      title: 'renamed',
      content: nextContent,
    });
    harness.transport.emit({ t: 'ack', id: note.id, rev: 4, hash: digest(nextContent) });
    await drain();
    expect(await harness.store.getDirty()).toEqual([]);
    expect(harness.engine.status).toBe('live');
  });

  it('reconnects with exponential backoff and replays from the cursor', async () => {
    const harness = await createHarness({ cursor: 7 });
    harness.engine.start();
    await goLive(harness);

    harness.transport.drop();
    await drain();
    expect(harness.engine.status).toBe('connecting');
    expect(harness.engine.retryDelayMs).toBe(1_000);
    expect(harness.transport.openCount).toBe(1);

    await vi.advanceTimersByTimeAsync(999);
    expect(harness.transport.openCount).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await drain();
    expect(harness.transport.openCount).toBe(2);
    expect(harness.engine.retryDelayMs).toBeUndefined();

    harness.transport.emit({ t: 'auth_ok' });
    await drain();
    expect(harness.transport.sent).toEqual([{ t: 'sub', since: 7 }, { t: 'ping' }]);

    const replay = makeNote({ rev: 9, content: '# Replayed\n', hash: digest('# Replayed\n') });
    harness.transport.emit({ t: 'change', note: replay });
    harness.transport.emit({ t: 'pong' });
    await drain();
    expect(await harness.store.getNote(replay.id)).toEqual(replay);
    expect(await harness.store.getCursor()).toBe(9);
    expect(harness.engine.status).toBe('live');
  });

  it('backs off 1s → 30s with jitter, capped, and resets after a live session', async () => {
    const harness = await createHarness({ cursor: 1, random: () => 0.5 });
    harness.engine.start();
    await goLive(harness);

    const delays: number[] = [];
    for (let i = 0; i < 7; i += 1) {
      harness.transport.drop();
      await drain();
      const delay = harness.engine.retryDelayMs;
      expect(delay).toBeDefined();
      delays.push(delay ?? 0);
      // A connection attempt that fails before auth keeps the backoff growing.
      await vi.advanceTimersByTimeAsync(delay ?? 0);
      await drain();
    }
    expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
    expect(harness.engine.status).toBe('connecting');
  });

  it('goes offline without retrying until the online hook reports connectivity', async () => {
    let online = true;
    const harness = await createHarness({ cursor: 1, online: () => online });
    harness.engine.start();
    await goLive(harness);

    online = false;
    harness.engine.handleOffline();
    await drain();
    expect(harness.engine.status).toBe('offline');
    expect(harness.engine.retryDelayMs).toBeUndefined();
    expect(harness.transport.closeCount).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(120_000);
    await drain();
    expect(harness.transport.openCount).toBe(1);

    online = true;
    harness.engine.handleOnline();
    await drain();
    expect(harness.transport.openCount).toBe(2);
    expect(harness.engine.status).toBe('connecting');
    harness.transport.emit({ t: 'auth_ok' });
    await drain();
    harness.transport.emit({ t: 'pong' });
    await drain();
    expect(harness.engine.status).toBe('live');
  });

  it('handles a resync by bootstrapping and applying live changes that arrive meanwhile', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const snapshotNote = makeNote({
      id: 'd0000000-0000-4000-8000-000000000001',
      path: 'notes/from-snapshot.md',
      rev: 8,
      content: '# Snapshot\n',
      hash: digest('# Snapshot\n'),
    });
    const liveNote = makeNote({
      id: 'd0000000-0000-4000-8000-000000000002',
      path: 'notes/live-change.md',
      rev: 9,
      content: '# Live\n',
      hash: digest('# Live\n'),
    });
    const harness = await createHarness({
      cursor: 5,
      bootstrap: async () => {
        if (release === undefined) throw new Error('missing gate');
        await gate;
        return emptySnapshot({ serverRev: 8, notes: [snapshotNote] });
      },
    });
    harness.engine.start();
    await drain();
    harness.transport.emit({ t: 'auth_ok' });
    await drain();
    // The server answers the subscription with resync (since out of range) and is live meanwhile.
    harness.transport.emit({ t: 'resync' });
    harness.transport.emit({ t: 'change', note: liveNote });
    harness.transport.emit({ t: 'pong' });
    await drain();

    expect(harness.bootstrapCalls).toEqual([undefined]);
    // Bootstrap is still pending: the live change must not be applied ahead of the snapshot.
    expect(await harness.store.getNote(snapshotNote.id)).toBeUndefined();
    expect(await harness.store.getNote(liveNote.id)).toBeUndefined();

    release?.();
    await drain();
    expect(await harness.store.getNote(snapshotNote.id)).toEqual(snapshotNote);
    expect(await harness.store.getNote(liveNote.id)).toEqual(liveNote);
    expect(await harness.store.getCursor()).toBe(9);
    expect(harness.engine.status).toBe('live');
  });

  it('marks a note for retry when the server answers a put with an error', async () => {
    const note = makeNote({ rev: 1 });
    const harness = await createHarness({
      cursor: 1,
      notes: [note],
      bootstrap: async () => emptySnapshot({ serverRev: 1 }),
    });
    harness.engine.start();
    await goLive(harness);

    await harness.engine.edit(note.id, 'edited');
    await harness.engine.flush();
    harness.transport.emit({ t: 'error', id: note.id, message: 'path is already used' });
    await drain();
    expect(harness.errors).toContain('path is already used');
    expect(await harness.store.getDirty()).toHaveLength(1);
    expect(sentOfType(harness.transport, 'put')).toHaveLength(1);

    // The retry pulls deltas first, then re-sends the put.
    await vi.advanceTimersByTimeAsync(2_000);
    await drain();
    expect(harness.bootstrapCalls).toEqual([1]);
    expect(sentOfType(harness.transport, 'put')).toHaveLength(2);
  });

  it('adopts a remote edit over a pending local delete', async () => {
    const note = makeNote({ rev: 1 });
    let online = true;
    const harness = await createHarness({
      cursor: 1,
      notes: [note],
      bootstrap: async () => emptySnapshot({ serverRev: 1 }),
      online: () => online,
    });
    harness.engine.start();
    await goLive(harness);

    // Go offline by dropping the socket so the delete is not sent.
    online = false;
    harness.transport.drop();
    await drain();
    expect(harness.engine.status).toBe('offline');

    await harness.engine.delete(note.id);
    expect((await harness.store.getNote(note.id))?.deletedAt).not.toBeNull();
    expect(await harness.store.getDirty()).toHaveLength(1);

    const remote = makeNote({
      id: note.id,
      rev: 2,
      content: '# Edited elsewhere\n',
      hash: digest('# Edited elsewhere\n'),
    });
    online = true;
    harness.engine.handleOnline();
    await drain();
    harness.transport.emit({ t: 'auth_ok' });
    await drain();
    harness.transport.emit({ t: 'change', note: remote });
    harness.transport.emit({ t: 'pong' });
    await drain();

    expect(await harness.store.getNote(note.id)).toEqual(remote);
    expect(await harness.store.getDirty()).toEqual([]);
    expect(harness.transport.sent.filter((m) => m.t === 'delete')).toEqual([]);
    expect(harness.engine.status).toBe('live');
  });

  it('stops cleanly and can be started again', async () => {
    const harness = await createHarness({ cursor: 2 });
    harness.engine.start();
    await goLive(harness);
    harness.engine.stop();
    expect(harness.engine.status).toBe('idle');
    await vi.advanceTimersByTimeAsync(60_000);
    await drain();
    expect(harness.transport.openCount).toBe(1);

    harness.engine.start();
    await drain();
    expect(harness.transport.openCount).toBe(2);
    harness.transport.emit({ t: 'auth_ok' });
    await drain();
    harness.transport.emit({ t: 'pong' });
    await drain();
    expect(harness.engine.status).toBe('live');
  });
});

// ---------------------------------------------------------------------------
// Randomized property test: two engines + a fake server

interface ServerSession {
  handlers: TransportHandlers;
  transport: FakeClientTransport;
  authed: boolean;
  live: boolean;
  open: boolean;
}

class FakeClientTransport implements Transport {
  session: ServerSession | undefined;
  constructor(
    readonly server: FakeServer,
    readonly clientId: string,
    readonly token: string,
  ) {}

  open(handlers: TransportHandlers): void {
    this.session = this.server.openSession(this, handlers);
  }

  send(message: ClientMessage): void {
    const session = this.session;
    if (!session || !session.open) return;
    this.server.handleClientMessage(session, message);
  }

  close(): void {
    const session = this.session;
    if (session) this.server.closeSession(session);
  }

  detached(): void {
    this.session = undefined;
  }
}

class FakeServer {
  readonly token = 'test-token';
  readonly notes = new Map<string, Note>();
  /** Every content ever accepted into a revision or a conflict copy (stands in for revision blobs). */
  readonly acceptedContents = new Set<string>();
  readonly assets: Asset[] = [];
  readonly sessions = new Set<ServerSession>();
  rev = 0;
  down = false;
  clock = 0;
  #idCounter = 0;

  now(): string {
    this.clock += 1;
    return new Date(1_700_000_000_000 + this.clock * 1_000).toISOString();
  }

  nextId(prefix: string): string {
    this.#idCounter += 1;
    const tail = String(this.#idCounter).padStart(12, '0');
    const group = prefix.padEnd(4, '0').slice(0, 4);
    return `${group}-0000-4000-8000-${tail}`;
  }

  transport(clientId: string, token = this.token): FakeClientTransport {
    return new FakeClientTransport(this, clientId, token);
  }

  openSession(transport: FakeClientTransport, handlers: TransportHandlers): ServerSession {
    if (this.down) {
      queueMicrotask(() => handlers.onClose({ code: 1006 }));
      // A closed session placeholder that ignores everything.
      return { handlers, transport, authed: false, live: false, open: false };
    }
    const session: ServerSession = {
      handlers,
      transport,
      authed: false,
      live: false,
      open: true,
    };
    this.sessions.add(session);
    queueMicrotask(() => {
      if (!session.open) return;
      this.handleAuth(session, transport.token);
    });
    return session;
  }

  closeSession(session: ServerSession): void {
    if (!session.open) return;
    session.open = false;
    session.live = false;
    this.sessions.delete(session);
    session.transport.detached();
    queueMicrotask(() => session.handlers.onClose({ code: 1001 }));
  }

  send(session: ServerSession, message: ServerMessage): void {
    queueMicrotask(() => {
      if (session.open) session.handlers.onMessage(message);
    });
  }

  handleAuth(session: ServerSession, token: string): void {
    if (token !== this.token) {
      this.send(session, { t: 'auth_error', message: 'invalid token' });
      this.closeSession(session);
      return;
    }
    session.authed = true;
    this.send(session, { t: 'auth_ok' });
  }

  handleClientMessage(session: ServerSession, message: ClientMessage): void {
    if (!session.authed) {
      this.send(session, { t: 'error', message: 'authentication required' });
      return;
    }
    switch (message.t) {
      case 'sub':
        this.handleSub(session, message.since);
        break;
      case 'ping':
        this.send(session, { t: 'pong' });
        break;
      case 'put':
        this.handlePut(session, message.note);
        break;
      case 'delete':
        this.handleDelete(session, message.id, message.baseRev);
        break;
      case 'auth':
        this.send(session, { t: 'error', message: 'already authenticated' });
        break;
    }
  }

  handleSub(session: ServerSession, since: number): void {
    if (since < 0 || since > this.rev) {
      this.send(session, { t: 'resync' });
      session.live = true;
      return;
    }
    const notes = [...this.notes.values()]
      .filter((note) => note.rev > since)
      .sort((a, b) => a.rev - b.rev);
    for (const note of notes) this.send(session, { t: 'change', note: { ...note } });
    session.live = true;
  }

  handlePut(
    session: ServerSession,
    input: { id: string; path: string; content: string; baseRev: number; hash: string },
  ): void {
    const { id, path, content, baseRev, hash } = input;
    if (digest(content) !== hash) {
      this.send(session, { t: 'error', id, message: 'hash mismatch' });
      return;
    }
    const existing = this.notes.get(id);
    if (
      existing &&
      existing.deletedAt === null &&
      existing.path === path &&
      existing.hash === hash
    ) {
      this.send(session, { t: 'ack', id, rev: existing.rev, hash });
      return;
    }
    if (existing && baseRev !== existing.rev) {
      this.createConflict(session, existing, id, path, content);
      return;
    }
    if (!existing && baseRev !== 0) {
      this.send(session, { t: 'error', id, message: 'unknown note: baseRev must be 0' });
      return;
    }
    const occupied = [...this.notes.values()].some(
      (note) => note.deletedAt === null && note.path === path && note.id !== id,
    );
    if (occupied) {
      this.send(session, { t: 'error', id, message: `path is already used: ${path}` });
      return;
    }
    const now = this.now();
    const rev = (this.rev += 1);
    const title = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '');
    const next: Note = {
      id,
      path,
      title,
      rev,
      hash,
      size: new TextEncoder().encode(content).byteLength,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      deletedAt: null,
      content,
    };
    this.notes.set(id, next);
    this.acceptedContents.add(content);
    this.send(session, { t: 'ack', id, rev, hash });
    this.broadcastChange(next, session);
  }

  createConflict(
    origin: ServerSession,
    existing: Note,
    id: string,
    clientPath: string,
    content: string,
  ): void {
    const slash = clientPath.lastIndexOf('/');
    const dir = slash === -1 ? '' : clientPath.slice(0, slash);
    const base = slash === -1 ? clientPath : clientPath.slice(slash + 1);
    const stem = base.replace(/\.md$/i, '');
    let counter = 1;
    let copyPath: string;
    for (;;) {
      const name = `${stem} (conflict ${counter}).md`;
      copyPath = dir === '' ? name : `${dir}/${name}`;
      const taken = [...this.notes.values()].some(
        (note) => note.deletedAt === null && note.path === copyPath,
      );
      if (!taken) break;
      counter += 1;
    }
    const now = this.now();
    const rev = (this.rev += 1);
    const copy: Note = {
      id: this.nextId('cf'),
      path: copyPath,
      title: `${stem} (conflict ${counter})`,
      rev,
      hash: digest(content),
      size: new TextEncoder().encode(content).byteLength,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      content,
    };
    this.notes.set(copy.id, copy);
    this.acceptedContents.add(content);
    this.send(origin, {
      t: 'conflict',
      id,
      rev: existing.rev,
      serverNote: { ...existing },
      conflict: { id: copy.id, path: copy.path },
    });
    this.broadcastChange(copy, origin);
  }

  handleDelete(session: ServerSession, id: string, baseRev: number): void {
    const existing = this.notes.get(id);
    if (!existing) {
      this.send(session, { t: 'error', id, message: 'note not found' });
      return;
    }
    if (baseRev !== existing.rev) {
      this.send(session, {
        t: 'error',
        id,
        message: `stale baseRev: current rev is ${existing.rev}`,
      });
      return;
    }
    if (existing.deletedAt !== null) {
      this.send(session, { t: 'ack', id, rev: existing.rev, hash: existing.hash });
      return;
    }
    const now = this.now();
    const rev = (this.rev += 1);
    const tombstone: Note = {
      ...existing,
      rev,
      hash: EMPTY_HASH,
      size: 0,
      updatedAt: now,
      deletedAt: now,
      content: '',
    };
    this.notes.set(id, tombstone);
    this.send(session, { t: 'ack', id, rev, hash: EMPTY_HASH });
    this.broadcastChange(tombstone, session);
  }

  broadcastChange(note: Note, except: ServerSession | undefined): void {
    for (const session of [...this.sessions]) {
      if (session === except || !session.authed || !session.live) continue;
      this.send(session, { t: 'change', note: { ...note } });
    }
  }

  bootstrap(since?: number): BootstrapResponse {
    const all = [...this.notes.values()];
    const toSummary = (note: Note): NoteSummary => ({
      id: note.id,
      path: note.path,
      title: note.title,
      rev: note.rev,
      hash: note.hash,
      size: note.size,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      deletedAt: note.deletedAt,
    });
    if (since === undefined) {
      return {
        serverRev: this.rev,
        notes: all.filter((n) => n.deletedAt === null).map((n) => ({ ...n })),
        tombstones: all.filter((n) => n.deletedAt !== null).map(toSummary),
        assets: [...this.assets],
      };
    }
    if (since < 0 || since > this.rev) {
      return {
        serverRev: this.rev,
        reset: true,
        notes: all.filter((n) => n.deletedAt === null).map((n) => ({ ...n })),
        tombstones: all.filter((n) => n.deletedAt !== null).map(toSummary),
        assets: [...this.assets],
      };
    }
    const changed = all.filter((n) => n.rev > since);
    return {
      serverRev: this.rev,
      notes: changed.filter((n) => n.deletedAt === null).map((n) => ({ ...n })),
      tombstones: changed.filter((n) => n.deletedAt !== null).map(toSummary),
      assets: [...this.assets],
    };
  }

  dropAll(): void {
    for (const session of [...this.sessions]) this.closeSession(session);
  }
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface PropertyClient {
  id: string;
  store: MemoryNoteStore;
  engine: SyncEngine;
  transport: FakeClientTransport;
  online: boolean;
  uuidCounter: number;
  intents: Map<string, { kind: 'content'; content: string } | { kind: 'deleted' }>;
  sessionKey: string;
}

describe('SyncEngine property test (two clients, fake server)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-19T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('never loses an accepted local edit over 200 randomized iterations', async () => {
    const prng = mulberry32(0x5eed1234);
    const server = new FakeServer();
    const clients: PropertyClient[] = [];
    let pathCounter = 0;

    const createClient = async (id: string): Promise<PropertyClient> => {
      const store = new MemoryNoteStore();
      const transport = server.transport(id);
      const client = {
        id,
        store,
        transport,
        online: true,
        uuidCounter: 0,
        intents: new Map(),
        sessionKey: `${id}:`,
      } as unknown as PropertyClient;
      const engine = new SyncEngine({
        transport,
        store,
        hash: fakeHash,
        timers,
        debounceMs: 800,
        random: prng,
        uuid: () => {
          client.uuidCounter += 1;
          const tail = String(client.uuidCounter).padStart(12, '0');
          return `${`${id}00000000`.slice(0, 8)}-0000-4000-8000-${tail}`;
        },
        online: () => client.online,
        bootstrap: async (since) => server.bootstrap(since),
      });
      client.engine = engine;
      clients.push(client);
      return client;
    };

    const clientA = await createClient('aaaa');
    const clientB = await createClient('bbbb');
    const all = [clientA, clientB];

    const settle = async (): Promise<void> => {
      for (let round = 0; round < 80; round += 1) {
        await microtasks(60);
        for (const client of all) await client.engine.flush();
        await vi.advanceTimersByTimeAsync(1_000);
        await microtasks(60);
        const settled = all.every(
          (client) => client.engine.status === 'live' && client.engine.pendingCount === 0,
        );
        if (settled) {
          for (const client of all) {
            const session = client.transport.session;
            if (session && !session.open) {
              // Dropped session: reconnect via the online hook and keep settling.
              client.engine.handleOnline();
            }
          }
          const dirty = await Promise.all(all.map((client) => client.store.getDirty()));
          if (dirty.every((notes) => notes.length === 0)) return;
        }
      }
      throw new Error(
        `did not settle: ${all
          .map((client) => `${client.id}=${client.engine.status}/${client.engine.pendingCount}`)
          .join(' ')}`,
      );
    };

    const pickLocalActive = async (
      client: PropertyClient,
    ): Promise<{ id: string; content: string; path: string } | undefined> => {
      const notes = (await client.store.listAll()).filter((note) => note.deletedAt === null);
      if (notes.length === 0) return undefined;
      const index = Math.floor(prng() * notes.length);
      const note = notes[Math.min(index, notes.length - 1)];
      return note ? { id: note.id, content: note.content, path: note.path } : undefined;
    };

    const recordContent = (
      client: PropertyClient,
      id: string,
      content: string,
      label: string,
    ): void => {
      client.intents.set(id, { kind: 'content', content });
      const list = history.get(id) ?? [];
      list.push(`${client.id} ${label} ${JSON.stringify(content)}`);
      history.set(id, list);
    };
    const recordDelete = (client: PropertyClient, id: string, label: string): void => {
      client.intents.set(id, { kind: 'deleted' });
      const list = history.get(id) ?? [];
      list.push(`${client.id} ${label} DELETE`);
      history.set(id, list);
    };

    const nextPath = (client: PropertyClient): string => {
      pathCounter += 1;
      return `c${client.id}/note-${pathCounter}.md`;
    };

    const startBoth = async (): Promise<void> => {
      for (const client of all) client.engine.start();
      await settle();
    };
    await startBoth();
    expect(all.every((client) => client.engine.status === 'live')).toBe(true);

    const ITERATIONS = 200;
    const history = new Map<string, string[]>();
    for (let step = 0; step < ITERATIONS; step += 1) {
      await microtasks(80);
      const roll = prng();
      const client = prng() < 0.5 ? clientA : clientB;
      const other = client === clientA ? clientB : clientA;

      if (roll < 0.28) {
        // Local edit of an existing local note.
        const note = await pickLocalActive(client);
        if (note) {
          const content = `${note.content}\nlocal ${client.id} ${step}\n`;
          await client.engine.edit(note.id, content);
          recordContent(client, note.id, content, `step ${step} edit`);
        }
      } else if (roll < 0.38) {
        // Create a new note locally.
        const path = nextPath(client);
        const content = `# Created ${step}\n`;
        const created = await client.engine.create(path, content);
        recordContent(client, created.id, content, `step ${step} create`);
      } else if (roll < 0.46) {
        // Move + rewrite a local note.
        const note = await pickLocalActive(client);
        if (note) {
          const content = `${note.content}\nmoved ${step}\n`;
          const newPath = nextPath(client);
          await client.engine.move(note.id, newPath, { content });
          recordContent(client, note.id, content, `step ${step} edit`);
        }
      } else if (roll < 0.54) {
        // Delete a local note.
        const note = await pickLocalActive(client);
        if (note) {
          await client.engine.delete(note.id);
          recordDelete(client, note.id, `step ${step}`);
        }
      } else if (roll < 0.58) {
        // Restore a local tombstone.
        const tombstones = (await client.store.listAll()).filter((note) => note.deletedAt !== null);
        if (tombstones.length > 0) {
          const index = Math.floor(prng() * tombstones.length);
          const target = tombstones[Math.min(index, tombstones.length - 1)];
          if (target) {
            await client.engine.restore(target.id);
            recordContent(client, target.id, target.content, `step ${step} restore`);
          }
        }
      } else if (roll < 0.74) {
        // Server-side edit on an active note known to the server (broadcast to live clients).
        const active = [...server.notes.values()].filter((note) => note.deletedAt === null);
        if (active.length > 0) {
          const index = Math.floor(prng() * active.length);
          const target = active[Math.min(index, active.length - 1)];
          if (target) {
            const rev = (server.rev += 1);
            const content = `${target.content}\nserver ${step}\n`;
            const next: Note = {
              ...target,
              rev,
              content,
              hash: digest(content),
              size: new TextEncoder().encode(content).byteLength,
              updatedAt: server.now(),
            };
            server.notes.set(next.id, next);
            server.broadcastChange(next, undefined);
          }
        } else {
          // Create a server-side note.
          const rev = (server.rev += 1);
          const id = server.nextId('sv');
          const content = `# Server note ${step}\n`;
          const now = server.now();
          const note: Note = {
            id,
            path: `server/note-${step}.md`,
            title: `note-${step}`,
            rev,
            hash: digest(content),
            size: new TextEncoder().encode(content).byteLength,
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
            content,
          };
          server.notes.set(id, note);
          server.broadcastChange(note, undefined);
        }
      } else if (roll < 0.82) {
        // Transport drop for one client: the engine backs off and reconnects.
        const session = client.transport.session;
        if (session) server.closeSession(session);
      } else if (roll < 0.89) {
        // Client goes offline, or comes back online.
        if (client.online) {
          client.online = false;
          const session = client.transport.session;
          if (session) server.closeSession(session);
        } else {
          client.online = true;
          client.engine.handleOnline();
        }
      } else if (roll < 0.94) {
        // Short random time passes so debounce and backoff timers fire.
        await vi.advanceTimersByTimeAsync(Math.floor(prng() * 4_000));
        await microtasks(80);
      } else if (roll < 0.98) {
        // Brief server outage, then recovery.
        server.down = true;
        server.dropAll();
        await microtasks(40);
        await vi.advanceTimersByTimeAsync(500);
        await microtasks(40);
        server.down = false;
      } else {
        // Flush the other client and let the network settle a little.
        await other.engine.flush();
        await vi.advanceTimersByTimeAsync(900);
        await microtasks(80);
      }
    }

    // Recover everyone and settle.
    for (const client of all) {
      client.online = true;
      client.engine.handleOnline();
    }
    server.down = false;
    await settle();
    // A final flush catches anything still waiting on a debounce.
    for (const client of all) await client.engine.flush();
    await settle();

    // (b) no note remains dirty
    for (const client of all) {
      expect(await client.store.getDirty(), `${client.id} dirty`).toEqual([]);
      expect(client.engine.pendingCount, `${client.id} pending`).toBe(0);
      expect(client.engine.status, `${client.id} status`).toBe('live');
      // (c) cursors equal serverRev
      expect(await client.store.getCursor(), `${client.id} cursor`).toBe(server.rev);
    }

    const serverActive = [...server.notes.values()].filter((note) => note.deletedAt === null);

    for (const client of all) {
      const localNotes = await client.store.listAll();
      const localActive = localNotes.filter((note) => note.deletedAt === null);

      // (d) synced clients mirror the server's active notes exactly
      for (const local of localActive) {
        const remote = server.notes.get(local.id);
        expect(remote, `${client.id} has note ${local.path} missing on server`).toBeDefined();
        expect(remote?.deletedAt, `${client.id} note ${local.path} deleted on server`).toBeNull();
        expect(remote?.content, `${client.id} note ${local.id} content`).toBe(local.content);
        expect(remote?.path, `${client.id} note ${local.id} path`).toBe(local.path);
      }
      for (const remote of serverActive) {
        const local = localNotes.find((note) => note.id === remote.id);
        expect(local, `${client.id} is missing server note ${remote.path}`).toBeDefined();
        expect(local?.deletedAt, `${client.id} tombstoned ${remote.path}`).toBeNull();
      }

      for (const note of localNotes) {
        if (note.deletedAt !== null) {
          const remote = server.notes.get(note.id);
          if (remote) {
            expect(
              remote.deletedAt,
              `${client.id} local tombstone ${note.id} active on server`,
            ).not.toBeNull();
          }
        }
      }

      // (a) every accepted local edit was accepted by the server as a revision or conflict copy.
      // A later, non-conflicting edit legitimately supersedes it (revision blobs keep it recoverable).
      for (const [noteId, intent] of client.intents) {
        if (intent.kind !== 'content') continue;
        const local = localNotes.find((note) => note.id === noteId);
        const localDeleted = local === undefined || local.deletedAt !== null;
        if (localDeleted) continue; // the note ended up deleted; there is no live content to keep
        expect(
          server.acceptedContents.has(intent.content),
          `${client.id} lost edit on ${noteId}: ${JSON.stringify(intent.content.slice(-40))}\nHISTORY:\n${(history.get(noteId) ?? []).join('\n')}`,
        ).toBe(true);
      }
    }
  });
});
