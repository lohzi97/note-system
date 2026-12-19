import type { Asset, Note, NoteSummary } from '@notes/protocol';
import type { NoteStore } from './store';

interface MemoryEntry {
  note: Note;
  /** Revision the local edit started from, kept for parity with the client store schema. */
  baseRev: number;
  dirty: boolean;
}

function toSummary(note: Note): NoteSummary {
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
  };
}

export class MemoryNoteStore implements NoteStore {
  readonly #entries = new Map<string, MemoryEntry>();
  readonly #assets = new Map<string, Asset>();
  #cursor = 0;

  async listNotes(): Promise<NoteSummary[]> {
    return [...this.#entries.values()].map((entry) => toSummary(entry.note));
  }

  async getNote(id: string): Promise<Note | undefined> {
    const entry = this.#entries.get(id);
    return entry ? { ...entry.note } : undefined;
  }

  async listAll(): Promise<Note[]> {
    return [...this.#entries.values()].map((entry) => ({ ...entry.note }));
  }

  async upsertLocal(note: Note, baseRev: number): Promise<void> {
    this.#entries.set(note.id, { note: { ...note }, baseRev, dirty: true });
  }

  async setCursor(rev: number): Promise<void> {
    this.#cursor = rev;
  }

  async getCursor(): Promise<number> {
    return this.#cursor;
  }

  async getDirty(): Promise<Note[]> {
    return [...this.#entries.values()]
      .filter((entry) => entry.dirty)
      .map((entry) => ({ ...entry.note }));
  }

  async markSynced(id: string, rev: number, hash: string, content?: string): Promise<void> {
    const entry = this.#entries.get(id);
    if (!entry) return;
    const next: Note = { ...entry.note, rev, hash };
    if (content !== undefined) {
      next.content = content;
      next.size = new TextEncoder().encode(content).byteLength;
    }
    entry.note = next;
    entry.baseRev = rev;
    entry.dirty = false;
  }

  async deleteLocal(id: string): Promise<void> {
    this.#entries.delete(id);
  }

  async getBaseRev(id: string): Promise<number | undefined> {
    return this.#entries.get(id)?.baseRev;
  }

  async applyRemote(note: Note): Promise<void> {
    this.#entries.set(note.id, { note: { ...note }, baseRev: note.rev, dirty: false });
  }

  async acknowledge(id: string, rev: number, hash: string): Promise<void> {
    const entry = this.#entries.get(id);
    if (!entry) return;
    entry.note = { ...entry.note, rev, hash };
    entry.baseRev = rev;
  }

  async putAsset(asset: Asset): Promise<void> {
    this.#assets.set(asset.path, { ...asset });
  }

  async listAssets(): Promise<Asset[]> {
    return [...this.#assets.values()]
      .map((asset) => ({ ...asset }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }
}
