import { describe, expect, it } from 'vitest';
import {
  backlinksFor,
  buildBacklinkIndex,
  createBacklinkIndexCache,
  type NoteContentEntry,
} from './backlinks';
import type { WikiTarget } from './resolve';

const TARGETS: WikiTarget[] = [
  { path: 'B/Note.md', title: 'Beta' },
  { path: 'A/Note.md', title: 'Alpha' },
  { path: 'C/Alpha.md', title: 'Gamma' },
  { path: 'D/Unique.md', title: 'Unique Title' },
];

describe('buildBacklinkIndex', () => {
  it('indexes normalised targets with aliases and skips code and escapes', () => {
    const index = buildBacklinkIndex([
      {
        path: 'Source.md',
        content: [
          '[[Target|Alias]] and [[Target]]',
          '`[[InCode]]`',
          '```md',
          '[[InFence]]',
          '```',
          '\\[\\[Escaped]]',
          '[[ folder\\\\Folder/Other ]]',
        ].join('\n'),
      },
    ]);
    expect(index.get('Target')).toEqual([{ from: 'Source.md', alias: 'Alias' }]);
    expect(index.get('folder/Folder/Other')).toEqual([{ from: 'Source.md' }]);
    expect(index.has('InCode')).toBe(false);
    expect(index.has('InFence')).toBe(false);
    expect(index.has('Escaped')).toBe(false);
    expect(index.size).toBe(2);
  });

  it('keeps multiple sources under the same target', () => {
    const index = buildBacklinkIndex([
      { path: 'One.md', content: '[[Target]]' },
      { path: 'Two.md', content: '[[target|other]]' },
    ]);
    expect(index.get('Target')).toEqual([{ from: 'One.md' }]);
    expect(index.get('target')).toEqual([{ from: 'Two.md', alias: 'other' }]);
  });
});

describe('backlinksFor', () => {
  const index = buildBacklinkIndex([
    { path: 'ToAlpha.md', content: '[[Alpha]]' },
    { path: 'ToBeta.md', content: '[[B/Note.md]]' },
    { path: 'ByBasename.md', content: '[[Note|basename alias]]' },
    { path: 'ToGamma.md', content: '[[Gamma]]' },
    { path: 'ToUnique.md', content: '[[D/Unique|Unique]]' },
    { path: 'Duplicate.md', content: '[[Alpha]] and [[a/note]]' },
    { path: 'CodeOnly.md', content: '`[[Alpha]]`' },
  ]);

  it('resolves links with the preview precedence', () => {
    expect(backlinksFor('A/Note.md', index, TARGETS)).toEqual([
      { from: 'ByBasename.md', alias: 'basename alias' },
      { from: 'Duplicate.md' },
      { from: 'ToAlpha.md' },
    ]);
    expect(backlinksFor('B/Note.md', index, TARGETS)).toEqual([{ from: 'ToBeta.md' }]);
    expect(backlinksFor('C/Alpha.md', index, TARGETS)).toEqual([{ from: 'ToGamma.md' }]);
    expect(backlinksFor('D/Unique.md', index, TARGETS)).toEqual([
      { from: 'ToUnique.md', alias: 'Unique' },
    ]);
  });

  it('returns no backlinks for notes nobody links to', () => {
    expect(backlinksFor('Missing.md', index, TARGETS)).toEqual([]);
  });
});

describe('createBacklinkIndexCache', () => {
  it('reuses the index when nothing changed and rescans changed notes', () => {
    const cache = createBacklinkIndexCache();
    const entries: NoteContentEntry[] = [
      { path: 'One.md', content: '[[Target]]' },
      { path: 'Two.md', content: 'plain' },
    ];
    const first = cache.sync(entries);
    expect(cache.sync(entries)).toBe(first);
    expect(first.get('Target')).toEqual([{ from: 'One.md' }]);

    const changed: NoteContentEntry[] = [
      { path: 'One.md', content: 'plain' },
      { path: 'Two.md', content: '[[Target|alias]]' },
    ];
    const second = cache.sync(changed);
    expect(second).not.toBe(first);
    expect(second.has('Target')).toBe(true);
    expect(second.get('Target')).toEqual([{ from: 'Two.md', alias: 'alias' }]);

    const removed: NoteContentEntry[] = [{ path: 'One.md', content: 'plain' }];
    const third = cache.sync(removed);
    expect(third.has('Target')).toBe(false);
    expect(third.size).toBe(0);
  });
});
