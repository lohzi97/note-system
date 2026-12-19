import { describe, expect, it } from 'vitest';
import {
  decodeMarkdownTarget,
  encodeMarkdownTarget,
  relativeAssetLink,
  relativeVaultPath,
} from './links';

describe('asset links', () => {
  it('computes relative vault paths', () => {
    expect(relativeVaultPath('', 'attachments/2026/12/a.png')).toBe('attachments/2026/12/a.png');
    expect(relativeVaultPath('IT/FVM', 'attachments/2026/12/a.png')).toBe(
      '../../attachments/2026/12/a.png',
    );
    expect(relativeVaultPath('IT', 'IT/FVM/pic (1).png')).toBe('FVM/pic (1).png');
    expect(relativeVaultPath('Projects', 'Projects/note.md')).toBe('note.md');
  });

  it('encodes spaces and parentheses but keeps slashes', () => {
    expect(encodeMarkdownTarget('IT/FVM (Flutter)/img 1.png')).toBe(
      'IT/FVM%20%28Flutter%29/img%201.png',
    );
    expect(encodeMarkdownTarget('a/b/c.png')).toBe('a/b/c.png');
    expect(decodeMarkdownTarget('IT/FVM%20%28Flutter%29/img%201.png')).toBe(
      'IT/FVM (Flutter)/img 1.png',
    );
  });

  it('builds the link target for an upload relative to the note folder', () => {
    expect(
      relativeAssetLink('IT/FVM (Flutter Version Management).md', 'attachments/2026/12/x.png'),
    ).toBe('../attachments/2026/12/x.png');
    expect(relativeAssetLink('root.md', 'attachments/2026/12/my file (1).png')).toBe(
      'attachments/2026/12/my%20file%20%281%29.png',
    );
  });
});
