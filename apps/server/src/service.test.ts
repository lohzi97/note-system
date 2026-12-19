import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDb, type Db } from './db';
import { frontmatterId, parseNote } from './frontmatter';
import { NotesService } from './notes-service';
import { sha256Hex } from './hashing';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup !== undefined) cleanup();
  }
});

interface Fixture {
  dataDir: string;
  vaultDir: string;
  db: Db;
  service: NotesService;
}

function makeFixture(): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), 'notes-service-test-'));
  const vaultDir = join(dataDir, 'vault');
  mkdirSync(vaultDir, { recursive: true });
  mkdirSync(join(dataDir, 'blobs'), { recursive: true });
  const db = openDb(join(dataDir, 'db', 'app.db'));
  cleanups.push(() => {
    if (db.open) db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return { dataDir, vaultDir, db, service: new NotesService({ db, dataDir }) };
}

function writeVault(vaultDir: string, relativePath: string, content: string | Buffer): void {
  const target = join(vaultDir, ...relativePath.split('/'));
  mkdirSync(join(target, '..'), { recursive: true });
  writeFileSync(target, content);
}

function readVault(vaultDir: string, relativePath: string): string {
  return readFileSync(join(vaultDir, ...relativePath.split('/')), 'utf8');
}

describe('put', () => {
  it('rejects non-markdown paths and writes revisions and blobs for accepted puts', () => {
    const { dataDir, service, db, vaultDir } = makeFixture();
    const id = randomUUID();
    const content = `---\nid: ${id}\n---\n# Note\n`;

    const rejected = service.put({
      id,
      path: 'Notes/file.txt',
      content,
      baseRev: 0,
      hash: sha256Hex(content),
    });
    expect(rejected.kind).toBe('error');

    const result = service.put({
      id,
      path: 'Notes/file.md',
      content,
      baseRev: 0,
      hash: sha256Hex(content),
    });
    expect(result.kind).toBe('ack');
    expect(existsSync(join(vaultDir, 'Notes', 'file.md'))).toBe(true);
    expect(existsSync(join(dataDir, 'blobs', sha256Hex(content)))).toBe(true);

    const revision = db.prepare('SELECT * FROM revisions WHERE note_id = ?').get(id) as {
      hash: string;
      size: number;
      changed_at: string;
    };
    expect(revision.hash).toBe(sha256Hex(content));
    expect(revision.size).toBe(Buffer.byteLength(content));
    const change = db.prepare('SELECT * FROM changes WHERE note_id = ?').get(id) as {
      rev: number;
      kind: string;
    };
    expect(change).toMatchObject({ rev: 1, kind: 'put' });
  });
});

describe('rebuildIndex', () => {
  it('indexes files, inserts missing ids, tracks changes and tombstones missing notes', () => {
    const { vaultDir, service, db, dataDir } = makeFixture();
    const alphaId = randomUUID();
    const gammaId = randomUUID();

    writeVault(
      vaultDir,
      'Projects/alpha.md',
      `---\nid: ${alphaId}\ntitle: Alpha\ncreated: 2025-01-24T13:36:00+08:00\n---\n# Alpha heading\n\nBody.\n`,
    );
    writeVault(vaultDir, 'Inbox/beta.md', '# Beta heading\n\nNo frontmatter here.\n');
    writeVault(
      vaultDir,
      'Notes/gamma.md',
      `---\nid: ${gammaId}\ntags: [IT, flutter]\ncustom: kept\n---\nPlain body.\n`,
    );
    writeVault(vaultDir, 'Projects/alpha.md.bak.md', '# Not really there\n');
    writeVault(vaultDir, 'Broken/invalid.md', '---\ntitle: [unterminated\n---\nbody\n');
    writeVault(vaultDir, 'IT/FVM/Untitled.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    writeVault(vaultDir, 'IT/FVM/notes.sh', '#!/bin/sh\necho hi\n');
    writeVault(vaultDir, '.git/config', 'ignored');
    writeVault(vaultDir, 'Inbox/stale.md.tmp-0123456789ab', 'temporary');

    const first = service.rebuildIndex();
    expect(first.notesScanned).toBe(5);
    expect(first.notesCreated).toBe(4);
    expect(first.notesUpdated).toBe(0);
    expect(first.tombstones).toBe(0);
    expect(first.frontmatterRewritten).toBe(2);
    expect(first.assetsIndexed).toBe(2);
    expect(first.skipped).toHaveLength(1);
    expect(first.skipped[0]?.path).toBe('Broken/invalid.md');
    expect(service.currentRev()).toBe(4);

    // Beta had no frontmatter: an id was inserted and written to disk.
    const betaText = readVault(vaultDir, 'Inbox/beta.md');
    expect(betaText).toContain('id: ');
    expect(betaText).toContain('# Beta heading\n\nNo frontmatter here.\n');
    const betaId = frontmatterId(parseNote(betaText).frontmatter);
    expect(betaId).toBeDefined();

    const rows = db.prepare('SELECT * FROM notes ORDER BY path').all() as Array<{
      id: string;
      path: string;
      title: string;
      hash: string;
      created_at: string;
      deleted_at: string | null;
      tags: string;
    }>;
    expect(rows.map((row) => row.path)).toEqual([
      'Inbox/beta.md',
      'Notes/gamma.md',
      'Projects/alpha.md',
      'Projects/alpha.md.bak.md',
    ]);

    const alpha = rows.find((row) => row.path === 'Projects/alpha.md');
    expect(alpha?.id).toBe(alphaId);
    expect(alpha?.title).toBe('Alpha');
    expect(alpha?.created_at).toBe('2025-01-24T05:36:00.000Z');
    expect(alpha?.hash).toBe(sha256Hex(readVault(vaultDir, 'Projects/alpha.md')));

    const gamma = rows.find((row) => row.path === 'Notes/gamma.md');
    expect(gamma?.id).toBe(gammaId);
    expect(gamma?.title).toBe('gamma');
    expect(gamma?.tags).toBe('["IT","flutter"]');
    expect(readVault(vaultDir, 'Notes/gamma.md')).toContain('custom: kept');

    const beta = rows.find((row) => row.path === 'Inbox/beta.md');
    expect(beta?.title).toBe('Beta heading');
    expect(beta?.id).toBe(betaId);

    // The `.bak.md` file is a real markdown note with a heading-derived title.
    const backup = rows.find((row) => row.path === 'Projects/alpha.md.bak.md');
    expect(backup?.title).toBe('Not really there');

    // Unknown frontmatter is never dropped when the server rewrites the file.
    expect(readVault(vaultDir, 'Projects/alpha.md')).toContain('title: Alpha');

    // Non-markdown files are indexed as assets; hidden and temp files are not.
    const assets = db.prepare('SELECT * FROM assets ORDER BY path').all() as Array<{
      path: string;
      mime: string;
      id: string;
    }>;
    expect(assets.map((asset) => asset.path)).toEqual(['IT/FVM/Untitled.png', 'IT/FVM/notes.sh']);
    expect(assets[0]?.mime).toBe('image/png');
    expect(assets[1]?.mime).toBe('application/octet-stream');

    // Every created note got a revision, a change row and a blob.
    expect(db.prepare('SELECT COUNT(*) AS count FROM revisions').get()).toEqual({ count: 4 });
    expect(db.prepare('SELECT COUNT(*) AS count FROM changes').get()).toEqual({ count: 4 });
    expect(
      existsSync(join(dataDir, 'blobs', sha256Hex(readVault(vaultDir, 'Projects/alpha.md')))),
    ).toBe(true);

    // Running again changes nothing.
    const second = service.rebuildIndex();
    expect(second).toMatchObject({
      notesScanned: 5,
      notesCreated: 0,
      notesUpdated: 0,
      notesUnchanged: 4,
      tombstones: 0,
      frontmatterRewritten: 0,
      assetsIndexed: 2,
      assetsRemoved: 0,
    });
    expect(service.currentRev()).toBe(4);
    expect(readVault(vaultDir, 'Inbox/beta.md')).toBe(betaText);
  });

  it('detects changed content, vanished files and re-added files under the same path', () => {
    const { vaultDir, service, db } = makeFixture();
    const alphaId = randomUUID();
    writeVault(vaultDir, 'Projects/alpha.md', `---\nid: ${alphaId}\n---\n# Alpha\n\nv1\n`);
    writeVault(vaultDir, 'Inbox/beta.md', '# Beta\n\nv1\n');
    service.rebuildIndex();
    const betaRow = db.prepare('SELECT * FROM notes WHERE path = ?').get('Inbox/beta.md') as {
      id: string;
      rev: number;
    };

    // Change alpha on disk: gets a new revision with the same id.
    writeVault(vaultDir, 'Projects/alpha.md', `---\nid: ${alphaId}\n---\n# Alpha\n\nv2\n`);
    const changed = service.rebuildIndex();
    expect(changed.notesUpdated).toBe(1);
    expect(changed.notesUnchanged).toBe(1);
    expect(changed.tombstones).toBe(0);
    const alphaRow = db.prepare('SELECT * FROM notes WHERE id = ?').get(alphaId) as {
      rev: number;
      hash: string;
    };
    expect(alphaRow.rev).toBe(3);
    expect(alphaRow.hash).toBe(sha256Hex(readVault(vaultDir, 'Projects/alpha.md')));

    // Delete beta from disk: becomes a tombstone, row and revisions stay.
    unlinkSync(join(vaultDir, 'Inbox', 'beta.md'));
    const tombstoned = service.rebuildIndex();
    expect(tombstoned.tombstones).toBe(1);
    expect(tombstoned.notesUpdated).toBe(0);
    const betaTombstone = db.prepare('SELECT * FROM notes WHERE id = ?').get(betaRow.id) as {
      deleted_at: string | null;
      hash: string;
      rev: number;
    };
    expect(betaTombstone.deleted_at).not.toBeNull();
    expect(betaTombstone.hash).toBe(sha256Hex(''));
    expect(betaTombstone.rev).toBe(4);
    expect(service.replay(0)?.find((note) => note.id === betaRow.id)?.deletedAt).not.toBeNull();

    // Re-create a file at the same path without an id: the tombstone's id is reused and the
    // note is resurrected.
    writeVault(vaultDir, 'Inbox/beta.md', '# Beta restored\n\nnew content\n');
    const resurrected = service.rebuildIndex();
    expect(resurrected.notesUpdated).toBe(1);
    expect(resurrected.notesCreated).toBe(0);
    expect(resurrected.frontmatterRewritten).toBe(1);
    const betaRestored = db.prepare('SELECT * FROM notes WHERE id = ?').get(betaRow.id) as {
      deleted_at: string | null;
      path: string;
    };
    expect(betaRestored.deleted_at).toBeNull();
    expect(readVault(vaultDir, 'Inbox/beta.md')).toContain(`id: ${betaRow.id}`);
  });

  it('removes asset rows for files that disappeared and keeps existing asset ids', () => {
    const { vaultDir, service, db } = makeFixture();
    writeVault(vaultDir, 'attachments/a.png', Buffer.from([1, 2, 3]));
    writeVault(vaultDir, 'attachments/b.jpg', Buffer.from([4, 5, 6]));
    const first = service.rebuildIndex();
    expect(first.assetsIndexed).toBe(2);
    const before = db.prepare('SELECT * FROM assets ORDER BY path').all() as Array<{
      id: string;
      path: string;
    }>;

    unlinkSync(join(vaultDir, 'attachments', 'b.jpg'));
    writeVault(vaultDir, 'attachments/a.png', Buffer.from([1, 2, 3, 4]));
    const second = service.rebuildIndex();
    expect(second.assetsIndexed).toBe(1);
    expect(second.assetsRemoved).toBe(1);
    const after = db.prepare('SELECT * FROM assets ORDER BY path').all() as Array<{
      id: string;
      path: string;
      size: number;
    }>;
    expect(after).toHaveLength(1);
    expect(after[0]?.id).toBe(before[0]?.id);
    expect(after[0]?.size).toBe(4);
  });

  it('uses the active database id for a file with no frontmatter id, even if the path changed', () => {
    const { vaultDir, service, db } = makeFixture();
    const id = randomUUID();
    writeVault(vaultDir, 'Notes/old.md', `---\nid: ${id}\n---\n# Note\n`);
    service.rebuildIndex();

    // Simulate a file-system rename: the content keeps the id, so the note moves.
    mkdirSync(join(vaultDir, 'Archive'), { recursive: true });
    writeVault(vaultDir, 'Archive/new.md', readVault(vaultDir, 'Notes/old.md'));
    unlinkSync(join(vaultDir, 'Notes', 'old.md'));
    const summary = service.rebuildIndex();
    expect(summary.tombstones).toBe(0);
    expect(summary.notesUpdated).toBe(1);
    const row = db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as {
      path: string;
      deleted_at: string | null;
    };
    expect(row.path).toBe('Archive/new.md');
    expect(row.deleted_at).toBeNull();
    expect(db.prepare('SELECT COUNT(*) AS count FROM notes').get()).toEqual({ count: 1 });
  });
});

describe('purge', () => {
  it('purges only tombstones older than 30 days and raises minRetainedRev', () => {
    const { service, db } = makeFixture();
    const deletedId = randomUUID();
    const keptId = randomUUID();
    const activeId = randomUUID();
    const deletedContent = `---\nid: ${deletedId}\n---\n# Deleted\n`;
    const keptContent = `---\nid: ${keptId}\n---\n# Kept\n`;
    const activeContent = `---\nid: ${activeId}\n---\n# Active\n`;

    service.put({
      id: deletedId,
      path: 'Notes/deleted.md',
      content: deletedContent,
      baseRev: 0,
      hash: sha256Hex(deletedContent),
    });
    service.delete(deletedId, 1);
    service.put({
      id: keptId,
      path: 'Notes/kept.md',
      content: keptContent,
      baseRev: 0,
      hash: sha256Hex(keptContent),
    });
    service.delete(keptId, 3);
    service.put({
      id: activeId,
      path: 'Notes/active.md',
      content: activeContent,
      baseRev: 0,
      hash: sha256Hex(activeContent),
    });

    // Fresh tombstones are untouched.
    const early = service.purge(new Date());
    expect(early.purgedNotes).toBe(0);
    expect(service.minRetainedRev()).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS count FROM notes').get()).toEqual({ count: 3 });

    // Move the clock 31 days ahead: both tombstones qualify; the active note stays.
    const now = new Date();
    const later = new Date(now.getTime() + 31 * 24 * 60 * 60 * 1000);
    const result = service.purge(later);
    expect(result.purgedNotes).toBe(2);
    expect(result.minRetainedRev).toBe(4);
    expect(service.minRetainedRev()).toBe(4);
    expect(db.prepare('SELECT id FROM notes').all()).toEqual([{ id: activeId }]);
    expect(
      db
        .prepare('SELECT COUNT(*) AS count FROM revisions WHERE note_id IN (?, ?)')
        .get(deletedId, keptId),
    ).toEqual({ count: 0 });
    expect(
      db
        .prepare('SELECT COUNT(*) AS count FROM changes WHERE note_id IN (?, ?)')
        .get(deletedId, keptId),
    ).toEqual({ count: 0 });
    expect(service.replay(0)).toBeNull();
    expect(service.replay(3)).toBeNull();
    expect(service.replay(4)?.map((note) => note.id)).toEqual([activeId]);
    expect(service.currentRev()).toBe(5);

    // A client asking for a bootstrap since an evicted revision gets a full snapshot with reset.
    expect(service.bootstrap(0)).toMatchObject({ serverRev: 5, reset: true });
    expect(service.bootstrap(4)).toMatchObject({ serverRev: 5 });
    expect(service.bootstrap(4).notes.map((note) => note.id)).toEqual([activeId]);
    expect(service.bootstrap(0).notes.map((note) => note.id)).toEqual([activeId]);
  });
});
