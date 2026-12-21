import { describe, expect, it } from 'vitest';
import type { Note, NoteSummary } from '@notes/protocol';
import { LEFT_SIDEBAR_STORAGE_KEY, createNotesStore, type NotesBackend } from './notes-store';

const emptyBackend: NotesBackend = {
  async listNotes() {
    return [];
  },
  async getNote() {
    return undefined;
  },
  async listAll() {
    return [];
  },
};

function summaryOf(note: Note): NoteSummary {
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

function makeNote(overrides: Partial<Note> = {}): Note {
  const content = overrides.content ?? '---\ntitle: Note\n---\nBody\n';
  return {
    id: '11111111-1111-4111-8111-111111111111',
    path: 'Notes/Note.md',
    title: 'Note',
    rev: 1,
    hash: 'b'.repeat(64),
    size: content.length,
    createdAt: '2026-12-19T10:00:00.000Z',
    updatedAt: '2026-12-19T10:00:00.000Z',
    deletedAt: null,
    content,
    ...overrides,
  };
}

function backendFor(notes: Note[]): NotesBackend {
  return {
    async listNotes() {
      return notes.map(summaryOf);
    },
    async getNote(id) {
      return notes.find((note) => note.id === id);
    },
    async listAll() {
      return notes;
    },
  };
}

const templateId = '22222222-2222-4222-8222-222222222222';
const rootTemplateId = '33333333-3333-4333-8333-333333333333';
const DEFAULT_TEMPLATE = '---\ntitle: Template\ndefault: true\n---\n# Template\n';
const PLAIN_TEMPLATE = '---\ntitle: Template\n---\n# Template\n';

describe('notes store left sidebar preference', () => {
  it('defaults to expanded and persists the collapsed state per device', () => {
    window.localStorage.clear();
    const store = createNotesStore({ store: emptyBackend });
    expect(store.getState().leftSidebarCollapsed).toBe(false);

    store.getState().toggleLeftSidebar();
    expect(store.getState().leftSidebarCollapsed).toBe(true);
    expect(window.localStorage.getItem(LEFT_SIDEBAR_STORAGE_KEY)).toBe('true');

    const restored = createNotesStore({ store: emptyBackend });
    expect(restored.getState().leftSidebarCollapsed).toBe(true);

    restored.getState().toggleLeftSidebar();
    expect(restored.getState().leftSidebarCollapsed).toBe(false);
    expect(window.localStorage.getItem(LEFT_SIDEBAR_STORAGE_KEY)).toBe('false');
  });

  it('treats a malformed stored value as expanded', () => {
    window.localStorage.clear();
    window.localStorage.setItem(LEFT_SIDEBAR_STORAGE_KEY, 'yes');
    const store = createNotesStore({ store: emptyBackend });
    expect(store.getState().leftSidebarCollapsed).toBe(false);

    window.localStorage.setItem(LEFT_SIDEBAR_STORAGE_KEY, '');
    expect(createNotesStore({ store: emptyBackend }).getState().leftSidebarCollapsed).toBe(false);
  });
});

describe('notes store template defaults', () => {
  it('computes templateDefaults from the loaded notes during refresh', async () => {
    window.localStorage.clear();
    const projectTemplate = makeNote({
      id: templateId,
      path: 'Projects/_templates/Meeting.md',
      content: DEFAULT_TEMPLATE,
    });
    const peerTemplate = makeNote({
      id: '44444444-4444-4444-8444-444444444444',
      path: 'Projects/_templates/Other.md',
      content: PLAIN_TEMPLATE,
    });
    const rootTemplate = makeNote({
      id: rootTemplateId,
      path: '_templates/Root.md',
      content: DEFAULT_TEMPLATE,
    });
    const deletedDefault = makeNote({
      id: '55555555-5555-4555-8555-555555555555',
      path: 'Notes/_templates/Gone.md',
      content: DEFAULT_TEMPLATE,
      deletedAt: '2026-12-19T12:00:00.000Z',
    });
    const store = createNotesStore({
      store: backendFor([projectTemplate, peerTemplate, rootTemplate, deletedDefault]),
    });
    await store.getState().refresh();
    expect(store.getState().templateDefaults).toEqual({
      Projects: templateId,
      '': rootTemplateId,
    });
  });

  it('computes templateDefaults during init as well', async () => {
    window.localStorage.clear();
    const projectTemplate = makeNote({
      id: templateId,
      path: 'Projects/_templates/Meeting.md',
      content: DEFAULT_TEMPLATE,
    });
    const normal = makeNote({
      id: '44444444-4444-4444-8444-444444444444',
      path: 'Projects/Note.md',
      content: '---\ntitle: Note\n---\nBody\n',
    });
    const store = createNotesStore({ store: backendFor([projectTemplate, normal]) });
    await store.getState().init();
    expect(store.getState().ready).toBe(true);
    expect(store.getState().templateDefaults).toEqual({ Projects: templateId });
  });

  it('auto-selects the newest non-template note during init', async () => {
    window.localStorage.clear();
    const newestTemplate = makeNote({
      id: templateId,
      path: 'Projects/_templates/Meeting.md',
      content: DEFAULT_TEMPLATE,
      updatedAt: '2026-12-19T12:00:00.000Z',
    });
    const newestNoteId = '44444444-4444-4444-8444-444444444444';
    const newestNote = makeNote({
      id: newestNoteId,
      path: 'Projects/Note.md',
      updatedAt: '2026-12-19T11:00:00.000Z',
    });
    const olderNote = makeNote({
      id: '55555555-5555-4555-8555-555555555555',
      path: 'Projects/Older.md',
      updatedAt: '2026-12-19T09:00:00.000Z',
    });
    const store = createNotesStore({
      store: backendFor([newestTemplate, newestNote, olderNote]),
    });
    await store.getState().init();
    expect(store.getState().selectedId).toBe(newestNoteId);
  });

  it('updates templateDefaults immediately after a local edit of a non-selected template', async () => {
    window.localStorage.clear();
    const template = makeNote({
      id: templateId,
      path: 'Projects/_templates/Meeting.md',
      content: PLAIN_TEMPLATE,
    });
    const store = createNotesStore({ store: backendFor([template]) });
    await store.getState().refresh();
    expect(store.getState().templateDefaults).toEqual({});

    store.getState().applyLocalEdit(templateId, DEFAULT_TEMPLATE, 'Template');
    expect(store.getState().templateDefaults).toEqual({ Projects: templateId });

    store.getState().applyLocalEdit(templateId, PLAIN_TEMPLATE, 'Template');
    expect(store.getState().templateDefaults).toEqual({});
  });

  it('updates templateDefaults for the selected template as well', async () => {
    window.localStorage.clear();
    const template = makeNote({
      id: templateId,
      path: 'Projects/_templates/Meeting.md',
      content: PLAIN_TEMPLATE,
    });
    const store = createNotesStore({ store: backendFor([template]) });
    await store.getState().select(templateId);
    expect(store.getState().selectedNote?.id).toBe(templateId);

    store.getState().applyLocalEdit(templateId, DEFAULT_TEMPLATE, 'Template');
    expect(store.getState().templateDefaults).toEqual({ Projects: templateId });
    expect(store.getState().selectedNote?.content).toBe(DEFAULT_TEMPLATE);
  });

  it('drops the default when a remote change turns the template into a tombstone', async () => {
    window.localStorage.clear();
    const template = makeNote({
      id: templateId,
      path: 'Projects/_templates/Meeting.md',
      content: DEFAULT_TEMPLATE,
    });
    const store = createNotesStore({ store: backendFor([template]) });
    await store.getState().refresh();
    expect(store.getState().templateDefaults).toEqual({ Projects: templateId });

    store.getState().receiveRemoteChange({
      ...template,
      deletedAt: '2026-12-19T12:00:00.000Z',
      updatedAt: '2026-12-19T12:00:00.000Z',
      content: '',
    });
    expect(store.getState().templateDefaults).toEqual({});
  });

  it('adds the default from a remote change and recomputes on refresh', async () => {
    window.localStorage.clear();
    const template = makeNote({
      id: templateId,
      path: 'Projects/_templates/Meeting.md',
      content: PLAIN_TEMPLATE,
    });
    const notes: Note[] = [template];
    const store = createNotesStore({ store: backendFor(notes) });
    await store.getState().refresh();
    expect(store.getState().templateDefaults).toEqual({});

    store.getState().receiveRemoteChange({ ...template, content: DEFAULT_TEMPLATE });
    expect(store.getState().templateDefaults).toEqual({ Projects: templateId });

    notes[0] = { ...template, content: PLAIN_TEMPLATE };
    await store.getState().refresh();
    expect(store.getState().templateDefaults).toEqual({});
  });
});
