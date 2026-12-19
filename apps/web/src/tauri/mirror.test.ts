import { describe, expect, it } from 'vitest';
import {
  contentHash,
  planMirrorWrites,
  startMirror,
  type MirrorAsset,
  type MirrorNote,
} from './mirror';

function note(path: string, content: string, deletedAt: string | null = null): MirrorNote {
  return { path, content, deletedAt };
}

function asset(path: string, hash: string, blob: Blob | null = new Blob(['bytes'])): MirrorAsset {
  return { path, hash, blob };
}

describe('contentHash', () => {
  it('is stable and changes with the content', () => {
    expect(contentHash('# Hello')).toBe(contentHash('# Hello'));
    expect(contentHash('# Hello')).not.toBe(contentHash('# Hello\n'));
    expect(contentHash('')).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('planMirrorWrites', () => {
  it('writes everything on the first pass with nothing mirrored yet', () => {
    const plan = planMirrorWrites(
      new Map(),
      [note('IT/Guide.md', '# Guide')],
      [asset('IT/image.png', 'asset-hash-1')],
    );
    expect(plan.remove).toEqual([]);
    expect(plan.write).toHaveLength(2);
    expect(plan.write[0]).toMatchObject({ path: 'IT/Guide.md', kind: 'note' });
    expect(plan.write[1]).toMatchObject({
      path: 'IT/image.png',
      kind: 'asset',
      hash: 'asset-hash-1',
    });
    if (plan.write[0]?.kind !== 'note') throw new Error('expected a note write');
    expect(plan.write[0].content).toBe('# Guide');
  });

  it('skips files that are already mirrored with the same hash', () => {
    const prev = new Map([
      ['a.md', contentHash('A')],
      ['img.png', 'asset-hash'],
    ]);
    const plan = planMirrorWrites(prev, [note('a.md', 'A')], [asset('img.png', 'asset-hash')]);
    expect(plan.write).toEqual([]);
    expect(plan.remove).toEqual([]);
  });

  it('rewrites changed notes, adds new ones and removes deleted or vanished files', () => {
    const prev = new Map([
      ['a.md', contentHash('A')],
      ['b.md', contentHash('B')],
      ['gone.md', contentHash('Gone')],
      ['notes/trashed.md', contentHash('Trashed')],
      ['old.png', 'old-asset'],
    ]);
    const plan = planMirrorWrites(
      prev,
      [
        note('a.md', 'A changed'),
        note('b.md', 'B'),
        note('notes/trashed.md', 'Trashed', '2026-12-19T12:00:00.000Z'),
        note('notes/new.md', 'New'),
      ],
      [asset('IT/img.png', 'img-hash')],
    );
    expect(plan.write.map((entry) => [entry.path, entry.kind])).toEqual([
      ['a.md', 'note'],
      ['IT/img.png', 'asset'],
      ['notes/new.md', 'note'],
    ]);
    expect(plan.remove).toEqual(['gone.md', 'notes/trashed.md', 'old.png']);
  });

  it('writes a renamed note at the new path and removes the old one', () => {
    const prev = new Map([['Old.md', contentHash('Same content')]]);
    const plan = planMirrorWrites(prev, [note('New.md', 'Same content')], []);
    expect(plan.write.map((entry) => entry.path)).toEqual(['New.md']);
    expect(plan.remove).toEqual(['Old.md']);
  });

  it('leaves assets without downloaded bytes alone until the blob arrives', () => {
    const prev = new Map([['img.png', 'img-hash']]);
    const pending = planMirrorWrites(
      prev,
      [],
      [asset('img.png', 'img-hash', null), asset('new.png', 'new-hash', null)],
    );
    expect(pending.write).toEqual([]);
    expect(pending.remove).toEqual([]);

    const arrived = planMirrorWrites(
      prev,
      [],
      [
        asset('img.png', 'img-hash', new Blob(['1'])),
        asset('new.png', 'new-hash', new Blob(['2'])),
      ],
    );
    expect(arrived.write.map((entry) => entry.path)).toEqual(['new.png']);
    expect(arrived.remove).toEqual([]);
  });

  it('includes asset bytes for the writer', () => {
    const blob = new Blob(['png-bytes'], { type: 'image/png' });
    const plan = planMirrorWrites(new Map(), [], [asset('attachments/2026/12/a.png', 'h', blob)]);
    expect(plan.write).toHaveLength(1);
    const [entry] = plan.write;
    if (entry?.kind !== 'asset') throw new Error('expected an asset write');
    expect(entry.blob).toBe(blob);
  });
});

describe('startMirror outside Tauri', () => {
  it('is a no-op and never subscribes', async () => {
    let subscribed = false;
    const handle = startMirror({
      enabled: true,
      dir: '/tmp/notes-mirror',
      subscribe: () => {
        subscribed = true;
        return () => undefined;
      },
    });
    await expect(handle.sync()).resolves.toBeUndefined();
    handle.stop();
    expect(subscribed).toBe(false);
  });

  it('does nothing while disabled', async () => {
    let subscribed = false;
    const handle = startMirror({
      enabled: false,
      dir: '/tmp/notes-mirror',
      subscribe: () => {
        subscribed = true;
        return () => undefined;
      },
    });
    await handle.sync();
    handle.stop();
    expect(subscribed).toBe(false);
  });
});
