import { describe, expect, it } from 'vitest';
import {
  dirname,
  joinVaultPath,
  notePathError,
  sanitizeFolderPath,
  sanitizeName,
  stem,
  uniquePath,
  withMarkdownExtension,
} from './paths';

describe('vault paths', () => {
  it('joins, splits and derives names', () => {
    expect(joinVaultPath('IT/', '/FVM', '', 'note.md')).toBe('IT/FVM/note.md');
    expect(joinVaultPath('', 'root.md')).toBe('root.md');
    expect(dirname('a.md')).toBe('');
    expect(dirname('a/b/c.md')).toBe('a/b');
    expect(stem('a/b/My Note.md')).toBe('My Note');
    expect(stem('a/b/My Note')).toBe('My Note');
    expect(withMarkdownExtension('Note')).toBe('Note.md');
    expect(withMarkdownExtension('Note.MD')).toBe('Note.MD');
  });

  it('sanitises names and folder paths', () => {
    expect(sanitizeName('  Hello/world  ')).toBe('Hello-world');
    expect(sanitizeName('..')).toBe('Untitled');
    expect(sanitizeName('a\nb')).toBe('ab');
    expect(sanitizeName('Trailing dots...')).toBe('Trailing dots');
    expect(sanitizeFolderPath(' Projects / 2026 / ')).toBe('Projects/2026');
    expect(sanitizeFolderPath('///')).toBe('');
  });

  it('picks unique Untitled paths inside a folder', () => {
    const existing = ['notes/Untitled.md', 'notes/Untitled 1.md'];
    expect(uniquePath(existing, 'notes')).toBe('notes/Untitled 2.md');
    expect(uniquePath(['Untitled.md'], '')).toBe('Untitled 1.md');
    expect(uniquePath([], 'Projects')).toBe('Projects/Untitled.md');
    expect(uniquePath([], 'Projects', 'Draft.md')).toBe('Projects/Draft.md');
  });

  it('validates note paths using the protocol RelativePath rules', () => {
    expect(notePathError('notes/hello.md')).toBeNull();
    expect(notePathError('/absolute.md')).not.toBeNull();
    expect(notePathError('notes/../escape.md')).not.toBeNull();
    expect(notePathError('notes\\windows.md')).not.toBeNull();
    expect(notePathError('notes/plain.txt')).toBe('note paths must end with .md');
  });
});
