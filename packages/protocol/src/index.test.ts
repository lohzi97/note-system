import { describe, expect, it } from 'vitest';
import {
  Asset,
  BootstrapResponse,
  ClientMessage,
  Frontmatter,
  HealthResponse,
  Note,
  NoteSummary,
  PROTOCOL_VERSION,
  RelativePath,
  ServerMessage,
  isClientMessage,
  isServerMessage,
} from './index';

const hash = 'a'.repeat(64);
const now = '2026-12-19T13:43:17+08:00';
const noteId = '3f0c8a1e-7b2d-4c9a-9f3e-6a1b2c3d4e5f';
const conflictId = 'a3b4c5d6-e7f8-4a9b-8c0d-1e2f3a4b5c6d';

const noteSummary = {
  id: noteId,
  path: 'Projects/note-system.md',
  title: 'note-system',
  rev: 7,
  hash,
  size: 1234,
  createdAt: now,
  updatedAt: now,
  deletedAt: null,
};

const note = { ...noteSummary, content: '# note-system\n' };

const asset = {
  id: conflictId,
  path: 'attachments/2026/12/diagram.png',
  hash,
  size: 4321,
  mime: 'image/png',
};

describe('PROTOCOL_VERSION', () => {
  it('is 1', () => {
    expect(PROTOCOL_VERSION).toBe(1);
  });
});

describe('Frontmatter', () => {
  it('parses a full frontmatter block', () => {
    const parsed = Frontmatter.parse({
      title: 'FVM (Flutter Version Management)',
      created: '2025-01-24T13:36:00+08:00',
      updated: '2026-03-09T11:25:00+08:00',
      tags: ['IT', 'flutter'],
      source: 'notion',
    });
    expect(parsed.tags).toEqual(['IT', 'flutter']);
  });

  it('accepts an empty object', () => {
    expect(Frontmatter.parse({})).toEqual({});
  });

  it('accepts the note identity', () => {
    expect(Frontmatter.parse({ id: noteId, title: 'Note' })).toEqual({ id: noteId, title: 'Note' });
  });
});

describe('RelativePath', () => {
  it('accepts POSIX vault-relative paths', () => {
    expect(RelativePath.safeParse('Projects/note-system.md').success).toBe(true);
    expect(RelativePath.safeParse('attachments/2026/12/diagram.png').success).toBe(true);
  });

  it.each([
    ['empty', ''],
    ['absolute', '/etc/passwd'],
    ['parent segment', 'Projects/../note.md'],
    ['backslash', 'Projects\\note.md'],
    ['empty segment', 'Projects//note.md'],
    ['trailing slash', 'Projects/'],
    ['dot segment', './note.md'],
    ['too long segment', `${'a'.repeat(256)}.md`],
  ])('rejects %s', (_label, path) => {
    expect(RelativePath.safeParse(path).success).toBe(false);
  });
});

describe('notes and assets', () => {
  it('parses a note summary', () => {
    expect(NoteSummary.parse(noteSummary)).toEqual(noteSummary);
  });

  it('parses a note with content', () => {
    expect(Note.parse(note)).toEqual(note);
  });

  it('parses an asset', () => {
    expect(Asset.parse(asset)).toEqual(asset);
  });

  it('rejects a note whose hash is not 64 hex characters', () => {
    expect(NoteSummary.safeParse({ ...noteSummary, hash: 'not-a-hash' }).success).toBe(false);
  });

  it('rejects a note path that escapes the vault', () => {
    expect(NoteSummary.safeParse({ ...noteSummary, path: '../outside.md' }).success).toBe(false);
    expect(NoteSummary.safeParse({ ...noteSummary, path: '/absolute.md' }).success).toBe(false);
  });
});

describe('client messages', () => {
  const samples = [
    { t: 'auth', token: 'personal-token' },
    { t: 'sub', since: 12 },
    {
      t: 'put',
      note: {
        id: noteId,
        path: 'Projects/note-system.md',
        content: '# note-system\n',
        baseRev: 7,
        hash,
      },
    },
    { t: 'delete', id: noteId, baseRev: 7 },
    { t: 'ping' },
  ] as const;

  for (const sample of samples) {
    it(`parses ${sample.t}`, () => {
      expect(ClientMessage.parse(sample)).toEqual(sample);
      expect(isClientMessage(sample)).toBe(true);
    });
  }

  it('rejects a put with a bad hash', () => {
    const badPut = {
      t: 'put',
      note: {
        id: noteId,
        path: 'Projects/note-system.md',
        content: '# note-system\n',
        baseRev: 7,
        hash: 'deadbeef',
      },
    };
    expect(ClientMessage.safeParse(badPut).success).toBe(false);
    expect(isClientMessage(badPut)).toBe(false);
  });

  it('rejects an unknown message type', () => {
    expect(ClientMessage.safeParse({ t: 'unknown' }).success).toBe(false);
    expect(isClientMessage({ t: 'unknown' })).toBe(false);
  });

  it('rejects a delete with a negative baseRev', () => {
    expect(ClientMessage.safeParse({ t: 'delete', id: noteId, baseRev: -1 }).success).toBe(false);
  });
});

describe('server messages', () => {
  const samples = [
    { t: 'auth_ok' },
    { t: 'auth_error', message: 'invalid token' },
    { t: 'ack', id: noteId, rev: 8, hash },
    { t: 'ack', id: noteId, rev: 8, hash, content: '# note-system\n' },
    { t: 'error', message: 'hash mismatch' },
    { t: 'error', id: noteId, message: 'stale baseRev' },
    {
      t: 'conflict',
      id: noteId,
      rev: 9,
      serverNote: note,
      conflict: {
        id: conflictId,
        path: 'Projects/note-system (conflict 2026-12-19 13-43).md',
      },
    },
    { t: 'change', note },
    { t: 'asset', asset },
    { t: 'resync' },
    { t: 'pong' },
  ] as const;

  for (const sample of samples) {
    it(`parses ${sample.t}`, () => {
      expect(ServerMessage.parse(sample)).toEqual(sample);
      expect(isServerMessage(sample)).toBe(true);
    });
  }

  it('rejects an unknown message type', () => {
    expect(ServerMessage.safeParse({ t: 'unknown' }).success).toBe(false);
    expect(isServerMessage({ t: 'unknown' })).toBe(false);
  });

  it('rejects an error with a non-uuid id', () => {
    expect(ServerMessage.safeParse({ t: 'error', id: 'nope', message: 'x' }).success).toBe(false);
  });
});

describe('REST payloads', () => {
  it('parses BootstrapResponse', () => {
    const body = {
      serverRev: 9,
      notes: [note],
      tombstones: [{ ...noteSummary, deletedAt: now }],
      assets: [asset],
    };
    expect(BootstrapResponse.parse(body)).toEqual(body);
  });

  it('parses a full-snapshot BootstrapResponse with reset', () => {
    const body = {
      serverRev: 9,
      reset: true,
      notes: [note],
      tombstones: [],
      assets: [],
    };
    expect(BootstrapResponse.parse(body)).toEqual(body);
  });

  it('parses HealthResponse', () => {
    expect(HealthResponse.parse({ status: 'ok', version: '0.0.0' })).toEqual({
      status: 'ok',
      version: '0.0.0',
    });
    expect(HealthResponse.safeParse({ status: 'down', version: '0.0.0' }).success).toBe(false);
  });
});
