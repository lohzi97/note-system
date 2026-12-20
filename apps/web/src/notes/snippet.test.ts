import { describe, expect, it } from 'vitest';
import { noteSnippet } from './notes-store';

describe('noteSnippet', () => {
  it('skips leading property lines and keeps the heading text as the snippet', () => {
    const content = [
      '---',
      'title: Props',
      '---',
      'Archive: No',
      'Created: July 12, 2025 3:07 PM',
      'Last edited: July 13, 2025 4:05 AM',
      '',
      '# Heading',
      '',
      'Body **text**',
      '',
    ].join('\n');

    expect(noteSnippet(content)).toBe('Heading Body text');
  });

  it('skips property lines that directly follow the opening heading', () => {
    const content = [
      '---',
      'title: Legacy',
      '---',
      '# Heading',
      '',
      'Archive: No',
      'Date: 2025/07/12',
      '',
      'Some content',
      '',
    ].join('\n');

    expect(noteSnippet(content)).toBe('Heading Some content');
  });

  it('strips heading marks and collapses whitespace in ordinary notes', () => {
    expect(noteSnippet('---\ntitle: Plain\n---\n  #   Heading   here\n\n\nLine two\n')).toBe(
      'Heading here Line two',
    );
    expect(noteSnippet('Just a paragraph.\n')).toBe('Just a paragraph.');
  });

  it('trims the snippet to the existing maximum length', () => {
    const snippet = noteSnippet(`---\ntitle: Long\n---\n${'word '.repeat(80)}\n`);
    expect(snippet).toHaveLength(160);
  });
});
