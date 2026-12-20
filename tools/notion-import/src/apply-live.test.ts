import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  parseApplyArgs,
  main,
  runLiveMigration,
  type BootstrapSnapshot,
  type LiveSession,
  type LiveTransport,
  type PutOutcome,
  type PutRequest,
  type RemoteNote,
} from './apply-live';
import { migratePropertyLines } from './header';

const IDS = {
  changed: '11111111-1111-1111-1111-111111111111',
  clean: '22222222-2222-2222-2222-222222222222',
  conflict: '33333333-3333-3333-3333-333333333333',
  error: '44444444-4444-4444-4444-444444444444',
  outside: '55555555-5555-5555-5555-555555555555',
};

function makeSeed(files: string[]): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'notion-live-test-'));
  for (const file of files) {
    const abs = path.join(dir, ...file.split('/'));
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, 'seed page\n');
  }
  return dir;
}

function noteContent(id: string, title: string, withBlock: boolean): string {
  const lines = [
    '---',
    `id: ${id}`,
    `title: ${title}`,
    'source: notion',
    '---',
    '',
    `# ${title}`,
    '',
  ];
  if (withBlock) {
    lines.push(
      'Archive: No',
      'Created: July 12, 2025 3:07 PM',
      'Last edited: July 13, 2025 4:05 AM',
      '',
    );
  }
  lines.push('Body text', '');
  return lines.join('\n');
}

function remoteNote(id: string, notePath: string, rev: number, content: string): RemoteNote {
  return { id, path: notePath, rev, content };
}

function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

interface FakeTransportHandle {
  transport: LiveTransport;
  puts: PutRequest[];
  connectSince: number[];
  closes: number;
}

function fakeTransport(
  bootstrap: BootstrapSnapshot,
  outcomes: Record<string, PutOutcome> = {},
): FakeTransportHandle {
  const puts: PutRequest[] = [];
  const connectSince: number[] = [];
  let closes = 0;
  const session: LiveSession = {
    async put(request: PutRequest): Promise<PutOutcome> {
      puts.push(request);
      return (
        outcomes[request.path] ?? { kind: 'ack', rev: request.baseRev + 1, hash: request.hash }
      );
    },
    async close(): Promise<void> {
      closes += 1;
    },
  };
  const transport: LiveTransport = {
    async bootstrap(): Promise<BootstrapSnapshot> {
      return bootstrap;
    },
    async connect(options: { since: number }): Promise<LiveSession> {
      connectSince.push(options.since);
      return session;
    },
  };
  return {
    transport,
    puts,
    connectSince,
    get closes(): number {
      return closes;
    },
  };
}

describe('apply-live', () => {
  it('dry-run lists the changed note paths without sending any put', async () => {
    const seed = makeSeed(['Notes/Changed.md', 'Notes/Clean.md', 'Notes/Conflict.md']);
    const notes = [
      remoteNote(IDS.changed, 'Notes/Changed.md', 7, noteContent(IDS.changed, 'Changed', true)),
      remoteNote(IDS.clean, 'Notes/Clean.md', 8, noteContent(IDS.clean, 'Clean', false)),
      remoteNote(IDS.conflict, 'Notes/Conflict.md', 9, noteContent(IDS.conflict, 'Conflict', true)),
      remoteNote(IDS.outside, 'Notes/Outside.md', 10, noteContent(IDS.outside, 'Outside', true)),
    ];
    const fake = fakeTransport({ serverRev: 42, notes });

    try {
      const report = await runLiveMigration({ sourceDir: seed, mode: 'dry-run' }, fake.transport);

      expect(report.ok).toBe(true);
      expect(report.seedPages).toBe(3);
      expect(report.serverNotes).toBe(4);
      expect(report.matched).toBe(3);
      expect(report.unchanged).toBe(1);
      expect(report.skippedNotInSeed).toBe(1);
      expect(report.changed).toEqual(['Notes/Changed.md', 'Notes/Conflict.md']);
      expect(report.applied).toEqual([]);
      expect(report.conflicts).toEqual([]);
      expect(report.errors).toEqual([]);
      expect(fake.puts).toEqual([]);
      expect(fake.connectSince).toEqual([42]);
      expect(fake.closes).toBe(1);
    } finally {
      rmSync(seed, { recursive: true, force: true });
    }
  });

  it('apply sends the transformed content with baseRev and hash, and reports conflicts/errors', async () => {
    const seed = makeSeed([
      'Notes/Changed.md',
      'Notes/Clean.md',
      'Notes/Conflict.md',
      'Notes/Error.md',
    ]);
    const notes = [
      remoteNote(IDS.changed, 'Notes/Changed.md', 7, noteContent(IDS.changed, 'Changed', true)),
      remoteNote(IDS.clean, 'Notes/Clean.md', 8, noteContent(IDS.clean, 'Clean', false)),
      remoteNote(IDS.conflict, 'Notes/Conflict.md', 9, noteContent(IDS.conflict, 'Conflict', true)),
      remoteNote(IDS.error, 'Notes/Error.md', 10, noteContent(IDS.error, 'Error', true)),
      remoteNote(IDS.outside, 'Notes/Outside.md', 11, noteContent(IDS.outside, 'Outside', true)),
    ];
    const fake = fakeTransport(
      { serverRev: 99, notes },
      {
        'Notes/Conflict.md': {
          kind: 'conflict',
          rev: 9,
          conflictPath: 'Notes/Conflict (conflict 2026-12-20 09-00).md',
        },
        'Notes/Error.md': { kind: 'error', message: 'boom' },
      },
    );

    try {
      const report = await runLiveMigration({ sourceDir: seed, mode: 'apply' }, fake.transport);

      expect(report.ok).toBe(false);
      expect(report.changed).toEqual(['Notes/Changed.md', 'Notes/Conflict.md', 'Notes/Error.md']);
      expect(report.applied).toEqual(['Notes/Changed.md']);
      expect(report.conflicts).toEqual([
        {
          path: 'Notes/Conflict.md',
          message: 'conflict copy created at Notes/Conflict (conflict 2026-12-20 09-00).md',
        },
      ]);
      expect(report.errors).toEqual([{ path: 'Notes/Error.md', message: 'boom' }]);
      expect(report.unchanged).toBe(1);
      expect(fake.puts.map((request) => request.path)).toEqual([
        'Notes/Changed.md',
        'Notes/Conflict.md',
        'Notes/Error.md',
      ]);
      expect(fake.connectSince).toEqual([99]);
      expect(fake.closes).toBe(1);

      const changedPut = fake.puts[0];
      expect(changedPut).toBeDefined();
      if (changedPut === undefined) return;
      expect(changedPut.id).toBe(IDS.changed);
      expect(changedPut.baseRev).toBe(7);
      expect(changedPut.hash).toBe(sha256Hex(changedPut.content));
      expect(changedPut.content).toContain(`id: ${IDS.changed}\n`);
      expect(changedPut.content).toContain('title: Changed\n');
      expect(changedPut.content).toContain('source: notion\n');
      expect(changedPut.content).toContain('properties:\n  Archive: No\n');
      expect(changedPut.content).toContain('created: 2025-07-12T15:07:00+08:00\n');
      expect(changedPut.content).toContain('updated: 2025-07-13T04:05:00+08:00\n');
      expect(changedPut.content).not.toContain('\nArchive: No\n');
      expect(
        migratePropertyLines(changedPut.content, { timeZone: 'Asia/Kuala_Lumpur' }).changed,
      ).toBe(false);
    } finally {
      rmSync(seed, { recursive: true, force: true });
    }
  });

  it('re-running on the migrated server content reports no further changes', async () => {
    const seed = makeSeed(['Notes/Changed.md']);
    const original = noteContent(IDS.changed, 'Changed', true);
    const migrated = migratePropertyLines(original, { timeZone: 'Asia/Kuala_Lumpur' });
    const fake = fakeTransport({
      serverRev: 5,
      notes: [remoteNote(IDS.changed, 'Notes/Changed.md', 6, migrated.content)],
    });

    try {
      const report = await runLiveMigration({ sourceDir: seed, mode: 'apply' }, fake.transport);
      expect(report.ok).toBe(true);
      expect(report.changed).toEqual([]);
      expect(report.unchanged).toBe(1);
      expect(report.applied).toEqual([]);
      expect(fake.puts).toEqual([]);
    } finally {
      rmSync(seed, { recursive: true, force: true });
    }
  });

  it('parses CLI arguments and defaults to dry-run', () => {
    expect(parseApplyArgs(['--source', 'seed'])).toEqual({
      sourceDir: 'seed',
      mode: 'dry-run',
      help: false,
    });
    expect(parseApplyArgs(['--', '--source=seed', '--apply'])).toEqual({
      sourceDir: 'seed',
      mode: 'apply',
      help: false,
    });
    expect(parseApplyArgs(['--help', '--apply']).help).toBe(true);
    expect(() => parseApplyArgs([])).toThrow('--source');
    expect(() => parseApplyArgs(['--source', 'seed', '--apply', '--dry-run'])).toThrow(
      'mutually exclusive',
    );
    expect(() => parseApplyArgs(['--source', 'seed', '--nope'])).toThrow('unknown option');
  });

  it('returns non-zero exit codes from the CLI on missing token and migration failures', async () => {
    const seed = makeSeed(['Notes/Conflict.md']);
    const fake = fakeTransport(
      {
        serverRev: 1,
        notes: [
          remoteNote(
            IDS.conflict,
            'Notes/Conflict.md',
            2,
            noteContent(IDS.conflict, 'Conflict', true),
          ),
        ],
      },
      { 'Notes/Conflict.md': { kind: 'error', message: 'boom' } },
    );
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect(await main(['--source', seed], {}, fake.transport)).toBe(2);
      expect(
        await main(
          ['--source', seed, '--apply'],
          { NOTES_TOKEN: 'token', NOTES_URL: 'http://127.0.0.1:1' },
          fake.transport,
        ),
      ).toBe(1);
      expect(
        await main(
          ['--source', seed, '--dry-run'],
          { NOTES_TOKEN: 'token', NOTES_URL: 'http://127.0.0.1:1' },
          fake.transport,
        ),
      ).toBe(0);
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
      rmSync(seed, { recursive: true, force: true });
    }
  });
});
