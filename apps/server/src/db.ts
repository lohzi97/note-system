import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type Db = Database.Database;

export interface NoteRow {
  id: string;
  path: string;
  title: string;
  rev: number;
  hash: string;
  size: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  tags: string;
}

export interface RevisionRow {
  note_id: string;
  rev: number;
  hash: string;
  size: number;
  changed_at: string;
}

export interface ChangeRow {
  seq: number;
  rev: number;
  note_id: string;
  kind: string;
}

export interface AssetRow {
  id: string;
  path: string;
  hash: string;
  size: number;
  mime: string;
}

// Indexed by PRAGMA user_version; append new migrations, never edit shipped ones.
const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  INSERT INTO meta (key, value) VALUES ('rev', '0'), ('minRetainedRev', '0');

  CREATE TABLE notes (
    id TEXT PRIMARY KEY,
    path TEXT NOT NULL,
    title TEXT NOT NULL,
    rev INTEGER NOT NULL,
    hash TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    tags TEXT NOT NULL DEFAULT '[]'
  );
  CREATE INDEX notes_path_idx ON notes (path);
  CREATE UNIQUE INDEX notes_rev_idx ON notes (rev);

  CREATE TABLE revisions (
    note_id TEXT NOT NULL,
    rev INTEGER NOT NULL,
    hash TEXT NOT NULL,
    size INTEGER NOT NULL,
    changed_at TEXT NOT NULL,
    PRIMARY KEY (note_id, rev)
  );
  CREATE UNIQUE INDEX revisions_rev_idx ON revisions (rev);

  CREATE TABLE changes (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    rev INTEGER NOT NULL,
    note_id TEXT NOT NULL,
    kind TEXT NOT NULL
  );
  CREATE INDEX changes_note_idx ON changes (note_id);
  CREATE UNIQUE INDEX changes_rev_idx ON changes (rev);

  CREATE TABLE assets (
    id TEXT PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    hash TEXT NOT NULL,
    size INTEGER NOT NULL,
    mime TEXT NOT NULL
  );
  `,
];

export function openDb(dbPath: string): Db {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  const current = Number(db.pragma('user_version', { simple: true }) ?? 0);
  for (let version = current; version < MIGRATIONS.length; version += 1) {
    const sql = MIGRATIONS[version];
    if (sql === undefined) continue;
    const apply = db.transaction(() => {
      db.exec(sql);
      db.pragma(`user_version = ${version + 1}`);
    });
    apply();
  }
}
