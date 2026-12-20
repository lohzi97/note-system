import { randomUUID } from 'node:crypto';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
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

function noteContent(id: string, body: string): string {
  return `---\nid: ${id}\n---\n${body}`;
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

interface RevisionSummary {
  rev: number;
  hash: string;
  size: number;
  changedAt: string;
}

interface HistoryBody {
  note: { id: string; path: string; title: string; rev: number; hash: string; size: number };
  revisions: RevisionSummary[];
}

/** Creates a note and edits it twice, so the server stores three revisions. */
async function writeThreeRevisions(server: TestServer): Promise<{
  id: string;
  path: string;
  contents: string[];
}> {
  const client = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
  const id = randomUUID();
  const path = 'Notes/History.md';
  const contents = [
    noteContent(id, '# History\n\nfirst\n'),
    noteContent(id, '# History\n\nsecond\n'),
    noteContent(id, '# History\n\nthird\n'),
  ];
  for (const [index, content] of contents.entries()) {
    client.send(putMessage(id, path, content, index));
    const ack = await client.waitFor(
      (message) => message.t === 'ack' && message.id === id && message.rev === index + 1,
    );
    expect(ack.t).toBe('ack');
  }
  return { id, path, contents };
}

describe('note history', () => {
  it('lists revisions newest first including the current rev, and serves each blob', async () => {
    const now = (): Date => new Date('2026-12-20T09:30:00.000Z');
    const server = await setup({ now });
    const { id, path, contents } = await writeThreeRevisions(server);

    const historyResponse = await server.api(`/api/v1/notes/${id}/history`);
    expect(historyResponse.status).toBe(200);
    const history = (await historyResponse.json()) as HistoryBody;
    expect(history.note).toMatchObject({
      id,
      path,
      title: 'History',
      rev: 3,
      hash: sha256Hex(contents[2] as string),
      size: Buffer.byteLength(contents[2] as string),
      deletedAt: null,
    });
    expect(history.revisions.map((revision) => revision.rev)).toEqual([3, 2, 1]);
    expect(history.revisions).toEqual([
      {
        rev: 3,
        hash: sha256Hex(contents[2] as string),
        size: Buffer.byteLength(contents[2] as string),
        changedAt: '2026-12-20T09:30:00.000Z',
      },
      {
        rev: 2,
        hash: sha256Hex(contents[1] as string),
        size: Buffer.byteLength(contents[1] as string),
        changedAt: '2026-12-20T09:30:00.000Z',
      },
      {
        rev: 1,
        hash: sha256Hex(contents[0] as string),
        size: Buffer.byteLength(contents[0] as string),
        changedAt: '2026-12-20T09:30:00.000Z',
      },
    ]);

    for (const [index, content] of contents.entries()) {
      const rev = index + 1;
      const response = await server.api(`/api/v1/notes/${id}/revisions/${rev}`);
      expect(response.status, `revision ${rev}`).toBe(200);
      expect(await response.json()).toEqual({
        rev,
        hash: sha256Hex(content),
        size: Buffer.byteLength(content),
        changedAt: '2026-12-20T09:30:00.000Z',
        content,
      });
    }

    // History and revisions stay behind the bearer token.
    expect((await server.api(`/api/v1/notes/${id}/history`, { token: null })).status).toBe(401);
    expect((await server.api(`/api/v1/notes/${id}/revisions/1`, { token: null })).status).toBe(401);
  });

  it('returns 404 when the note, revision or blob is gone and 400 for a bad rev', async () => {
    const server = await setup();
    const { id, contents } = await writeThreeRevisions(server);

    expect((await server.api(`/api/v1/notes/${randomUUID()}/history`)).status).toBe(404);
    expect((await server.api(`/api/v1/notes/${randomUUID()}/revisions/1`)).status).toBe(404);
    expect((await server.api(`/api/v1/notes/${id}/revisions/99`)).status).toBe(404);
    expect((await server.api(`/api/v1/notes/${id}/revisions/abc`)).status).toBe(400);
    expect((await server.api(`/api/v1/notes/${id}/revisions/-1`)).status).toBe(400);

    // Deleting only the first revision's blob leaves the other revisions available.
    unlinkSync(join(server.dataDir, 'blobs', sha256Hex(contents[0] as string)));
    expect((await server.api(`/api/v1/notes/${id}/revisions/1`)).status).toBe(404);
    expect((await server.api(`/api/v1/notes/${id}/revisions/2`)).status).toBe(200);
    // The history list itself comes from the index and still lists the orphaned revision.
    const history = (await (await server.api(`/api/v1/notes/${id}/history`)).json()) as HistoryBody;
    expect(history.revisions.map((revision) => revision.rev)).toEqual([3, 2, 1]);
  });
});

describe('vault export', () => {
  it('zips markdown and assets from the vault with download headers and no index/blobs', async () => {
    const now = (): Date => new Date('2026-12-20T09:30:00.000Z');
    const server = await setup({ now });
    const client = await WsClient.connectAuthed(server.wsPort, TEST_TOKEN);
    const id = randomUUID();
    const content = noteContent(id, '# Exported\n');
    client.send(putMessage(id, 'Notes/exported.md', content, 0));
    await client.waitFor((message) => message.t === 'ack' && message.id === id);

    const assetBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const form = new FormData();
    form.set('file', new File([assetBytes], 'pic.png', { type: 'image/png' }));
    form.set('path', 'attachments/2026/12/pic.png');
    const upload = await server.api('/api/v1/assets', { method: 'POST', body: form });
    expect(upload.status).toBe(201);

    const seeded = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 8, 7, 6]);
    mkdirSync(join(server.dataDir, 'vault', 'Notes', 'images'), { recursive: true });
    writeFileSync(join(server.dataDir, 'vault', 'Notes', 'images', 'seeded.png'), seeded);
    // Hidden entries and in-flight temp files are never part of an export.
    writeFileSync(join(server.dataDir, 'vault', 'Notes', '.hidden.md'), 'hidden');
    writeFileSync(
      join(server.dataDir, 'vault', 'Notes', 'exported.md.tmp-0123456789ab'),
      'in flight',
    );

    const response = await server.api('/api/v1/export');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/zip');
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="notes-vault-2026-12-20.zip"',
    );
    expect(response.headers.get('cache-control')).toBe('no-store');

    const zip = unzipSync(new Uint8Array(await response.arrayBuffer()));
    expect(Object.keys(zip).sort()).toEqual(
      ['Notes/exported.md', 'Notes/images/seeded.png', 'attachments/2026/12/pic.png'].sort(),
    );
    expect(Buffer.from(zip['Notes/exported.md'] as Uint8Array).toString('utf8')).toBe(content);
    expect(Buffer.from(zip['Notes/images/seeded.png'] as Uint8Array)).toEqual(seeded);
    expect(Buffer.from(zip['attachments/2026/12/pic.png'] as Uint8Array)).toEqual(
      Buffer.from(assetBytes),
    );
    expect(
      Object.keys(zip).some((name) => name.startsWith('db/') || name.startsWith('blobs/')),
    ).toBe(false);
  });

  it('requires the bearer token', async () => {
    const server = await setup();
    expect((await server.api('/api/v1/export', { token: null })).status).toBe(401);
  });
});
