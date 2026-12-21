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
import { LEFT_SIDEBAR_STORAGE_KEY } from './notes';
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
  });
});
