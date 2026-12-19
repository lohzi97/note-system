import { describe, expect, it } from 'vitest';
import {
  FrontmatterError,
  deriveTags,
  deriveTitle,
  frontmatterId,
  parseNote,
  parseTimestamp,
  serializeNote,
  withFrontmatterId,
} from './frontmatter';

const noteId = '3f0c8a1e-7b2d-4c9a-9f3e-6a1b2c3d4e5f';

describe('parseNote / serializeNote', () => {
  it('round-trips frontmatter with unknown keys preserved', () => {
    const original = [
      '---',
      'title: My Note',
      'created: 2025-01-24T13:36:00+08:00',
      'tags:',
      '  - IT',
      '  - flutter',
      'custom:',
      '  nested: value',
      '  list: [1, 2, 3]',
      '---',
      '# Body',
      '',
      'Some text.',
      '',
    ].join('\n');

    const parsed = parseNote(original);
    expect(parsed.hasFrontmatter).toBe(true);
    expect(parsed.frontmatter).toEqual({
      title: 'My Note',
      created: '2025-01-24T13:36:00+08:00',
      tags: ['IT', 'flutter'],
      custom: { nested: 'value', list: [1, 2, 3] },
    });
    expect(parsed.body).toBe('# Body\n\nSome text.\n');

    const serialized = serializeNote(parsed.frontmatter, parsed.body);
    const reparsed = parseNote(serialized);
    expect(reparsed.frontmatter).toEqual(parsed.frontmatter);
    expect(reparsed.body).toBe(parsed.body);
  });

  it('treats content without a frontmatter block as all body', () => {
    const parsed = parseNote('# Just a note\n\nHello\n');
    expect(parsed.hasFrontmatter).toBe(false);
    expect(parsed.frontmatter).toEqual({});
    expect(parsed.body).toBe('# Just a note\n\nHello\n');
    expect(serializeNote({}, parsed.body)).toBe(parsed.body);
  });

  it('treats an unterminated frontmatter block as body', () => {
    const text = '---\nid: not-really-frontmatter\n\n# Heading\n';
    const parsed = parseNote(text);
    expect(parsed.hasFrontmatter).toBe(false);
    expect(parsed.body).toBe(text);
  });

  it('supports CRLF delimiters and an empty frontmatter block', () => {
    const parsed = parseNote('---\r\n---\r\n# Heading\r\n');
    expect(parsed.frontmatter).toEqual({});
    expect(parsed.body).toBe('# Heading\r\n');

    const withData = parseNote('---\r\nid: abc\r\n---\r\nbody\r\n');
    expect(withData.frontmatter).toEqual({ id: 'abc' });
    expect(withData.body).toBe('body\r\n');
  });

  it('throws on malformed YAML instead of guessing', () => {
    expect(() => parseNote('---\ntitle: [unterminated\n---\nbody\n')).toThrow(FrontmatterError);
  });

  it('throws when the frontmatter block is not a mapping', () => {
    expect(() => parseNote('---\n- one\n- two\n---\nbody\n')).toThrow(FrontmatterError);
  });
});

describe('frontmatter ids', () => {
  it('reads valid uuid ids and ignores malformed ones', () => {
    expect(frontmatterId({ id: noteId })).toBe(noteId);
    expect(frontmatterId({ id: 'not-a-uuid' })).toBeUndefined();
    expect(frontmatterId({})).toBeUndefined();
  });

  it('inserts id first while preserving unknown keys and body', () => {
    const content = withFrontmatterId({ title: 'T', custom: 'x' }, 'Body\n', noteId);
    expect(content).toBe(`---\nid: ${noteId}\ntitle: T\ncustom: x\n---\nBody\n`);
    const parsed = parseNote(content);
    expect(parsed.frontmatter).toEqual({ id: noteId, title: 'T', custom: 'x' });
    expect(parsed.body).toBe('Body\n');
  });

  it('replaces an existing id in place', () => {
    const content = withFrontmatterId({ id: 'old', title: 'T' }, 'Body\n', noteId);
    expect(parseNote(content).frontmatter).toEqual({ id: noteId, title: 'T' });
  });

  it('creates a frontmatter block for content without one', () => {
    const content = withFrontmatterId({}, '# Heading\n', noteId);
    expect(content).toBe(`---\nid: ${noteId}\n---\n# Heading\n`);
    expect(parseNote(content).body).toBe('# Heading\n');
  });
});

describe('deriveTitle', () => {
  it('prefers the frontmatter title', () => {
    expect(deriveTitle({ title: 'Frontmatter title' }, '# Heading\n', 'Folder/file.md')).toBe(
      'Frontmatter title',
    );
  });

  it('falls back to the first level-1 heading', () => {
    expect(deriveTitle({}, 'intro\n\n# Heading One\n\n# Heading Two\n', 'Folder/file.md')).toBe(
      'Heading One',
    );
  });

  it('ignores headings inside fenced code blocks', () => {
    expect(deriveTitle({}, '```sh\n# a comment\n```\n# Real heading\n', 'file.md')).toBe(
      'Real heading',
    );
  });

  it('falls back to the filename without .md', () => {
    expect(deriveTitle({}, 'no headings here\n', 'Folder/My Note.md')).toBe('My Note');
    expect(deriveTitle({ title: '   ' }, '## Not level one\n', 'Folder/My Note.md')).toBe(
      'My Note',
    );
  });
});

describe('timestamps and tags', () => {
  it('normalises valid frontmatter timestamps to UTC ISO strings', () => {
    expect(parseTimestamp('2025-01-24T13:36:00+08:00')).toBe('2025-01-24T05:36:00.000Z');
    expect(parseTimestamp('2025-01-24')).toBe('2025-01-24T00:00:00.000Z');
    expect(parseTimestamp('not a date')).toBeUndefined();
    expect(parseTimestamp(undefined)).toBeUndefined();
    expect(parseTimestamp(42)).toBeUndefined();
  });

  it('keeps only string tags', () => {
    expect(deriveTags({ tags: ['IT', 'flutter'] })).toEqual(['IT', 'flutter']);
    expect(deriveTags({ tags: ['IT', 3, null] })).toEqual(['IT']);
    expect(deriveTags({ tags: 'IT, flutter' })).toEqual([]);
    expect(deriveTags({})).toEqual([]);
  });
});
