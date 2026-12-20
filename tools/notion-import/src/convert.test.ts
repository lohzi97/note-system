import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { convertExport, ConvertInputError } from './convert';

const IDS = {
  alpha: 'a'.repeat(32),
  beta: 'b'.repeat(32),
  collide1: 'c'.repeat(32),
  collide2: 'd'.repeat(32),
  untitled: 'e'.repeat(32),
  gamma: '1'.repeat(32),
  root: '2'.repeat(32),
  missing: 'f'.repeat(32),
};

const PHOTO_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 255]);

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'notion-import-test-'));
  tempDirs.push(dir);
  return dir;
}

async function writeFixture(root: string, rel: string, content: string | Uint8Array) {
  const target = path.join(root, ...rel.split('/'));
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
}

async function listFiles(root: string): Promise<string[]> {
  const result: string[] = [];
  const visit = async (relDir: string): Promise<void> => {
    const abs = relDir === '' ? root : path.join(root, ...relDir.split('/'));
    const entries = await readdir(abs, { withFileTypes: true });
    for (const entry of entries) {
      const rel = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
      if (entry.isDirectory()) await visit(rel);
      else result.push(rel);
    }
  };
  await visit('');
  return result.sort();
}

async function createMainFixture(source: string): Promise<void> {
  await writeFixture(
    source,
    `Notes/Alpha ${IDS.alpha}.md`,
    [
      '# Alpha',
      '',
      'Created time: January 24, 2025 1:36 PM',
      'Last edited time: March 9, 2026 11:25 AM',
      'Tags: IT, flutter',
      '',
      `See [Beta](Beta%20${IDS.beta}.md#Section%20One) and [Gamma](Sub/Gamma%20${IDS.gamma}.md).`,
      `Plain [Gamma again](Sub/Gamma ${IDS.gamma}.md).`,
      '![photo](photo%20one.png)',
      '[notes](notes.txt)',
      '[csv](data.csv)',
      '[external](https://example.com/page.md)',
      `[missing](Missing%20${IDS.missing}.md)`,
      '',
      `\`[code link](Beta%20${IDS.beta}.md)\``,
      '',
      '```',
      `[fenced](Beta%20${IDS.beta}.md)`,
      '```',
      '',
    ].join('\n'),
  );
  await writeFixture(
    source,
    `Notes/Beta ${IDS.beta}.md`,
    ['# Beta', '', 'Last edited time: March 9, 2026 11:25 AM', '', 'Body of beta.', ''].join('\n'),
  );
  await writeFixture(
    source,
    `Notes/Collide ${IDS.collide1}.md`,
    ['# Collide', '', 'Created time: January 24, 2025 1:36 PM', '', 'First.', ''].join('\n'),
  );
  await writeFixture(
    source,
    `Notes/Collide ${IDS.collide2}.md`,
    ['# Collide', '', 'Created time: January 24, 2025 1:36 PM', '', 'Second.', ''].join('\n'),
  );
  await writeFixture(
    source,
    `Notes/Untitled ${IDS.untitled}.md`,
    ['# Untitled', '', 'Created time: January 24, 2025 1:36 PM', '', 'Untitled body.', ''].join(
      '\n',
    ),
  );
  await writeFixture(
    source,
    `Notes/Sub/Gamma ${IDS.gamma}.md`,
    [
      '# Gamma',
      '',
      'Created time: January 24, 2025 1:36 PM',
      'Tags: Sub',
      '',
      `[up](../Alpha%20${IDS.alpha}.md) [top](../Alpha ${IDS.alpha}.md#Top)`,
      '',
    ].join('\n'),
  );
  await writeFixture(
    source,
    `Root Page ${IDS.root}.md`,
    [
      '# Root Page',
      '',
      'Created time: January 24, 2025 1:36 PM',
      '',
      `[alpha](Notes/Alpha%20${IDS.alpha}.md)`,
      '',
    ].join('\n'),
  );
  await writeFixture(source, 'Notes/photo one.png', PHOTO_BYTES);
  await writeFixture(source, 'Notes/notes.txt', 'hello notes\n');
  await writeFixture(source, 'Notes/data.csv', 'a,b\n1,2\n');
}

describe('convertExport', () => {
  it('converts a Notion export into the vault layout and reports counts', async () => {
    const source = await makeTempDir();
    const dest = await makeTempDir();
    await createMainFixture(source);

    const report = await convertExport({ sourceDir: source, destDir: dest });

    expect(report.ok).toBe(true);
    expect(report.dryRun).toBe(false);
    expect(report.pages).toEqual({ read: 7, written: 7, unchanged: 0, pending: 0 });
    expect(report.assets).toEqual({ read: 2, copied: 2, unchanged: 0, pending: 0, verified: 2 });
    expect(report.csv).toEqual({ skipped: 1, files: ['Notes/data.csv'] });
    expect(report.links.internal.found).toBe(7);
    expect(report.links.internal.rewritten).toBe(6);
    expect(report.links.internal.unresolved).toEqual([
      { page: `Notes/Alpha ${IDS.alpha}.md`, target: `Missing%20${IDS.missing}.md` },
    ]);
    expect(report.links.rewrites).toHaveLength(6);
    expect(report.links.images).toEqual({ checked: 1, resolved: 1, unresolved: [] });
    expect(report.links.assets).toEqual({ checked: 1, resolved: 1, unresolved: [] });
    expect(report.links.skippedCsv).toEqual([
      { page: `Notes/Alpha ${IDS.alpha}.md`, target: 'data.csv' },
    ]);
    expect(report.links.verifiedAgainst).toBe('dest');
    expect(report.collisions).toEqual([
      {
        dir: 'Notes',
        title: 'Collide',
        pages: [
          { source: `Notes/Collide ${IDS.collide1}.md`, output: 'Notes/Collide.md' },
          {
            source: `Notes/Collide ${IDS.collide2}.md`,
            output: `Notes/Collide ${IDS.collide2}.md`,
          },
        ],
      },
    ]);
    expect(report.untitledRenames).toEqual([
      { page: `Notes/Untitled ${IDS.untitled}.md`, to: 'Untitled eeeeeeee.md' },
    ]);
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
  });

  it('writes pages with frontmatter, rewritten links, assets and no csv', async () => {
    const source = await makeTempDir();
    const dest = await makeTempDir();
    await createMainFixture(source);

    await convertExport({ sourceDir: source, destDir: dest });

    expect(await listFiles(dest)).toEqual([
      'Notes/Alpha.md',
      'Notes/Beta.md',
      `Notes/Collide ${IDS.collide2}.md`,
      'Notes/Collide.md',
      'Notes/Sub/Gamma.md',
      'Notes/Untitled eeeeeeee.md',
      'Notes/notes.txt',
      'Notes/photo one.png',
      'Root Page.md',
    ]);

    const alpha = await readFile(path.join(dest, 'Notes', 'Alpha.md'), 'utf8');
    expect(alpha.startsWith('---\ntitle: Alpha\ncreated: 2025-01-24T13:36:00+08:00\n')).toBe(true);
    expect(alpha).toContain(
      'tags: [IT, flutter]\nsource: notion\n---\n\nSee [Beta](Beta.md#Section%20One)',
    );
    expect(alpha).toContain('and [Gamma](Sub/Gamma.md).');
    expect(alpha).toContain('Plain [Gamma again](Sub/Gamma.md).');
    expect(alpha).toContain('![photo](photo%20one.png)');
    expect(alpha).toContain('[notes](notes.txt)');
    expect(alpha).toContain('[csv](data.csv)');
    expect(alpha).toContain('[external](https://example.com/page.md)');
    expect(alpha).toContain(`[missing](Missing%20${IDS.missing}.md)`);
    expect(alpha).toContain(`\`[code link](Beta%20${IDS.beta}.md)\``);
    expect(alpha).toContain(`[fenced](Beta%20${IDS.beta}.md)`);

    const gamma = await readFile(path.join(dest, 'Notes', 'Sub', 'Gamma.md'), 'utf8');
    expect(gamma).toContain('[up](../Alpha.md) [top](../Alpha.md#Top)');

    const rootPage = await readFile(path.join(dest, 'Root Page.md'), 'utf8');
    expect(rootPage).toContain('[alpha](Notes/Alpha.md)');

    const beta = await readFile(path.join(dest, 'Notes', 'Beta.md'), 'utf8');
    expect(beta).not.toContain('created:');
    expect(beta).not.toContain('tags:');
    expect(beta).toContain('updated: 2026-03-09T11:25:00+08:00');
    expect(beta).toContain('source: notion');

    const collideFirst = await readFile(path.join(dest, 'Notes', 'Collide.md'), 'utf8');
    const collideSecond = await readFile(
      path.join(dest, 'Notes', `Collide ${IDS.collide2}.md`),
      'utf8',
    );
    expect(collideFirst).toContain('First.');
    expect(collideSecond).toContain('Second.');

    const untitled = await readFile(path.join(dest, 'Notes', 'Untitled eeeeeeee.md'), 'utf8');
    expect(untitled).toContain('title: Untitled\n');
    expect(untitled).toContain('Untitled body.');

    expect(await readFile(path.join(dest, 'Notes', 'photo one.png'))).toEqual(
      Buffer.from(PHOTO_BYTES),
    );
    expect(await readFile(path.join(dest, 'Notes', 'notes.txt'), 'utf8')).toBe('hello notes\n');
    await expect(stat(path.join(dest, 'Notes', 'data.csv'))).rejects.toThrow();
  });

  it('is idempotent when re-run into the same destination', async () => {
    const source = await makeTempDir();
    const dest = await makeTempDir();
    await createMainFixture(source);

    const first = await convertExport({ sourceDir: source, destDir: dest });
    expect(first.ok).toBe(true);
    const alphaPath = path.join(dest, 'Notes', 'Alpha.md');
    const before = await stat(alphaPath);

    const second = await convertExport({ sourceDir: source, destDir: dest });

    expect(second.ok).toBe(true);
    expect(second.pages).toEqual({ read: 7, written: 0, unchanged: 7, pending: 0 });
    expect(second.assets).toEqual({ read: 2, copied: 0, unchanged: 2, pending: 0, verified: 2 });
    expect(second.errors).toEqual([]);
    expect(await listFiles(dest)).toHaveLength(9);
    const after = await stat(alphaPath);
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });

  it('writes nothing in dry-run but still reports what would happen', async () => {
    const source = await makeTempDir();
    const parent = await makeTempDir();
    const dest = path.join(parent, 'not-created');
    await createMainFixture(source);

    const report = await convertExport({ sourceDir: source, destDir: dest, dryRun: true });

    expect(report.dryRun).toBe(true);
    expect(report.ok).toBe(true);
    expect(report.pages).toEqual({ read: 7, written: 0, unchanged: 0, pending: 7 });
    expect(report.assets).toEqual({ read: 2, copied: 0, unchanged: 0, pending: 2, verified: 0 });
    expect(report.links.internal.rewritten).toBe(6);
    expect(report.links.verifiedAgainst).toBe('planned');
    await expect(stat(dest)).rejects.toThrow();
  });

  it('reports an unchanged dry-run against a populated destination', async () => {
    const source = await makeTempDir();
    const dest = await makeTempDir();
    await createMainFixture(source);
    await convertExport({ sourceDir: source, destDir: dest });

    const report = await convertExport({ sourceDir: source, destDir: dest, dryRun: true });

    expect(report.pages).toEqual({ read: 7, written: 0, unchanged: 7, pending: 0 });
    expect(report.assets).toEqual({ read: 2, copied: 0, unchanged: 2, pending: 0, verified: 2 });
    expect(report.ok).toBe(true);
  });

  it('reports unresolved asset references and keeps those links unchanged', async () => {
    const source = await makeTempDir();
    const dest = await makeTempDir();
    await writeFixture(
      source,
      `Notes/Broken ${IDS.alpha}.md`,
      [
        '# Broken',
        '',
        'Created time: January 24, 2025 1:36 PM',
        '',
        '[gone](missing.pdf) ![nope](missing.png)',
        '',
      ].join('\n'),
    );

    const report = await convertExport({ sourceDir: source, destDir: dest });

    expect(report.ok).toBe(false);
    expect(report.errors).toEqual([]);
    expect(report.pages.written).toBe(1);
    expect(report.links.assets).toEqual({
      checked: 1,
      resolved: 0,
      unresolved: [{ page: `Notes/Broken ${IDS.alpha}.md`, target: 'missing.pdf' }],
    });
    expect(report.links.images).toEqual({
      checked: 1,
      resolved: 0,
      unresolved: [{ page: `Notes/Broken ${IDS.alpha}.md`, target: 'missing.png' }],
    });
    const content = await readFile(path.join(dest, 'Notes', 'Broken.md'), 'utf8');
    expect(content).toContain('[gone](missing.pdf) ![nope](missing.png)');
  });

  it('uses the header title for the output filename and cleans custom properties on metadata-less pages', async () => {
    const source = await makeTempDir();
    const dest = await makeTempDir();
    await writeFixture(
      source,
      `Notes/Old Filename ${IDS.alpha}.md`,
      ['# Better Title', '', 'Created time: January 24, 2025 1:36 PM', '', 'Body.', ''].join('\n'),
    );
    await writeFixture(
      source,
      `Notes/Plain ${IDS.beta}.md`,
      ['# Heading in Body', '', 'Archive: Yes', '', 'Plain body.', ''].join('\n'),
    );

    const report = await convertExport({ sourceDir: source, destDir: dest });

    expect(report.ok).toBe(true);
    expect(await listFiles(dest)).toEqual(['Notes/Better Title.md', 'Notes/Plain.md']);
    const better = await readFile(path.join(dest, 'Notes', 'Better Title.md'), 'utf8');
    expect(better).toContain('title: Better Title\n');
    const plain = await readFile(path.join(dest, 'Notes', 'Plain.md'), 'utf8');
    expect(plain).toContain('title: Plain\n');
    expect(plain).toContain('properties:\n  Archive: Yes\n');
    expect(plain).toContain('\n# Heading in Body\n\nPlain body.\n');
    expect(plain).not.toContain('\nArchive: Yes\n');
  });

  it('records invalid YAML frontmatter as an error and keeps converting other pages', async () => {
    const source = await makeTempDir();
    const dest = await makeTempDir();
    await writeFixture(
      source,
      `Notes/Bad ${IDS.alpha}.md`,
      [
        '---',
        'title: [unclosed',
        '---',
        '# Bad',
        '',
        'Created time: January 24, 2025 1:36 PM',
        '',
        'Body.',
        '',
      ].join('\n'),
    );
    await writeFixture(
      source,
      `Notes/Good ${IDS.beta}.md`,
      ['# Good', '', 'Created time: January 24, 2025 1:36 PM', '', 'Body.', ''].join('\n'),
    );

    const report = await convertExport({ sourceDir: source, destDir: dest });

    expect(report.ok).toBe(false);
    expect(report.pages).toEqual({ read: 2, written: 1, unchanged: 0, pending: 0 });
    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]?.page).toBe(`Notes/Bad ${IDS.alpha}.md`);
    expect(report.errors[0]?.message).toContain('frontmatter');
    expect(await listFiles(dest)).toEqual(['Notes/Good.md']);
  });

  it('rejects a destination inside the source directory, a missing source and bad time zones', async () => {
    const source = await makeTempDir();
    await createMainFixture(source);

    await expect(
      convertExport({ sourceDir: source, destDir: path.join(source, 'out') }),
    ).rejects.toThrow(ConvertInputError);
    await expect(
      convertExport({ sourceDir: path.join(source, 'nope'), destDir: await makeTempDir() }),
    ).rejects.toThrow(ConvertInputError);
    await expect(
      convertExport({
        sourceDir: source,
        destDir: await makeTempDir(),
        tz: 'Not/AZone',
      }),
    ).rejects.toThrow(ConvertInputError);
  });

  it('uses the requested time zone for header dates', async () => {
    const source = await makeTempDir();
    const dest = await makeTempDir();
    await writeFixture(
      source,
      `Notes/Tz ${IDS.alpha}.md`,
      ['# Tz', '', 'Created time: January 24, 2025 1:36 PM', '', 'Body.', ''].join('\n'),
    );

    const report = await convertExport({
      sourceDir: source,
      destDir: dest,
      tz: 'America/New_York',
    });

    expect(report.ok).toBe(true);
    expect(report.timezone).toBe('America/New_York');
    const content = await readFile(path.join(dest, 'Notes', 'Tz.md'), 'utf8');
    expect(content).toContain('created: 2025-01-24T13:36:00-05:00');
  });
});
