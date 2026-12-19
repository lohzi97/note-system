import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PathError,
  atomicWriteFile,
  normalizeRelativePath,
  resolveVaultPath,
  walkFiles,
} from './vault';

const roots: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'notes-vault-test-'));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  while (roots.length > 0) {
    const dir = roots.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe('resolveVaultPath', () => {
  const root = '/tmp/notes-vault-root';

  it('resolves nested relative paths inside the vault', () => {
    expect(resolveVaultPath(root, 'Projects/note-system.md')).toBe(
      '/tmp/notes-vault-root/Projects/note-system.md',
    );
    expect(resolveVaultPath(root, 'note.md')).toBe('/tmp/notes-vault-root/note.md');
  });

  it.each([
    ['parent segment', '../outside.md'],
    ['nested parent segment', 'Projects/../../outside.md'],
    ['traversal with more components', 'Projects/Sub/../../../etc/passwd'],
    ['parent segment', '..'],
    ['absolute path', '/etc/passwd'],
    ['backslash separator', 'Projects\\note.md'],
    ['empty segment in the middle', 'Projects//note.md'],
    ['empty segment at the end', 'Projects/'],
    ['current-directory segment', './note.md'],
    ['empty path', ''],
  ])('rejects %s (%j)', (_label, path) => {
    expect(() => resolveVaultPath(root, path)).toThrow(PathError);
  });

  it('accepts a file name that merely starts with dots', () => {
    expect(resolveVaultPath(root, '..notes.md')).toBe('/tmp/notes-vault-root/..notes.md');
  });

  it('rejects paths with oversized segments', () => {
    expect(() => resolveVaultPath(root, `${'a'.repeat(253)}.md`)).toThrow(PathError);
  });
});

describe('normalizeRelativePath', () => {
  it('NFC-normalises decomposed unicode', () => {
    expect(normalizeRelativePath('Notes/Cafe\u0301.md')).toBe('Notes/Caf\u00e9.md');
  });

  it('keeps already-composed paths unchanged', () => {
    expect(normalizeRelativePath('Notes/Caf\u00e9.md')).toBe('Notes/Caf\u00e9.md');
  });

  it('still rejects unsafe paths after normalisation', () => {
    expect(() => normalizeRelativePath('../Cafe\u0301.md')).toThrow(PathError);
  });
});

describe('atomicWriteFile', () => {
  it('creates parent directories and replaces the target atomically', () => {
    const root = tempDir();
    const target = join(root, 'Notes', 'a.md');
    atomicWriteFile(target, 'first');
    expect(readFileSync(target, 'utf8')).toBe('first');
    atomicWriteFile(target, 'second');
    expect(readFileSync(target, 'utf8')).toBe('second');
    expect(walkFiles(root)).toEqual(['Notes/a.md']);
  });

  it('leaves no temporary files behind', () => {
    const root = tempDir();
    atomicWriteFile(join(root, 'x.bin'), new Uint8Array([1, 2, 3]));
    expect(readFileSync(join(root, 'x.bin'))).toEqual(Buffer.from([1, 2, 3]));
    expect(walkFiles(root)).toEqual(['x.bin']);
  });
});

describe('walkFiles', () => {
  it('lists nested files sorted and skips dot entries and temp files', () => {
    const root = tempDir();
    atomicWriteFile(join(root, 'b.md'), 'b');
    atomicWriteFile(join(root, 'a', 'c.md'), 'c');
    atomicWriteFile(join(root, '.hidden', 'x.md'), 'x');
    writeFileSync(join(root, '.gitignore'), 'node_modules\n');
    writeFileSync(join(root, 'a', 'd.md.tmp-0123456789ab'), 'tmp');
    writeFileSync(join(root, 'a', 'image.png'), 'png');
    expect(walkFiles(root)).toEqual(['a/c.md', 'a/image.png', 'b.md']);
  });

  it('returns an empty list when the directory does not exist', () => {
    expect(walkFiles(join(tempDir(), 'missing'))).toEqual([]);
    expect(existsSync(join(tmpdir(), 'definitely-not-created-by-this-test'))).toBe(false);
  });
});
