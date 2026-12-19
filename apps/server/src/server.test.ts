import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { BootstrapResponse, type ServerMessage } from '@notes/protocol';
import { frontmatterId, parseNote } from './frontmatter';
import { sha256Hex } from './hashing';
import { TEST_TOKEN, WsClient, startTestServer, type TestServer } from './test-utils';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup !== undefined) await cleanup();
  }
});

async function setup(overrides: Parameters<typeof startTestServer>[0] = {}): Promise<TestServer> {
  const server = await startTestServer(overrides);
  cleanups.push(() => server.cleanup());
  return server;
}

function noteContent(id: string, body = '# Hello\n\nBody\n', title?: string): string {
  const titleLine = title === undefined ? '' : `title: ${title}\n`;
  return `---\nid: ${id}\n${titleLine}---\n${body}`;
}

function putMessage(
  id: string,
  path: string,
  content: string,
  baseRev: number,
): {
  t: 'put';
  note: { id: string; path: string; content: string; baseRev: number; hash: string };
} {
  return { t: 'put', note: { id, path, content, baseRev, hash: sha256Hex(content) } };
}

function countRows(server: TestServer, table: string, where = '', params: unknown[] = []): number {
  const db = new Database(join(server.dataDir, 'db', 'app.db'), { readonly: true });
  try {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table} ${where}`).get(...params) as {
      count: number;
    };
    return row.count;
  } finally {
    db.close();
  }
}

describe('authentication', () => {
  it('rejects REST requests without the bearer token and accepts the right one', async () => {
    const server = await setup();
    expect((await server.api('/api/v1/bootstrap', { token: null })).status).toBe(401);
    expect((await server.api('/api/v1/bootstrap', { token: 'wrong-token-value' })).status).toBe(
      401,
    );
    expect((await server.api('/api/v1/bootstrap', { token: '' })).status).toBe(401);

    const ok = await server.api('/api/v1/health');
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ status: 'ok', version: '0.0.0' });

    // Health probes stay unauthenticated.
    expect((await fetch(`${server.url}/healthz`)).status).toBe(200);
    expect((await fetch(`${server.url}/readyz`)).status).toBe(200);
  });

  it('rejects a websocket with a bad token by sending auth_error and closing 4401', async () => {
    const server = await setup();
    const client = await WsClient.connect(server.wsPort);
    client.send({ t: 'auth', token: 'not-the-token' });
    const error = await client.waitFor((message) => message.t === 'auth_error');
    expect(error).toMatchObject({ t: 'auth_error' });
    const closed = await client.closed;
    expect(closed.code).toBe(4401);
  });

  it('closes an unauthenticated websocket that sends sub or put', async () => {
    const server = await setup();

    const first = await WsClient.connect(server.wsPort);
    first.send({ t: 'sub', since: 0 });
    const firstReply = await first.waitFor((message) => message.t !== 'auth_ok');
    expect(firstReply.t).toBe('error');
    expect((await first.closed).code).toBe(4401);

    const second = await WsClient.connect(server.wsPort);
    const id = randomUUID();
    second.sendRaw(putMessage(id, 'Notes/x.md', noteContent(id), 0));
    const secondReply = await second.waitFor((message) => message.t !== 'auth_ok');
    expect(secondReply.t).toBe('error');
    expect((await second.closed).code).toBe(4401);
    expect(countRows(server, 'notes')).toBe(0);
  });

  it('answers an application ping with a pong after authentication', async () => {
    const server = await setup();
    const client = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    client.send({ t: 'ping' });
    expect(await client.waitFor((message) => message.t === 'pong')).toEqual({ t: 'pong' });
  });

  it('closes a websocket that does not authenticate before the timeout', async () => {
    const server = await setup({ authTimeoutMs: 40 });
    const client = await WsClient.connect(server.wsPort);
    const reply = await client.waitFor((message) => message.t === 'auth_error');
    expect(reply).toMatchObject({ t: 'auth_error' });
    expect((await client.closed).code).toBe(4401);
  });

  it('keeps a responsive websocket alive and terminates one that misses two pings', async () => {
    const server = await setup({ heartbeatMs: 30 });

    const responsive = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    await new Promise((resolve) => setTimeout(resolve, 150));
    responsive.send({ t: 'ping' });
    expect(await responsive.waitFor((message) => message.t === 'pong')).toEqual({ t: 'pong' });

    const dead = new WebSocket(`ws://127.0.0.1:${server.wsPort}/ws`, { autoPong: false });
    await once(dead, 'open');
    dead.send(JSON.stringify({ t: 'auth', token: TEST_TOKEN }));
    await once(dead, 'message');
    const code = await Promise.race([
      new Promise<number>((resolve) => dead.on('close', (closeCode) => resolve(closeCode))),
      new Promise<number>((_, reject) =>
        setTimeout(() => reject(new Error('dead socket was not terminated')), 2_000),
      ),
    ]);
    expect(code).toBe(1006);
    dead.terminate();
  });
});

describe('bootstrap', () => {
  it('returns an empty snapshot for a fresh server', async () => {
    const server = await setup();
    const response = await server.api('/api/v1/bootstrap');
    expect(response.status).toBe(200);
    expect(BootstrapResponse.parse(await response.json())).toEqual({
      serverRev: 0,
      notes: [],
      tombstones: [],
      assets: [],
    });
  });
});

describe('put', () => {
  it('creates a note: acks the origin, broadcasts to a subscriber within 1 s, writes the file', async () => {
    const server = await setup();
    const alice = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    const bob = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    await WsClient.subscribe(alice, 0);
    await WsClient.subscribe(bob, 0);

    const id = randomUUID();
    const path = 'Projects/hello.md';
    const content = noteContent(id, '# Hello\n\nBody\n', 'Hello');
    const startedAt = Date.now();
    alice.send(putMessage(id, path, content, 0));

    const ack = await alice.waitFor((message) => message.t === 'ack');
    expect(ack).toMatchObject({ t: 'ack', id, rev: 1, hash: sha256Hex(content) });
    expect(ack).not.toHaveProperty('content');

    const change = (await bob.waitFor(
      (message) => message.t === 'change' && message.note.id === id,
      1_000,
    )) as Extract<ServerMessage, { t: 'change' }>;
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(change.note).toMatchObject({
      id,
      path,
      title: 'Hello',
      rev: 1,
      hash: sha256Hex(content),
      size: Buffer.byteLength(content, 'utf8'),
      content,
      deletedAt: null,
    });

    // The origin is not sent its own change.
    await alice.expectNoMessage((message) => message.t === 'change');

    const fileText = readFileSync(join(server.dataDir, 'vault', 'Projects', 'hello.md'), 'utf8');
    expect(fileText).toBe(content);
    expect(fileText).toContain(`id: ${id}\n`);

    // Revision blob and index rows exist.
    expect(existsSync(join(server.dataDir, 'blobs', sha256Hex(content)))).toBe(true);
    expect(countRows(server, 'notes')).toBe(1);
    expect(countRows(server, 'revisions', 'WHERE note_id = ?', [id])).toBe(1);
    expect(countRows(server, 'changes', 'WHERE note_id = ?', [id])).toBe(1);

    // A non-subscribed authenticated session receives no change either.
    const carol = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    const id2 = randomUUID();
    alice.send(putMessage(id2, 'Projects/second.md', noteContent(id2), 0));
    await alice.waitFor((message) => message.t === 'ack' && message.id === id2);
    await bob.waitFor((message) => message.t === 'change' && message.note.id === id2);
    await carol.expectNoMessage((message) => message.t === 'change');
  });

  it('inserts a missing frontmatter id and returns the rewritten content in the ack', async () => {
    const server = await setup();
    const client = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    const id = randomUUID();
    const content = '# Title from heading\n\nBody text\n';

    client.send(putMessage(id, 'Inbox/untitled.md', content, 0));
    const ack = await client.waitFor((message) => message.t === 'ack');
    expect(ack.t).toBe('ack');
    if (ack.t !== 'ack') return;
    expect(ack.rev).toBe(1);
    expect(ack.content).toBe(`---\nid: ${id}\n---\n${content}`);
    expect(ack.hash).toBe(sha256Hex(ack.content as string));

    const onDisk = readFileSync(join(server.dataDir, 'vault', 'Inbox', 'untitled.md'), 'utf8');
    expect(onDisk).toBe(ack.content);

    const bootstrap = BootstrapResponse.parse(await (await server.api('/api/v1/bootstrap')).json());
    expect(bootstrap.notes).toHaveLength(1);
    expect(bootstrap.notes[0]).toMatchObject({
      id,
      title: 'Title from heading',
      hash: sha256Hex(ack.content as string),
      rev: 1,
    });
  });

  it('treats an identical re-put as idempotent with the same rev and no new revision row', async () => {
    const server = await setup();
    const client = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    const id = randomUUID();
    const content = noteContent(id);

    client.send(putMessage(id, 'Notes/a.md', content, 0));
    const first = await client.waitFor((message) => message.t === 'ack');
    expect(first).toMatchObject({ t: 'ack', id, rev: 1 });

    // Same content, same path: even a stale baseRev is acknowledged without a new revision.
    client.send(putMessage(id, 'Notes/a.md', content, 0));
    const second = await client.waitFor((message) => message.t === 'ack');
    expect(second).toMatchObject({ t: 'ack', id, rev: 1, hash: sha256Hex(content) });
    expect(second).not.toHaveProperty('content');

    const bootstrap = BootstrapResponse.parse(await (await server.api('/api/v1/bootstrap')).json());
    expect(bootstrap.serverRev).toBe(1);
    expect(countRows(server, 'revisions', 'WHERE note_id = ?', [id])).toBe(1);
    expect(countRows(server, 'changes', 'WHERE note_id = ?', [id])).toBe(1);
  });

  it('updates a note when baseRev matches and broadcasts the new revision', async () => {
    const server = await setup();
    const alice = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    const bob = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    await WsClient.subscribe(bob, 0);

    const id = randomUUID();
    const first = noteContent(id, '# Hello\n\nFirst\n');
    const second = noteContent(id, '# Hello\n\nSecond\n');
    alice.send(putMessage(id, 'Notes/edit.md', first, 0));
    await alice.waitFor((message) => message.t === 'ack');
    await bob.waitFor((message) => message.t === 'change' && message.note.rev === 1);

    alice.send(putMessage(id, 'Notes/edit.md', second, 1));
    const ack = await alice.waitFor((message) => message.t === 'ack');
    expect(ack).toMatchObject({ t: 'ack', id, rev: 2, hash: sha256Hex(second) });
    const change = await bob.waitFor((message) => message.t === 'change' && message.note.rev === 2);
    if (change.t !== 'change') return;
    expect(change.note.content).toBe(second);
    expect(readFileSync(join(server.dataDir, 'vault', 'Notes', 'edit.md'), 'utf8')).toBe(second);
    expect(countRows(server, 'revisions', 'WHERE note_id = ?', [id])).toBe(2);
  });

  it('renames a note with the same content, keeps the id and removes the old file', async () => {
    const server = await setup();
    const client = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    const id = randomUUID();
    const content = noteContent(id);

    client.send(putMessage(id, 'Notes/old-name.md', content, 0));
    await client.waitFor((message) => message.t === 'ack');
    client.send(putMessage(id, 'Moved/new-name.md', content, 1));
    const ack = await client.waitFor((message) => message.t === 'ack');
    expect(ack).toMatchObject({ t: 'ack', id, rev: 2, hash: sha256Hex(content) });
    expect(existsSync(join(server.dataDir, 'vault', 'Notes', 'old-name.md'))).toBe(false);
    expect(readFileSync(join(server.dataDir, 'vault', 'Moved', 'new-name.md'), 'utf8')).toBe(
      content,
    );
    const bootstrap = BootstrapResponse.parse(await (await server.api('/api/v1/bootstrap')).json());
    expect(bootstrap.notes).toHaveLength(1);
    expect(bootstrap.notes[0]).toMatchObject({ id, path: 'Moved/new-name.md', rev: 2 });
  });

  it('rejects a put whose declared hash does not match the content', async () => {
    const server = await setup();
    const client = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    const id = randomUUID();
    client.send({
      t: 'put',
      note: {
        id,
        path: 'Notes/x.md',
        content: noteContent(id),
        baseRev: 0,
        hash: 'a'.repeat(64),
      },
    });
    const error = await client.waitFor((message) => message.t === 'error');
    expect(error).toMatchObject({ t: 'error', id });
    expect(countRows(server, 'notes')).toBe(0);
    expect(countRows(server, 'changes')).toBe(0);
  });

  it('rejects an unknown note with a non-zero baseRev and a traversal path', async () => {
    const server = await setup();
    const client = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    const id = randomUUID();
    client.send(putMessage(id, 'Notes/unknown.md', noteContent(id), 3));
    const error = await client.waitFor((message) => message.t === 'error');
    expect(error).toMatchObject({ t: 'error', id });
    expect(countRows(server, 'notes')).toBe(0);

    client.sendRaw({
      t: 'put',
      note: {
        id,
        path: '../escape.md',
        content: noteContent(id),
        baseRev: 0,
        hash: sha256Hex(noteContent(id)),
      },
    });
    const invalid = await client.waitFor((message) => message.t === 'error');
    expect(invalid).toMatchObject({ t: 'error', id });
    expect(existsSync(join(server.dataDir, 'escape.md'))).toBe(false);
    expect(existsSync(join(server.dataDir, 'vault', '..', 'escape.md'))).toBe(false);
  });

  it('rejects a put whose target path is already used by a different note', async () => {
    const server = await setup();
    const client = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    const firstId = randomUUID();
    const secondId = randomUUID();
    client.send(putMessage(firstId, 'Notes/shared.md', noteContent(firstId, '# First\n'), 0));
    await client.waitFor((message) => message.t === 'ack');
    client.send(putMessage(secondId, 'Notes/shared.md', noteContent(secondId, '# Second\n'), 0));
    const error = await client.waitFor((message) => message.t === 'error');
    expect(error).toMatchObject({ t: 'error', id: secondId });
    expect(readFileSync(join(server.dataDir, 'vault', 'Notes', 'shared.md'), 'utf8')).toContain(
      '# First',
    );
  });
});

describe('conflicts', () => {
  it('writes a conflict copy with a new id, keeps the server version and notifies others', async () => {
    const server = await setup();
    const alice = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    const bob = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    await WsClient.subscribe(alice, 0);
    await WsClient.subscribe(bob, 0);

    const id = randomUUID();
    const original = noteContent(id, '# Shared\n\nOriginal\n');
    alice.send(putMessage(id, 'Projects/shared.md', original, 0));
    await alice.waitFor((message) => message.t === 'ack');
    await bob.waitFor((message) => message.t === 'change' && message.note.rev === 1);

    const staleEdit = noteContent(id, '# Shared\n\nB edited offline\n');
    const before = Date.now();
    bob.send(putMessage(id, 'Projects/shared.md', staleEdit, 0));

    const conflict = (await bob.waitFor((message) => message.t === 'conflict')) as Extract<
      ServerMessage,
      { t: 'conflict' }
    >;
    expect(conflict.id).toBe(id);
    expect(conflict.rev).toBe(1);
    expect(conflict.serverNote).toMatchObject({ id, rev: 1, content: original });
    expect(conflict.serverNote.content).toBe(original);
    expect(conflict.conflict.id).not.toBe(id);
    expect(conflict.conflict.path).toMatch(
      /^Projects\/shared \(conflict \d{4}-\d{2}-\d{2} \d{2}-\d{2}\)\.md$/,
    );
    expect(Date.now() - before).toBeLessThan(1_000);

    // Conflict file exists in the same folder with the new id and the client's text.
    const copyText = readFileSync(
      join(server.dataDir, 'vault', ...conflict.conflict.path.split('/')),
      'utf8',
    );
    expect(copyText).toContain(`id: ${conflict.conflict.id}\n`);
    expect(copyText).not.toContain(`id: ${id}\n`);
    expect(copyText).toContain('B edited offline');
    expect(frontmatterId(parseNote(copyText).frontmatter)).toBe(conflict.conflict.id);

    // The server version is untouched on disk and in the index.
    expect(readFileSync(join(server.dataDir, 'vault', 'Projects', 'shared.md'), 'utf8')).toBe(
      original,
    );

    const copyChange = await alice.waitFor(
      (message) => message.t === 'change' && message.note.id === conflict.conflict.id,
    );
    if (copyChange.t !== 'change') return;
    expect(copyChange.note).toMatchObject({
      id: conflict.conflict.id,
      path: conflict.conflict.path,
      rev: 2,
      content: copyText,
    });

    // The origin gets the conflict message only, not the conflict copy's change.
    await bob.expectNoMessage((message) => message.t === 'change');

    const bootstrap = BootstrapResponse.parse(await (await server.api('/api/v1/bootstrap')).json());
    expect(bootstrap.serverRev).toBe(2);
    expect(bootstrap.notes).toHaveLength(2);
    expect(bootstrap.notes.find((note) => note.id === id)?.rev).toBe(1);
    expect(bootstrap.notes.find((note) => note.id === id)?.content).toBe(original);
    expect(bootstrap.notes.find((note) => note.id === conflict.conflict.id)?.rev).toBe(2);
  });

  it('appends a counter when the conflict file name is already taken', async () => {
    const now = (): Date => new Date('2026-12-19T14:30:00.000Z');
    const server = await setup({ now });
    const alice = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    const bob = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    await WsClient.subscribe(alice, 0);
    await WsClient.subscribe(bob, 0);

    const id = randomUUID();
    alice.send(putMessage(id, 'Notes/taken.md', noteContent(id, '# Taken\n\nServer\n'), 0));
    await alice.waitFor((message) => message.t === 'ack');
    await bob.waitFor((message) => message.t === 'change' && message.note.rev === 1);

    bob.send(putMessage(id, 'Notes/taken.md', noteContent(id, '# Taken\n\nEdit one\n'), 0));
    const first = (await bob.waitFor((message) => message.t === 'conflict')) as Extract<
      ServerMessage,
      { t: 'conflict' }
    >;
    expect(first.conflict.path).toBe('Notes/taken (conflict 2026-12-19 14-30).md');

    // Advance the server note (the conflict copy took rev 2, the server note is still at rev 1),
    // then let Bob conflict again within the same clock minute.
    alice.send(putMessage(id, 'Notes/taken.md', noteContent(id, '# Taken\n\nServer 2\n'), 1));
    const updateAck = await alice.waitFor((message) => message.t === 'ack' && message.rev === 3);
    expect(updateAck.t).toBe('ack');
    bob.send(putMessage(id, 'Notes/taken.md', noteContent(id, '# Taken\n\nEdit two\n'), 1));
    const secondConflict = (await bob.waitFor((message) => message.t === 'conflict')) as Extract<
      ServerMessage,
      { t: 'conflict' }
    >;
    expect(secondConflict.conflict.id).not.toBe(first.conflict.id);
    expect(secondConflict.conflict.path).toBe('Notes/taken (conflict 2026-12-19 14-30) 2.md');
    expect(
      existsSync(join(server.dataDir, 'vault', ...secondConflict.conflict.path.split('/'))),
    ).toBe(true);
  });
});

describe('delete and replay', () => {
  it('rejects a stale delete and turns a valid delete into a tombstone change', async () => {
    const server = await setup();
    const alice = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    const bob = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    await WsClient.subscribe(bob, 0);

    const id = randomUUID();
    alice.send(putMessage(id, 'Notes/delete-me.md', noteContent(id), 0));
    await alice.waitFor((message) => message.t === 'ack');
    await bob.waitFor((message) => message.t === 'change' && message.note.rev === 1);

    alice.send({ t: 'delete', id, baseRev: 0 });
    const stale = await alice.waitFor((message) => message.t === 'error');
    expect(stale).toMatchObject({ t: 'error', id });
    expect(existsSync(join(server.dataDir, 'vault', 'Notes', 'delete-me.md'))).toBe(true);

    alice.send({ t: 'delete', id, baseRev: 1 });
    const ack = await alice.waitFor((message) => message.t === 'ack');
    expect(ack).toMatchObject({ t: 'ack', id, rev: 2, hash: sha256Hex('') });
    const change = await bob.waitFor(
      (message) =>
        message.t === 'change' && message.note.id === id && message.note.deletedAt !== null,
    );
    if (change.t !== 'change') return;
    expect(change.note.deletedAt).not.toBeNull();
    expect(change.note.content).toBe('');
    expect(existsSync(join(server.dataDir, 'vault', 'Notes', 'delete-me.md'))).toBe(false);

    const bootstrap = BootstrapResponse.parse(await (await server.api('/api/v1/bootstrap')).json());
    expect(bootstrap.notes).toHaveLength(0);
    expect(bootstrap.tombstones).toHaveLength(1);
    expect(bootstrap.tombstones[0]).toMatchObject({ id, deletedAt: expect.any(String) });
    expect(countRows(server, 'notes', 'WHERE id = ?', [id])).toBe(1);

    // Repeating the same delete with the current rev is an idempotent ack, not an error.
    alice.send({ t: 'delete', id, baseRev: 2 });
    const again = await alice.waitFor((message) => message.t === 'ack');
    expect(again).toMatchObject({ t: 'ack', id, rev: 2 });
    await alice.expectNoMessage((message) => message.t === 'change');
  });

  it('replays current snapshots with rev > since in ascending rev order', async () => {
    const server = await setup();
    const writer = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    const firstId = randomUUID();
    const secondId = randomUUID();

    writer.send(putMessage(firstId, 'Notes/first.md', noteContent(firstId, '# First\n\nv1\n'), 0));
    await writer.waitFor((message) => message.t === 'ack');
    writer.send(putMessage(secondId, 'Notes/second.md', noteContent(secondId, '# Second\n'), 0));
    await writer.waitFor((message) => message.t === 'ack' && message.rev === 2);
    const updatedFirst = noteContent(firstId, '# First\n\nv2\n');
    writer.send(putMessage(firstId, 'Notes/first.md', updatedFirst, 1));
    await writer.waitFor((message) => message.t === 'ack' && message.rev === 3);
    writer.send({ t: 'delete', id: secondId, baseRev: 2 });
    await writer.waitFor((message) => message.t === 'ack' && message.rev === 4);

    const late = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    late.send({ t: 'sub', since: 1 });
    late.send({ t: 'ping' });
    await late.waitFor((message) => message.t === 'pong');

    const changes = late
      .pending()
      .filter(
        (message): message is Extract<ServerMessage, { t: 'change' }> => message.t === 'change',
      );
    expect(changes).toHaveLength(2);
    expect(changes.map((message) => message.note.rev)).toEqual([3, 4]);
    expect(changes[0]?.note).toMatchObject({
      id: firstId,
      rev: 3,
      content: updatedFirst,
      deletedAt: null,
    });
    expect(changes[1]?.note).toMatchObject({
      id: secondId,
      rev: 4,
      content: '',
      deletedAt: expect.any(String),
    });

    // Subscribing with since = current rev yields no replay and makes the session live.
    const latest = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    await WsClient.subscribe(latest, 4);
    expect(latest.pending().filter((message) => message.t === 'change')).toHaveLength(0);
    const thirdId = randomUUID();
    writer.send(putMessage(thirdId, 'Notes/third.md', noteContent(thirdId), 0));
    await latest.waitFor((message) => message.t === 'change' && message.note.id === thirdId);

    // A client with since beyond the current rev is told to resync.
    const ahead = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    ahead.send({ t: 'sub', since: 99 });
    expect(await ahead.waitFor((message) => message.t === 'resync')).toEqual({ t: 'resync' });
  });

  it('serves bootstrap deltas, rejects invalid since values and returns full snapshots with reset', async () => {
    const server = await setup();
    const writer = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    const id = randomUUID();
    writer.send(putMessage(id, 'Notes/a.md', noteContent(id, '# A\n\nv1\n'), 0));
    await writer.waitFor((message) => message.t === 'ack');

    const empty = await server.api('/api/v1/bootstrap?since=1');
    expect(empty.status).toBe(200);
    expect(BootstrapResponse.parse(await empty.json())).toEqual({
      serverRev: 1,
      notes: [],
      tombstones: [],
      assets: [],
    });

    const bad = await server.api('/api/v1/bootstrap?since=abc');
    expect(bad.status).toBe(400);
    const negative = await server.api('/api/v1/bootstrap?since=-1');
    expect(negative.status).toBe(400);

    const future = BootstrapResponse.parse(
      await (await server.api('/api/v1/bootstrap?since=50')).json(),
    );
    expect(future).toMatchObject({ serverRev: 1, reset: true });
    expect(future.notes).toHaveLength(1);
    expect(future.notes[0]?.content).toContain('v1');
  });
});
