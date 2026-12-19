import { describe, expect, it } from 'vitest';
import type { Note } from '@notes/protocol';
import { MemoryNoteStore } from './memory-store';

const hash = 'a'.repeat(64);
const updatedHash = 'b'.repeat(64);

function makeNote(overrides: Partial<Note> = {}): Note {
  return {
    id: '3f0c8a1e-7b2d-4c9a-9f3e-6a1b2c3d4e5f',
    path: 'notes/hello.md',
    title: 'Hello',
    rev: 1,
    hash,
    size: 12,
    createdAt: '2026-12-19T00:00:00Z',
    updatedAt: '2026-12-19T00:00:00Z',
    deletedAt: null,
    content: '# Hello\n',
    ...overrides,
  };
}

describe('MemoryNoteStore', () => {
  it('starts empty with cursor 0', async () => {
    const store = new MemoryNoteStore();
    expect(await store.listNotes()).toEqual([]);
    expect(await store.getNote(makeNote().id)).toBeUndefined();
    expect(await store.getDirty()).toEqual([]);
    expect(await store.getCursor()).toBe(0);
  });

  it('upserts a local note and lists it as a summary without content', async () => {
    const store = new MemoryNoteStore();
    const note = makeNote();

    await store.upsertLocal(note, 1);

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
  });

  it('replaces an existing note on upsertLocal', async () => {
    const store = new MemoryNoteStore();
    const note = makeNote();
    await store.upsertLocal(note, 1);

    const edited = { ...note, title: 'Hello again', content: '# Hello again\n', size: 15 };
    await store.upsertLocal(edited, 1);

    expect(await store.getNote(note.id)).toEqual(edited);
    expect(await store.listNotes()).toHaveLength(1);
  });

  it('returns dirty notes until markSynced clears them', async () => {
    const store = new MemoryNoteStore();
    const first = makeNote();
    const second = makeNote({
      id: 'a3b4c5d6-e7f8-4a9b-8c0d-1e2f3a4b5c6d',
      path: 'notes/second.md',
      title: 'Second',
    });

    await store.upsertLocal(first, 1);
    await store.upsertLocal(second, 2);
    expect((await store.getDirty()).map((n) => n.id)).toEqual([first.id, second.id]);

    await store.markSynced(first.id, 5, updatedHash);

    expect((await store.getDirty()).map((n) => n.id)).toEqual([second.id]);
    expect(await store.getNote(first.id)).toMatchObject({ rev: 5, hash: updatedHash });
    expect(await store.getNote(second.id)).toMatchObject({ rev: 1, hash });
  });

  it('ignores markSynced for an unknown note', async () => {
    const store = new MemoryNoteStore();
    await expect(store.markSynced('missing', 3, hash)).resolves.toBeUndefined();
    expect(await store.getDirty()).toEqual([]);
  });

  it('stores and returns the cursor', async () => {
    const store = new MemoryNoteStore();
    await store.setCursor(42);
    expect(await store.getCursor()).toBe(42);
    await store.setCursor(0);
    expect(await store.getCursor()).toBe(0);
  });

  it('deletes a note locally', async () => {
    const store = new MemoryNoteStore();
    const note = makeNote();
    await store.upsertLocal(note, 1);

    await store.deleteLocal(note.id);

    expect(await store.getNote(note.id)).toBeUndefined();
    expect(await store.listNotes()).toEqual([]);
    expect(await store.getDirty()).toEqual([]);
  });

  it('isolates the store from mutations of returned notes', async () => {
    const store = new MemoryNoteStore();
    const note = makeNote();
    await store.upsertLocal(note, 1);

    const fetched = await store.getNote(note.id);
    fetched!.content = 'mutated';

    expect((await store.getNote(note.id))?.content).toBe('# Hello\n');
  });

  it('tracks the base revision of local edits', async () => {
    const store = new MemoryNoteStore();
    const note = makeNote();
    expect(await store.getBaseRev(note.id)).toBeUndefined();
    await store.upsertLocal(note, 4);
    expect(await store.getBaseRev(note.id)).toBe(4);
  });

  it('applies a remote note as clean state at its own revision', async () => {
    const store = new MemoryNoteStore();
    const note = makeNote();
    await store.upsertLocal(note, 1);

    const remote = { ...note, rev: 7, content: '# Remote\n', hash: updatedHash };
    await store.applyRemote(remote);

    expect(await store.getNote(note.id)).toEqual(remote);
    expect(await store.getBaseRev(note.id)).toBe(7);
    expect(await store.getDirty()).toEqual([]);
    expect(await store.listAll()).toEqual([remote]);
  });

  it('acknowledges a new revision while keeping a newer local edit dirty', async () => {
    const store = new MemoryNoteStore();
    const note = makeNote();
    await store.upsertLocal(note, 1);

    await store.acknowledge(note.id, 6, updatedHash);

    expect(await store.getBaseRev(note.id)).toBe(6);
    expect(await store.getNote(note.id)).toMatchObject({
      rev: 6,
      hash: updatedHash,
      content: note.content,
    });
    expect((await store.getDirty()).map((n) => n.id)).toEqual([note.id]);
  });

  it('markSynced replaces content and size when the server rewrote the file', async () => {
    const store = new MemoryNoteStore();
    const note = makeNote();
    await store.upsertLocal(note, 1);
    const rewritten = '---\nid: x\n---\n# Hello\n';

    await store.markSynced(note.id, 2, updatedHash, rewritten);

    expect(await store.getNote(note.id)).toMatchObject({
      rev: 2,
      hash: updatedHash,
      content: rewritten,
      size: new TextEncoder().encode(rewritten).byteLength,
    });
    expect(await store.getDirty()).toEqual([]);
  });

  it('upserts assets by path and lists them sorted', async () => {
    const store = new MemoryNoteStore();
    const asset = {
      id: 'a0000000-0000-4000-8000-000000000001',
      path: 'b.png',
      hash,
      size: 10,
      mime: 'image/png',
    };
    await store.putAsset(asset);
    await store.putAsset({ ...asset, id: 'a0000000-0000-4000-8000-000000000002', path: 'a.png' });
    await store.putAsset({ ...asset, hash: updatedHash });

    const assets = await store.listAssets();
    expect(assets.map((a) => [a.path, a.hash])).toEqual([
      ['a.png', hash],
      ['b.png', updatedHash],
    ]);
  });
});
