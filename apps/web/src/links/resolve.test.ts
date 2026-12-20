import { describe, expect, it } from 'vitest';
import {
  normalizeWikiTarget,
  resolveWikiTarget,
  wikiCompletionsFromTargets,
  wikiTargetsFromSummaries,
  type WikiTarget,
} from './resolve';

const TARGETS: WikiTarget[] = [
  { path: 'B/Note.md', title: 'Beta' },
  { path: 'A/Note.md', title: 'Alpha' },
  { path: 'C/Alpha.md', title: 'Gamma' },
  { path: 'D/Unique.md', title: 'Unique Title' },
];

describe('normalizeWikiTarget', () => {
  it('trims, normalises unicode and slashes', () => {
    expect(normalizeWikiTarget('  folder\\Note  ')).toBe('folder/Note');
    expect(normalizeWikiTarget('a//b')).toBe('a/b');
  });
});

describe('resolveWikiTarget', () => {
  it('prefers an exact path (with or without .md) over title and basename', () => {
    expect(resolveWikiTarget('B/Note', TARGETS)?.path).toBe('B/Note.md');
    expect(resolveWikiTarget('B/Note.md', TARGETS)?.path).toBe('B/Note.md');
    // C/Alpha.md has the basename Alpha, but the title lookup wins first.
    expect(resolveWikiTarget('Alpha', TARGETS)?.path).toBe('A/Note.md');
    expect(resolveWikiTarget('C/Alpha', TARGETS)?.path).toBe('C/Alpha.md');
  });

  it('matches titles case-insensitively', () => {
    expect(resolveWikiTarget('gamma', TARGETS)?.path).toBe('C/Alpha.md');
    expect(resolveWikiTarget('unique title', TARGETS)?.path).toBe('D/Unique.md');
  });

  it('falls back to a case-insensitive basename and picks the first sorted path', () => {
    expect(resolveWikiTarget('note', TARGETS)?.path).toBe('A/Note.md');
    expect(resolveWikiTarget('unique', TARGETS)?.path).toBe('D/Unique.md');
  });

  it('returns undefined for empty or unknown targets', () => {
    expect(resolveWikiTarget('', TARGETS)).toBeUndefined();
    expect(resolveWikiTarget('   ', TARGETS)).toBeUndefined();
    expect(resolveWikiTarget('Missing', TARGETS)).toBeUndefined();
  });
});

describe('wikiTargetsFromSummaries', () => {
  it('keeps active notes only, sorted by path with a stem fallback title', () => {
    const targets = wikiTargetsFromSummaries([
      { path: 'Z/Last.md', title: '', deletedAt: null },
      { path: 'A/First.md', title: 'First', deletedAt: null },
      { path: 'Trash/Gone.md', title: 'Gone', deletedAt: '2026-12-01T00:00:00.000Z' },
    ]);
    expect(targets).toEqual([
      { path: 'A/First.md', title: 'First' },
      { path: 'Z/Last.md', title: 'Last' },
    ]);
  });
});

describe('wikiCompletionsFromTargets', () => {
  it('maps titles to labels with the path as detail', () => {
    expect(
      wikiCompletionsFromTargets([
        { path: 'B/Note.md', title: 'Zulu' },
        { path: 'A/Note.md', title: 'Alpha' },
      ]),
    ).toEqual([
      { label: 'Alpha', path: 'A/Note.md' },
      { label: 'Zulu', path: 'B/Note.md' },
    ]);
  });
});
