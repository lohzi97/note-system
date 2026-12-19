import { describe, expect, it } from 'vitest';
import type { Note, NoteSummary } from '@notes/protocol';
import { createNotesStore, noteSnippet, type NotesBackend } from '../../notes/notes-store';
import { SETTINGS_STORAGE_KEY } from '../../settings/settings-store';

function note(overrides: Partial<Note> & { id: string; path: string }): Note {
  const content = overrides.content ?? '---\ntitle: T\n---\n# Heading\n\nBody text.\n';
  return {
    title: overrides.title ?? 'Title',
    rev: 1,
    hash: 'a'.repeat(64),
    size: content.length,
    createdAt: '2026-12-19T10:00:00.000Z',
    updatedAt: '2026-12-19T10:00:00.000Z',
    deletedAt: null,
    content,
    ...overrides,
  };
}

function summaryOf(item: Note): NoteSummary {
  return {
    id: item.id,
    path: item.path,
    title: item.title,
    rev: item.rev,
    hash: item.hash,
    size: item.size,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    deletedAt: item.deletedAt,
  };
}

function makeBackend(notes: Note[]): NotesBackend {
  return {
    async listNotes() {
      return notes.map(summaryOf);
    },
    async getNote(id) {
      return notes.find((item) => item.id === id);
    },
    async listAll() {
      return [...notes];
    },
  };
}

describe('notes store mobile route state', () => {
  it('init() selects a note for desktop highlight but never opens the mobile editor', async () => {
    window.localStorage.clear();
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ token: 't' }));
    const store = createNotesStore({
      store: makeBackend([
        note({
          id: 'a',
          path: 'notes/a.md',
          updatedAt: '2026-12-19T12:00:00.000Z',
        }),
        note({
          id: 'b',
          path: 'notes/b.md',
          updatedAt: '2026-12-19T11:00:00.000Z',
        }),
      ]),
    });
    await store.getState().init();
    expect(store.getState().selectedId).toBe('a');
    expect(store.getState().mobileScreen).toBe('list');
    expect(store.getState().mobileScope).toEqual({ kind: 'all' });
    expect(store.getState().mobileFocusTitle).toBe(false);
  });

  it('moves between mobile screens through the named actions', async () => {
    window.localStorage.clear();
    const store = createNotesStore({
      store: makeBackend([note({ id: 'a', path: 'notes/a.md' })]),
    });
    await store.getState().init();

    await store.getState().openNote('a', { focusTitle: true });
    expect(store.getState().mobileScreen).toBe('editor');
    expect(store.getState().mobileFocusTitle).toBe(true);
    expect(store.getState().selectedId).toBe('a');

    store.getState().closeEditor();
    expect(store.getState().mobileScreen).toBe('list');
    expect(store.getState().mobileFocusTitle).toBe(false);

    store.getState().openBrowse();
    expect(store.getState().mobileScreen).toBe('browse');
    store.getState().openSettings();
    expect(store.getState().mobileScreen).toBe('settings');
    store.getState().closeSettings();
    expect(store.getState().mobileScreen).toBe('browse');
    store.getState().closeBrowse();
    expect(store.getState().mobileScreen).toBe('list');

    store.getState().setMobileScreen('editor');
    expect(store.getState().mobileScreen).toBe('editor');
    store.getState().clearMobileFocusTitle();
    expect(store.getState().mobileFocusTitle).toBe(false);
  });

  it('setMobileScope switches the scope, returns to the list and clears search', async () => {
    window.localStorage.clear();
    const store = createNotesStore({
      store: makeBackend([note({ id: 'a', path: 'IT/a.md', title: 'Alpha' })]),
    });
    await store.getState().init();
    store.getState().setSearchQuery('Heading');
    expect(store.getState().searchIds).toEqual(['a']);
    store.getState().openBrowse();
    store.getState().openSettings();

    store.getState().setMobileScope({ kind: 'folder', folder: 'IT' });
    expect(store.getState().mobileScope).toEqual({ kind: 'folder', folder: 'IT' });
    expect(store.getState().mobileScreen).toBe('list');
    expect(store.getState().searchQuery).toBe('');
    expect(store.getState().searchIds).toBeNull();

    store.getState().setMobileScope({ kind: 'trash' });
    expect(store.getState().mobileScope).toEqual({ kind: 'trash' });
    store.getState().setMobileScope({ kind: 'all' });
    expect(store.getState().mobileScope).toEqual({ kind: 'all' });
  });

  it('derives one-line snippets from note bodies without frontmatter or markdown noise', async () => {
    expect(noteSnippet('---\ntitle: Hello\n---\n# Heading\n\nSome **bold** text.\n')).toBe(
      'Heading Some bold text.',
    );
    const store = createNotesStore({
      store: makeBackend([
        note({
          id: 'a',
          path: 'notes/a.md',
          content: '---\ntitle: A\n---\nFirst line\n\nSecond line\n',
        }),
      ]),
    });
    await store.getState().init();
    expect(store.getState().snippets['a']).toBe('First line Second line');
  });
});
