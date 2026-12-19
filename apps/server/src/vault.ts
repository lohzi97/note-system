import { randomBytes } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { RelativePath } from '@notes/protocol';

export class PathError extends Error {}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

/** Validates a canonical vault-relative path as-is (no normalisation). */
export function validateRelativePath(relativePath: string): string {
  const parsed = RelativePath.safeParse(relativePath);
  if (!parsed.success) {
    throw new PathError(parsed.error.issues[0]?.message ?? 'invalid path');
  }
  return relativePath;
}

/** Validates a client-supplied path after NFC-normalising it. */
export function normalizeRelativePath(relativePath: string): string {
  return validateRelativePath(relativePath.normalize('NFC'));
}

/** Resolves a vault-relative path to an absolute path that is guaranteed to stay inside `root`. */
export function resolveVaultPath(root: string, relativePath: string): string {
  const validated = validateRelativePath(relativePath);
  const rootAbs = resolve(root);
  const target = resolve(rootAbs, ...validated.split('/'));
  const rel = relative(rootAbs, target);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new PathError('path escapes the vault');
  }
  return target;
}

/** Writes via `<target>.tmp-<random>` in the same directory and renames it into place. */
export function atomicWriteFile(target: string, data: string | Uint8Array): void {
  mkdirSync(dirname(target), { recursive: true });
  const temporary = `${target}.tmp-${randomBytes(6).toString('hex')}`;
  try {
    writeFileSync(temporary, data);
    renameSync(temporary, target);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      // The temporary file may not have been created.
    }
    throw error;
  }
}

export function readTextIfExists(target: string): string | undefined {
  try {
    return readFileSync(target, 'utf8');
  } catch (error) {
    if (isEnoent(error)) return undefined;
    throw error;
  }
}

export function readBytesIfExists(target: string): Buffer | undefined {
  try {
    return readFileSync(target);
  } catch (error) {
    if (isEnoent(error)) return undefined;
    throw error;
  }
}

export function unlinkIfExists(target: string): void {
  try {
    unlinkSync(target);
  } catch (error) {
    if (!isEnoent(error)) throw error;
  }
}

const TEMP_FILE_SUFFIX = /\.tmp-[0-9a-f]{12}$/;

/** Lists every regular file under `root` as a POSIX relative path, skipping dot entries and temp files. */
export function walkFiles(root: string): string[] {
  const files: string[] = [];
  const visit = (directory: string, prefix: string): void => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      if (isEnoent(error)) return;
      throw error;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        visit(join(directory, entry.name), relativePath);
      } else if (entry.isFile() && !TEMP_FILE_SUFFIX.test(entry.name)) {
        files.push(relativePath);
      }
    }
  };
  visit(root, '');
  return files.sort();
}
