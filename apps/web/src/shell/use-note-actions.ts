import { useCallback } from 'react';
import type { Note } from '@notes/protocol';
import {
  composeDocument,
  defaultTemplateFor,
  deriveTitle,
  isTemplatePath,
  newNoteDocument,
  parseDocument,
  randomUuid,
  sanitizeFolderPath,
  sanitizeName,
  stem,
  templateBody,
  templateOwner,
  templatesDirFor,
  templatesForFolder,
  uniquePath,
  useNotesStoreApi,
  visibleNotes,
} from '../notes';
import { useAppContext } from '../state';

export interface NoteActions {
  selectNote(id: string): Promise<void>;
  /**
   * Creates a note in `folder`; a `title` names the file and frontmatter instead of "Untitled".
   * Seed the new note with the folder's default template body (never inside `_templates`).
   */
  createNote(folder?: string, options?: { title?: string }): Promise<string | null>;
  /** Creates an empty template note in `folder`'s `_templates` directory and returns its id. */
  createTemplate(folder: string): Promise<string>;
  /** Copies the template body into the target note, keeping the target's own frontmatter. */
  applyTemplate(noteId: string, templateId: string): Promise<void>;
  /** Marks or unmarks a template as the default of its owner folder. */
  setTemplateDefault(templateId: string, isDefault: boolean): Promise<void>;
  createFolder(rawName: string): Promise<boolean>;
  deleteNote(id: string): Promise<void>;
  restoreNote(id: string): Promise<void>;
}

/** Note-level operations that coordinate the notes store, the engine and the local store. */
export function useNoteActions(): NoteActions {
  const { engine, store } = useAppContext();
  const notes = useNotesStoreApi();

  /** Applies a content change through the local store and the engine (the editor pipeline). */
  const commitContent = useCallback(
    async (note: Note, content: string, title: string): Promise<void> => {
      if (!engine) return;
      notes.getState().applyLocalEdit(note.id, content, title);
      try {
        await engine.edit(note.id, content, { title });
      } finally {
        notes.getState().localEditSettled();
      }
    },
    [engine, notes],
  );

  const selectNote = useCallback(
    async (id: string): Promise<void> => {
      void engine?.flush();
      await notes.getState().select(id);
    },
    [engine, notes],
  );

  const createNote = useCallback(
    async (folder?: string, options?: { title?: string }): Promise<string | null> => {
      if (!engine) return null;
      const state = notes.getState();
      const targetFolder = folder ?? state.currentFolder;
      const requestedTitle = options?.title?.trim() ?? '';
      const baseName = requestedTitle === '' ? 'Untitled.md' : `${sanitizeName(requestedTitle)}.md`;
      let body = '';
      if (!isTemplatePath(targetFolder)) {
        const template = defaultTemplateFor(state.summaries, state.templateDefaults, targetFolder);
        if (template) {
          const live = notes.getState().selectedNote;
          const templateNote =
            live !== null && live.id === template.id ? live : await store.getNote(template.id);
          if (templateNote) body = templateBody(templateNote.content);
        }
      }
      // Re-read the summaries after the template fetch so the path uses the freshest snapshot.
      const existing = notes
        .getState()
        .summaries.filter((summary) => summary.deletedAt === null)
        .map((summary) => summary.path);
      const path = uniquePath(existing, targetFolder, baseName);
      const id = randomUuid();
      const title = requestedTitle === '' ? stem(path) : requestedTitle;
      let content = newNoteDocument(path, new Date(), id, body);
      if (title !== stem(path)) {
        const { frontmatter, body: currentBody } = parseDocument(content);
        content = composeDocument({ ...frontmatter, title }, currentBody);
      }
      const created = await engine.create(path, content, { title, id });
      state.setSearchQuery('');
      state.setView('notes');
      await notes.getState().select(created.id);
      return created.id;
    },
    [engine, notes, store],
  );

  const createTemplate = useCallback(
    async (folder: string): Promise<string> => {
      if (!engine) return '';
      const state = notes.getState();
      const existing = state.summaries
        .filter((summary) => summary.deletedAt === null)
        .map((summary) => summary.path);
      const path = uniquePath(existing, templatesDirFor(folder), 'Untitled.md');
      const id = randomUuid();
      const content = newNoteDocument(path, new Date(), id);
      const created = await engine.create(path, content, { title: stem(path), id });
      const after = notes.getState();
      after.setSearchQuery('');
      after.setView('notes');
      await notes.getState().select(created.id);
      notes.getState().setCurrentFolder(templatesDirFor(folder));
      return created.id;
    },
    [engine, notes],
  );

  const applyTemplate = useCallback(
    async (noteId: string, templateId: string): Promise<void> => {
      if (!engine) return;
      const state = notes.getState();
      const target =
        state.selectedNote && state.selectedNote.id === noteId
          ? state.selectedNote
          : await store.getNote(noteId);
      if (!target || target.deletedAt !== null) return;
      const template = await store.getNote(templateId);
      if (!template || template.deletedAt !== null || !isTemplatePath(template.path)) return;
      const body = templateBody(template.content);
      const { frontmatter } = parseDocument(target.content);
      const nextFrontmatter = { ...frontmatter, updated: new Date().toISOString() };
      const nextContent = composeDocument(nextFrontmatter, body);
      const title = deriveTitle(nextFrontmatter, body, target.path);
      await commitContent(target, nextContent, title);
    },
    [commitContent, engine, notes, store],
  );

  const setTemplateDefault = useCallback(
    async (templateId: string, isDefault: boolean): Promise<void> => {
      if (!engine) return;
      const state = notes.getState();
      const summary = state.summaries.find(
        (item) => item.id === templateId && item.deletedAt === null,
      );
      if (!summary || !isTemplatePath(summary.path)) return;
      const owner = templateOwner(summary.path);
      if (isDefault) {
        const peers = templatesForFolder(state.summaries, owner).filter(
          (item) => item.id !== templateId && templateOwner(item.path) === owner,
        );
        for (const peer of peers) {
          const peerNote =
            state.selectedNote && state.selectedNote.id === peer.id
              ? state.selectedNote
              : await store.getNote(peer.id);
          if (!peerNote) continue;
          const { frontmatter, body } = parseDocument(peerNote.content);
          if (frontmatter.default !== true) continue;
          const nextFrontmatter: Record<string, unknown> = {
            ...frontmatter,
            updated: new Date().toISOString(),
          };
          delete nextFrontmatter.default;
          const nextContent = composeDocument(nextFrontmatter, body);
          const title = deriveTitle(nextFrontmatter, body, peerNote.path);
          await commitContent(peerNote, nextContent, title);
        }
      }
      const target =
        state.selectedNote && state.selectedNote.id === templateId
          ? state.selectedNote
          : await store.getNote(templateId);
      if (!target) return;
      const { frontmatter, body } = parseDocument(target.content);
      const nextFrontmatter: Record<string, unknown> = {
        ...frontmatter,
        updated: new Date().toISOString(),
      };
      if (isDefault) nextFrontmatter.default = true;
      else delete nextFrontmatter.default;
      const nextContent = composeDocument(nextFrontmatter, body);
      const title = deriveTitle(nextFrontmatter, body, target.path);
      await commitContent(target, nextContent, title);
    },
    [commitContent, engine, notes, store],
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

  return {
    selectNote,
    createNote,
    createTemplate,
    applyTemplate,
    setTemplateDefault,
    createFolder,
    deleteNote,
    restoreNote,
  };
}
