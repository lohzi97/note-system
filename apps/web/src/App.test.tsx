import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '@notes/protocol';
import type { SyncEvent, SyncStatus } from '@notes/sync-engine';
import { App } from './App';
import {
  SyncProvider,
  type AppAssetService,
  type AppEngine,
  type AppServices,
} from './state/SyncProvider';
import { NotesDatabase } from './storage/db';
import { DexieNoteStore } from './storage/dexie-store';
import { defaultServerUrl, useSettingsStore } from './settings/settings-store';
import { useAssetsStore } from './assets/asset-store';
import { randomUuid } from './notes/ids';
import { LEFT_SIDEBAR_STORAGE_KEY, parseDocument } from './notes';
import { useUpdaterStore } from './tauri/updater';

vi.mock('./editor/MarkdownEditor', () => ({
  MarkdownEditor: (props: {
    value: string;
    onChange: (next: string) => void;
    readOnly?: boolean;
    documentKey?: string;
  }) => (
    <textarea
      data-testid="editor-mock"
      data-document-key={props.documentKey ?? ''}
      value={props.value}
      readOnly={props.readOnly ?? false}
      onChange={(event) => props.onChange(event.target.value)}
    />
  ),
}));

vi.mock('./preview/MarkdownPreview', () => ({
  MarkdownPreview: (props: { markdown: string; basePath?: string }) => (
    <div data-testid="preview-mock" data-base-path={props.basePath ?? ''}>
      {props.markdown}
    </div>
  ),
}));

interface FakeCalls {
  edit: { id: string; content: string; title: string | undefined }[];
  create: { path: string; content: string; title: string | undefined; id: string | undefined }[];
  move: { id: string; newPath: string; content: string | undefined; title: string | undefined }[];
  delete: string[];
  restore: string[];
  flush: number;
  start: number;
  stop: number;
  handleOnline: number;
  handleOffline: number;
}

interface FakeEngine extends AppEngine {
  calls: FakeCalls;
  emit(event: SyncEvent): void;
  setStatus(
    status: SyncStatus,
    patch?: Partial<{
      pendingCount: number;
      lastSyncedAt: number | undefined;
      retryDelayMs: number | undefined;
    }>,
  ): void;
}

function createFakeEngine(store: DexieNoteStore): FakeEngine {
  const listeners = new Set<(event: SyncEvent) => void>();
  const calls: FakeCalls = {
    edit: [],
    create: [],
    move: [],
    delete: [],
    restore: [],
    flush: 0,
    start: 0,
    stop: 0,
    handleOnline: 0,
    handleOffline: 0,
  };
  let status: SyncStatus = 'live';
  let pendingCount = 0;
  let lastSyncedAt: number | undefined = Date.now();
  let retryDelayMs: number | undefined;

  const emit = (event: SyncEvent): void => {
    for (const listener of [...listeners]) listener(event);
  };

  const engine: FakeEngine = {
    calls,
    emit,
    get status() {
      return status;
    },
    get pendingCount() {
      return pendingCount;
    },
    get lastSyncedAt() {
      return lastSyncedAt;
    },
    get retryDelayMs() {
      return retryDelayMs;
    },
    setStatus(next, patch) {
      status = next;
      if (patch?.pendingCount !== undefined) pendingCount = patch.pendingCount;
      if ('lastSyncedAt' in (patch ?? {})) lastSyncedAt = patch?.lastSyncedAt;
      if ('retryDelayMs' in (patch ?? {})) retryDelayMs = patch?.retryDelayMs;
      emit({ type: 'status', status: next });
    },
    start() {
      calls.start += 1;
    },
    stop() {
      calls.stop += 1;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async edit(id, content, meta) {
      calls.edit.push({ id, content, title: meta?.title });
      const note = await store.getNote(id);
      if (note) {
        await store.upsertLocal(
          { ...note, content, ...(meta?.title !== undefined ? { title: meta.title } : {}) },
          note.rev,
        );
      }
    },
    async create(path, content, meta) {
      calls.create.push({ path, content, title: meta?.title, id: meta?.id });
      const now = new Date().toISOString();
      const note: Note = {
        id: meta?.id ?? randomUuid(),
        path,
        title: meta?.title ?? path,
        rev: 0,
        hash: 'a'.repeat(64),
        size: content.length,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        content,
      };
      await store.upsertLocal(note, 0);
      return note;
    },
    async move(id, newPath, options) {
      calls.move.push({
        id,
        newPath,
        content: options?.content,
        title: options?.title,
      });
      const note = await store.getNote(id);
      if (note) {
        await store.upsertLocal(
          {
            ...note,
            path: newPath,
            ...(options?.content !== undefined ? { content: options.content } : {}),
            ...(options?.title !== undefined ? { title: options.title } : {}),
          },
          note.rev,
        );
      }
    },
    async delete(id) {
      calls.delete.push(id);
      const note = await store.getNote(id);
      if (note) {
        const now = new Date().toISOString();
        await store.applyRemote({ ...note, deletedAt: now, updatedAt: now, size: 0 });
      }
      emit({ type: 'notesChanged' });
    },
    async restore(id) {
      calls.restore.push(id);
      const note = await store.getNote(id);
      if (note) await store.upsertLocal({ ...note, deletedAt: null }, note.rev);
    },
    async flush() {
      calls.flush += 1;
    },
    handleOnline() {
      calls.handleOnline += 1;
    },
    handleOffline() {
      calls.handleOffline += 1;
    },
  };
  return engine;
}

const fakeAssets: AppAssetService = {
  init: async () => undefined,
  refresh: async () => undefined,
  ensureAssets: async () => undefined,
  uploadAsset: async () => null,
  resolveAsset: () => undefined,
  lookupAsset: () => undefined,
};

function makeNote(overrides: Partial<Note> = {}): Note {
  const content = overrides.content ?? '---\ntitle: Hello\n---\n# Hello\n\nBody text\n';
  return {
    id: randomUuid(),
    path: 'notes/hello.md',
    title: 'Hello',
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

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

async function waitFor(check: () => boolean, attempts = 100): Promise<void> {
  for (let i = 0; i < attempts; i += 1) {
    if (check()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2));
    });
  }
}

function mockMatchMedia(mobile: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: mobile && query.includes('max-width: 767px'),
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

describe('App', () => {
  let container: HTMLDivElement;
  let root: Root;
  let db: NotesDatabase;
  let store: DexieNoteStore;
  let counter = 0;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
    window.localStorage.clear();
    window.history.replaceState(null, '');
    useSettingsStore.setState({
      serverUrl: defaultServerUrl(),
      token: '',
      mirrorEnabled: false,
      mirrorDir: '',
      closeToTray: false,
      tokenBackend: 'localStorage',
      keychainReason: null,
    });
    useUpdaterStore.setState({
      phase: 'idle',
      currentVersion: null,
      availableVersion: null,
      notes: null,
      downloadedBytes: 0,
      totalBytes: null,
      error: null,
      dismissedVersion: null,
    });
    useAssetsStore.setState({ assets: {}, urls: {}, version: 0 });
    counter += 1;
    db = new NotesDatabase(`notes-app-app-test-${counter}-${Date.now()}`);
    store = new DexieNoteStore(db);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
    await db.delete();
    Reflect.deleteProperty(window, 'matchMedia');
    window.history.replaceState(null, '');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function render(
    options: {
      engine?: FakeEngine | null;
      configured?: boolean;
    } = {},
  ): Promise<FakeEngine> {
    const engine = options.engine === undefined ? createFakeEngine(store) : options.engine;
    const services: AppServices = {
      store,
      engine,
      assets: fakeAssets,
      configured: options.configured ?? engine !== null,
    };
    await act(async () => {
      root.render(
        <SyncProvider services={services}>
          <App />
        </SyncProvider>,
      );
      await flush();
    });
    return engine as FakeEngine;
  }

  function noteItems(): HTMLElement[] {
    return Array.from(container.querySelectorAll<HTMLElement>('[data-testid="note-item"]'));
  }

  it('shows the setup card on first run with no notes and saves the token on Connect', async () => {
    await render({ engine: null });
    await waitFor(() => container.querySelector('[data-testid="setup-card"]') !== null);
    expect(container.querySelector('[data-testid="setup-card"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="setup-token"]')).not.toBeNull();
    expect(noteItems()).toHaveLength(0);

    const tokenInput = container.querySelector<HTMLInputElement>('[data-testid="setup-token"]');
    if (!tokenInput) throw new Error('missing token input');
    await act(async () => {
      setInputValue(tokenInput, '  my-token  ');
      await flush();
    });
    const connect = container.querySelector<HTMLButtonElement>('[data-testid="setup-connect"]');
    await act(async () => {
      connect?.click();
      await flush();
    });
    expect(useSettingsStore.getState().token).toBe('my-token');
  });

  it('renders notes from the store and shows the body (without frontmatter) in the editor', async () => {
    await store.applyRemote(
      makeNote({
        id: '11111111-1111-4111-8111-111111111111',
        path: 'notes/hello.md',
        title: 'Hello',
        updatedAt: '2026-12-19T11:00:00.000Z',
      }),
    );
    await store.applyRemote(
      makeNote({
        id: '22222222-2222-4222-8222-222222222222',
        path: 'IT/Guide.md',
        title: 'Guide',
        content: '---\ntitle: Guide\n---\n# Guide\n',
        updatedAt: '2026-12-19T12:00:00.000Z',
      }),
    );

    await render();
    await waitFor(() => noteItems().length === 2);
    await waitFor(() => container.querySelector('[data-testid="note-workspace"]') !== null);

    const items = noteItems();
    expect(items).toHaveLength(2);
    expect(
      items.map((item) => item.querySelector('[data-testid="note-item-title"]')?.textContent),
    ).toEqual(['Guide', 'Hello']);
    // The most recently updated note is selected automatically.
    expect(
      container.querySelector('[data-testid="note-workspace"]')?.getAttribute('data-note-id'),
    ).toBe('22222222-2222-4222-8222-222222222222');
    const editor = container.querySelector<HTMLTextAreaElement>('[data-testid="editor-mock"]');
    expect(editor?.value).toBe('# Guide\n');
    expect(container.querySelector('[data-testid="preview-mock"]')?.textContent).toBe('# Guide\n');
    expect(container.querySelector('[data-testid="folder-row"]')?.getAttribute('data-folder')).toBe(
      'IT',
    );
  });

  it('filters the note list with the search box', async () => {
    await store.applyRemote(
      makeNote({
        id: '11111111-1111-4111-8111-111111111111',
        path: 'notes/alpha.md',
        title: 'Alpha',
        content: '---\ntitle: Alpha\n---\nKubernetes deployment notes\n',
      }),
    );
    await store.applyRemote(
      makeNote({
        id: '22222222-2222-4222-8222-222222222222',
        path: 'notes/beta.md',
        title: 'Beta',
        content: '---\ntitle: Beta\n---\nGrocery list\n',
      }),
    );
    await render();
    await waitFor(() => noteItems().length === 2);
    expect(noteItems()).toHaveLength(2);

    const input = container.querySelector<HTMLInputElement>('[data-testid="search-input"]');
    if (!input) throw new Error('missing search input');
    await act(async () => {
      setInputValue(input, 'kubernetes');
      await flush();
    });
    await waitFor(() => noteItems().length === 1);
    expect(noteItems().map((item) => item.getAttribute('data-note-path'))).toEqual([
      'notes/alpha.md',
    ]);

    await act(async () => {
      setInputValue(input, 'beta');
      await flush();
    });
    await waitFor(() => noteItems()[0]?.getAttribute('data-note-path') === 'notes/beta.md');
    expect(noteItems().map((item) => item.getAttribute('data-note-path'))).toEqual([
      'notes/beta.md',
    ]);

    await act(async () => {
      setInputValue(input, '');
      await flush();
    });
    await waitFor(() => noteItems().length === 2);
    expect(noteItems()).toHaveLength(2);
  });

  it('creates, renames and deletes notes through the engine', async () => {
    const engine = await render();
    await waitFor(() => container.querySelector('[data-testid="note-list-empty"]') !== null);
    expect(container.querySelector('[data-testid="empty-note"]')).not.toBeNull();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="new-note-button"]')?.click();
      await flush();
    });
    expect(engine.calls.create).toHaveLength(1);
    expect(engine.calls.create[0]?.path).toBe('Untitled.md');
    expect(engine.calls.create[0]?.content).toContain('title: Untitled');
    expect(engine.calls.create[0]?.id).toBeDefined();
    expect(engine.calls.create[0]?.content).toContain(`id: ${engine.calls.create[0]?.id}`);

    await waitFor(() => noteItems().length === 1);
    expect(noteItems()).toHaveLength(1);
    const created = engine.calls.create[0];
    expect(created).toBeDefined();
    await waitFor(() => container.querySelector('[data-testid="editor-mock"]') !== null);

    const editor = container.querySelector<HTMLTextAreaElement>('[data-testid="editor-mock"]');
    if (!editor) throw new Error('missing editor');
    await act(async () => {
      setInputValue(editor, '# Untitled\n\nHello world\n');
      await flush();
    });
    expect(engine.calls.edit).toHaveLength(1);
    expect(engine.calls.edit[0]?.content).toContain('Hello world');
    expect(engine.calls.edit[0]?.content).toContain('---');

    const titleInput = container.querySelector<HTMLInputElement>(
      '[data-testid="note-title-input"]',
    );
    if (!titleInput) throw new Error('missing title input');
    await act(async () => {
      titleInput.focus();
      setInputValue(titleInput, 'Renamed');
      titleInput.blur();
      await flush();
    });
    expect(engine.calls.move).toHaveLength(1);
    expect(engine.calls.move[0]?.newPath).toBe('Renamed.md');
    expect(engine.calls.move[0]?.title).toBe('Renamed');
    await waitFor(
      () =>
        container.querySelector('[data-testid="breadcrumb-current"]')?.textContent === 'Renamed',
    );
    expect(container.querySelector('[data-testid="breadcrumb-current"]')?.textContent).toBe(
      'Renamed',
    );

    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="delete-note"]')?.click();
      await flush();
    });
    expect(engine.calls.delete).toHaveLength(1);
    expect(engine.calls.delete[0]).toBeDefined();
    await waitFor(() => noteItems().length === 0);
    expect(noteItems()).toHaveLength(0);
  });

  it('reflects engine status in the status bar and shows the offline banner', async () => {
    const engine = await render();

    await act(async () => {
      engine.setStatus('syncing');
      await flush();
    });
    expect(container.querySelector('[data-testid="status-text"]')?.textContent).toBe('Syncing…');

    await act(async () => {
      engine.setStatus('connecting', { retryDelayMs: 4_000 });
      await flush();
    });
    expect(container.querySelector('[data-testid="status-text"]')?.textContent).toBe(
      'Reconnecting in 4 s',
    );

    await act(async () => {
      engine.setStatus('offline', { pendingCount: 3, retryDelayMs: undefined });
      await flush();
    });
    expect(container.querySelector('[data-testid="status-text"]')?.textContent).toBe(
      'Offline · 3 pending',
    );
    expect(container.querySelector('[data-testid="offline-banner"]')).not.toBeNull();

    await act(async () => {
      engine.emit({ type: 'error', message: 'invalid token' });
      engine.setStatus('error', { pendingCount: 0 });
      await flush();
    });
    expect(container.querySelector('[data-testid="status-text"]')?.textContent).toBe(
      'Error: invalid token',
    );

    await act(async () => {
      engine.setStatus('live', { lastSyncedAt: Date.parse('2026-12-19T12:03:00.000Z') });
      await flush();
    });
    expect(container.querySelector('[data-testid="status-text"]')?.textContent).toMatch(
      /^Live · synced /,
    );
    expect(container.querySelector('[data-testid="offline-banner"]')).toBeNull();
  });

  it('clears a stale last error once the engine is live again', async () => {
    const engine = await render();
    await act(async () => {
      engine.emit({ type: 'error', message: 'WebSocket connection error' });
      engine.setStatus('connecting', { retryDelayMs: 2_000 });
      await flush();
    });
    expect(container.querySelector('[data-testid="status-bar"]')?.textContent).toContain(
      'Last error: WebSocket connection error',
    );

    await act(async () => {
      engine.setStatus('live', { lastSyncedAt: Date.parse('2026-12-19T12:05:00.000Z') });
      await flush();
    });
    expect(container.querySelector('[data-testid="status-text"]')?.textContent).toMatch(/^Live/);
    expect(container.querySelector('[data-testid="status-bar"]')?.textContent).not.toContain(
      'Last error',
    );
  });

  it('counts locally dirty notes while offline even when the engine pending count is stale', async () => {
    await store.applyRemote(
      makeNote({ content: '---\ntitle: Hello\n---\n# Hello\n\nBody text\n' }),
    );
    const engine = await render();
    await waitFor(() => container.querySelector('[data-testid="editor-mock"]') !== null);
    const editor = container.querySelector<HTMLTextAreaElement>('[data-testid="editor-mock"]');
    if (!editor) throw new Error('missing editor');
    await act(async () => {
      setInputValue(editor, '# Hello\n\nEdited while offline\n');
      await flush();
    });
    // The engine reports no pending changes (it emits no status event for an offline edit that
    // leaves the status at "offline"); the store's dirty note still counts.
    await act(async () => {
      engine.setStatus('offline', { pendingCount: 0, retryDelayMs: undefined });
      await flush();
    });
    expect(container.querySelector('[data-testid="status-text"]')?.textContent).toBe(
      'Offline · 1 pending',
    );
  });

  it('shows a dismissible conflict banner and opens the conflict copy', async () => {
    const originalId = '11111111-1111-4111-8111-111111111111';
    const copyId = '33333333-3333-4333-8333-333333333333';
    const copyPath = 'notes/hello (conflict 2026-12-19 12-02).md';
    await store.applyRemote(
      makeNote({
        id: originalId,
        path: 'notes/hello.md',
        title: 'Hello',
        updatedAt: '2026-12-19T11:00:00.000Z',
      }),
    );
    await store.applyRemote(
      makeNote({
        id: copyId,
        path: copyPath,
        title: 'hello (conflict 2026-12-19 12-02)',
        content: '---\ntitle: hello (conflict 2026-12-19 12-02)\n---\nConflicted text\n',
        updatedAt: '2026-12-19T12:02:00.000Z',
      }),
    );
    const engine = await render();

    await act(async () => {
      engine.emit({ type: 'conflict', id: originalId, conflictId: copyId, path: copyPath });
      await flush();
    });
    const banner = container.querySelector('[data-testid="conflict-banner"]');
    expect(banner?.textContent).toContain(`Conflict copy created: ${copyPath}`);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="conflict-open"]')?.click();
      await flush();
    });
    expect(
      container.querySelector('[data-testid="note-workspace"]')?.getAttribute('data-note-id'),
    ).toBe(copyId);
    expect(container.querySelector('[data-testid="conflict-banner"]')).toBeNull();

    await act(async () => {
      engine.emit({ type: 'conflict', id: originalId, conflictId: copyId, path: copyPath });
      await flush();
    });
    expect(container.querySelector('[data-testid="conflict-banner"]')).not.toBeNull();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="conflict-dismiss"]')?.click();
      await flush();
    });
    expect(container.querySelector('[data-testid="conflict-banner"]')).toBeNull();
  });

  it('lists tombstones in Trash and restores them through the engine', async () => {
    const trashedId = '44444444-4444-4444-8444-444444444444';
    await store.applyRemote(
      makeNote({
        id: trashedId,
        path: 'notes/gone.md',
        title: 'Gone',
        deletedAt: '2026-12-19T12:30:00.000Z',
        content: '---\ntitle: Gone\n---\n',
        updatedAt: '2026-12-19T12:30:00.000Z',
      }),
    );
    const engine = await render();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="nav-trash"]')?.click();
      await flush();
    });
    await waitFor(() => noteItems().length === 1);
    expect(noteItems()).toHaveLength(1);
    expect(noteItems()[0]?.getAttribute('data-note-path')).toBe('notes/gone.md');

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="note-item-restore"]')?.click();
      await flush();
    });
    expect(engine.calls.restore).toEqual([trashedId]);
  });

  it('shows the desktop section in Settings when running in the Tauri shell', async () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: {},
      configurable: true,
      writable: true,
    });
    useSettingsStore.setState({
      mirrorEnabled: false,
      mirrorDir: '/home/tester/Notes',
      tokenBackend: 'localStorage',
      keychainReason: 'no session bus',
    });
    await render();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="nav-settings"]')?.click();
      await flush();
    });
    await waitFor(() => container.querySelector('[data-testid="settings-desktop"]') !== null);
    expect(container.querySelector('[data-testid="settings-token-storage"]')?.textContent).toBe(
      'Stored in browser storage (keychain unavailable: no session bus)',
    );
    expect(container.querySelector('[data-testid="settings-mirror-dir"]')?.textContent).toBe(
      '/home/tester/Notes',
    );
    expect(container.querySelector('[data-testid="settings-desktop"]')?.textContent).toContain(
      'Files appear as plain markdown; edits there are not synced back',
    );

    const toggle = container.querySelector<HTMLInputElement>(
      '[data-testid="settings-mirror-enabled"]',
    );
    expect(toggle?.checked).toBe(false);
    await act(async () => {
      toggle?.click();
      await flush();
    });
    expect(useSettingsStore.getState().mirrorEnabled).toBe(true);
    expect(
      container.querySelector<HTMLInputElement>('[data-testid="settings-mirror-enabled"]')?.checked,
    ).toBe(true);

    await act(async () => {
      useSettingsStore.setState({ tokenBackend: 'keychain', keychainReason: null });
      await flush();
    });
    expect(container.querySelector('[data-testid="settings-token-storage"]')?.textContent).toBe(
      'Stored in system keychain',
    );

    const closeToTray = container.querySelector<HTMLInputElement>(
      '[data-testid="settings-close-to-tray"]',
    );
    expect(closeToTray?.checked).toBe(false);
    await act(async () => {
      closeToTray?.click();
      await flush();
    });
    expect(useSettingsStore.getState().closeToTray).toBe(true);
    expect(
      container.querySelector<HTMLInputElement>('[data-testid="settings-close-to-tray"]')?.checked,
    ).toBe(true);
    expect(
      container.querySelector<HTMLInputElement>('[data-testid="settings-autostart"]')?.disabled,
    ).toBe(true);
    expect(container.querySelector('[data-testid="settings-autostart-hint"]')).not.toBeNull();

    await act(async () => {
      useUpdaterStore.setState({
        phase: 'current',
        currentVersion: '0.2.0',
        availableVersion: null,
        error: null,
      });
      await flush();
    });
    expect(container.querySelector('[data-testid="settings-update-status"]')?.textContent).toBe(
      "You're on v0.2.0 · Up to date",
    );

    await act(async () => {
      useUpdaterStore.setState({ phase: 'available', availableVersion: '0.3.0' });
      await flush();
    });
    expect(container.querySelector('[data-testid="settings-update-status"]')?.textContent).toBe(
      "You're on v0.2.0 · v0.3.0 available",
    );
    expect(container.querySelector('[data-testid="settings-install-update"]')?.textContent).toBe(
      'Install v0.3.0',
    );

    const checkButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="settings-check-updates"]',
    );
    expect(checkButton).not.toBeNull();
    await act(async () => {
      checkButton?.click();
      await flush();
    });
    await waitFor(() => useUpdaterStore.getState().phase === 'error');
    await waitFor(() =>
      (
        container.querySelector('[data-testid="settings-update-status"]')?.textContent ?? ''
      ).includes('Update failed:'),
    );
  });

  it('shows the update banner, progress and dismisses it with Later', async () => {
    useUpdaterStore.setState({
      phase: 'available',
      currentVersion: '0.2.0',
      availableVersion: '0.3.0',
      notes: 'Fixes',
      dismissedVersion: null,
    });
    await render();
    await waitFor(() => container.querySelector('[data-testid="update-banner"]') !== null);
    expect(container.querySelector('[data-testid="update-available"]')?.textContent).toBe(
      'Update available — v0.3.0',
    );
    expect(container.querySelector('[data-testid="update-install"]')?.textContent).toBe('Install');
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="update-later"]')?.click();
      await flush();
    });
    expect(useUpdaterStore.getState().dismissedVersion).toBe('0.3.0');
    expect(container.querySelector('[data-testid="update-banner"]')).toBeNull();
  });

  it('shows download progress in the banner', async () => {
    useUpdaterStore.setState({
      phase: 'downloading',
      currentVersion: '0.2.0',
      availableVersion: '0.3.0',
      downloadedBytes: 50,
      totalBytes: 200,
      dismissedVersion: null,
    });
    await render();
    await waitFor(() => container.querySelector('[data-testid="update-progress"]') !== null);
    expect(container.querySelector('[data-testid="update-progress"]')?.textContent).toBe(
      'Downloading v0.3.0… 25%',
    );
    expect(container.querySelector('[data-testid="update-install"]')).toBeNull();
  });

  it('opens History, diffs the oldest revision and restores it through the engine', async () => {
    const noteId = '11111111-1111-4111-8111-111111111111';
    const current = '---\ntitle: Hello\n---\n# Hello\n\ncurrent text\n';
    const oldest = '---\ntitle: Hello\n---\n# Hello\n\nold text\n';
    await store.applyRemote(
      makeNote({
        id: noteId,
        path: 'notes/hello.md',
        title: 'Hello',
        rev: 3,
        content: current,
      }),
    );
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const json = (body: unknown): Response =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      if (url.endsWith(`/api/v1/notes/${noteId}/history`)) {
        return json({
          note: {
            id: noteId,
            path: 'notes/hello.md',
            title: 'Hello',
            rev: 3,
            hash: 'c'.repeat(64),
            size: current.length,
            createdAt: '2026-12-19T10:00:00.000Z',
            updatedAt: '2026-12-19T10:02:00.000Z',
            deletedAt: null,
          },
          revisions: [
            {
              rev: 3,
              hash: 'c'.repeat(64),
              size: current.length,
              changedAt: '2026-12-19T10:02:00.000Z',
            },
            {
              rev: 1,
              hash: 'a'.repeat(64),
              size: oldest.length,
              changedAt: '2026-12-19T10:00:00.000Z',
            },
          ],
        });
      }
      if (url.endsWith(`/api/v1/notes/${noteId}/revisions/1`)) {
        return json({
          rev: 1,
          hash: 'a'.repeat(64),
          size: oldest.length,
          changedAt: '2026-12-19T10:00:00.000Z',
          content: oldest,
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const engine = await render();
    await waitFor(() => container.querySelector('[data-testid="note-workspace"]') !== null);
    const historyButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="history-open"]',
    );
    expect(historyButton?.getAttribute('aria-label')).toBe('History');
    expect(historyButton?.getAttribute('title')).toBe('History');
    expect(historyButton?.className).toContain('h-11');
    expect(historyButton?.className).toContain('w-11');

    await act(async () => {
      historyButton?.click();
      await flush();
    });
    await waitFor(() => document.querySelector('[data-testid="history-dialog"]') !== null);
    await waitFor(() => document.querySelector('[data-testid="history-rev-1"]') !== null);
    // The sidebar shortcut is ignored while a modal dialog is open.
    const leftSidebar = container.querySelector('[data-testid="left-sidebar"]');
    expect(leftSidebar?.hasAttribute('hidden')).toBe(false);
    const blockedShortcut = new KeyboardEvent('keydown', {
      key: '\\',
      code: 'Backslash',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      window.dispatchEvent(blockedShortcut);
      await flush();
    });
    expect(blockedShortcut.defaultPrevented).toBe(false);
    expect(leftSidebar?.hasAttribute('hidden')).toBe(false);
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="history-rev-1"]')?.click();
      await flush();
    });
    await waitFor(() => document.querySelector('[data-testid="history-diff"]') !== null);
    const diff = document.querySelector('[data-testid="history-diff"]');
    expect(diff?.querySelector('[data-diff="removed"]')?.textContent).toContain('old text');
    expect(diff?.querySelector('[data-diff="added"]')?.textContent).toContain('current text');

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="history-restore"]')?.click();
      await flush();
    });
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="history-restore-confirm"]')?.click();
      await flush();
    });
    await waitFor(() => engine.calls.edit.length === 1);
    expect(engine.calls.edit[0]).toMatchObject({ id: noteId, content: oldest });
    await waitFor(() => document.querySelector('[data-testid="history-restored"]') !== null);

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="history-close"]')?.click();
      await flush();
    });
    await waitFor(() => document.querySelector('[data-testid="history-dialog"]') === null);
  });

  it('collapses the left sidebar, remembers the preference and follows the keyboard shortcut', async () => {
    await store.applyRemote(
      makeNote({
        id: '11111111-1111-4111-8111-111111111111',
        path: 'notes/hello.md',
        title: 'Hello',
      }),
    );
    await render();
    await waitFor(() => container.querySelector('[data-testid="note-workspace"]') !== null);

    const leftSidebar = container.querySelector<HTMLElement>('[data-testid="left-sidebar"]');
    if (!leftSidebar) throw new Error('missing left sidebar wrapper');
    const toggle = (): HTMLButtonElement | null =>
      container.querySelector<HTMLButtonElement>('[data-testid="left-sidebar-toggle"]');
    expect(leftSidebar.hasAttribute('hidden')).toBe(false);
    expect(leftSidebar.querySelector('[data-testid="sidebar"]')).not.toBeNull();
    expect(leftSidebar.querySelector('[data-testid="note-list"]')).not.toBeNull();
    expect(toggle()?.getAttribute('aria-expanded')).toBe('true');
    expect(toggle()?.getAttribute('aria-controls')).toBe('left-sidebar');
    expect(toggle()?.getAttribute('aria-label')).toBe('Hide left sidebar');

    await act(async () => {
      toggle()?.click();
      await flush();
    });
    expect(leftSidebar.hasAttribute('hidden')).toBe(true);
    expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
    expect(toggle()?.getAttribute('aria-label')).toBe('Show left sidebar');
    expect(window.localStorage.getItem(LEFT_SIDEBAR_STORAGE_KEY)).toBe('true');

    await act(async () => {
      toggle()?.click();
      await flush();
    });
    expect(leftSidebar.hasAttribute('hidden')).toBe(false);
    expect(toggle()?.getAttribute('aria-expanded')).toBe('true');
    expect(window.localStorage.getItem(LEFT_SIDEBAR_STORAGE_KEY)).toBe('false');

    const shortcut = new KeyboardEvent('keydown', {
      key: '\\',
      code: 'Backslash',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      window.dispatchEvent(shortcut);
      await flush();
    });
    expect(shortcut.defaultPrevented).toBe(true);
    expect(leftSidebar.hasAttribute('hidden')).toBe(true);
    expect(toggle()?.getAttribute('aria-expanded')).toBe('false');

    const plain = new KeyboardEvent('keydown', {
      key: '\\',
      code: 'Backslash',
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      window.dispatchEvent(plain);
      await flush();
    });
    expect(plain.defaultPrevented).toBe(false);
    expect(leftSidebar.hasAttribute('hidden')).toBe(true);
  });

  it('moves focus to the toggle only when collapsing from inside the sidebar', async () => {
    await store.applyRemote(
      makeNote({
        id: '11111111-1111-4111-8111-111111111111',
        path: 'notes/hello.md',
        title: 'Hello',
      }),
    );
    await render();
    await waitFor(() => container.querySelector('[data-testid="note-workspace"]') !== null);

    const leftSidebar = container.querySelector<HTMLElement>('[data-testid="left-sidebar"]');
    const searchInput = container.querySelector<HTMLInputElement>('[data-testid="search-input"]');
    const titleInput = container.querySelector<HTMLInputElement>(
      '[data-testid="note-title-input"]',
    );
    if (!leftSidebar || !searchInput || !titleInput) throw new Error('missing sidebar test nodes');
    const toggle = (): HTMLButtonElement | null =>
      container.querySelector<HTMLButtonElement>('[data-testid="left-sidebar-toggle"]');
    const press = async (modifiers: {
      ctrlKey?: boolean;
      metaKey?: boolean;
      shiftKey?: boolean;
      altKey?: boolean;
    }): Promise<KeyboardEvent> => {
      const event = new KeyboardEvent('keydown', {
        key: '\\',
        code: 'Backslash',
        bubbles: true,
        cancelable: true,
        ...modifiers,
      });
      await act(async () => {
        window.dispatchEvent(event);
        await flush();
      });
      return event;
    };

    searchInput.focus();
    expect(document.activeElement).toBe(searchInput);
    let event = await press({ ctrlKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(leftSidebar.hasAttribute('hidden')).toBe(true);
    expect(document.activeElement).toBe(toggle());

    titleInput.focus();
    expect(document.activeElement).toBe(titleInput);
    event = await press({ ctrlKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(leftSidebar.hasAttribute('hidden')).toBe(false);
    expect(document.activeElement).toBe(titleInput);

    event = await press({ ctrlKey: true, shiftKey: true });
    expect(event.defaultPrevented).toBe(false);
    expect(leftSidebar.hasAttribute('hidden')).toBe(false);
    event = await press({ ctrlKey: true, altKey: true });
    expect(event.defaultPrevented).toBe(false);
    expect(leftSidebar.hasAttribute('hidden')).toBe(false);

    event = await press({ metaKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(leftSidebar.hasAttribute('hidden')).toBe(true);
    expect(document.activeElement).toBe(titleInput);
    event = await press({ metaKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(leftSidebar.hasAttribute('hidden')).toBe(false);
  });

  it('seeds a new note in a folder with the default template body', async () => {
    const templateId = '55555555-5555-4555-8555-555555555555';
    await store.applyRemote(
      makeNote({
        id: templateId,
        path: 'Projects/_templates/Meeting.md',
        title: 'Meeting',
        content:
          '---\nid: 55555555-5555-4555-8555-555555555555\ntitle: Meeting\ndefault: true\n---\n# Meeting\n\n## Agenda\n',
        updatedAt: '2026-12-19T09:00:00.000Z',
      }),
    );
    await store.applyRemote(
      makeNote({
        id: '66666666-6666-4666-8666-666666666666',
        path: 'Projects/Existing.md',
        title: 'Existing',
        content: '---\ntitle: Existing\n---\nExisting body\n',
        updatedAt: '2026-12-19T08:00:00.000Z',
      }),
    );
    const engine = await render();
    await waitFor(
      () => container.querySelector('[data-testid="folder-row"][data-folder="Projects"]') !== null,
    );
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="folder-row"][data-folder="Projects"]')
        ?.click();
      await flush();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="new-note-button"]')?.click();
      await flush();
    });
    await waitFor(() => engine.calls.create.length === 1);
    const created = engine.calls.create[0];
    expect(created?.path).toBe('Projects/Untitled.md');
    const content = created?.content ?? '';
    expect(content).toContain('# Meeting');
    expect(content).toContain('## Agenda');
    expect(content).toContain('title: Untitled');
    expect(content).toContain(`id: ${created?.id ?? ''}`);
    expect(content).not.toContain('default:');
  });

  it('seeds a new note with the live body of the selected default template', async () => {
    const templateId = '55555555-5555-4555-8555-555555555555';
    await store.applyRemote(
      makeNote({
        id: templateId,
        path: 'Projects/_templates/Meeting.md',
        title: 'Meeting',
        content:
          '---\nid: 55555555-5555-4555-8555-555555555555\ntitle: Meeting\ndefault: true\n---\n# Old body\n',
        updatedAt: '2026-12-19T09:00:00.000Z',
      }),
    );
    await store.applyRemote(
      makeNote({
        id: '66666666-6666-4666-8666-666666666666',
        path: 'Projects/Existing.md',
        title: 'Existing',
        content: '---\ntitle: Existing\n---\nExisting body\n',
        updatedAt: '2026-12-19T08:00:00.000Z',
      }),
    );
    const staleTemplate = await store.getNote(templateId);
    if (!staleTemplate) throw new Error('missing template note');
    const engine = await render();
    await waitFor(
      () =>
        container.querySelector('[data-testid="folder-row"][data-folder="Projects/_templates"]') !==
        null,
    );
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[data-testid="folder-row"][data-folder="Projects/_templates"]',
        )
        ?.click();
      await flush();
    });
    await waitFor(
      () =>
        container.querySelector(
          '[data-testid="note-item"][data-note-path="Projects/_templates/Meeting.md"]',
        ) !== null,
    );
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[data-testid="note-item"][data-note-path="Projects/_templates/Meeting.md"] [data-testid="note-item-select"]',
        )
        ?.click();
      await flush();
    });
    await waitFor(
      () =>
        container.querySelector('[data-testid="note-workspace"]')?.getAttribute('data-note-id') ===
        templateId,
    );
    const editor = container.querySelector<HTMLTextAreaElement>('[data-testid="editor-mock"]');
    if (!editor) throw new Error('missing editor');
    await act(async () => {
      setInputValue(editor, '# Fresh body\n');
      await flush();
    });
    expect(engine.calls.edit[0]?.id).toBe(templateId);
    // Simulate the local store lagging behind the in-memory selected note.
    const getNote = store.getNote.bind(store);
    vi.spyOn(store, 'getNote').mockImplementation(async (id) =>
      id === templateId ? staleTemplate : getNote(id),
    );
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="folder-row"][data-folder="Projects"]')
        ?.click();
      await flush();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="new-note-button"]')?.click();
      await flush();
    });
    await waitFor(() => engine.calls.create.length === 1);
    const created = engine.calls.create[0];
    expect(created?.path).toBe('Projects/Untitled.md');
    const content = created?.content ?? '';
    expect(content).toContain('# Fresh body');
    expect(content).not.toContain('# Old body');
  });

  it('leaves the body empty when the folder has no template', async () => {
    await store.applyRemote(
      makeNote({
        id: '11111111-1111-4111-8111-111111111111',
        path: 'Notes/Existing.md',
        title: 'Existing',
        content: '---\ntitle: Existing\n---\nExisting body\n',
      }),
    );
    const engine = await render();
    await waitFor(
      () => container.querySelector('[data-testid="folder-row"][data-folder="Notes"]') !== null,
    );
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="folder-row"][data-folder="Notes"]')
        ?.click();
      await flush();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="new-note-button"]')?.click();
      await flush();
    });
    await waitFor(() => engine.calls.create.length === 1);
    expect(engine.calls.create[0]?.path).toBe('Notes/Untitled.md');
    expect(parseDocument(engine.calls.create[0]?.content ?? '').body).toBe('');
  });

  it('creates folder placeholder notes without a template body', async () => {
    await store.applyRemote(
      makeNote({
        id: '55555555-5555-4555-8555-555555555555',
        path: 'Projects/_templates/Meeting.md',
        title: 'Meeting',
        content: '---\ntitle: Meeting\ndefault: true\n---\n# Meeting\n',
        updatedAt: '2026-12-19T09:00:00.000Z',
      }),
    );
    await store.applyRemote(
      makeNote({
        id: '11111111-1111-4111-8111-111111111111',
        path: 'Projects/Existing.md',
        title: 'Existing',
        content: '---\ntitle: Existing\n---\nExisting body\n',
        updatedAt: '2026-12-19T10:00:00.000Z',
      }),
    );
    const engine = await render();
    await waitFor(
      () => container.querySelector('[data-testid="folder-row"][data-folder="Projects"]') !== null,
    );
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="new-folder-button"]')?.click();
      await flush();
    });
    const input = container.querySelector<HTMLInputElement>('[data-testid="new-folder-input"]');
    if (!input) throw new Error('missing folder input');
    await act(async () => {
      setInputValue(input, 'Projects/New');
      await flush();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="new-folder-create"]')?.click();
      await flush();
    });
    await waitFor(() => engine.calls.create.length === 1);
    const created = engine.calls.create[0];
    expect(created?.path).toBe('Projects/New/Untitled.md');
    expect(parseDocument(created?.content ?? '').body).toBe('');
    expect(created?.content ?? '').not.toContain('# Meeting');
  });

  it('shows the template picker only for empty non-template active notes', async () => {
    const emptyId = '11111111-1111-4111-8111-111111111111';
    const fullId = '22222222-2222-4222-8222-222222222222';
    const templateId = '33333333-3333-4333-8333-333333333333';
    const trashedId = '44444444-4444-4444-8444-444444444444';
    await store.applyRemote(
      makeNote({
        id: templateId,
        path: 'Notes/_templates/Meeting.md',
        title: 'Meeting',
        content: '---\ntitle: Meeting\n---\n# Meeting\n',
        updatedAt: '2026-12-19T09:00:00.000Z',
      }),
    );
    await store.applyRemote(
      makeNote({
        id: trashedId,
        path: 'Notes/Gone.md',
        title: 'Gone',
        content: '---\ntitle: Gone\n---\n',
        deletedAt: '2026-12-19T12:30:00.000Z',
        updatedAt: '2026-12-19T12:30:00.000Z',
      }),
    );
    await store.applyRemote(
      makeNote({
        id: fullId,
        path: 'Notes/Full.md',
        title: 'Full',
        content: '---\ntitle: Full\n---\nHas content\n',
        updatedAt: '2026-12-19T12:00:00.000Z',
      }),
    );
    await store.applyRemote(
      makeNote({
        id: emptyId,
        path: 'Notes/Empty.md',
        title: 'Empty',
        content: '---\ntitle: Empty\n---\n',
        updatedAt: '2026-12-19T13:00:00.000Z',
      }),
    );
    await render();
    await waitFor(
      () =>
        container.querySelector('[data-testid="note-workspace"]')?.getAttribute('data-note-id') ===
        emptyId,
    );
    expect(container.querySelector('[data-testid="template-picker"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-testid="template-option"]')).toHaveLength(1);

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[data-testid="note-item"][data-note-path="Notes/Full.md"] [data-testid="note-item-select"]',
        )
        ?.click();
      await flush();
    });
    await waitFor(
      () =>
        container.querySelector('[data-testid="note-workspace"]')?.getAttribute('data-note-id') ===
        fullId,
    );
    expect(container.querySelector('[data-testid="template-picker"]')).toBeNull();

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[data-testid="folder-row"][data-folder="Notes/_templates"]',
        )
        ?.click();
      await flush();
    });
    await waitFor(
      () =>
        container.querySelector(
          '[data-testid="note-item"][data-note-path="Notes/_templates/Meeting.md"]',
        ) !== null,
    );
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[data-testid="note-item"][data-note-path="Notes/_templates/Meeting.md"] [data-testid="note-item-select"]',
        )
        ?.click();
      await flush();
    });
    await waitFor(
      () =>
        container.querySelector('[data-testid="note-workspace"]')?.getAttribute('data-note-id') ===
        templateId,
    );
    expect(container.querySelector('[data-testid="template-picker"]')).toBeNull();
    expect(container.querySelector('[data-testid="template-badge"]')).not.toBeNull();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="nav-trash"]')?.click();
      await flush();
    });
    await waitFor(
      () =>
        container.querySelector('[data-testid="note-item"][data-note-path="Notes/Gone.md"]') !==
        null,
    );
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[data-testid="note-item"][data-note-path="Notes/Gone.md"] [data-testid="note-item-select"]',
        )
        ?.click();
      await flush();
    });
    await waitFor(
      () =>
        container.querySelector('[data-testid="note-workspace"]')?.getAttribute('data-note-id') ===
        trashedId,
    );
    expect(container.querySelector('[data-testid="template-picker"]')).toBeNull();
  });

  it('applies a template body to the selected empty note and keeps its frontmatter', async () => {
    const templateId = '22222222-2222-4222-8222-222222222222';
    const emptyId = '11111111-1111-4111-8111-111111111111';
    await store.applyRemote(
      makeNote({
        id: templateId,
        path: 'Notes/_templates/Meeting.md',
        title: 'Meeting',
        content:
          '---\nid: 22222222-2222-4222-8222-222222222222\ntitle: Meeting\ndefault: true\n---\n# Meeting\n\n- Attendees\n',
        updatedAt: '2026-12-19T09:00:00.000Z',
      }),
    );
    await store.applyRemote(
      makeNote({
        id: emptyId,
        path: 'Notes/Empty.md',
        title: 'Empty',
        content: `---\nid: ${emptyId}\ntitle: Empty\ncreated: 2026-12-19T10:00:00.000Z\nupdated: 2026-12-19T10:00:00.000Z\n---\n`,
        updatedAt: '2026-12-19T10:00:00.000Z',
      }),
    );
    const engine = await render();
    await waitFor(() => container.querySelector('[data-testid="template-picker"]') !== null);
    const option = container.querySelector<HTMLButtonElement>('[data-testid="template-option"]');
    if (!option) throw new Error('missing template option');
    expect(option.getAttribute('data-template-id')).toBe(templateId);
    expect(option.textContent).toContain('Meeting');
    expect(option.textContent).toContain('default');

    await act(async () => {
      option.click();
      await flush();
    });
    await waitFor(() => engine.calls.edit.length === 1);
    const edited = engine.calls.edit[0];
    expect(edited?.id).toBe(emptyId);
    expect(edited?.content).toContain('# Meeting');
    expect(edited?.content).toContain('- Attendees');
    expect(edited?.content).toContain('title: Empty');
    expect(edited?.content).toContain(`id: ${emptyId}`);
    expect(edited?.content).not.toContain('default:');
    const editor = container.querySelector<HTMLTextAreaElement>('[data-testid="editor-mock"]');
    expect(editor?.value).toBe('# Meeting\n\n- Attendees\n');
    expect(container.querySelector('[data-testid="template-picker"]')).toBeNull();
  });

  it('ignores applying a template that was tombstoned after the picker rendered', async () => {
    const templateId = '22222222-2222-4222-8222-222222222222';
    const emptyId = '11111111-1111-4111-8111-111111111111';
    await store.applyRemote(
      makeNote({
        id: templateId,
        path: 'Notes/_templates/Meeting.md',
        title: 'Meeting',
        content: '---\ntitle: Meeting\n---\n# Meeting\n\n- Attendees\n',
        updatedAt: '2026-12-19T09:00:00.000Z',
      }),
    );
    await store.applyRemote(
      makeNote({
        id: emptyId,
        path: 'Notes/Empty.md',
        title: 'Empty',
        content: `---\nid: ${emptyId}\ntitle: Empty\n---\n`,
        updatedAt: '2026-12-19T10:00:00.000Z',
      }),
    );
    const engine = await render();
    await waitFor(() => container.querySelector('[data-testid="template-picker"]') !== null);
    const option = container.querySelector<HTMLButtonElement>('[data-testid="template-option"]');
    if (!option) throw new Error('missing template option');
    const template = await store.getNote(templateId);
    if (!template) throw new Error('missing template note');
    await store.applyRemote({
      ...template,
      deletedAt: '2026-12-19T12:00:00.000Z',
      updatedAt: '2026-12-19T12:00:00.000Z',
      content: '',
    });

    await act(async () => {
      option.click();
      await flush();
    });
    expect(engine.calls.edit).toHaveLength(0);
    const editor = container.querySelector<HTMLTextAreaElement>('[data-testid="editor-mock"]');
    expect(editor?.value).toBe('');
  });

  it('creates a template note in the folder _templates and selects it', async () => {
    await store.applyRemote(
      makeNote({
        id: '11111111-1111-4111-8111-111111111111',
        path: 'Projects/Empty.md',
        title: 'Empty',
        content: '---\ntitle: Empty\n---\n',
      }),
    );
    const engine = await render();
    await waitFor(() => container.querySelector('[data-testid="template-picker"]') !== null);
    expect(container.querySelector('[data-testid="template-picker-empty"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="template-option"]')).toBeNull();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="template-new"]')?.click();
      await flush();
    });
    await waitFor(() => engine.calls.create.length === 1);
    const created = engine.calls.create[0];
    expect(created?.path).toBe('Projects/_templates/Untitled.md');
    expect(parseDocument(created?.content ?? '').body).toBe('');
    await waitFor(
      () =>
        container.querySelector('[data-testid="note-workspace"]')?.getAttribute('data-note-id') ===
        created?.id,
    );
    const titleInput = container.querySelector<HTMLInputElement>(
      '[data-testid="note-title-input"]',
    );
    expect(titleInput?.value).toBe('Untitled');
    expect(container.querySelector('[data-testid="template-badge"]')?.textContent).toBe('Template');
    const toggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="template-default-toggle"]',
    );
    expect(toggle?.getAttribute('aria-pressed')).toBe('false');
    expect(toggle?.getAttribute('title')).toBe('New notes in Projects start with this template');
    expect(container.querySelector('[data-testid="template-picker"]')).toBeNull();
  });

  it('toggles the default template flag and moves the default off a previous template in the folder', async () => {
    const alphaId = '11111111-1111-4111-8111-111111111111';
    const betaId = '22222222-2222-4222-8222-222222222222';
    await store.applyRemote(
      makeNote({
        id: alphaId,
        path: 'Projects/_templates/Alpha.md',
        title: 'Alpha',
        content: `---\nid: ${alphaId}\ntitle: Alpha\ndefault: true\n---\nAlpha body\n`,
        updatedAt: '2026-12-19T09:00:00.000Z',
      }),
    );
    await store.applyRemote(
      makeNote({
        id: betaId,
        path: 'Projects/_templates/Beta.md',
        title: 'Beta',
        content: `---\nid: ${betaId}\ntitle: Beta\n---\nBeta body\n`,
        updatedAt: '2026-12-19T09:30:00.000Z',
      }),
    );
    const engine = await render();
    await waitFor(
      () =>
        container.querySelector('[data-testid="folder-row"][data-folder="Projects/_templates"]') !==
        null,
    );
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[data-testid="folder-row"][data-folder="Projects/_templates"]',
        )
        ?.click();
      await flush();
    });
    await waitFor(
      () =>
        container.querySelector(
          '[data-testid="note-item"][data-note-path="Projects/_templates/Beta.md"]',
        ) !== null,
    );
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[data-testid="note-item"][data-note-path="Projects/_templates/Beta.md"] [data-testid="note-item-select"]',
        )
        ?.click();
      await flush();
    });
    await waitFor(
      () =>
        container.querySelector('[data-testid="note-workspace"]')?.getAttribute('data-note-id') ===
        betaId,
    );
    const toggle = (): HTMLButtonElement | null =>
      container.querySelector<HTMLButtonElement>('[data-testid="template-default-toggle"]');
    expect(toggle()?.getAttribute('aria-pressed')).toBe('false');
    expect(toggle()?.getAttribute('title')).toBe('New notes in Projects start with this template');

    await act(async () => {
      toggle()?.click();
      await flush();
    });
    await waitFor(() => toggle()?.getAttribute('aria-pressed') === 'true');
    await waitFor(() => engine.calls.edit.length === 2);
    const alphaEdit = engine.calls.edit.find((call) => call.id === alphaId);
    const betaEdit = engine.calls.edit.find((call) => call.id === betaId);
    expect(betaEdit?.content).toContain('default: true');
    expect(alphaEdit?.content).not.toContain('default:');
    expect(alphaEdit?.content).toContain('Alpha body');
    expect(toggle()?.getAttribute('title')).toBe(
      'New notes in Projects no longer start with this template',
    );
    await act(async () => {
      await flush();
    });
    expect(
      parseDocument((await store.getNote(alphaId))?.content ?? '').frontmatter.default,
    ).toBeUndefined();
    expect(parseDocument((await store.getNote(betaId))?.content ?? '').frontmatter.default).toBe(
      true,
    );

    await act(async () => {
      toggle()?.click();
      await flush();
    });
    await waitFor(() => toggle()?.getAttribute('aria-pressed') === 'false');
    await waitFor(() => engine.calls.edit.length === 3);
    await act(async () => {
      await flush();
    });
    const betaFinal = parseDocument((await store.getNote(betaId))?.content ?? '');
    expect(betaFinal.frontmatter.default).toBeUndefined();
    expect(betaFinal.body).toBe('Beta body\n');
  });

  it('inherits templates and the default from an ancestor folder', async () => {
    const templateId = '22222222-2222-4222-8222-222222222222';
    await store.applyRemote(
      makeNote({
        id: templateId,
        path: 'Projects/_templates/Meeting.md',
        title: 'Meeting',
        content: '---\ntitle: Meeting\ndefault: true\n---\n# Meeting body\n',
        updatedAt: '2026-12-19T09:00:00.000Z',
      }),
    );
    await store.applyRemote(
      makeNote({
        id: '11111111-1111-4111-8111-111111111111',
        path: 'Projects/Sub/Note.md',
        title: 'Note',
        content: '---\ntitle: Note\n---\n',
        updatedAt: '2026-12-19T10:00:00.000Z',
      }),
    );
    const engine = await render();
    await waitFor(
      () =>
        container.querySelector('[data-testid="folder-row"][data-folder="Projects/Sub"]') !== null,
    );
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="folder-row"][data-folder="Projects/Sub"]')
        ?.click();
      await flush();
    });
    await waitFor(
      () =>
        container.querySelector(
          '[data-testid="note-item"][data-note-path="Projects/Sub/Note.md"]',
        ) !== null,
    );
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[data-testid="note-item"][data-note-path="Projects/Sub/Note.md"] [data-testid="note-item-select"]',
        )
        ?.click();
      await flush();
    });
    await waitFor(() => container.querySelector('[data-testid="template-picker"]') !== null);
    const option = container.querySelector<HTMLButtonElement>('[data-testid="template-option"]');
    if (!option) throw new Error('missing inherited template option');
    expect(option.getAttribute('data-template-id')).toBe(templateId);
    expect(option.textContent).toContain('Meeting');
    expect(option.textContent).toContain('default');

    await act(async () => {
      option.click();
      await flush();
    });
    await waitFor(() => engine.calls.edit.length === 1);
    expect(engine.calls.edit[0]?.content).toContain('# Meeting body');
    const editor = container.querySelector<HTMLTextAreaElement>('[data-testid="editor-mock"]');
    expect(editor?.value).toBe('# Meeting body\n');

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="new-note-button"]')?.click();
      await flush();
    });
    await waitFor(() => engine.calls.create.length === 1);
    expect(engine.calls.create[0]?.path).toBe('Projects/Sub/Untitled.md');
    expect(engine.calls.create[0]?.content ?? '').toContain('# Meeting body');
  });

  describe('on a phone viewport', () => {
    beforeEach(() => {
      mockMatchMedia(true);
    });

    it('renders the mobile list without the editor and opens a note on tap', async () => {
      const noteId = '11111111-1111-4111-8111-111111111111';
      await store.applyRemote(
        makeNote({
          id: noteId,
          path: 'notes/hello.md',
          title: 'Hello',
          content: '---\ntitle: Hello\n---\n# Hello\n\nBody text\n',
        }),
      );
      await render();
      await waitFor(() => container.querySelector('[data-testid="mobile-list"]') !== null);
      expect(container.querySelector('[data-testid="sidebar"]')).toBeNull();
      expect(container.querySelector('[data-testid="left-sidebar-toggle"]')).toBeNull();
      expect(container.querySelector('[data-testid="status-bar"]')).toBeNull();
      expect(container.querySelector('[data-testid="note-workspace"]')).toBeNull();
      expect(container.querySelector('[data-testid="mobile-app-bar"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="mobile-sync-dot"]')).not.toBeNull();
      await waitFor(
        () => container.querySelectorAll('[data-testid="mobile-row-select"]').length === 1,
      );
      const row = container.querySelector(`[data-testid="mobile-row-${noteId}"]`);
      expect(row?.textContent).toContain('Hello');
      expect(row?.textContent).toContain('Body text');
      expect(row?.textContent).not.toContain('notes/hello.md');

      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="mobile-row-select"]')?.click();
        await flush();
      });
      await waitFor(() => container.querySelector('[data-testid="mobile-editor"]') !== null);
      expect(container.querySelector('[data-testid="mobile-back"]')).not.toBeNull();
      await waitFor(
        () =>
          container
            .querySelector('[data-testid="note-workspace"]')
            ?.getAttribute('data-note-id') === noteId,
      );
      expect(window.history.state).toMatchObject({ noteScreen: 'editor' });

      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="mobile-back"]')?.click();
        await flush();
      });
      expect(container.querySelector('[data-testid="mobile-editor"]')).toBeNull();
      await waitFor(
        () =>
          container.querySelector('[data-testid="mobile-list"]')?.getAttribute('aria-hidden') ===
          null,
      );
    });

    it('creates a note from the FAB and opens it in the editor', async () => {
      const engine = await render();
      await waitFor(() => container.querySelector('[data-testid="mobile-list-empty"]') !== null);
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="fab-new-note"]')?.click();
        await flush();
      });
      expect(engine.calls.create).toHaveLength(1);
      expect(engine.calls.create[0]?.path).toBe('Untitled.md');
      await waitFor(() => container.querySelector('[data-testid="mobile-editor"]') !== null);
      await waitFor(() => container.querySelector('[data-testid="mobile-title-input"]') !== null);
      expect(container.querySelector('[data-testid="mobile-title-input"]')).not.toBeNull();
      expect(window.history.state).toMatchObject({ noteScreen: 'editor' });
    });

    it('reaches Settings only from Browse, changes scope and filters the list', async () => {
      await store.applyRemote(
        makeNote({
          id: '11111111-1111-4111-8111-111111111111',
          path: 'notes/a.md',
          title: 'Alpha',
          content: '---\ntitle: Alpha\n---\nAlpha body\n',
        }),
      );
      await store.applyRemote(
        makeNote({
          id: '22222222-2222-4222-8222-222222222222',
          path: 'IT/b.md',
          title: 'Beta',
          content: '---\ntitle: Beta\n---\nBeta body\n',
        }),
      );
      await render();
      await waitFor(
        () => container.querySelectorAll('[data-testid="mobile-row-select"]').length === 2,
      );
      expect(container.querySelector('[data-testid="browse-settings"]')).toBeNull();
      expect(container.querySelector('[data-testid="settings-view"]')).toBeNull();
      expect(container.querySelector('[data-testid="theme-segment"]')).toBeNull();

      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="mobile-scope-row"]')?.click();
        await flush();
      });
      await waitFor(() => container.querySelector('[data-testid="mobile-browse"]') !== null);
      expect(container.querySelector('[data-testid="mobile-settings"]')).toBeNull();

      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="browse-settings"]')?.click();
        await flush();
      });
      await waitFor(() => container.querySelector('[data-testid="mobile-settings"]') !== null);
      expect(
        container.querySelector('[data-testid="settings-view"]')?.getAttribute('data-mobile'),
      ).toBe('true');
      expect(container.querySelector('[data-testid="theme-segment"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="settings-close"]')).toBeNull();

      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="mobile-back"]')?.click();
        await flush();
      });
      await waitFor(() => container.querySelector('[data-testid="mobile-browse"]') !== null);

      await act(async () => {
        container
          .querySelector<HTMLButtonElement>('[data-testid="folder-row"][data-folder="IT"]')
          ?.click();
        await flush();
      });
      await waitFor(() => container.querySelector('[data-testid="mobile-browse"]') === null);
      expect(container.querySelector('[data-testid="mobile-scope-title"]')?.textContent).toBe('IT');
      await waitFor(
        () => container.querySelectorAll('[data-testid="mobile-row-select"]').length === 1,
      );
      expect(
        container
          .querySelector('[data-testid="mobile-row-select"]')
          ?.closest('li')
          ?.getAttribute('data-note-path'),
      ).toBe('IT/b.md');
    });

    it('filters rows while typing in the inline search and closes it with the clear button', async () => {
      await store.applyRemote(
        makeNote({
          id: '11111111-1111-4111-8111-111111111111',
          path: 'notes/alpha.md',
          title: 'Alpha',
          content: '---\ntitle: Alpha\n---\nKubernetes deployment notes\n',
        }),
      );
      await store.applyRemote(
        makeNote({
          id: '22222222-2222-4222-8222-222222222222',
          path: 'notes/beta.md',
          title: 'Beta',
          content: '---\ntitle: Beta\n---\nGrocery list\n',
        }),
      );
      await render();
      await waitFor(
        () => container.querySelectorAll('[data-testid="mobile-row-select"]').length === 2,
      );
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="mobile-search-toggle"]')?.click();
        await flush();
      });
      const input = container.querySelector<HTMLInputElement>(
        '[data-testid="mobile-search-input"]',
      );
      if (!input) throw new Error('missing mobile search input');
      await act(async () => {
        setInputValue(input, 'kubernetes');
        await flush();
      });
      await waitFor(
        () => container.querySelectorAll('[data-testid="mobile-row-select"]').length === 1,
      );
      expect(
        container
          .querySelector('[data-testid="mobile-row-select"]')
          ?.closest('li')
          ?.getAttribute('data-note-path'),
      ).toBe('notes/alpha.md');
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="mobile-search-close"]')?.click();
        await flush();
      });
      await waitFor(
        () => container.querySelectorAll('[data-testid="mobile-row-select"]').length === 2,
      );
      expect(container.querySelector('[data-testid="mobile-search-input"]')).toBeNull();
    });

    it('shows one compact sync banner for error/offline states and dismisses it', async () => {
      const engine = await render();
      await waitFor(() => container.querySelector('[data-testid="mobile-list"]') !== null);
      await act(async () => {
        engine.emit({ type: 'error', message: 'invalid token' });
        engine.setStatus('error', { pendingCount: 0 });
        await flush();
      });
      await waitFor(() => container.querySelector('[data-testid="mobile-banner"]') !== null);
      expect(container.querySelector('[data-testid="mobile-banner"]')?.textContent).toContain(
        'Sync error: invalid token',
      );
      expect(container.querySelector('[data-testid="mobile-banner-retry"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="status-bar"]')).toBeNull();
      await act(async () => {
        container
          .querySelector<HTMLButtonElement>('[data-testid="mobile-banner-dismiss"]')
          ?.click();
        await flush();
      });
      expect(container.querySelector('[data-testid="mobile-banner"]')).toBeNull();

      await act(async () => {
        engine.setStatus('offline', { pendingCount: 2 });
        await flush();
      });
      await waitFor(() => container.querySelector('[data-testid="mobile-banner"]') !== null);
      expect(container.querySelector('[data-testid="mobile-banner"]')?.textContent).toContain(
        'Offline · 2 pending',
      );
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="mobile-banner-retry"]')?.click();
        await flush();
      });
      expect(engine.calls.handleOnline).toBeGreaterThan(0);
    });

    it('lists trashed notes in the Trash scope and restores them', async () => {
      const trashedId = '44444444-4444-4444-8444-444444444444';
      await store.applyRemote(
        makeNote({
          id: trashedId,
          path: 'notes/gone.md',
          title: 'Gone',
          deletedAt: '2026-12-19T12:30:00.000Z',
          content: '---\ntitle: Gone\n---\n',
        }),
      );
      const engine = await render();
      await waitFor(() => container.querySelector('[data-testid="mobile-list"]') !== null);
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="mobile-scope-row"]')?.click();
        await flush();
      });
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="browse-trash"]')?.click();
        await flush();
      });
      await waitFor(
        () =>
          container.querySelector('[data-testid="mobile-scope-title"]')?.textContent === 'Trash',
      );
      expect(container.querySelector('[data-testid="mobile-scope-title"]')?.textContent).toBe(
        'Trash',
      );
      await waitFor(
        () => container.querySelectorAll('[data-testid="mobile-row-restore"]').length === 1,
      );
      expect(container.querySelector('[data-testid="mobile-row-restore"]')).not.toBeNull();
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="mobile-row-restore"]')?.click();
        await flush();
      });
      expect(engine.calls.restore).toEqual([trashedId]);
    });

    it('opens the row action sheet and deletes through the in-app confirm', async () => {
      const id = '11111111-1111-4111-8111-111111111111';
      await store.applyRemote(makeNote({ id, path: 'notes/hello.md', title: 'Hello' }));
      const engine = await render();
      await waitFor(
        () => container.querySelectorAll('[data-testid="mobile-row-select"]').length === 1,
      );
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="mobile-row-menu"]')?.click();
        await flush();
      });
      const sheet = document.querySelector('[data-testid="sheet-row-actions"]');
      expect(sheet).not.toBeNull();
      expect(sheet?.textContent).toContain('Open');
      expect(sheet?.textContent).toContain('Rename');
      expect(sheet?.textContent).toContain('Move to folder');
      expect(sheet?.textContent).toContain('Delete');

      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-testid="sheet-row-delete"]')?.click();
        await flush();
      });
      expect(document.querySelector('[data-testid="sheet-delete-confirm"]')).not.toBeNull();
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-testid="sheet-delete-confirm"]')?.click();
        await flush();
      });
      expect(engine.calls.delete).toEqual([id]);
      await waitFor(
        () => container.querySelectorAll('[data-testid="mobile-row-select"]').length === 0,
      );
      expect(document.querySelector('[data-testid="sheet-row-actions"]')).toBeNull();
    });

    // --- Note templates on the phone (overflow rows + templates sheet) ---

    const sheetEl = <T extends HTMLElement>(testId: string): T | null =>
      document.querySelector<T>(`[data-testid="${testId}"]`);
    const sheetEls = <T extends HTMLElement>(testId: string): T[] =>
      Array.from(document.querySelectorAll<T>(`[data-testid="${testId}"]`));
    const tapEl = async (element: HTMLElement | null): Promise<void> => {
      if (!element) throw new Error('missing element');
      await act(async () => {
        element.click();
        await flush();
      });
    };
    const openListNote = async (notePath: string): Promise<void> => {
      const row = (): HTMLButtonElement | null =>
        container.querySelector<HTMLButtonElement>(
          `li[data-note-path="${notePath}"] [data-testid="mobile-row-select"]`,
        );
      await waitFor(() => row() !== null);
      await tapEl(row());
      await waitFor(() => container.querySelector('[data-testid="mobile-editor"]') !== null);
    };
    const openFolderScope = async (folder: string): Promise<void> => {
      await tapEl(container.querySelector<HTMLButtonElement>('[data-testid="mobile-scope-row"]'));
      await waitFor(() => container.querySelector('[data-testid="mobile-browse"]') !== null);
      await tapEl(
        container.querySelector<HTMLButtonElement>(
          `[data-testid="folder-row"][data-folder="${folder}"]`,
        ),
      );
      await waitFor(
        () =>
          container.querySelector('[data-testid="mobile-browse"]') === null &&
          container.querySelector('[data-testid="mobile-scope-title"]')?.textContent ===
            folder.split('/').pop(),
      );
    };
    const openOverflow = async (): Promise<void> => {
      await tapEl(container.querySelector<HTMLButtonElement>('[data-testid="mobile-overflow"]'));
      await waitFor(() => sheetEl('sheet-overflow') !== null);
    };

    it('applies a template to an empty note from the overflow sheet', async () => {
      const emptyId = '11111111-1111-4111-8111-111111111111';
      const meetingId = '22222222-2222-4222-8222-222222222222';
      const weeklyId = '33333333-3333-4333-8333-333333333333';
      await store.applyRemote(
        makeNote({
          id: meetingId,
          path: 'Projects/_templates/Meeting.md',
          title: 'Meeting',
          content: `---\nid: ${meetingId}\ntitle: Meeting\ndefault: true\n---\n# Meeting\n\n- Attendees\n`,
          updatedAt: '2026-12-19T09:00:00.000Z',
        }),
      );
      await store.applyRemote(
        makeNote({
          id: weeklyId,
          path: 'Projects/_templates/Weekly.md',
          title: 'Weekly',
          content: `---\nid: ${weeklyId}\ntitle: Weekly\n---\n# Weekly\n\n- Wins\n`,
          updatedAt: '2026-12-19T09:30:00.000Z',
        }),
      );
      await store.applyRemote(
        makeNote({
          id: emptyId,
          path: 'Projects/Empty.md',
          title: 'Empty',
          content: `---\nid: ${emptyId}\ntitle: Empty\n---\n`,
          updatedAt: '2026-12-19T10:00:00.000Z',
        }),
      );
      const engine = await render();
      await waitFor(
        () => container.querySelectorAll('[data-testid="mobile-row-select"]').length === 1,
      );
      // Templates stay hidden from the list; only the empty non-template note is listed.
      expect(
        container
          .querySelector('[data-testid="mobile-row-select"]')
          ?.closest('li')
          ?.getAttribute('data-note-path'),
      ).toBe('Projects/Empty.md');
      await openListNote('Projects/Empty.md');
      await waitFor(() => container.querySelector('[data-testid="editor-mock"]') !== null);
      expect(
        container.querySelector<HTMLTextAreaElement>('[data-testid="editor-mock"]')?.value,
      ).toBe('');
      await openOverflow();
      const applyRow = sheetEl<HTMLButtonElement>('sheet-overflow-template');
      expect(applyRow?.textContent).toContain('Apply template');
      await tapEl(applyRow);
      await waitFor(() => sheetEl('sheet-templates') !== null);
      expect(sheetEl('sheet-overflow')).toBeNull();
      const rows = sheetEls<HTMLButtonElement>('sheet-template');
      expect(rows.map((row) => row.getAttribute('data-template-id'))).toEqual([
        meetingId,
        weeklyId,
      ]);
      expect(rows[0]?.textContent).toContain('Meeting');
      expect(rows[0]?.textContent).toContain('Default');
      expect(rows[1]?.textContent).toContain('Weekly');
      expect(rows[1]?.textContent).not.toContain('Default');
      expect(sheetEl('sheet-templates-new')?.textContent).toContain('New template');
      await tapEl(rows[1] ?? null);
      await waitFor(() => engine.calls.edit.length === 1);
      const edited = engine.calls.edit[0];
      expect(edited?.id).toBe(emptyId);
      expect(edited?.content).toContain('# Weekly');
      expect(edited?.content).toContain('- Wins');
      expect(edited?.content).toContain('title: Empty');
      expect(edited?.content).not.toContain('default:');
      await waitFor(
        () =>
          sheetEl('sheet-templates') === null &&
          sheetEl('sheet-overflow') === null &&
          container.querySelector<HTMLTextAreaElement>('[data-testid="editor-mock"]')?.value ===
            '# Weekly\n\n- Wins\n',
      );
      expect(
        container.querySelector<HTMLTextAreaElement>('[data-testid="editor-mock"]')?.value,
      ).toBe('# Weekly\n\n- Wins\n');

      // Browse's "All notes" count ignores the two template notes.
      await tapEl(container.querySelector<HTMLButtonElement>('[data-testid="mobile-back"]'));
      await waitFor(() => container.querySelector('[data-testid="mobile-editor"]') === null);
      await tapEl(container.querySelector<HTMLButtonElement>('[data-testid="mobile-scope-row"]'));
      await waitFor(() => container.querySelector('[data-testid="mobile-browse"]') !== null);
      const allNotesRow = container.querySelector('[data-testid="browse-all-notes"]');
      expect(allNotesRow?.textContent?.replace(/\s+/g, ' ').trim()).toBe('All notes1');
    });

    it('offers Apply template only for empty active non-template notes', async () => {
      const fullId = '11111111-1111-4111-8111-111111111111';
      const templateId = '22222222-2222-4222-8222-222222222222';
      await store.applyRemote(
        makeNote({
          id: templateId,
          path: 'Projects/_templates/Meeting.md',
          title: 'Meeting',
          content: `---\nid: ${templateId}\ntitle: Meeting\n---\n# Meeting\n`,
          updatedAt: '2026-12-19T09:00:00.000Z',
        }),
      );
      await store.applyRemote(
        makeNote({
          id: fullId,
          path: 'Projects/Full.md',
          title: 'Full',
          content: `---\nid: ${fullId}\ntitle: Full\n---\nHas content\n`,
          updatedAt: '2026-12-19T10:00:00.000Z',
        }),
      );
      await render();
      await openListNote('Projects/Full.md');
      await openOverflow();
      expect(sheetEl('sheet-overflow-template')).toBeNull();
      expect(sheetEl('sheet-overflow-default')).toBeNull();
      expect(sheetEl('sheet-overflow-rename')).not.toBeNull();

      await tapEl(sheetEl('sheet-overflow-scrim'));
      await waitFor(() => sheetEl('sheet-overflow') === null);
      await tapEl(container.querySelector<HTMLButtonElement>('[data-testid="mobile-back"]'));
      await waitFor(() => container.querySelector('[data-testid="mobile-editor"]') === null);

      await openFolderScope('Projects/_templates');
      await openListNote('Projects/_templates/Meeting.md');
      await openOverflow();
      expect(sheetEl('sheet-overflow-template')).toBeNull();
      const toggle = sheetEl<HTMLButtonElement>('sheet-overflow-default');
      expect(toggle?.textContent).toContain('Default template');
      expect(toggle?.getAttribute('aria-pressed')).toBe('false');
      expect(sheetEl('sheet-overflow-delete')).not.toBeNull();
    });

    it('toggles the default template from the overflow sheet without closing it', async () => {
      const meetingId = '11111111-1111-4111-8111-111111111111';
      const weeklyId = '22222222-2222-4222-8222-222222222222';
      await store.applyRemote(
        makeNote({
          id: weeklyId,
          path: 'Projects/_templates/Weekly.md',
          title: 'Weekly',
          content: `---\nid: ${weeklyId}\ntitle: Weekly\ndefault: true\n---\nWeekly body\n`,
          updatedAt: '2026-12-19T09:00:00.000Z',
        }),
      );
      await store.applyRemote(
        makeNote({
          id: meetingId,
          path: 'Projects/_templates/Meeting.md',
          title: 'Meeting',
          content: `---\nid: ${meetingId}\ntitle: Meeting\n---\nMeeting body\n`,
          updatedAt: '2026-12-19T09:30:00.000Z',
        }),
      );
      const engine = await render();
      await openFolderScope('Projects/_templates');
      await openListNote('Projects/_templates/Meeting.md');
      await openOverflow();
      const toggle = (): HTMLButtonElement | null =>
        sheetEl<HTMLButtonElement>('sheet-overflow-default');
      expect(toggle()?.getAttribute('aria-pressed')).toBe('false');

      await tapEl(toggle());
      await waitFor(() => toggle()?.getAttribute('aria-pressed') === 'true');
      await waitFor(() => engine.calls.edit.length === 2);
      // The sheet stays open so the check mark and aria-pressed update in place.
      expect(sheetEl('sheet-overflow')).not.toBeNull();
      expect(sheetEl('sheet-overflow-default')?.getAttribute('aria-pressed')).toBe('true');
      const meetingEdit = engine.calls.edit.find((call) => call.id === meetingId);
      const weeklyEdit = engine.calls.edit.find((call) => call.id === weeklyId);
      expect(meetingEdit?.content).toContain('default: true');
      expect(meetingEdit?.content).toContain('Meeting body');
      expect(weeklyEdit?.content).not.toContain('default:');
      expect(weeklyEdit?.content).toContain('Weekly body');
      await act(async () => {
        await flush();
      });
      expect(
        parseDocument((await store.getNote(meetingId))?.content ?? '').frontmatter.default,
      ).toBe(true);
      expect(
        parseDocument((await store.getNote(weeklyId))?.content ?? '').frontmatter.default,
      ).toBeUndefined();

      await tapEl(toggle());
      await waitFor(() => toggle()?.getAttribute('aria-pressed') === 'false');
      await waitFor(() => engine.calls.edit.length === 3);
      expect(sheetEl('sheet-overflow')).not.toBeNull();
      expect(engine.calls.edit[2]?.id).toBe(meetingId);
      expect(engine.calls.edit[2]?.content).not.toContain('default:');
      expect(engine.calls.edit[2]?.content).toContain('Meeting body');
    });

    it('fills a new note created from the FAB with the folder default template body', async () => {
      const templateId = '55555555-5555-4555-8555-555555555555';
      await store.applyRemote(
        makeNote({
          id: templateId,
          path: 'Projects/_templates/Meeting.md',
          title: 'Meeting',
          content: `---\nid: ${templateId}\ntitle: Meeting\ndefault: true\n---\n# Meeting\n\n## Agenda\n`,
          updatedAt: '2026-12-19T09:00:00.000Z',
        }),
      );
      await store.applyRemote(
        makeNote({
          id: '66666666-6666-4666-8666-666666666666',
          path: 'Projects/Existing.md',
          title: 'Existing',
          content: '---\ntitle: Existing\n---\nExisting body\n',
          updatedAt: '2026-12-19T08:00:00.000Z',
        }),
      );
      const engine = await render();
      await openFolderScope('Projects');
      await tapEl(container.querySelector<HTMLButtonElement>('[data-testid="fab-new-note"]'));
      await waitFor(() => engine.calls.create.length === 1);
      const created = engine.calls.create[0];
      expect(created?.path).toBe('Projects/Untitled.md');
      expect(created?.content).toContain('# Meeting');
      expect(created?.content).toContain('## Agenda');
      expect(created?.content).toContain('title: Untitled');
      expect(created?.content).not.toContain('default:');
      await waitFor(() => container.querySelector('[data-testid="mobile-editor"]') !== null);
    });

    it('shows the empty templates row and creates a new template from the sheet', async () => {
      await store.applyRemote(
        makeNote({
          id: '11111111-1111-4111-8111-111111111111',
          path: 'Inbox/Note.md',
          title: 'Note',
          content: '---\nid: 11111111-1111-4111-8111-111111111111\ntitle: Note\n---\n',
          updatedAt: '2026-12-19T10:00:00.000Z',
        }),
      );
      const engine = await render();
      await openListNote('Inbox/Note.md');
      await openOverflow();
      await tapEl(sheetEl('sheet-overflow-template'));
      await waitFor(() => sheetEl('sheet-templates') !== null);
      expect(sheetEl('sheet-templates-empty')?.textContent).toBe(
        'No templates for this folder yet.',
      );
      expect(sheetEls('sheet-template')).toHaveLength(0);
      expect(sheetEl('sheet-templates-new')?.textContent).toContain('New template');

      await tapEl(sheetEl('sheet-templates-new'));
      await waitFor(() => engine.calls.create.length === 1);
      const created = engine.calls.create[0];
      expect(created?.path).toBe('Inbox/_templates/Untitled.md');
      expect(parseDocument(created?.content ?? '').body).toBe('');
      await waitFor(
        () =>
          sheetEl('sheet-templates') === null &&
          container.querySelector('[data-testid="mobile-editor"]')?.getAttribute('data-note-id') ===
            created?.id,
      );
      expect(
        container.querySelector('[data-testid="mobile-editor"]')?.getAttribute('data-note-id'),
      ).toBe(created?.id);
    });
  });
});
