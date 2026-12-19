import { describe, expect, it } from 'vitest';
import { processLinks, type LinkProcessContext } from './links';

const ID_1 = '1'.repeat(32);
const ID_2 = '2'.repeat(32);
const ID_MISSING = 'f'.repeat(32);

function makeContext(overrides: Partial<LinkProcessContext> = {}): LinkProcessContext {
  return {
    pageSourceRel: `Notes/Sub/Source ${ID_1}.md`,
    pageOutputRel: 'Notes/Sub/Source.md',
    pages: new Map([
      [`Notes/Target ${ID_2}.md`, 'Notes/Target.md'],
      [`Notes/Sub/Sibling ${ID_2}.md`, 'Notes/Sub/Sibling.md'],
      [`Notes/Sub/Source ${ID_1}.md`, 'Notes/Sub/Source.md'],
    ]),
    assets: new Set(['Notes/Sub/pic one.png', 'Notes/data.txt']),
    skipped: new Set(['Notes/db.csv']),
    ...overrides,
  };
}

describe('processLinks', () => {
  it('rewrites percent-encoded and plain internal .md links and keeps anchors', () => {
    const body = [
      `[encoded](../Target%20${ID_2}.md#Section%20One)`,
      `[plain](../Target ${ID_2}.md)`,
      `[sibling](Sibling%20${ID_2}.md#Top)`,
      `[titled](../Target%20${ID_2}.md "Target title")`,
      `[angle](<../Target ${ID_2}.md>)`,
    ].join('\n');

    const outcome = processLinks(body, makeContext());

    expect(outcome.body).toBe(
      [
        '[encoded](../Target.md#Section%20One)',
        '[plain](../Target.md)',
        '[sibling](Sibling.md#Top)',
        '[titled](../Target.md "Target title")',
        '[angle](<../Target.md>)',
      ].join('\n'),
    );
    expect(outcome.internalFound).toBe(5);
    expect(outcome.rewrites).toHaveLength(5);
    expect(outcome.internalUnresolved).toEqual([]);
  });

  it('leaves links unchanged when the internal target cannot be found', () => {
    const link = `[missing](../Missing%20${ID_MISSING}.md#Heading)`;
    const outcome = processLinks(link, makeContext());

    expect(outcome.body).toBe(link);
    expect(outcome.internalFound).toBe(1);
    expect(outcome.rewrites).toEqual([]);
    expect(outcome.internalUnresolved).toEqual([`../Missing%20${ID_MISSING}.md#Heading`]);
  });

  it('leaves external, absolute, anchor-only and template destinations untouched', () => {
    const body = [
      '[external](https://example.com/page.md)',
      '[mail](mailto:me@example.com)',
      '[absolute](/Notes/Target.md)',
      '[anchor](#heading)',
      '[template](${href})',
      '[mustache]({{path}})',
    ].join('\n');

    const outcome = processLinks(body, makeContext());

    expect(outcome.body).toBe(body);
    expect(outcome.internalFound).toBe(0);
    expect(outcome.unresolvedRefs).toEqual([]);
    expect(outcome.resolvedRefs).toEqual([]);
  });

  it('verifies image and asset references without rewriting them', () => {
    const body = [
      '![image](pic%20one.png)',
      '![plain space](pic one.png)',
      '[data](../data.txt)',
      '[csv](../db.csv)',
      '![missing](missing.png)',
      '[missing asset](../gone.pdf)',
    ].join('\n');

    const outcome = processLinks(body, makeContext());

    expect(outcome.body).toBe(body);
    expect(outcome.imageRefCount).toBe(3);
    expect(outcome.assetRefCount).toBe(2);
    expect(outcome.resolvedRefs).toEqual([
      { kind: 'image', raw: 'pic%20one.png', outputRel: 'Notes/Sub/pic one.png' },
      { kind: 'image', raw: 'pic one.png', outputRel: 'Notes/Sub/pic one.png' },
      { kind: 'asset', raw: '../data.txt', outputRel: 'Notes/data.txt' },
    ]);
    expect(outcome.unresolvedRefs).toEqual([
      { kind: 'image', raw: 'missing.png' },
      { kind: 'asset', raw: '../gone.pdf' },
    ]);
    expect(outcome.skippedCsvRefs).toEqual(['../db.csv']);
  });

  it('ignores links inside fenced code blocks and inline code spans', () => {
    const body = [
      '`[inline](../Target)`',
      '``[double `tick`](../Target)``',
      '',
      '```md',
      `[fenced](../Target%20${ID_2}.md)`,
      '![fenced image](missing.png)',
      '```',
      '',
      '~~~',
      '[tilde fence](../Target%20' + ID_2 + '.md)',
      '~~~',
      '',
      `outside \`[code](Sibling%20${ID_2}.md)\` then [real](Sibling%20${ID_2}.md)`,
    ].join('\n');

    const outcome = processLinks(body, makeContext());

    expect(outcome.internalFound).toBe(1);
    expect(outcome.rewrites).toEqual([{ from: `Sibling%20${ID_2}.md`, to: 'Sibling.md' }]);
    expect(outcome.unresolvedRefs).toEqual([]);
    expect(outcome.imageRefCount).toBe(0);
    expect(outcome.body).toContain(`[fenced](../Target%20${ID_2}.md)`);
    expect(outcome.body).toContain('[tilde fence](../Target%20' + ID_2 + '.md)');
    expect(outcome.body).toContain('[real](Sibling.md)');
    expect(outcome.body).toContain(`\`[code](Sibling%20${ID_2}.md)\``);
  });

  it('encodes spaces in the new path and leaves already-correct links alone', () => {
    const context = makeContext({
      pages: new Map([
        [`Notes/Sub/Source ${ID_1}.md`, 'Notes/Sub/Source.md'],
        [`Notes/A Page ${ID_2}.md`, 'Notes/A Page.md'],
      ]),
    });
    const body = `[already](../A%20Page.md) [needs](../A%20Page%20${ID_2}.md)`;
    const outcome = processLinks(body, context);

    expect(outcome.body).toBe('[already](../A%20Page.md) [needs](../A%20Page.md)');
    expect(outcome.internalFound).toBe(2);
    expect(outcome.rewrites).toEqual([{ from: `../A%20Page%20${ID_2}.md`, to: '../A%20Page.md' }]);
  });

  it('skips destinations that escape the vault root', () => {
    const body = '[escape](../../../outside.md)';
    const outcome = processLinks(body, makeContext());

    expect(outcome.internalFound).toBe(1);
    expect(outcome.internalUnresolved).toEqual(['../../../outside.md']);
    expect(outcome.body).toBe(body);
  });
});
