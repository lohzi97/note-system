import type { Asset, Note, NoteSummary } from '@notes/protocol';
import type { NoteStore } from '@notes/sync-engine';
import { CURSOR_KEY, type AssetRow, type NoteRow, type NotesDatabase } from './db';

const utf8Length = (text: string): number => new TextEncoder().encode(text).byteLength;

function toSummary(row: NoteRow): NoteSummary {
  return {
    id: row.id,
    path: row.path,
    title: row.title,
    rev: row.rev,
    hash: row.hash,
    size: row.size,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

function toNote(row: NoteRow): Note {
  return { ...toSummary(row), content: row.content };
}

function toAsset(row: AssetRow): Asset {
  return { id: row.id, path: row.path, hash: row.hash, size: row.size, mime: row.mime };
}

function rowFromNote(note: Note, baseRev: number, dirty: boolean): NoteRow {
  return {
    id: note.id,
    path: note.path,
    title: note.title,
    rev: note.rev,
    hash: note.hash,
    size: note.size,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    deletedAt: note.deletedAt,
    content: note.content,
    baseRev,
    dirty,
  };
}

/** IndexedDB-backed NoteStore plus the asset cache helpers the web client needs. */
export class DexieNoteStore implements NoteStore {
  readonly db: NotesDatabase;

  constructor(db: NotesDatabase) {
    this.db = db;
  }

  async listNotes(): Promise<NoteSummary[]> {
    const rows = await this.db.notes.toArray();
    return rows.map(toSummary).sort((a, b) => a.path.localeCompare(b.path));
  }

  async getNote(id: string): Promise<Note | undefined> {
    const row = await this.db.notes.get(id);
    return row ? toNote(row) : undefined;
  }

  async listAll(): Promise<Note[]> {
    const rows = await this.db.notes.toArray();
    return rows.map(toNote);
  }

  async upsertLocal(note: Note, baseRev: number): Promise<void> {
    await this.db.notes.put(rowFromNote(note, baseRev, true));
  }

  async setCursor(rev: number): Promise<void> {
    await this.db.meta.put({ key: CURSOR_KEY, value: rev });
  }

  async getCursor(): Promise<number> {
    const row = await this.db.meta.get(CURSOR_KEY);
    return typeof row?.value === 'number' && Number.isFinite(row.value) ? row.value : 0;
  }

  async getDirty(): Promise<Note[]> {
    const rows = await this.db.notes.filter((row) => row.dirty).toArray();
    return rows.map(toNote);
  }

  async markSynced(id: string, rev: number, hash: string, content?: string): Promise<void> {
    await this.db.transaction('rw', this.db.notes, async () => {
      const row = await this.db.notes.get(id);
      if (!row) return;
      const next: NoteRow = { ...row, rev, hash, baseRev: rev, dirty: false };
      if (content !== undefined) {
        next.content = content;
        next.size = utf8Length(content);
      }
      await this.db.notes.put(next);
    });
  }

  async deleteLocal(id: string): Promise<void> {
    await this.db.notes.delete(id);
  }

  async getBaseRev(id: string): Promise<number | undefined> {
    const row = await this.db.notes.get(id);
    return row?.baseRev;
  }

  async applyRemote(note: Note): Promise<void> {
    await this.db.notes.put(rowFromNote(note, note.rev, false));
  }

  async acknowledge(id: string, rev: number, hash: string): Promise<void> {
    await this.db.transaction('rw', this.db.notes, async () => {
      const row = await this.db.notes.get(id);
      if (!row) return;
      await this.db.notes.put({ ...row, rev, hash, baseRev: rev });
    });
  }

  async putAsset(asset: Asset): Promise<void> {
    await this.db.transaction('rw', this.db.assets, async () => {
      const existing = await this.db.assets.get(asset.path);
      const blob = existing && existing.hash === asset.hash ? existing.blob : null;
      await this.db.assets.put({
        id: asset.id,
        path: asset.path,
        hash: asset.hash,
        size: asset.size,
        mime: asset.mime,
        blob,
      });
    });
  }

  async listAssets(): Promise<Asset[]> {
    const rows = await this.db.assets.toArray();
    return rows.map(toAsset).sort((a, b) => a.path.localeCompare(b.path));
  }

  async saveAssetBlob(asset: Asset, blob: Blob): Promise<void> {
    await this.db.assets.put({
      id: asset.id,
      path: asset.path,
      hash: asset.hash,
      size: asset.size,
      mime: asset.mime,
      blob,
    });
  }

  async getAssetBlob(
    path: string,
  ): Promise<{ hash: string; blob: Blob | null; mime: string } | undefined> {
    const row = await this.db.assets.get(path);
    return row ? { hash: row.hash, blob: row.blob, mime: row.mime } : undefined;
  }
}
