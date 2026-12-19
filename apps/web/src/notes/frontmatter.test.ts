import { describe, expect, it } from 'vitest';
import { composeDocument, deriveTitle, newNoteDocument, parseDocument } from './frontmatter';

describe('frontmatter', () => {
  it('parses a delimited block and keeps the body byte-for-byte', () => {
    const text = '---\ntitle: Hello\ncreated: 2026-12-19T00:00:00.000Z\n---\n# Hello\n\nBody\n';
    const parsed = parseDocument(text);
    expect(parsed.hasFrontmatter).toBe(true);
    expect(parsed.frontmatter).toEqual({
      title: 'Hello',
      created: '2026-12-19T00:00:00.000Z',
    });
    expect(parsed.body).toBe('# Hello\n\nBody\n');
  });

  it('treats text without frontmatter as the body', () => {
    const parsed = parseDocument('# Plain\n');
    expect(parsed).toEqual({ frontmatter: {}, body: '# Plain\n', hasFrontmatter: false });
  });

  it('treats an unterminated or invalid block as body text', () => {
    expect(parseDocument('---\ntitle: x\n').body).toBe('---\ntitle: x\n');
    const invalid = '---\n: not yaml: [\n---\nbody\n';
    expect(parseDocument(invalid)).toEqual({
      frontmatter: {},
      body: invalid,
      hasFrontmatter: false,
    });
  });

  it('composes frontmatter in standard key order and preserves unknown keys', () => {
    const content = composeDocument(
      {
        source: 'notion',
        zebra: 1,
        title: 'Hello',
        id: '3f0c8a1e-7b2d-4c9a-9f3e-6a1b2c3d4e5f',
        alpha: { nested: true },
        updated: '2026-12-19T01:00:00.000Z',
      },
      '# Hello\n',
    );
    expect(content.startsWith('---\n')).toBe(true);
    expect(content.indexOf('id:')).toBeLessThan(content.indexOf('title:'));
    expect(content.indexOf('title:')).toBeLessThan(content.indexOf('updated:'));
    expect(content.indexOf('updated:')).toBeLessThan(content.indexOf('source:'));
    expect(content.indexOf('source:')).toBeLessThan(content.indexOf('zebra:'));
    expect(content.indexOf('zebra:')).toBeLessThan(content.indexOf('alpha:'));
    const parsed = parseDocument(content);
    expect(parsed.frontmatter).toEqual({
      id: '3f0c8a1e-7b2d-4c9a-9f3e-6a1b2c3d4e5f',
      title: 'Hello',
      updated: '2026-12-19T01:00:00.000Z',
      source: 'notion',
      zebra: 1,
      alpha: { nested: true },
    });
    expect(parsed.body).toBe('# Hello\n');
  });

  it('composes no block when frontmatter is empty', () => {
    expect(composeDocument({}, '# Just the body\n')).toBe('# Just the body\n');
  });

  it('creates a new note document with id, title, created and updated', () => {
    const now = new Date('2026-12-19T12:00:00.000Z');
    const content = newNoteDocument('Projects/My Note.md', now);
    const parsed = parseDocument(content);
    expect(parsed.frontmatter.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(parsed.frontmatter.title).toBe('My Note');
    expect(parsed.frontmatter.created).toBe('2026-12-19T12:00:00.000Z');
    expect(parsed.frontmatter.updated).toBe('2026-12-19T12:00:00.000Z');
    expect(parsed.body).toBe('');
  });

  it('uses a caller-provided id so it matches the engine note id', () => {
    const content = newNoteDocument(
      'Untitled.md',
      new Date(0),
      '11111111-1111-4111-8111-111111111111',
    );
    expect(parseDocument(content).frontmatter.id).toBe('11111111-1111-4111-8111-111111111111');
  });

  it('derives titles like the server: frontmatter title, first H1, then filename', () => {
    expect(deriveTitle({ title: 'From frontmatter' }, '# Heading\n', 'a.md')).toBe(
      'From frontmatter',
    );
    expect(deriveTitle({}, '# Heading\n\nText', 'a.md')).toBe('Heading');
    expect(deriveTitle({}, '```\n# Not a heading\n```\n', 'folder/File Name.md')).toBe('File Name');
    expect(deriveTitle({}, 'No heading\n', 'folder/File Name.md')).toBe('File Name');
  });
});
