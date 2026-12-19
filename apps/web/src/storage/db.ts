import Dexie, { type Table } from 'dexie';

export const DB_NAME = 'notes-app';
export const CURSOR_KEY = 'cursor';

export interface NoteRow {
  id: string;
  path: string;
  title: string;
  rev: number;
  hash: string;
  size: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  content: string;
  baseRev: number;
  dirty: boolean;
}

export interface AssetRow {
  id: string;
  path: string;
  hash: string;
  size: number;
  mime: string;
  blob: Blob | null;
}

export interface MetaRow {
  key: string;
  value: unknown;
}

export class NotesDatabase extends Dexie {
  notes!: Table<NoteRow, string>;
  assets!: Table<AssetRow, string>;
  meta!: Table<MetaRow, string>;

  constructor(name = DB_NAME) {
    super(name);
    this.version(1).stores({
      notes: 'id, path, rev, deletedAt',
      assets: 'path',
      meta: 'key',
    });
  }
}

let defaultDatabase: NotesDatabase | undefined;

export function getDatabase(): NotesDatabase {
  defaultDatabase ??= new NotesDatabase();
  return defaultDatabase;
}
