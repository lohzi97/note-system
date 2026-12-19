import { useCallback } from 'react';
import {
  basename,
  composeDocument,
  dirname,
  joinVaultPath,
  notePathError,
  parseDocument,
  sanitizeName,
  stem,
  useNotesStoreApi,
  visibleNotes,
  withMarkdownExtension,
} from '../../notes';
import { useAppContext } from '../../state';
import { useNoteActions } from '../use-note-actions';

export interface MobileNoteActions {
  deleteNote(id: string): Promise<void>;
  /** Returns a user-facing error, or null when the rename succeeded (or was a no-op). */
  renameNote(id: string, rawTitle: string): Promise<string | null>;
  /** Returns a user-facing error, or null when the move succeeded (or was a no-op). */
  moveNote(id: string, folder: string): Promise<string | null>;
  restoreNote(id: string): Promise<void>;
}

/**
 * Note mutations used by the mobile row action sheet. Mirrors the desktop actions in
 * NoteWorkspace/use-note-actions but without `window.confirm` (the sheet asks in-app) and
 * without navigating away from the list.
 */
export function useMobileNoteActions(): MobileNoteActions {
  const { engine, store } = useAppContext();
  const notes = useNotesStoreApi();
  const { restoreNote: restore } = useNoteActions();

  const deleteNote = useCallback(
    async (id: string): Promise<void> => {
      if (!engine) return;
      const state = notes.getState();
      const wasSelected = state.selectedId === id;
      await engine.delete(id);
      const after = notes.getState();
      if (wasSelected) {
        const folder = after.mobileScope.kind === 'folder' ? after.mobileScope.folder : '';
        const remaining = visibleNotes(
          after.summaries.filter((summary) => summary.id !== id),
          { folder, searchIds: null },
        );
        await after.select(remaining[0]?.id ?? null);
      } else {
        await after.refresh();
      }
    },
    [engine, notes],
  );

  const renameNote = useCallback(
    async (id: string, rawTitle: string): Promise<string | null> => {
      if (!engine) return 'Not connected.';
      const note = await store.getNote(id);
      if (!note) return 'This note no longer exists.';
      if (note.deletedAt !== null) return 'Restore the note before renaming it.';
      const typed = rawTitle.trim();
      if (typed === '') return 'Enter a title.';
      const oldStem = stem(note.path);
      if (typed === oldStem) return null;
      const name = sanitizeName(typed);
      const nextPath = joinVaultPath(dirname(note.path), withMarkdownExtension(name));
      if (nextPath === note.path) return null;
      const pathError = notePathError(nextPath);
      if (pathError) return pathError;
      const taken = notes
        .getState()
        .summaries.some(
          (summary) => summary.deletedAt === null && summary.path === nextPath && summary.id !== id,
        );
      if (taken) return 'A note already exists at that path.';
      const { frontmatter, body } = parseDocument(note.content);
      const newStem = stem(nextPath);
      const nextContent = composeDocument(
        { ...frontmatter, title: newStem, updated: new Date().toISOString() },
        body,
      );
      await engine.move(id, nextPath, { content: nextContent, title: newStem });
      await notes.getState().refresh();
      return null;
    },
    [engine, notes, store],
  );

  const moveNote = useCallback(
    async (id: string, folder: string): Promise<string | null> => {
      if (!engine) return 'Not connected.';
      const note = await store.getNote(id);
      if (!note) return 'This note no longer exists.';
      const nextPath = joinVaultPath(folder, basename(note.path));
      if (nextPath === note.path) return null;
      const taken = notes
        .getState()
        .summaries.some(
          (summary) => summary.deletedAt === null && summary.path === nextPath && summary.id !== id,
        );
      if (taken) return 'A note already exists in that folder.';
      await engine.move(id, nextPath);
      await notes.getState().refresh();
      return null;
    },
    [engine, notes, store],
  );

  const restoreNote = useCallback(
    async (id: string): Promise<void> => {
      await restore(id);
    },
    [restore],
  );

  return { deleteNote, renameNote, moveNote, restoreNote };
}
