import { createContext, useContext } from 'react';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { Note, NoteSummary } from '@notes/protocol';
import type { SyncStatus } from '@notes/sync-engine';
import { NoteSearchIndex } from '../search';
import { parseDocument } from './frontmatter';
import { isTemplatePath, nextTemplateDefaults } from './templates';

export type StoreView = 'notes' | 'trash' | 'settings';
export type ViewMode = 'edit' | 'split' | 'preview';
export type MobileScreen = 'list' | 'editor' | 'browse' | 'settings';
/** The list scope on phones: every active note, a folder subtree, or the trash. */
export type MobileScope = { kind: 'all' } | { kind: 'trash' } | { kind: 'folder'; folder: string };

export const SELECTION_STORAGE_KEY = 'note-system.selected-note';
export const VIEW_MODE_STORAGE_KEY = 'note-system.view-mode';
export const COLLAPSED_STORAGE_KEY = 'note-system.collapsed-folders';
export const LEFT_SIDEBAR_STORAGE_KEY = 'note-system.left-sidebar-collapsed';

export interface ConflictBanner {
  key: string;
  noteId: string;
  conflictId: string;
  path: string;
}

export interface SyncState {
  status: SyncStatus;
  lastSyncedAt: number | undefined;
  retryDelayMs: number | undefined;
  pendingCount: number;
}

/** The persistence subset the notes store needs; DexieNoteStore satisfies it. */
export interface NotesBackend {
  listNotes(): Promise<NoteSummary[]>;
  getNote(id: string): Promise<Note | undefined>;
  listAll(): Promise<Note[]>;
  /** Notes with unsynced local edits, when the store can report them (drives the dirty dot). */
  getDirty?(): Promise<Note[]>;
}

export interface NotesState {
  ready: boolean;
  summaries: NoteSummary[];
  dirtyIds: string[];
  selectedId: string | null;
  selectedNote: Note | null;
  view: StoreView;
  viewMode: ViewMode;
  leftSidebarCollapsed: boolean;
  currentFolder: string;
  searchQuery: string;
  searchIds: string[] | null;
  collapsedFolders: Record<string, boolean>;
  conflictBanners: ConflictBanner[];
  sync: SyncState;
  lastError: string | null;
  pendingLocalEdits: number;
  /** Plain-text body previews per note id, derived from the full notes the refresh loads. */
  snippets: Record<string, string>;
  /** Default template per owner folder, derived from the templates' `default: true` frontmatter. */
  templateDefaults: Record<string, string>;
  mobileScreen: MobileScreen;
  mobileScope: MobileScope;
  /** Set when the editor was opened by "New note" so it can focus the title once. */
  mobileFocusTitle: boolean;

  init(): Promise<void>;
  refresh(): Promise<void>;
  select(id: string | null): Promise<void>;
  setView(view: StoreView): void;
  setViewMode(mode: ViewMode): void;
  toggleLeftSidebar(): void;
  setCurrentFolder(folder: string): void;
  setSearchQuery(query: string): void;
  toggleFolder(path: string): void;
  pushConflict(banner: ConflictBanner): void;
  dismissConflict(key: string): void;
  setSync(patch: Partial<SyncState>): void;
  setLastError(message: string | null): void;
  applyLocalEdit(id: string, content: string, title: string): void;
  localEditSettled(): void;
  receiveRemoteChange(note: Note): void;
  openNote(id: string, options?: { focusTitle?: boolean }): Promise<void>;
  closeEditor(): void;
  openBrowse(): void;
  closeBrowse(): void;
  openSettings(): void;
  closeSettings(): void;
  /** Route sync from browser/Android history traversal; does not write history itself. */
  setMobileScreen(screen: MobileScreen): void;
  /** Picks the list scope from Browse and returns to the list. */
  setMobileScope(scope: MobileScope): void;
  clearMobileFocusTitle(): void;
}

function readStorage(key: string): string {
  try {
    return window.localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Private browsing or a blocked storage partition: preferences just do not persist.
  }
}

function readCollapsed(): Record<string, boolean> {
  const raw = readStorage(COLLAPSED_STORAGE_KEY);
  if (raw === '') return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const result: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (value === true) result[key] = true;
    }
    return result;
  } catch {
    return {};
  }
}

function readViewMode(): ViewMode {
  const stored = readStorage(VIEW_MODE_STORAGE_KEY);
  return stored === 'edit' || stored === 'split' || stored === 'preview' ? stored : 'split';
}

function readLeftSidebarCollapsed(): boolean {
  return readStorage(LEFT_SIDEBAR_STORAGE_KEY) === 'true';
}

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

const utf8Length = (text: string): number => new TextEncoder().encode(text).byteLength;

/** One-line plain-text excerpt of a note body for mobile list rows. */
export function noteSnippet(content: string): string {
  const { body } = parseDocument(content);
  const propertyLine = /^[A-Z][A-Za-z0-9 _/-]{0,40}:\s+\S/;
  const lines = body.split(/\r?\n/);
  let index = 0;
  const skipBlankLines = (): void => {
    while (index < lines.length && (lines[index] ?? '').trim() === '') index += 1;
  };
  skipBlankLines();
  let headingLine = '';
  if (/^\s{0,3}#{1,6}\s+/.test(lines[index] ?? '')) {
    headingLine = lines[index] ?? '';
    index += 1;
    skipBlankLines();
  }
  let skippedProperties = false;
  for (;;) {
    let moved = false;
    while (index < lines.length && propertyLine.test(lines[index] ?? '')) {
      skippedProperties = true;
      moved = true;
      index += 1;
    }
    if (!moved) break;
    skipBlankLines();
  }
  let source = body;
  if (skippedProperties) {
    const rest = lines.slice(index).join('\n');
    source = headingLine === '' ? rest : `${headingLine}\n${rest}`;
  }
  return source
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_~]/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

export interface NotesStoreDeps {
  store: NotesBackend;
}

export type NotesStoreApi = StoreApi<NotesState>;

export function createNotesStore(deps: NotesStoreDeps): NotesStoreApi {
  const { store } = deps;
  const searchIndex = new NoteSearchIndex();
  const initialSelection = readStorage(SELECTION_STORAGE_KEY);

  const api = createStore<NotesState>((set, get) => {
    const refreshSelectedSearch = (query: string): string[] | null =>
      query.trim() === '' ? null : searchIndex.search(query);

    const runRefresh = async (): Promise<void> => {
      const summaries = await store.listNotes();
      const all = await store.listAll();
      const dirtyNotes = store.getDirty ? await store.getDirty() : [];
      const dirtyIds = dirtyNotes.map((note) => note.id);
      searchIndex.sync(all);
      const snippets: Record<string, string> = {};
      for (const note of all) snippets[note.id] = noteSnippet(note.content);
      let templateDefaults: Record<string, string> = {};
      for (const note of all) templateDefaults = nextTemplateDefaults(templateDefaults, note);

      const state = get();
      const pending = state.pendingLocalEdits > 0;
      let selectedId = state.selectedId;
      let selectedNote: Note | null = null;
      if (selectedId !== null) {
        const found = all.find((note) => note.id === selectedId);
        if (found) {
          selectedNote =
            pending && state.selectedNote?.id === selectedId ? state.selectedNote : found;
        } else {
          selectedId = null;
        }
      }
      let nextSummaries = summaries;
      if (pending && state.selectedNote) {
        const local = state.selectedNote;
        const localSummary = state.summaries.find((summary) => summary.id === local.id);
        if (localSummary) {
          nextSummaries = summaries.map((summary) =>
            summary.id === local.id ? { ...localSummary } : summary,
          );
        }
      }
      set({
        summaries: nextSummaries,
        dirtyIds,
        selectedId,
        selectedNote,
        snippets,
        templateDefaults,
        searchIds: refreshSelectedSearch(state.searchQuery),
      });
    };

    let refreshChain: Promise<void> = Promise.resolve();

    const refresh = (): Promise<void> => {
      refreshChain = refreshChain.then(runRefresh, runRefresh).catch((error: unknown) => {
        set({ lastError: error instanceof Error ? error.message : String(error) });
      });
      return refreshChain;
    };

    const select = async (id: string | null): Promise<void> => {
      if (get().selectedId !== id) {
        set({ selectedId: id, selectedNote: null });
      }
      writeStorage(SELECTION_STORAGE_KEY, id ?? '');
      await refresh();
    };

    return {
      ready: false,
      summaries: [],
      dirtyIds: [],
      selectedId: initialSelection === '' ? null : initialSelection,
      selectedNote: null,
      view: 'notes',
      viewMode: readViewMode(),
      leftSidebarCollapsed: readLeftSidebarCollapsed(),
      currentFolder: '',
      searchQuery: '',
      searchIds: null,
      collapsedFolders: readCollapsed(),
      conflictBanners: [],
      sync: { status: 'idle', lastSyncedAt: undefined, retryDelayMs: undefined, pendingCount: 0 },
      lastError: null,
      pendingLocalEdits: 0,
      snippets: {},
      templateDefaults: {},
      mobileScreen: 'list',
      mobileScope: { kind: 'all' },
      mobileFocusTitle: false,

      async init(): Promise<void> {
        if (get().ready) return;
        await refresh();
        let selectedId = get().selectedId;
        if (selectedId !== null && !get().summaries.some((summary) => summary.id === selectedId)) {
          // The note may have been selected while the first refresh was still in flight.
          const existing = await store.getNote(selectedId);
          if (!existing) selectedId = null;
        }
        if (selectedId === null) {
          const active = get().summaries.filter(
            (summary) => summary.deletedAt === null && !isTemplatePath(summary.path),
          );
          active.sort(
            (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.path.localeCompare(b.path),
          );
          selectedId = active[0]?.id ?? null;
        }
        if (selectedId !== null) writeStorage(SELECTION_STORAGE_KEY, selectedId);
        const currentNote = get().selectedNote;
        set({
          ready: true,
          selectedId,
          selectedNote: currentNote?.id === selectedId ? currentNote : null,
        });
        await refresh();
      },

      refresh,

      select,

      setView(view: StoreView): void {
        set({ view });
        if (view === 'notes') void refresh();
      },

      setViewMode(mode: ViewMode): void {
        writeStorage(VIEW_MODE_STORAGE_KEY, mode);
        set({ viewMode: mode });
      },

      toggleLeftSidebar(): void {
        const next = !get().leftSidebarCollapsed;
        writeStorage(LEFT_SIDEBAR_STORAGE_KEY, String(next));
        set({ leftSidebarCollapsed: next });
      },

      setCurrentFolder(folder: string): void {
        set({ currentFolder: folder });
      },

      setSearchQuery(query: string): void {
        set({ searchQuery: query, searchIds: refreshSelectedSearch(query) });
      },

      toggleFolder(path: string): void {
        const next = { ...get().collapsedFolders };
        if (next[path] === true) delete next[path];
        else next[path] = true;
        writeStorage(COLLAPSED_STORAGE_KEY, JSON.stringify(next));
        set({ collapsedFolders: next });
      },

      pushConflict(banner: ConflictBanner): void {
        const existing = get().conflictBanners;
        if (existing.some((item) => item.key === banner.key)) return;
        set({ conflictBanners: [...existing, banner] });
      },

      dismissConflict(key: string): void {
        set({ conflictBanners: get().conflictBanners.filter((item) => item.key !== key) });
      },

      setSync(patch: Partial<SyncState>): void {
        set({ sync: { ...get().sync, ...patch } });
      },

      setLastError(message: string | null): void {
        set({ lastError: message });
      },

      applyLocalEdit(id: string, content: string, title: string): void {
        const state = get();
        const now = new Date().toISOString();
        const size = utf8Length(content);
        const summary = state.summaries.find((item) => item.id === id);
        const updatedSummary: NoteSummary | undefined = summary
          ? { ...summary, title, updatedAt: now, size }
          : undefined;
        const selected =
          state.selectedNote && state.selectedNote.id === id
            ? { ...state.selectedNote, content, title, updatedAt: now, size }
            : state.selectedNote;
        const { body } = parseDocument(content);
        const changedNote: Note | null =
          selected && selected.id === id
            ? selected
            : summary
              ? { ...summary, content, title, updatedAt: now, size }
              : null;
        searchIndex.update(id, title, body, summary?.path ?? selected?.path ?? '');
        set({
          summaries: updatedSummary
            ? state.summaries.map((item) => (item.id === id ? updatedSummary : item))
            : state.summaries,
          dirtyIds: state.dirtyIds.includes(id) ? state.dirtyIds : [...state.dirtyIds, id],
          selectedNote: selected,
          snippets: { ...state.snippets, [id]: noteSnippet(content) },
          templateDefaults: nextTemplateDefaults(state.templateDefaults, changedNote),
          searchIds: refreshSelectedSearch(state.searchQuery),
          pendingLocalEdits: state.pendingLocalEdits + 1,
        });
      },

      localEditSettled(): void {
        set({ pendingLocalEdits: Math.max(0, get().pendingLocalEdits - 1) });
      },

      receiveRemoteChange(note: Note): void {
        const state = get();
        const pending = state.pendingLocalEdits > 0;
        const updated = summaryOf(note);
        const hasSummary = state.summaries.some((item) => item.id === note.id);
        const summaries = hasSummary
          ? state.summaries.map((item) => (item.id === note.id ? updated : item))
          : [...state.summaries, updated];
        const selected =
          state.selectedNote && state.selectedNote.id === note.id && !pending
            ? note
            : state.selectedNote;
        const { body } = parseDocument(note.content);
        if (note.deletedAt === null) searchIndex.update(note.id, note.title, body, note.path);
        else searchIndex.remove(note.id);
        set({
          summaries,
          dirtyIds: state.dirtyIds.filter((item) => item !== note.id),
          selectedNote: selected,
          snippets: { ...state.snippets, [note.id]: noteSnippet(note.content) },
          templateDefaults: nextTemplateDefaults(state.templateDefaults, note),
          searchIds: refreshSelectedSearch(state.searchQuery),
        });
      },

      async openNote(id: string, options?: { focusTitle?: boolean }): Promise<void> {
        set({ mobileScreen: 'editor', mobileFocusTitle: options?.focusTitle === true });
        await select(id);
      },

      closeEditor(): void {
        set({ mobileScreen: 'list', mobileFocusTitle: false });
      },

      openBrowse(): void {
        set({ mobileScreen: 'browse' });
      },

      closeBrowse(): void {
        set({ mobileScreen: 'list' });
      },

      openSettings(): void {
        set({ mobileScreen: 'settings' });
      },

      closeSettings(): void {
        set({ mobileScreen: 'browse' });
      },

      setMobileScreen(screen: MobileScreen): void {
        set({ mobileScreen: screen });
      },

      setMobileScope(scope: MobileScope): void {
        set({
          mobileScope: scope,
          mobileScreen: 'list',
          mobileFocusTitle: false,
          searchQuery: '',
          searchIds: null,
        });
      },

      clearMobileFocusTitle(): void {
        set({ mobileFocusTitle: false });
      },
    };
  });

  return api;
}

// The React context lives with the provider module to keep this file usable from tests directly.
export const NotesStoreContext = /* @__PURE__ */ (() =>
  createContext<StoreApi<NotesState> | null>(null))();

export function useNotesStore<T>(selector: (state: NotesState) => T): T {
  const storeApi = useContext(NotesStoreContext);
  if (!storeApi) throw new Error('useNotesStore must be used inside the app provider');
  return useStore(storeApi, selector);
}

export function useNotesStoreApi(): StoreApi<NotesState> {
  const storeApi = useContext(NotesStoreContext);
  if (!storeApi) throw new Error('useNotesStoreApi must be used inside the app provider');
  return storeApi;
}
