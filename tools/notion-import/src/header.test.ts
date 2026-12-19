import { describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import { isValidTimeZone, parseNotionDateTime, parsePageText, serialisePage } from './header';

function frontmatterOf(content: string): Record<string, unknown> {
  const lines = content.split('\n');
  const closing = lines.indexOf('---', 1);
  const parsed: unknown = parseDocument(lines.slice(1, closing).join('\n')).toJS();
  return parsed as Record<string, unknown>;
}

describe('parseNotionDateTime', () => {
  it('converts Notion wall time to ISO 8601 with the zone offset', () => {
    expect(parseNotionDateTime('January 24, 2025 1:36 PM', 'Asia/Kuala_Lumpur')).toBe(
      '2025-01-24T13:36:00+08:00',
    );
    expect(parseNotionDateTime('March 9, 2026 11:25 AM', 'Asia/Kuala_Lumpur')).toBe(
      '2026-03-09T11:25:00+08:00',
    );
    expect(parseNotionDateTime('January 24, 2025 1:36 PM', 'America/New_York')).toBe(
      '2025-01-24T13:36:00-05:00',
    );
    expect(parseNotionDateTime('January 24, 2025 1:36 PM', 'Asia/Tokyo')).toBe(
      '2025-01-24T13:36:00+09:00',
    );
  });

  it('handles midnight and noon', () => {
    expect(parseNotionDateTime('January 24, 2025 12:05 AM', 'Asia/Kuala_Lumpur')).toBe(
      '2025-01-24T00:05:00+08:00',
    );
    expect(parseNotionDateTime('January 24, 2025 12:05 PM', 'Asia/Kuala_Lumpur')).toBe(
      '2025-01-24T12:05:00+08:00',
    );
  });

  it('rejects malformed or implausible dates', () => {
    expect(parseNotionDateTime('February 30, 2025 1:00 PM', 'Asia/Kuala_Lumpur')).toBeNull();
    expect(parseNotionDateTime('January 24, 2025 13:36 PM', 'Asia/Kuala_Lumpur')).toBeNull();
    expect(parseNotionDateTime('January 24, 2025 1:36', 'Asia/Kuala_Lumpur')).toBe(
      '2025-01-24T01:36:00+08:00',
    );
    expect(parseNotionDateTime('not a date', 'Asia/Kuala_Lumpur')).toBeNull();
    expect(parseNotionDateTime('January 24, 2025 1:36 PM', 'Not/AZone')).toBeNull();
  });

  it('validates time zones', () => {
    expect(isValidTimeZone('Asia/Kuala_Lumpur')).toBe(true);
    expect(isValidTimeZone('Not/AZone')).toBe(false);
  });
});

describe('parsePageText', () => {
  it('parses a complete Notion header into frontmatter and leaves the body', () => {
    const text = [
      '# FVM (Flutter Version Management)',
      '',
      'Created time: January 24, 2025 1:36 PM',
      'Last edited time: March 9, 2026 11:25 AM',
      'Tags: IT, flutter',
      '',
      'Body line 1',
      '# Heading',
      'tail',
      '',
    ].join('\n');

    const page = parsePageText(text, {
      fallbackTitle: 'Fallback From Filename',
      timeZone: 'Asia/Kuala_Lumpur',
    });

    expect(page.title).toBe('FVM (Flutter Version Management)');
    expect(page.warnings).toEqual([]);
    expect(page.frontmatter).toEqual({
      title: 'FVM (Flutter Version Management)',
      created: '2025-01-24T13:36:00+08:00',
      updated: '2026-03-09T11:25:00+08:00',
      tags: ['IT', 'flutter'],
      webResources: undefined,
      properties: undefined,
      extra: [],
    });
    expect(page.body).toBe('Body line 1\n# Heading\ntail');
  });

  it('serialises frontmatter in the canonical key order', () => {
    const page = parsePageText(
      [
        '# FVM (Flutter Version Management)',
        '',
        'Created time: January 24, 2025 1:36 PM',
        'Last edited time: March 9, 2026 11:25 AM',
        'Tags: IT, flutter',
        '',
        'Body line 1',
      ].join('\n'),
      { fallbackTitle: 'Fallback', timeZone: 'Asia/Kuala_Lumpur' },
    );

    expect(serialisePage(page.frontmatter, page.body)).toBe(
      [
        '---',
        'title: FVM (Flutter Version Management)',
        'created: 2025-01-24T13:36:00+08:00',
        'updated: 2026-03-09T11:25:00+08:00',
        'tags: [IT, flutter]',
        'source: notion',
        '---',
        '',
        'Body line 1',
        '',
      ].join('\n'),
    );
  });

  it('omits optional fields when the header does not carry them', () => {
    const page = parsePageText(
      ['# Beta', '', 'Last edited time: March 9, 2026 11:25 AM', '', 'Body of beta.', ''].join(
        '\n',
      ),
      { fallbackTitle: 'Beta', timeZone: 'Asia/Kuala_Lumpur' },
    );

    expect(page.frontmatter.created).toBeUndefined();
    expect(page.frontmatter.tags).toBeUndefined();
    expect(page.frontmatter.updated).toBe('2026-03-09T11:25:00+08:00');
    const serialised = serialisePage(page.frontmatter, page.body);
    expect(serialised).not.toContain('created:');
    expect(serialised).not.toContain('tags:');
    expect(frontmatterOf(serialised)).toEqual({
      title: 'Beta',
      updated: '2026-03-09T11:25:00+08:00',
      source: 'notion',
    });
  });

  it('accepts metadata lines in any order and without a blank line after the title', () => {
    const page = parsePageText(
      [
        '# Ordered',
        'Tags: one, two',
        'Last edited time: January 2, 2025 9:00 AM',
        'Created time: January 1, 2025 8:00 AM',
        '',
        'Body',
      ].join('\n'),
      { fallbackTitle: 'Ordered', timeZone: 'Asia/Kuala_Lumpur' },
    );

    expect(page.frontmatter.tags).toEqual(['one', 'two']);
    expect(page.frontmatter.created).toBe('2025-01-01T08:00:00+08:00');
    expect(page.frontmatter.updated).toBe('2025-01-02T09:00:00+08:00');
    expect(page.body).toBe('Body');
  });

  it('merges existing YAML frontmatter, keeps unknown keys, and drops id', () => {
    const text = [
      '---',
      'title: Old title',
      'created: 2000-01-01T00:00:00+08:00',
      'updated: 2001-01-01T00:00:00+08:00',
      'tags: [old]',
      'source: other',
      'id: 11111111-1111-1111-1111-111111111111',
      'aliases: [x]',
      'custom: 42',
      '---',
      '# New title',
      '',
      'Created time: January 24, 2025 1:36 PM',
      'Tags: IT, flutter',
      '',
      'Body',
    ].join('\n');

    const page = parsePageText(text, {
      fallbackTitle: 'Fallback',
      timeZone: 'Asia/Kuala_Lumpur',
    });

    expect(page.title).toBe('New title');
    expect(page.frontmatter.created).toBe('2025-01-24T13:36:00+08:00');
    expect(page.frontmatter.updated).toBe('2001-01-01T00:00:00+08:00');
    expect(page.frontmatter.tags).toEqual(['IT', 'flutter']);
    expect(page.frontmatter.extra).toEqual([
      ['aliases', ['x']],
      ['custom', 42],
    ]);
    expect(page.body).toBe('Body');

    const serialised = serialisePage(page.frontmatter, page.body);
    const keys = serialised
      .split('\n')
      .slice(1, serialised.split('\n').indexOf('---', 1))
      .filter((line) => /^[A-Za-z_][A-Za-z0-9_]*:/.test(line))
      .map((line) => line.slice(0, line.indexOf(':')));
    expect(keys).toEqual(['title', 'created', 'updated', 'tags', 'source', 'aliases', 'custom']);
    expect(serialised).not.toContain('id:');
    expect(serialised).toContain('source: notion');
  });

  it('moves Web Resources and other header properties into frontmatter', () => {
    const text = [
      '# Page with properties',
      '',
      'Created time: January 24, 2025 1:36 PM',
      'Web Resources: Some notes - https://example.com/a | more',
      'Status: Draft',
      'Tags: one',
      '',
      'Body',
    ].join('\n');

    const page = parsePageText(text, {
      fallbackTitle: 'Page with properties',
      timeZone: 'Asia/Kuala_Lumpur',
    });

    expect(page.frontmatter.webResources).toBe('Some notes - https://example.com/a | more');
    expect(page.frontmatter.properties).toEqual({ Status: 'Draft' });
    expect(page.body).toBe('Body');

    const serialised = serialisePage(page.frontmatter, page.body);
    const parsed = frontmatterOf(serialised);
    expect(parsed.web_resources).toBe('Some notes - https://example.com/a | more');
    expect(parsed.properties).toEqual({ Status: 'Draft' });
    expect(parsed.tags).toEqual(['one']);
  });

  it('keeps the whole file as body when no Notion metadata lines are present', () => {
    const text = [
      '# Heading in Body',
      '',
      'Archive: Yes',
      'Created: January 1, 2025 1:00 PM',
      'Last edited: January 2, 2025 1:00 PM',
      '',
      'Some content',
      '',
    ].join('\n');

    const page = parsePageText(text, {
      fallbackTitle: 'Fallback Title',
      timeZone: 'Asia/Kuala_Lumpur',
    });

    expect(page.title).toBe('Fallback Title');
    expect(page.frontmatter.title).toBe('Fallback Title');
    expect(page.frontmatter.created).toBeUndefined();
    expect(page.frontmatter.updated).toBeUndefined();
    expect(page.frontmatter.tags).toBeUndefined();
    expect(page.frontmatter.properties).toBeUndefined();
    expect(page.body).toBe(text.replace(/\n+$/, ''));

    const serialised = serialisePage(page.frontmatter, page.body);
    expect(serialised).toContain('\n# Heading in Body\n');
    expect(serialised).toContain('Archive: Yes');
  });

  it('warns and skips an implausible header date', () => {
    const page = parsePageText(
      [
        '# Bad date',
        '',
        'Created time: February 30, 2025 1:00 PM',
        'Last edited time: January 24, 2025 1:36 PM',
        '',
        'Body',
      ].join('\n'),
      { fallbackTitle: 'Bad date', timeZone: 'Asia/Kuala_Lumpur' },
    );

    expect(page.frontmatter.created).toBeUndefined();
    expect(page.frontmatter.updated).toBe('2025-01-24T13:36:00+08:00');
    expect(page.warnings).toHaveLength(1);
    expect(page.warnings[0]).toContain('Created time');
  });

  it('derives the title from the filename when the file has no header', () => {
    const page = parsePageText('Just a paragraph.\n\nMore text.\n', {
      fallbackTitle: 'From Filename',
      timeZone: 'Asia/Kuala_Lumpur',
    });

    expect(page.title).toBe('From Filename');
    expect(page.frontmatter.created).toBeUndefined();
    expect(page.body).toBe('Just a paragraph.\n\nMore text.');
  });

  it('normalises CRLF input and trims trailing blank lines from the body', () => {
    const page = parsePageText(
      '# CRLF\r\n\r\nCreated time: January 24, 2025 1:36 PM\r\n\r\nBody\r\n\r\n\r\n',
      { fallbackTitle: 'CRLF', timeZone: 'Asia/Kuala_Lumpur' },
    );

    expect(page.frontmatter.created).toBe('2025-01-24T13:36:00+08:00');
    expect(page.body).toBe('Body');
  });

  it('serialises an empty body without a trailing blank line', () => {
    const page = parsePageText('# Empty\n\nCreated time: January 24, 2025 1:36 PM\n', {
      fallbackTitle: 'Empty',
      timeZone: 'Asia/Kuala_Lumpur',
    });

    expect(page.body).toBe('');
    expect(serialisePage(page.frontmatter, page.body)).toBe(
      [
        '---',
        'title: Empty',
        'created: 2025-01-24T13:36:00+08:00',
        'source: notion',
        '---',
        '',
      ].join('\n'),
    );
  });
});
