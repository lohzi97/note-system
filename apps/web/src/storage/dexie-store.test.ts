import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Asset, Note } from '@notes/protocol';
import { NotesDatabase } from './db';
import { DexieNoteStore } from './dexie-store';

function makeNote(overrides: Partial<Note> = {}): Note {
  return {
    id: '3f0c8a1e-7b2d-4c9a-9f3e-6a1b2c3d4e5f',
    path: 'notes/hello.md',
    title: 'Hello',
    rev: 1,
    hash: 'a'.repeat(64),
    size: 8,
    createdAt: '2026-12-19T00:00:00.000Z',
    updatedAt: '2026-12-19T00:00:00.000Z',
    deletedAt: null,
    content: '# Hello\n',
    ...overrides,
  };
}

function makeAsset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: 'a0000000-0000-4000-8000-000000000001',
    path: 'attachments/2026/12/pic.png',
    hash: 'b'.repeat(64),
    size: 4,
    mime: 'image/png',
    ...overrides,
  };
}

describe('DexieNoteStore', () => {
  let db: NotesDatabase;
  let store: DexieNoteStore;
  let counter = 0;

  beforeEach(() => {
    counter += 1;
    db = new NotesDatabase(`notes-app-test-${counter}-${Date.now()}`);
    store = new DexieNoteStore(db);
  });

  afterEach(async () => {
    await db.delete();
  });

  it('stores local notes as dirty with their base revision and lists summaries without content', async () => {
    const note = makeNote();
    await store.upsertLocal(note, 3);

    const summaries = await store.listNotes();
    expect(summaries).toEqual([
      {
        id: note.id,
        path: note.path,
        title: note.title,
        rev: note.rev,
        hash: note.hash,
        size: note.size,
        createdAt: note.createdAt,
        updatedAt: note.updatedAt,
        deletedAt: note.deletedAt,
      },
    ]);
    expect(summaries[0]).not.toHaveProperty('content');
    expect(await store.getNote(note.id)).toEqual(note);
    expect(await store.getBaseRev(note.id)).toBe(3);
    expect((await store.getDirty()).map((n) => n.id)).toEqual([note.id]);
    expect(await store.listAll()).toEqual([note]);
  });

  it('markSynced clears dirty, moves baseRev and replaces rewritten content', async () => {
    const note = makeNote();
    await store.upsertLocal(note, 1);
    const rewritten = '---\nid: x\n---\n# Hello\n';

    await store.markSynced(note.id, 5, 'c'.repeat(64), rewritten);

    expect(await store.getNote(note.id)).toMatchObject({
      rev: 5,
      hash: 'c'.repeat(64),
      content: rewritten,
      size: new TextEncoder().encode(rewritten).byteLength,
    });
    expect(await store.getBaseRev(note.id)).toBe(5);
    expect(await store.getDirty()).toEqual([]);
  });

  it('applyRemote clears dirty at the incoming revision, acknowledge keeps it dirty', async () => {
    const note = makeNote();
    await store.upsertLocal(note, 1);

    await store.acknowledge(note.id, 6, 'd'.repeat(64));
    expect(await store.getNote(note.id)).toMatchObject({ rev: 6, hash: 'd'.repeat(64) });
    expect(await store.getBaseRev(note.id)).toBe(6);
    expect((await store.getDirty()).map((n) => n.id)).toEqual([note.id]);

    const remote = { ...note, rev: 9, content: '# Remote\n' };
    await store.applyRemote(remote);
    expect(await store.getNote(note.id)).toEqual(remote);
    expect(await store.getBaseRev(note.id)).toBe(9);
    expect(await store.getDirty()).toEqual([]);
  });

  it('deletes notes locally', async () => {
    const note = makeNote();
    await store.upsertLocal(note, 0);
    await store.deleteLocal(note.id);
    expect(await store.getNote(note.id)).toBeUndefined();
    expect(await store.listNotes()).toEqual([]);
    expect(await store.getBaseRev(note.id)).toBeUndefined();
  });

  it('persists the cursor in meta', async () => {
    expect(await store.getCursor()).toBe(0);
    await store.setCursor(42);
    expect(await store.getCursor()).toBe(42);
    const reopened = new DexieNoteStore(db);
    expect(await reopened.getCursor()).toBe(42);
  });

  it('upserts assets, drops stale blobs and keeps blobs when the hash matches', async () => {
    const asset = makeAsset();
    const blob = new Blob(['png'], { type: 'image/png' });
    await store.putAsset(asset);
    expect((await store.getAssetBlob(asset.path))?.blob).toBeNull();

    await store.saveAssetBlob(asset, blob);
    // jsdom's Blob is not structured-cloneable by fake-indexeddb, so only presence is asserted
    // here; real browsers round-trip the Blob itself.
    const saved = (await store.getAssetBlob(asset.path))?.blob;
    expect(saved).not.toBeNull();
    expect(saved).toBeDefined();
    expect(await store.listAssets()).toEqual([asset]);

    // Same hash: the cached blob survives a metadata upsert.
    await store.putAsset({ ...asset, id: 'a0000000-0000-4000-8000-000000000002' });
    expect((await store.getAssetBlob(asset.path))?.blob).not.toBeNull();

    // New hash: the old blob no longer matches and must be refetched.
    await store.putAsset({ ...asset, hash: 'e'.repeat(64) });
    expect((await store.getAssetBlob(asset.path))?.blob).toBeNull();
    expect((await store.listAssets())[0]?.hash).toBe('e'.repeat(64));
  });
});
