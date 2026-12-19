import { deflateSync } from 'node:zlib';

export interface FixtureFile {
  /** Vault-relative path using `/` separators. */
  path: string;
  data: string | Buffer;
}

export const FIXTURE_PATHS = {
  welcome: 'Notes/Welcome.md',
  second: 'Notes/Second.md',
  third: 'Projects/Third.md',
  image: 'Notes/images/pic.png',
} as const;

const WELCOME_ID = '11111111-1111-4111-8111-111111111111';
const SECOND_ID = '22222222-2222-4222-8222-222222222222';
const THIRD_ID = '33333333-3333-4333-8333-333333333333';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let value = n;
    for (let k = 0; k < 8; k += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[n] = value >>> 0;
  }
  return table;
})();

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const payload = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(payload), 0);
  return Buffer.concat([length, payload, crc]);
}

/** Minimal 8-bit RGB PNG encoder (no dependencies): a 64x64 solid indigo image. */
export function solidPng(width: number, height: number): Buffer {
  const bytesPerPixel = 3;
  const rowLength = 1 + width * bytesPerPixel;
  const raw = Buffer.alloc(rowLength * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * rowLength;
    raw[row] = 0; // filter: none
    for (let x = 0; x < width; x += 1) {
      const pixel = row + 1 + x * bytesPerPixel;
      raw[pixel] = 0x4f;
      raw[pixel + 1] = 0x46;
      raw[pixel + 2] = 0xe5;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // colour type: truecolour
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function frontmatter(fields: {
  id: string;
  title: string;
  created: string;
  updated: string;
  tags: string[];
}): string {
  return [
    '---',
    `id: ${fields.id}`,
    `title: ${fields.title}`,
    `created: '${fields.created}'`,
    `updated: '${fields.updated}'`,
    `tags: [${fields.tags.join(', ')}]`,
    '---',
    '',
  ].join('\n');
}

function welcomeNote(): string {
  const body = [
    '# Welcome to Notes',
    '',
    'A local-first markdown note used by the end-to-end tests. The unique searchable word is quokka.',
    '',
    '## Formatting',
    '',
    '| Feature | Status |',
    '| --- | --- |',
    '| Tables | yes |',
    '| Tasks | yes |',
    '',
    '- [x] Rendered preview',
    '- [ ] Sync across devices',
    '',
    'Inline math: $e^{i\\pi} + 1 = 0$.',
    '',
    '$$',
    '\\int_0^1 x^2 \\, dx = \\frac{1}{3}',
    '$$',
    '',
    '```ts',
    'const answer: number = 42;',
    '```',
    '',
    '```mermaid',
    'flowchart LR',
    '  A --> B',
    '```',
    '',
    '![pic](images/pic.png)',
    '',
  ].join('\n');
  return (
    frontmatter({
      id: WELCOME_ID,
      title: 'Welcome',
      created: '2026-12-19T08:00:00.000Z',
      updated: '2026-12-19T08:00:00.000Z',
      tags: ['welcome', 'fixture'],
    }) + body
  );
}

function secondNote(): string {
  const body = [
    '# Second note',
    '',
    'A second fixture note in the Notes folder. It is the shared note for the conflict scenario.',
    '',
  ].join('\n');
  return (
    frontmatter({
      id: SECOND_ID,
      title: 'Second',
      created: '2026-12-19T08:05:00.000Z',
      updated: '2026-12-19T08:05:00.000Z',
      tags: ['fixture'],
    }) + body
  );
}

function thirdNote(): string {
  const body = [
    '# Third note',
    '',
    'A fixture note under Projects used for the rename scenario.',
    '',
  ].join('\n');
  return (
    frontmatter({
      id: THIRD_ID,
      title: 'Third',
      created: '2026-12-19T08:10:00.000Z',
      updated: '2026-12-19T08:10:00.000Z',
      tags: ['fixture', 'projects'],
    }) + body
  );
}

/** The synthetic vault written by globalSetup (never real export data). */
export function fixtureVaultFiles(): FixtureFile[] {
  return [
    { path: FIXTURE_PATHS.welcome, data: welcomeNote() },
    { path: FIXTURE_PATHS.second, data: secondNote() },
    { path: FIXTURE_PATHS.third, data: thirdNote() },
    { path: FIXTURE_PATHS.image, data: solidPng(64, 64) },
  ];
}
