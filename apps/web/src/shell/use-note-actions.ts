import { useCallback } from 'react';
import {
  newNoteDocument,
  randomUuid,
  sanitizeFolderPath,
  stem,
  uniquePath,
  useNotesStoreApi,
  visibleNotes,
} from '../notes';
import { useAppContext } from '../state';

export interface NoteActions {
  selectNote(id: string): Promise<void>;
  createNote(folder?: string): Promise<string | null>;
  createFolder(rawName: string): Promise<boolean>;
  deleteNote(id: string): Promise<void>;
  restoreNote(id: string): Promise<void>;
}

/** Note-level operations that coordinate the notes store, the engine and the local store. */
export function useNoteActions(): NoteActions {
  const { engine } = useAppContext();
  const notes = useNotesStoreApi();

  const selectNote = useCallback(
    async (id: string): Promise<void> => {
      void engine?.flush();
      await notes.getState().select(id);
    },
    [engine, notes],
  );

  const createNote = useCallback(
    async (folder?: string): Promise<string | null> => {
      if (!engine) return null;
      const state = notes.getState();
      const targetFolder = folder ?? state.currentFolder;
      const existing = state.summaries
        .filter((summary) => summary.deletedAt === null)
        .map((summary) => summary.path);
      const path = uniquePath(existing, targetFolder, 'Untitled.md');
      const id = randomUuid();
      const content = newNoteDocument(path, new Date(), id);
      const created = await engine.create(path, content, { title: stem(path), id });
      state.setSearchQuery('');
      state.setView('notes');
      await notes.getState().select(created.id);
      return created.id;
    },
    [engine, notes],
  );

  const createFolder = useCallback(
    async (rawName: string): Promise<boolean> => {
      if (!engine) return false;
      const folder = sanitizeFolderPath(rawName);
      if (folder === '') return false;
      const existing = notes
        .getState()
        .summaries.filter((summary) => summary.deletedAt === null)
        .map((summary) => summary.path);
      const path = uniquePath(existing, folder, 'Untitled.md');
      const id = randomUuid();
      const content = newNoteDocument(path, new Date(), id);
      const created = await engine.create(path, content, { title: stem(path), id });
      const state = notes.getState();
      state.setSearchQuery('');
      state.setCurrentFolder(folder);
      state.setView('notes');
      await notes.getState().select(created.id);
      return true;
    },
    [engine, notes],
  );

  const deleteNote = useCallback(
    async (id: string): Promise<void> => {
      if (!engine) return;
      const state = notes.getState();
      const target = state.summaries.find((summary) => summary.id === id);
      const label = target?.title ?? 'this note';
      if (!window.confirm(`Move "${label}" to Trash?`)) return;
      const wasSelected = state.selectedId === id;
      await engine.delete(id);
      const after = notes.getState();
      if (wasSelected && after.view === 'notes') {
        const remaining = visibleNotes(
          after.summaries.filter((summary) => summary.id !== id),
          { folder: after.currentFolder, searchIds: null },
        );
        await after.select(remaining[0]?.id ?? null);
      } else {
        await after.refresh();
      }
    },
    [engine, notes],
  );

  const restoreNote = useCallback(
    async (id: string): Promise<void> => {
      if (!engine) return;
      await engine.restore(id);
      const state = notes.getState();
      state.setSearchQuery('');
      state.setView('notes');
      await state.select(id);
    },
    [engine, notes],
  );

  return { selectNote, createNote, createFolder, deleteNote, restoreNote };
}
