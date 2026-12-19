import { getDatabase } from './db';
import { DexieNoteStore } from './dexie-store';

export { CURSOR_KEY, DB_NAME, NotesDatabase, getDatabase } from './db';
export type { AssetRow, MetaRow, NoteRow } from './db';
export { DexieNoteStore } from './dexie-store';

let defaultStore: DexieNoteStore | undefined;

export function getDefaultStore(): DexieNoteStore {
  defaultStore ??= new DexieNoteStore(getDatabase());
  return defaultStore;
}
