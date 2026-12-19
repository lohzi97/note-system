import { dirname, join } from '@tauri-apps/api/path';
import { mkdir, remove, writeFile, writeTextFile } from '@tauri-apps/plugin-fs';
import { getDatabase } from '../storage/db';
import { isTauri } from './is-tauri';

export interface MirrorNote {
  path: string;
  content: string;
  /** Tombstones are removed from the mirror instead of being written. */
  deletedAt: string | null;
}

export interface MirrorAsset {
  path: string;
  hash: string;
  /** `null` until the bytes have been downloaded; such assets are skipped, not deleted. */
  blob: Blob | null;
}

export type MirrorWrite =
  | { path: string; kind: 'note'; hash: string; content: string }
  | { path: string; kind: 'asset'; hash: string; blob: Blob };

export interface MirrorPlan {
  write: MirrorWrite[];
  remove: string[];
}

export interface MirrorSource {
  notes(): Promise<MirrorNote[]>;
  assets(): Promise<MirrorAsset[]>;
}

export interface StartMirrorOptions {
  enabled: boolean;
  /** Absolute directory the vault is mirrored into. */
  dir: string;
  /** Registers a change listener; the mirror debounces sync passes after each notification. */
  subscribe?: (onChange: () => void) => () => void;
  source?: MirrorSource;
  debounceMs?: number;
  onError?: (message: string) => void;
}

export interface MirrorHandle {
  stop(): void;
  /** Runs one sync pass immediately. */
  sync(): Promise<void>;
}

/** Stable content hash used to skip unchanged notes between mirror passes. */
export function contentHash(content: string): string {
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < content.length; index += 1) {
    hash ^= BigInt(content.charCodeAt(index));
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * Decides which vault files the mirror must write or delete. Notes are tracked by a hash of
 * their content (so local edits show up immediately); assets by their content hash.
 */
export function planMirrorWrites(
  prevWritten: ReadonlyMap<string, string>,
  notes: readonly MirrorNote[],
  assets: readonly MirrorAsset[],
): MirrorPlan {
  const write: MirrorWrite[] = [];
  const remove: string[] = [];
  const targets = new Set<string>();

  for (const note of notes) {
    if (note.deletedAt !== null) continue;
    targets.add(note.path);
    const hash = contentHash(note.content);
    if (prevWritten.get(note.path) !== hash) {
      write.push({ path: note.path, kind: 'note', hash, content: note.content });
    }
  }
  for (const asset of assets) {
    if (targets.has(asset.path)) continue;
    targets.add(asset.path);
    if (asset.blob === null) continue;
    if (prevWritten.get(asset.path) !== asset.hash) {
      write.push({ path: asset.path, kind: 'asset', hash: asset.hash, blob: asset.blob });
    }
  }
  for (const path of prevWritten.keys()) {
    if (!targets.has(path)) remove.push(path);
  }

  write.sort((left, right) => left.path.localeCompare(right.path));
  remove.sort();
  return { write, remove };
}

/** Reads the mirror's source of truth straight from the local Dexie database. */
export function dexieMirrorSource(): MirrorSource {
  return {
    async notes(): Promise<MirrorNote[]> {
      const rows = await getDatabase().notes.toArray();
      return rows.map((row) => ({
        path: row.path,
        content: row.content,
        deletedAt: row.deletedAt,
      }));
    },
    async assets(): Promise<MirrorAsset[]> {
      const rows = await getDatabase().assets.toArray();
      return rows.map((row) => ({ path: row.path, hash: row.hash, blob: row.blob }));
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isNotFound(error: unknown): boolean {
  return /no such file|not found|os error (2|3)\b/i.test(errorMessage(error));
}

function vaultSegments(path: string): string[] | null {
  if (path === '' || path.startsWith('/') || path.includes('\\')) return null;
  const segments = path.split('/');
  const valid = segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..');
  return valid ? segments : null;
}

async function resolveMirrorPath(dir: string, path: string): Promise<string | null> {
  const segments = vaultSegments(path);
  if (segments === null) return null;
  return join(dir, ...segments);
}

/**
 * Mirrors notes and assets into a plain folder while enabled. Writes are debounced, unchanged
 * files are skipped and enabling starts from a clean slate so the folder matches the vault.
 */
export function startMirror(options: StartMirrorOptions): MirrorHandle {
  const { enabled, dir, subscribe, onError } = options;
  const debounceMs = options.debounceMs ?? 2000;
  const source = options.source ?? dexieMirrorSource();
  if (!enabled || dir === '' || !isTauri()) {
    return {
      stop(): void {
        // Nothing to stop outside the desktop shell.
      },
      sync: async (): Promise<void> => undefined,
    };
  }

  const written = new Map<string, string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let running: Promise<void> | null = null;
  let rerun = false;

  const report = (message: string): void => {
    onError?.(message);
  };

  const writeEntry = async (entry: MirrorWrite): Promise<void> => {
    const target = await resolveMirrorPath(dir, entry.path);
    if (target === null) throw new Error('invalid vault path');
    const parent = await dirname(target);
    await mkdir(parent, { recursive: true });
    if (entry.kind === 'note') {
      await writeTextFile(target, entry.content);
    } else {
      const bytes = new Uint8Array(await entry.blob.arrayBuffer());
      await writeFile(target, bytes);
    }
  };

  const runOnce = async (): Promise<void> => {
    const [notes, assets] = await Promise.all([source.notes(), source.assets()]);
    const plan = planMirrorWrites(written, notes, assets);
    for (const path of plan.remove) {
      if (stopped) return;
      const target = await resolveMirrorPath(dir, path);
      if (target === null) continue;
      try {
        await remove(target);
        written.delete(path);
      } catch (error) {
        written.delete(path);
        if (!isNotFound(error)) report(`could not remove ${path}: ${errorMessage(error)}`);
      }
    }
    for (const entry of plan.write) {
      if (stopped) return;
      try {
        await writeEntry(entry);
        written.set(entry.path, entry.hash);
      } catch (error) {
        report(`could not write ${entry.path}: ${errorMessage(error)}`);
      }
    }
  };

  const sync = async (): Promise<void> => {
    if (stopped) return;
    if (running) {
      rerun = true;
      await running;
      return;
    }
    const task = (async () => {
      do {
        rerun = false;
        await runOnce();
      } while (rerun && !stopped);
    })()
      .catch((error: unknown) => {
        report(errorMessage(error));
      })
      .finally(() => {
        running = null;
      });
    running = task;
    await task;
  };

  const schedule = (): void => {
    if (stopped) return;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void sync();
    }, debounceMs);
  };

  const unsubscribe = subscribe ? subscribe(schedule) : (): void => undefined;

  // Full write on enable: nothing counts as already mirrored, so every file is written again.
  written.clear();
  void sync();

  return {
    stop(): void {
      stopped = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      unsubscribe();
    },
    sync,
  };
}
