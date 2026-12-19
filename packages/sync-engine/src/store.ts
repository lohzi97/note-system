import type { Asset, Note, NoteSummary } from '@notes/protocol';

/**
 * Local persistence behind the sync engine. Implementations keep the last server snapshots plus
 * the pending local edits (`dirty`) and the revision an edit started from (`baseRev`).
 */
export interface NoteStore {
  listNotes(): Promise<NoteSummary[]>;
  getNote(id: string): Promise<Note | undefined>;
  /** Writes a local edit: marks the note dirty and records the revision it started from. */
  upsertLocal(note: Note, baseRev: number): Promise<void>;
  setCursor(rev: number): Promise<void>;
  getCursor(): Promise<number>;
  getDirty(): Promise<Note[]>;
  /** Marks the note clean at `rev`; when `content` is given (server rewrite) the local copy is replaced. */
  markSynced(id: string, rev: number, hash: string, content?: string): Promise<void>;
  deleteLocal(id: string): Promise<void>;
  /** Revision the pending local edit started from (undefined when the note is unknown). */
  getBaseRev(id: string): Promise<number | undefined>;
  /** Applies a server note or tombstone as the clean local state (baseRev = note.rev). */
  applyRemote(note: Note): Promise<void>;
  /** Records a new server revision for a note that still has a newer pending local edit. */
  acknowledge(id: string, rev: number, hash: string): Promise<void>;
  /** Every note including tombstones and content (search index, UI). */
  listAll(): Promise<Note[]>;
  putAsset(asset: Asset): Promise<void>;
  listAssets(): Promise<Asset[]>;
}
