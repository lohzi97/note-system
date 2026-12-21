import { describe, expect, it } from 'vitest';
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
