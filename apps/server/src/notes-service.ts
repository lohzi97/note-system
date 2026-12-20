import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { zipSync } from 'fflate';
import { ASSET_MIME_EXTENSIONS, mimeForPath } from './mime';
import type { Db, NoteRow, AssetRow, RevisionRow } from './db';
import {
  deriveTags,
  deriveTitle,
  frontmatterId,
  parseNote,
  parseTimestamp,
  withFrontmatterId,
  type ParsedNote,
} from './frontmatter';
import type {
  AckMessage,
  Asset,
  BootstrapResponse,
  ChangeMessage,
  ConflictMessage,
  ErrorMessage,
  Note,
  NoteSummary,
} from '@notes/protocol';
import {
  Asset as AssetSchema,
  Note as NoteSchema,
  NoteSummary as NoteSummarySchema,
} from '@notes/protocol';
import { EMPTY_SHA256, sha256Hex } from './hashing';
import {
  atomicWriteFile,
  normalizeRelativePath,
  readTextIfExists,
  resolveVaultPath,
  unlinkIfExists,
  validateRelativePath,
  walkFiles,
} from './vault';

export const MAX_ASSET_BYTES = 25 * 1024 * 1024;
export const TOMBSTONE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface NotesServiceOptions {
  db: Db;
  dataDir: string;
  now?: () => Date;
}

export interface PutInput {
  id: string;
  path: string;
  content: string;
  baseRev: number;
  hash: string;
}

export type PutResult =
  | { kind: 'ack'; ack: AckMessage; change?: ChangeMessage }
  | { kind: 'conflict'; conflict: ConflictMessage; change: ChangeMessage }
  | { kind: 'error'; error: ErrorMessage };

export type DeleteResult =
  { kind: 'ack'; ack: AckMessage; change?: ChangeMessage } | { kind: 'error'; error: ErrorMessage };

export interface CreateAssetInput {
  data: Uint8Array;
  mime: string;
  path?: string;
}

export type CreateAssetResult =
  | { kind: 'ok'; asset: Asset; created: boolean }
  | { kind: 'error'; status: 400 | 409 | 413 | 415; message: string };

export interface RebuildSummary {
  notesScanned: number;
  notesCreated: number;
  notesUpdated: number;
  notesUnchanged: number;
  tombstones: number;
  assetsIndexed: number;
  assetsRemoved: number;
  frontmatterRewritten: number;
  skipped: { path: string; reason: string }[];
}

export interface PurgeResult {
  purgedNotes: number;
  minRetainedRev: number;
}

/** One entry in a note's revision history; the API lists them newest first. */
export interface RevisionSummary {
  rev: number;
  hash: string;
  size: number;
  changedAt: string;
}

export interface NoteHistory {
  note: NoteSummary;
  revisions: RevisionSummary[];
}

export interface RevisionDetail extends RevisionSummary {
  content: string;
}

/** The vault as a zip archive (markdown + assets, vault-relative paths). */
export interface VaultExport {
  filename: string;
  data: Uint8Array;
}

class ServiceError extends Error {}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorResult(
  id: string | undefined,
  message: string,
): { kind: 'error'; error: ErrorMessage } {
  return {
    kind: 'error',
    error: id === undefined ? { t: 'error', message } : { t: 'error', id, message },
  };
}

function toSummary(row: NoteRow): NoteSummary {
  return NoteSummarySchema.parse({
    id: row.id,
    path: row.path,
    title: row.title,
    rev: row.rev,
    hash: row.hash,
    size: row.size,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  });
}

function toAsset(row: AssetRow): Asset {
  return AssetSchema.parse({
    id: row.id,
    path: row.path,
    hash: row.hash,
    size: row.size,
    mime: row.mime,
  });
}

function toRevisionSummary(row: RevisionRow): RevisionSummary {
  return {
    rev: row.rev,
    hash: row.hash,
    size: row.size,
    changedAt: row.changed_at,
  };
}

interface DiskNote {
  id: string;
  path: string;
  content: string;
  hash: string;
  size: number;
  title: string;
  createdAt: string;
  updatedAt: string;
  tags: string;
}

export class NotesService {
  private readonly db: Db;
  private readonly dataDir: string;
  private readonly vaultDir: string;
  private readonly blobsDir: string;
  private readonly now: () => Date;

  constructor(options: NotesServiceOptions) {
    this.db = options.db;
    this.dataDir = options.dataDir;
    this.vaultDir = join(options.dataDir, 'vault');
    this.blobsDir = join(options.dataDir, 'blobs');
    this.now = options.now ?? (() => new Date());
  }

  // ---------------------------------------------------------------------------
  // Notes

  put(input: PutInput): PutResult {
    let relPath: string;
    try {
      relPath = normalizeRelativePath(input.path);
    } catch (error) {
      return errorResult(input.id, errorMessage(error));
    }
    if (!relPath.toLowerCase().endsWith('.md')) {
      return errorResult(input.id, 'note paths must end with .md');
    }

    const declaredHash = sha256Hex(input.content);
    if (declaredHash !== input.hash.toLowerCase()) {
      return errorResult(input.id, 'hash mismatch: content does not match the declared sha-256');
    }

    let parsed: ParsedNote;
    try {
      parsed = parseNote(input.content);
    } catch (error) {
      return errorResult(input.id, `invalid note content: ${errorMessage(error)}`);
    }

    const frontmatterNoteId = frontmatterId(parsed.frontmatter);
    if (frontmatterNoteId !== undefined && frontmatterNoteId !== input.id) {
      return errorResult(input.id, 'frontmatter id does not match the note id');
    }

    // Safety net: always persist the identity in the file, and tell the client when we rewrote it.
    const rewritten = frontmatterNoteId === undefined;
    let finalContent = input.content;
    if (rewritten) {
      finalContent = withFrontmatterId(parsed.frontmatter, parsed.body, input.id);
      parsed = parseNote(finalContent);
    }
    const finalHash = rewritten ? sha256Hex(finalContent) : declaredHash;

    try {
      return this.db.transaction((): PutResult => {
        const now = this.now().toISOString();
        const note = this.db.prepare('SELECT * FROM notes WHERE id = ?').get(input.id) as
          NoteRow | undefined;

        // Re-saving identical content at the same path is a no-op, whatever the baseRev says.
        if (note && note.deleted_at === null && note.path === relPath && note.hash === finalHash) {
          const ack: AckMessage = {
            t: 'ack',
            id: input.id,
            rev: note.rev,
            hash: finalHash,
            ...(rewritten ? { content: finalContent } : {}),
          };
          return { kind: 'ack', ack };
        }

        if (note && input.baseRev !== note.rev) {
          return this.createConflict(note, parsed, relPath, now);
        }

        if (!note && input.baseRev !== 0) {
          return errorResult(input.id, 'unknown note: baseRev must be 0 to create a note');
        }

        const occupying = this.db
          .prepare('SELECT * FROM notes WHERE path = ? AND deleted_at IS NULL')
          .get(relPath) as NoteRow | undefined;
        if (occupying && occupying.id !== input.id) {
          return errorResult(input.id, `path is already used by another note: ${relPath}`);
        }

        const title = deriveTitle(parsed.frontmatter, parsed.body, relPath);
        const createdAt = parseTimestamp(parsed.frontmatter.created) ?? note?.created_at ?? now;
        const updatedAt = parseTimestamp(parsed.frontmatter.updated) ?? now;
        const tags = JSON.stringify(deriveTags(parsed.frontmatter));
        const size = Buffer.byteLength(finalContent, 'utf8');
        const rev = this.nextRev();

        try {
          atomicWriteFile(resolveVaultPath(this.vaultDir, relPath), finalContent);
          if (note && note.deleted_at === null && note.path !== relPath) {
            unlinkIfExists(resolveVaultPath(this.vaultDir, note.path));
          }
        } catch (error) {
          throw new ServiceError(`failed to write note file: ${errorMessage(error)}`);
        }

        if (note) {
          this.db
            .prepare(
              `UPDATE notes
                  SET path = @path, title = @title, rev = @rev, hash = @hash, size = @size,
                      created_at = @created_at, updated_at = @updated_at, deleted_at = NULL, tags = @tags
                WHERE id = @id`,
            )
            .run({
              id: input.id,
              path: relPath,
              title,
              rev,
              hash: finalHash,
              size,
              created_at: createdAt,
              updated_at: updatedAt,
              tags,
            });
        } else {
          this.db
            .prepare(
              `INSERT INTO notes
                 (id, path, title, rev, hash, size, created_at, updated_at, deleted_at, tags)
               VALUES
                 (@id, @path, @title, @rev, @hash, @size, @created_at, @updated_at, NULL, @tags)`,
            )
            .run({
              id: input.id,
              path: relPath,
              title,
              rev,
              hash: finalHash,
              size,
              created_at: createdAt,
              updated_at: updatedAt,
              tags,
            });
        }
        this.recordRevision(input.id, rev, finalHash, size, finalContent, now, 'put');

        const row = this.db.prepare('SELECT * FROM notes WHERE id = ?').get(input.id) as NoteRow;
        const change: ChangeMessage = {
          t: 'change',
          note: { ...toSummary(row), content: finalContent },
        };
        const ack: AckMessage = {
          t: 'ack',
          id: input.id,
          rev,
          hash: finalHash,
          ...(rewritten ? { content: finalContent } : {}),
        };
        return { kind: 'ack', ack, change };
      })();
    } catch (error) {
      if (error instanceof ServiceError) return errorResult(input.id, error.message);
      throw error;
    }
  }

  delete(id: string, baseRev: number): DeleteResult {
    try {
      return this.db.transaction((): DeleteResult => {
        const note = this.db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as
          NoteRow | undefined;
        if (!note) return errorResult(id, 'note not found');

        if (note.deleted_at !== null) {
          if (baseRev !== note.rev) {
            return errorResult(id, `stale baseRev: current rev is ${note.rev}`);
          }
          return { kind: 'ack', ack: { t: 'ack', id, rev: note.rev, hash: note.hash } };
        }
        if (baseRev !== note.rev) {
          return errorResult(id, `stale baseRev: current rev is ${note.rev}`);
        }

        const now = this.now().toISOString();
        const rev = this.nextRev();
        try {
          unlinkIfExists(resolveVaultPath(this.vaultDir, note.path));
        } catch (error) {
          throw new ServiceError(`failed to remove note file: ${errorMessage(error)}`);
        }
        this.db
          .prepare(
            `UPDATE notes
                SET rev = @rev, hash = @hash, size = 0, updated_at = @updated_at, deleted_at = @deleted_at
              WHERE id = @id`,
          )
          .run({ id, rev, hash: EMPTY_SHA256, updated_at: now, deleted_at: now });
        this.recordRevision(id, rev, EMPTY_SHA256, 0, '', now, 'delete');

        const row = this.db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as NoteRow;
        const change: ChangeMessage = { t: 'change', note: { ...toSummary(row), content: '' } };
        return { kind: 'ack', ack: { t: 'ack', id, rev, hash: EMPTY_SHA256 }, change };
      })();
    } catch (error) {
      if (error instanceof ServiceError) return errorResult(id, error.message);
      throw error;
    }
  }

  /** Current snapshots of every note whose rev is greater than `since`, ascending by rev. */
  replay(since: number): Note[] | null {
    if (!this.isValidSince(since)) return null;
    const rows = this.db
      .prepare('SELECT * FROM notes WHERE rev > ? ORDER BY rev ASC')
      .all(since) as NoteRow[];
    return rows.map((row) => this.toNote(row));
  }

  bootstrap(since?: number): BootstrapResponse {
    const serverRev = this.currentRev();
    const assets = this.listAssets();
    const reset = since !== undefined && !this.isValidSince(since);

    if (since !== undefined && !reset) {
      const rows = this.db
        .prepare('SELECT * FROM notes WHERE rev > ? ORDER BY rev ASC')
        .all(since) as NoteRow[];
      const notes: Note[] = [];
      const tombstones: NoteSummary[] = [];
      for (const row of rows) {
        if (row.deleted_at === null) notes.push(this.toNote(row));
        else tombstones.push(toSummary(row));
      }
      return { serverRev, notes, tombstones, assets };
    }

    const rows = this.db.prepare('SELECT * FROM notes ORDER BY path ASC').all() as NoteRow[];
    const notes: Note[] = [];
    const tombstones: NoteSummary[] = [];
    for (const row of rows) {
      if (row.deleted_at === null) notes.push(this.toNote(row));
      else tombstones.push(toSummary(row));
    }
    return { serverRev, ...(reset ? { reset: true } : {}), notes, tombstones, assets };
  }

  currentRev(): number {
    return this.metaInt('rev');
  }

  minRetainedRev(): number {
    return this.metaInt('minRetainedRev');
  }

  private isValidSince(since: number): boolean {
    return since >= this.minRetainedRev() && since <= this.currentRev();
  }

  private toNote(row: NoteRow): Note {
    return NoteSchema.parse({ ...toSummary(row), content: this.readContent(row) });
  }

  private readContent(row: NoteRow): string {
    if (row.deleted_at !== null) return '';
    return readTextIfExists(resolveVaultPath(this.vaultDir, row.path)) ?? '';
  }

  private uniqueConflictPath(clientPath: string, now: string): string {
    const directory = posix.dirname(clientPath);
    const basename = posix.basename(clientPath);
    const stem = basename.toLowerCase().endsWith('.md') ? basename.slice(0, -3) : basename;
    const stamp = now.slice(0, 16).replace('T', ' ').replace(':', '-');
    for (let n = 1; ; n += 1) {
      const name =
        n === 1 ? `${stem} (conflict ${stamp}).md` : `${stem} (conflict ${stamp}) ${n}.md`;
      const candidate = directory === '.' ? name : `${directory}/${name}`;
      const occupiedOnDisk = existsSync(resolveVaultPath(this.vaultDir, candidate));
      const occupiedInDb = this.db
        .prepare('SELECT 1 FROM notes WHERE path = ? AND deleted_at IS NULL')
        .get(candidate);
      if (!occupiedOnDisk && !occupiedInDb) return candidate;
    }
  }

  private createConflict(
    serverNote: NoteRow,
    clientParsed: ParsedNote,
    clientPath: string,
    now: string,
  ): PutResult {
    const conflictId = randomUUID();
    const conflictPath = this.uniqueConflictPath(clientPath, now);
    const content = withFrontmatterId(clientParsed.frontmatter, clientParsed.body, conflictId);
    const hash = sha256Hex(content);
    const size = Buffer.byteLength(content, 'utf8');
    const title = deriveTitle(clientParsed.frontmatter, clientParsed.body, conflictPath);
    const createdAt = parseTimestamp(clientParsed.frontmatter.created) ?? now;
    const updatedAt = parseTimestamp(clientParsed.frontmatter.updated) ?? now;
    const tags = JSON.stringify(deriveTags(clientParsed.frontmatter));
    const rev = this.nextRev();

    try {
      atomicWriteFile(resolveVaultPath(this.vaultDir, conflictPath), content);
    } catch (error) {
      throw new ServiceError(`failed to write conflict copy: ${errorMessage(error)}`);
    }
    this.db
      .prepare(
        `INSERT INTO notes
           (id, path, title, rev, hash, size, created_at, updated_at, deleted_at, tags)
         VALUES
           (@id, @path, @title, @rev, @hash, @size, @created_at, @updated_at, NULL, @tags)`,
      )
      .run({
        id: conflictId,
        path: conflictPath,
        title,
        rev,
        hash,
        size,
        created_at: createdAt,
        updated_at: updatedAt,
        tags,
      });
    this.recordRevision(conflictId, rev, hash, size, content, now, 'conflict');

    const conflictRow = this.db
      .prepare('SELECT * FROM notes WHERE id = ?')
      .get(conflictId) as NoteRow;
    const change: ChangeMessage = {
      t: 'change',
      note: { ...toSummary(conflictRow), content },
    };
    const conflict: ConflictMessage = {
      t: 'conflict',
      id: serverNote.id,
      rev: serverNote.rev,
      serverNote: this.toNote(serverNote),
      conflict: { id: conflictId, path: conflictPath },
    };
    return { kind: 'conflict', conflict, change };
  }

  // ---------------------------------------------------------------------------
  // History, export and meta

  /** The note's revisions, newest first (the current revision is always the first entry). */
  noteHistory(id: string): NoteHistory | null {
    const row = this.db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as NoteRow | undefined;
    if (!row) return null;
    const rows = this.db
      .prepare('SELECT * FROM revisions WHERE note_id = ? ORDER BY rev DESC')
      .all(id) as RevisionRow[];
    return { note: toSummary(row), revisions: rows.map(toRevisionSummary) };
  }

  /** The stored blob of one revision, or null when the note, revision or blob is gone. */
  noteRevision(id: string, rev: number): RevisionDetail | null {
    const note = this.db.prepare('SELECT 1 FROM notes WHERE id = ?').get(id);
    if (!note) return null;
    const row = this.db
      .prepare('SELECT * FROM revisions WHERE note_id = ? AND rev = ?')
      .get(id, rev) as RevisionRow | undefined;
    if (!row) return null;
    const content = readTextIfExists(join(this.blobsDir, row.hash));
    if (content === undefined) return null;
    return { ...toRevisionSummary(row), content };
  }

  /** Zips every file in the vault (markdown + assets); the index and blobs live outside it. */
  exportVault(): VaultExport {
    const entries: Record<string, Uint8Array> = {};
    for (const relPath of walkFiles(this.vaultDir)) {
      entries[relPath] = new Uint8Array(readFileSync(join(this.vaultDir, relPath)));
    }
    const data = zipSync(entries);
    const date = this.now().toISOString().slice(0, 10);
    return { filename: `notes-vault-${date}.zip`, data };
  }

  private metaInt(key: string): number {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
      { value: string } | undefined;
    return Number(row?.value ?? '0');
  }

  private setMeta(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(key, value);
  }

  private nextRev(): number {
    const rev = this.metaInt('rev') + 1;
    this.setMeta('rev', String(rev));
    return rev;
  }

  private recordRevision(
    noteId: string,
    rev: number,
    hash: string,
    size: number,
    content: string,
    changedAt: string,
    kind: string,
  ): void {
    this.storeBlob(hash, content);
    this.db
      .prepare(
        'INSERT INTO revisions (note_id, rev, hash, size, changed_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(noteId, rev, hash, size, changedAt);
    this.db
      .prepare('INSERT INTO changes (rev, note_id, kind) VALUES (?, ?, ?)')
      .run(rev, noteId, kind);
  }

  private storeBlob(hash: string, content: string): void {
    const blobPath = join(this.blobsDir, hash);
    if (existsSync(blobPath)) return;
    try {
      atomicWriteFile(blobPath, content);
    } catch (error) {
      throw new ServiceError(`failed to store revision blob: ${errorMessage(error)}`);
    }
  }

  // ---------------------------------------------------------------------------
  // Assets

  createAsset(input: CreateAssetInput): CreateAssetResult {
    const mime = input.mime.toLowerCase();
    const extension = ASSET_MIME_EXTENSIONS[mime];
    if (extension === undefined) {
      return {
        kind: 'error',
        status: 415,
        message: `unsupported media type: ${input.mime || 'unknown'}`,
      };
    }
    if (input.data.byteLength > MAX_ASSET_BYTES) {
      return { kind: 'error', status: 413, message: 'asset exceeds the 25 MB limit' };
    }

    let relPath: string;
    if (input.path !== undefined) {
      try {
        relPath = normalizeRelativePath(input.path);
      } catch (error) {
        return { kind: 'error', status: 400, message: errorMessage(error) };
      }
      if (relPath.toLowerCase().endsWith('.md')) {
        return { kind: 'error', status: 400, message: 'assets cannot use the .md extension' };
      }
    } else {
      const now = this.now();
      const year = String(now.getUTCFullYear());
      const month = String(now.getUTCMonth() + 1).padStart(2, '0');
      relPath = `attachments/${year}/${month}/${randomUUID()}.${extension}`;
    }

    const hash = sha256Hex(input.data);
    const size = input.data.byteLength;
    return this.db.transaction((): CreateAssetResult => {
      const noteAtPath = this.db
        .prepare('SELECT 1 FROM notes WHERE path = ? AND deleted_at IS NULL')
        .get(relPath);
      if (noteAtPath) {
        return { kind: 'error', status: 409, message: 'path is already used by a note' };
      }
      const absolutePath = resolveVaultPath(this.vaultDir, relPath);
      if (existsSync(absolutePath)) {
        return { kind: 'error', status: 409, message: 'path already exists' };
      }
      const existing = this.db.prepare('SELECT * FROM assets WHERE path = ?').get(relPath) as
        AssetRow | undefined;
      const id = existing?.id ?? randomUUID();
      atomicWriteFile(absolutePath, input.data);
      this.db
        .prepare(
          `INSERT INTO assets (id, path, hash, size, mime) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(path) DO UPDATE
             SET id = excluded.id, hash = excluded.hash, size = excluded.size, mime = excluded.mime`,
        )
        .run(id, relPath, hash, size, mime);
      const row = this.db.prepare('SELECT * FROM assets WHERE path = ?').get(relPath) as AssetRow;
      return { kind: 'ok', asset: toAsset(row), created: true };
    })();
  }

  findAsset(relativePath: string): AssetRow | undefined {
    const validated = validateRelativePath(relativePath);
    const lookup = (path: string): AssetRow | undefined =>
      this.db.prepare('SELECT * FROM assets WHERE path = ?').get(path) as AssetRow | undefined;
    const direct = lookup(validated);
    if (direct) return direct;
    const normalized = validated.normalize('NFC');
    return normalized === validated ? undefined : lookup(normalized);
  }

  assetFilePath(relativePath: string): string {
    return resolveVaultPath(this.vaultDir, relativePath);
  }

  listAssets(): Asset[] {
    const rows = this.db.prepare('SELECT * FROM assets ORDER BY path ASC').all() as AssetRow[];
    return rows.map(toAsset);
  }

  // ---------------------------------------------------------------------------
  // Rebuild and purge

  /**
   * Reconciles the SQLite index with the files on disk. The vault is canonical: new files are
   * registered (and get a frontmatter id if they lack one), changed files get a new revision,
   * notes whose file vanished become tombstones, and non-markdown files are indexed as assets.
   */
  rebuildIndex(): RebuildSummary {
    const summary: RebuildSummary = {
      notesScanned: 0,
      notesCreated: 0,
      notesUpdated: 0,
      notesUnchanged: 0,
      tombstones: 0,
      assetsIndexed: 0,
      assetsRemoved: 0,
      frontmatterRewritten: 0,
      skipped: [],
    };

    const run = this.db.transaction((): void => {
      const now = this.now().toISOString();
      const files = walkFiles(this.vaultDir);
      const markdownFiles: string[] = [];
      const otherFiles: string[] = [];
      for (const file of files) {
        try {
          validateRelativePath(file);
        } catch (error) {
          summary.skipped.push({ path: file, reason: errorMessage(error) });
          continue;
        }
        if (file.toLowerCase().endsWith('.md')) markdownFiles.push(file);
        else otherFiles.push(file);
      }

      const rows = this.db.prepare('SELECT * FROM notes').all() as NoteRow[];
      const rowById = new Map(rows.map((row) => [row.id, row]));
      // Preferred id for a path with no frontmatter id: the active row, else the newest revision.
      const idByPath = new Map<string, string>();
      const preferred = [...rows].sort((a, b) => {
        const aActive = a.deleted_at === null ? 1 : 0;
        const bActive = b.deleted_at === null ? 1 : 0;
        if (aActive !== bActive) return bActive - aActive;
        return b.rev - a.rev;
      });
      for (const row of preferred) {
        if (!idByPath.has(row.path)) idByPath.set(row.path, row.id);
      }

      const claimedIds = new Set<string>();
      const diskNotes: DiskNote[] = [];
      for (const relPath of markdownFiles) {
        summary.notesScanned += 1;
        const absolutePath = resolveVaultPath(this.vaultDir, relPath);
        let text: string;
        let mtimeIso: string;
        try {
          text = readFileSync(absolutePath, 'utf8');
          mtimeIso = statSync(absolutePath).mtime.toISOString();
        } catch (error) {
          summary.skipped.push({ path: relPath, reason: errorMessage(error) });
          continue;
        }
        let parsed: ParsedNote;
        try {
          parsed = parseNote(text);
        } catch (error) {
          summary.skipped.push({ path: relPath, reason: errorMessage(error) });
          continue;
        }

        const declaredId = frontmatterId(parsed.frontmatter);
        let id: string;
        if (declaredId !== undefined && !claimedIds.has(declaredId)) {
          id = declaredId;
        } else {
          const knownId = idByPath.get(relPath);
          id = knownId !== undefined && !claimedIds.has(knownId) ? knownId : randomUUID();
        }

        let content = text;
        if (declaredId !== id) {
          content = withFrontmatterId(parsed.frontmatter, parsed.body, id);
          try {
            atomicWriteFile(absolutePath, content);
          } catch (error) {
            summary.skipped.push({ path: relPath, reason: errorMessage(error) });
            continue;
          }
          parsed = parseNote(content);
          summary.frontmatterRewritten += 1;
        }
        claimedIds.add(id);

        const existing = rowById.get(id);
        diskNotes.push({
          id,
          path: relPath,
          content,
          hash: sha256Hex(content),
          size: Buffer.byteLength(content, 'utf8'),
          title: deriveTitle(parsed.frontmatter, parsed.body, relPath),
          createdAt: parseTimestamp(parsed.frontmatter.created) ?? existing?.created_at ?? mtimeIso,
          updatedAt: parseTimestamp(parsed.frontmatter.updated) ?? mtimeIso,
          tags: JSON.stringify(deriveTags(parsed.frontmatter)),
        });
      }

      const tombstone = this.db.prepare(
        `UPDATE notes
            SET rev = @rev, hash = @hash, size = 0, updated_at = @updated_at, deleted_at = @deleted_at
          WHERE id = @id`,
      );
      const diskIds = new Set(diskNotes.map((note) => note.id));
      for (const row of rows) {
        if (row.deleted_at !== null || diskIds.has(row.id)) continue;
        const rev = this.nextRev();
        tombstone.run({
          id: row.id,
          rev,
          hash: EMPTY_SHA256,
          updated_at: now,
          deleted_at: now,
        });
        this.recordRevision(row.id, rev, EMPTY_SHA256, 0, '', now, 'rebuild');
        summary.tombstones += 1;
      }

      const updateBuiltNote = this.db.prepare(
        `UPDATE notes
            SET path = @path, title = @title, rev = @rev, hash = @hash, size = @size,
                created_at = @created_at, updated_at = @updated_at, deleted_at = NULL, tags = @tags
          WHERE id = @id`,
      );
      const insertBuiltNote = this.db.prepare(
        `INSERT INTO notes
           (id, path, title, rev, hash, size, created_at, updated_at, deleted_at, tags)
         VALUES
           (@id, @path, @title, @rev, @hash, @size, @created_at, @updated_at, NULL, @tags)`,
      );
      for (const disk of diskNotes) {
        const existing = rowById.get(disk.id);
        if (
          existing &&
          existing.deleted_at === null &&
          existing.path === disk.path &&
          existing.hash === disk.hash &&
          existing.size === disk.size
        ) {
          summary.notesUnchanged += 1;
          continue;
        }
        const rev = this.nextRev();
        const params = {
          id: disk.id,
          path: disk.path,
          title: disk.title,
          rev,
          hash: disk.hash,
          size: disk.size,
          created_at: disk.createdAt,
          updated_at: disk.updatedAt,
          tags: disk.tags,
        };
        if (existing) {
          updateBuiltNote.run(params);
          summary.notesUpdated += 1;
        } else {
          insertBuiltNote.run(params);
          summary.notesCreated += 1;
        }
        this.recordRevision(disk.id, rev, disk.hash, disk.size, disk.content, now, 'rebuild');
      }

      const assetRows = this.db.prepare('SELECT * FROM assets').all() as AssetRow[];
      const assetByPath = new Map(assetRows.map((row) => [row.path, row]));
      const diskAssetPaths = new Set<string>();
      for (const relPath of otherFiles) {
        diskAssetPaths.add(relPath);
        let data: Buffer;
        try {
          data = readFileSync(resolveVaultPath(this.vaultDir, relPath));
        } catch (error) {
          summary.skipped.push({ path: relPath, reason: errorMessage(error) });
          continue;
        }
        const hash = sha256Hex(data);
        const size = data.byteLength;
        const mime = mimeForPath(relPath);
        const existing = assetByPath.get(relPath);
        if (existing) {
          if (existing.hash !== hash || existing.size !== size || existing.mime !== mime) {
            this.db
              .prepare('UPDATE assets SET hash = ?, size = ?, mime = ? WHERE path = ?')
              .run(hash, size, mime, relPath);
          }
        } else {
          this.db
            .prepare('INSERT INTO assets (id, path, hash, size, mime) VALUES (?, ?, ?, ?, ?)')
            .run(randomUUID(), relPath, hash, size, mime);
        }
        summary.assetsIndexed += 1;
      }
      for (const row of assetRows) {
        if (diskAssetPaths.has(row.path)) continue;
        this.db.prepare('DELETE FROM assets WHERE path = ?').run(row.path);
        summary.assetsRemoved += 1;
      }
    });

    run();
    return summary;
  }

  /** Removes tombstones older than 30 days. Rows are never hard-deleted anywhere else. */
  purge(now: Date = this.now()): PurgeResult {
    const cutoff = new Date(now.getTime() - TOMBSTONE_RETENTION_MS).toISOString();
    return this.db.transaction((): PurgeResult => {
      const rows = this.db
        .prepare('SELECT * FROM notes WHERE deleted_at IS NOT NULL AND deleted_at < ?')
        .all(cutoff) as NoteRow[];
      let highestPurgedRev = 0;
      for (const row of rows) {
        this.db.prepare('DELETE FROM revisions WHERE note_id = ?').run(row.id);
        this.db.prepare('DELETE FROM changes WHERE note_id = ?').run(row.id);
        this.db.prepare('DELETE FROM notes WHERE id = ?').run(row.id);
        highestPurgedRev = Math.max(highestPurgedRev, row.rev);
      }
      const minRetainedRev = Math.max(this.minRetainedRev(), highestPurgedRev);
      if (minRetainedRev !== this.minRetainedRev()) {
        this.setMeta('minRetainedRev', String(minRetainedRev));
      }
      return { purgedNotes: rows.length, minRetainedRev };
    })();
  }

  // ---------------------------------------------------------------------------
  // Health

  /** Readiness: the data directory is writable and the index database answers a query. */
  isReady(): boolean {
    try {
      const probe = join(this.dataDir, `.readyz-${process.pid}-${randomBytes(6).toString('hex')}`);
      writeFileSync(probe, '');
      unlinkSync(probe);
      if (!statSync(this.vaultDir).isDirectory()) return false;
      this.db.prepare("SELECT value FROM meta WHERE key = 'rev'").get();
      return true;
    } catch {
      return false;
    }
  }
}
