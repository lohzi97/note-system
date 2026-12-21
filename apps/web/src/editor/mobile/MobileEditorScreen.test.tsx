import { EditorView } from '@codemirror/view';
import type { Note } from '@notes/protocol';
import type { SyncEvent } from '@notes/sync-engine';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAssetsStore } from '../../assets';
import { useNotesStore, useNotesStoreApi, type NotesBackend } from '../../notes';
import type { AppAssetService, AppEngine, AppServices } from '../../state';
import { SyncProvider } from '../../state/SyncProvider';
import { stubRangeLayout } from '../jsdom-range';
import { countWords, MobileEditorScreen } from './MobileEditorScreen';

vi.mock('../../preview/MarkdownPreview', () => ({
  MarkdownPreview: (props: { markdown: string; basePath?: string }) => (
    <div data-testid="preview-mock" data-base-path={props.basePath ?? ''}>
      {props.markdown}
    </div>
  ),
}));

const NOTE_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';

function makeNote(overrides: Partial<Note> = {}): Note {
  const content =
    overrides.content ??
    '---\ntitle: Third\ncreated: 2026-12-01T10:00:00.000Z\nupdated: 2026-12-19T10:00:00.000Z\n---\n# Notes\n\nBody text\n';
  return {
    id: NOTE_ID,
    path: 'Projects/Third.md',
    title: 'Third',
    rev: 1,
    hash: 'a'.repeat(64),
    size: content.length,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-19T10:00:00.000Z',
    deletedAt: null,
    content,
    ...overrides,
  };
}

class MemoryStore implements NotesBackend {
  notes: Note[] = [];

  async listNotes(): Promise<Omit<Note, 'content'>[]> {
    return this.notes.map((note) => ({
      id: note.id,
      path: note.path,
      title: note.title,
      rev: note.rev,
      hash: note.hash,
      size: note.size,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      deletedAt: note.deletedAt,
    }));
  }

  async getNote(id: string): Promise<Note | undefined> {
    return this.notes.find((note) => note.id === id);
  }

  async listAll(): Promise<Note[]> {
    return [...this.notes];
  }

  async getDirty(): Promise<Note[]> {
    return [];
  }
}

interface FakeCalls {
  edit: { id: string; content: string; title: string | undefined }[];
  move: { id: string; newPath: string; content: string | undefined; title: string | undefined }[];
  delete: string[];
  restore: string[];
  flush: number;
  create: { path: string; content: string; title: string | undefined }[];
}

interface FakeEngine extends AppEngine {
  calls: FakeCalls;
}

function createFakeEngine(store: MemoryStore): FakeEngine {
  const calls: FakeCalls = {
    edit: [],
    move: [],
    delete: [],
    restore: [],
    flush: 0,
    create: [],
  };
  const listeners = new Set<(event: SyncEvent) => void>();
  return {
    calls,
    status: 'live',
    pendingCount: 0,
    lastSyncedAt: undefined,
    retryDelayMs: undefined,
    start: () => {},
    stop: () => {},
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async edit(id, content, meta) {
      calls.edit.push({ id, content, title: meta?.title });
      const note = store.notes.find((item) => item.id === id);
      if (note) {
        note.content = content;
        if (meta?.title !== undefined) note.title = meta.title;
      }
    },
    async create(path, content, meta) {
      calls.create.push({ path, content, title: meta?.title });
      const now = new Date().toISOString();
      const note: Note = {
        id: meta?.id ?? NOTE_ID,
        path,
        title: meta?.title ?? path,
        rev: 0,
        hash: 'b'.repeat(64),
        size: content.length,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        content,
      };
      store.notes.push(note);
      return note;
    },
    async move(id, newPath, options) {
      calls.move.push({
        id,
        newPath,
        content: options?.content,
        title: options?.title,
      });
      const note = store.notes.find((item) => item.id === id);
      if (note) {
        note.path = newPath;
        if (options?.content !== undefined) note.content = options.content;
        if (options?.title !== undefined) note.title = options.title;
      }
    },
    async delete(id) {
      calls.delete.push(id);
      const note = store.notes.find((item) => item.id === id);
      if (note) note.deletedAt = new Date().toISOString();
    },
    async restore(id) {
      calls.restore.push(id);
      const note = store.notes.find((item) => item.id === id);
      if (note) note.deletedAt = null;
    },
    async flush() {
      calls.flush += 1;
    },
    handleOnline: () => {},
    handleOffline: () => {},
  };
}

const fakeAssets: AppAssetService = {
  init: async () => undefined,
  refresh: async () => undefined,
  ensureAssets: async () => undefined,
  uploadAsset: async () => 'attachments/photo.png',
  resolveAsset: () => undefined,
  lookupAsset: () => undefined,
};

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function flush(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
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
  throw new Error('Timed out waiting for condition');
}

const $ = <T extends HTMLElement>(testId: string): T | null =>
  document.querySelector<T>(`[data-testid="${testId}"]`);

const $$ = <T extends HTMLElement>(testId: string): T[] =>
  Array.from(document.querySelectorAll<T>(`[data-testid="${testId}"]`));

describe('MobileEditorScreen', () => {
  let container: HTMLDivElement;
  let root: Root;
  let store: MemoryStore;
  let engine: FakeEngine;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    stubRangeLayout();
    window.localStorage.clear();
    window.localStorage.setItem('note-system.selected-note', NOTE_ID);
    window.history.replaceState(null, '');
    useAssetsStore.setState({ assets: {}, urls: {}, version: 0 });
    store = new MemoryStore();
    store.notes = [
      makeNote(),
      makeNote({
        id: OTHER_ID,
        path: 'Notes/Welcome.md',
        title: 'Welcome',
        content: '---\ntitle: Welcome\n---\n# Welcome\n',
      }),
    ];
    engine = createFakeEngine(store);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
      await flush();
    });
    container.remove();
    window.history.replaceState(null, '');
    document.querySelectorAll('.mobile-sheet-root').forEach((node) => node.remove());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function renderScreen(
    options: { noteId?: string; focusTitleOnMount?: boolean } = {},
  ): Promise<ReturnType<typeof vi.fn>> {
    const services: AppServices = { store, engine, assets: fakeAssets, configured: true };
    const onBack = vi.fn();
    await act(async () => {
      root.render(
        <SyncProvider services={services}>
          <MobileEditorScreen
            noteId={options.noteId ?? NOTE_ID}
            onBack={onBack}
            focusTitleOnMount={options.focusTitleOnMount ?? false}
          />
        </SyncProvider>,
      );
      await flush();
    });
    return onBack;
  }

  async function waitForEditor(): Promise<HTMLElement> {
    await waitFor(() => container.querySelector('.cm-content') !== null);
    const content = container.querySelector<HTMLElement>('.cm-content');
    if (!content) throw new Error('Editor did not mount');
    return content;
  }

  function editorView(): EditorView {
    const editor = container.querySelector<HTMLElement>('.cm-editor');
    if (!editor) throw new Error('Editor was not mounted');
    const view = EditorView.findFromDOM(editor);
    if (!view) throw new Error('EditorView instance not found');
    return view;
  }

  async function click(testId: string): Promise<void> {
    const element = $(testId);
    if (!element) throw new Error(`Element ${testId} not found`);
    await act(async () => {
      element.click();
      await flush();
    });
  }

  it('renders the editor app bar and body for an existing note without autofocusing', async () => {
    await renderScreen();
    const content = await waitForEditor();

    expect($('mobile-editor')).not.toBeNull();
    expect($('mobile-app-bar')).not.toBeNull();
    expect($('mobile-back')).not.toBeNull();
    expect($('mobile-preview-toggle')?.getAttribute('aria-pressed')).toBe('false');
    expect($('mobile-overflow')).not.toBeNull();
    expect($('mobile-dock')).not.toBeNull();
    expect($('mobile-title')?.textContent).toBe('Third');
    expect($('mobile-title-input')).toBeNull();
    for (const testId of ['mobile-back', 'mobile-preview-toggle', 'mobile-overflow']) {
      expect($(testId)?.className).toContain('h-11');
      expect($(testId)?.className).toContain('w-11');
    }

    // Body is rendered without the frontmatter and the editor is not focused.
    expect(editorView().state.doc.toString()).toBe('# Notes\n\nBody text\n');
    expect(content.contains(document.activeElement)).toBe(false);
    expect(document.activeElement).not.toBe($('mobile-title'));
    expect($('mobile-title-input')).toBeNull();

    // CodeMirror content attributes for mobile keyboards.
    expect(content.getAttribute('spellcheck')).toBe('false');
    expect(content.getAttribute('autocorrect')).toBe('off');
    expect(content.getAttribute('autocapitalize')).toBe('off');
    expect(content.getAttribute('enterkeyhint')).toBe('enter');
    expect(content.getAttribute('aria-label')).toBe('Markdown editor');
  });

  it('focuses the title (not the body) for a newly created note', async () => {
    await renderScreen({ focusTitleOnMount: true });
    await waitForEditor();
    await waitFor(() => $('mobile-title-input') !== null);
    const input = $<HTMLInputElement>('mobile-title-input');
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
    expect(input?.selectionStart).toBe(0);
    expect(input?.selectionEnd).toBe('Third'.length);
    expect(editorView().contentDOM.contains(document.activeElement)).toBe(false);
  });

  it('commits a title rename with Enter through engine.move and reverts with Escape', async () => {
    await renderScreen();
    await waitForEditor();
    await click('mobile-title');
    const input = $<HTMLInputElement>('mobile-title-input');
    if (!input) throw new Error('Title input not shown');
    expect(document.activeElement).toBe(input);

    await act(async () => {
      setInputValue(input, 'Renamed');
    });
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      await flush();
    });
    await waitFor(() => engine.calls.move.length === 1);
    expect(engine.calls.move[0]).toMatchObject({ id: NOTE_ID, newPath: 'Projects/Renamed.md' });
    await waitFor(() => $('mobile-title-input') === null);
    expect($('mobile-title')?.textContent).toBe('Renamed');

    await click('mobile-title');
    const second = $<HTMLInputElement>('mobile-title-input');
    if (!second) throw new Error('Title input not shown');
    await act(async () => {
      setInputValue(second, 'Discarded');
    });
    await act(async () => {
      second.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      await flush();
    });
    expect($('mobile-title-input')).toBeNull();
    expect($('mobile-title')?.textContent).toBe('Renamed');
    expect(engine.calls.move).toHaveLength(1);
  });

  it('shows a 13 px danger caption when a rename collides with an existing path', async () => {
    store.notes.push(
      makeNote({
        id: '33333333-3333-4333-8333-333333333333',
        path: 'Projects/Taken.md',
        title: 'Taken',
        content: '---\ntitle: Taken\n---\n# Taken\n',
      }),
    );
    await renderScreen();
    await waitForEditor();
    await click('mobile-title');
    const input = $<HTMLInputElement>('mobile-title-input');
    if (!input) throw new Error('Title input not shown');
    await act(async () => {
      setInputValue(input, 'Taken');
    });
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      await flush();
    });
    const error = $('mobile-rename-error');
    expect(error?.getAttribute('role')).toBe('alert');
    expect(error?.textContent).toContain('A note already exists at that path.');
    expect(error?.className).toContain('text-[13px]');
    expect(error?.className).toContain('text-danger');
    expect(engine.calls.move).toHaveLength(0);
  });

  it('toggles the preview pane, hides the dock, and Back returns to edit before leaving', async () => {
    const onBack = await renderScreen();
    await waitForEditor();

    await click('mobile-preview-toggle');
    expect($('mobile-preview-toggle')?.getAttribute('aria-pressed')).toBe('true');
    expect($('preview-mock')).not.toBeNull();
    expect($('preview-mock')?.textContent).toBe('# Notes\n\nBody text\n');
    expect($('preview-mock')?.getAttribute('data-base-path')).toBe('Projects');
    expect($('mobile-dock')).toBeNull();
    expect(container.querySelector('.cm-editor')).toBeNull();
    // Pushes a marker entry that preserves the shell's route state.
    expect((window.history.state as { mobilePreview?: string }).mobilePreview).toBeTruthy();

    await click('mobile-back');
    expect(onBack).not.toHaveBeenCalled();
    expect($('preview-mock')).toBeNull();
    expect($('mobile-preview-toggle')?.getAttribute('aria-pressed')).toBe('false');
    await waitForEditor();

    await click('mobile-back');
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(engine.calls.flush).toBe(1);
  });

  it('opens the overflow sheet and Back closes the sheet before the screen', async () => {
    window.history.replaceState({ noteScreen: 'editor' }, '');
    const onBack = await renderScreen();
    await waitForEditor();
    await click('mobile-overflow');
    expect($('sheet-overflow')).not.toBeNull();
    expect($('sheet-overflow-dialog')?.getAttribute('aria-modal')).toBe('true');
    expect(($('sheet-overflow-rename') as HTMLElement | null)?.className).toContain('h-14');
    expect(window.history.state as { noteScreen?: string }).toMatchObject({
      noteScreen: 'editor',
    });
    expect((window.history.state as { mobileSheet?: string }).mobileSheet).toBeTruthy();

    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: { noteScreen: 'editor' } }));
      await flush();
    });
    expect($('sheet-overflow')).toBeNull();
    expect(onBack).not.toHaveBeenCalled();
  });

  it('requires the in-app confirm sheet before deleting, then returns to the list', async () => {
    const onBack = await renderScreen();
    await waitForEditor();
    await click('mobile-overflow');
    await click('sheet-overflow-delete');
    expect($('sheet-delete')).not.toBeNull();
    expect(engine.calls.delete).toHaveLength(0);

    await click('sheet-delete-cancel');
    expect($('sheet-delete')).toBeNull();
    expect(engine.calls.delete).toHaveLength(0);
    expect(onBack).not.toHaveBeenCalled();

    await click('mobile-overflow');
    await click('sheet-overflow-delete');
    const confirm = $<HTMLButtonElement>('sheet-delete-confirm');
    if (!confirm) throw new Error('Confirm button missing');
    expect(confirm.className).toContain('h-11');
    await act(async () => {
      confirm.click();
      await flush();
    });
    await waitFor(() => engine.calls.delete.length === 1);
    expect(engine.calls.delete).toEqual([NOTE_ID]);
    await waitFor(() => onBack.mock.calls.length === 1);
  });

  it('moves the note to a folder picked from the folder tree', async () => {
    store.notes.push(
      makeNote({
        id: '44444444-4444-4444-8444-444444444444',
        path: 'Projects/Deep/Child.md',
        title: 'Child',
        content: '---\ntitle: Child\n---\n# Child\n',
      }),
    );
    const onBack = await renderScreen();
    await waitForEditor();
    await click('mobile-overflow');
    await click('sheet-overflow-move');
    expect($('sheet-move')).not.toBeNull();
    const folders = $$<HTMLButtonElement>('sheet-move-folder').map((row) =>
      row.getAttribute('data-folder'),
    );
    expect(folders).toEqual(['', 'Notes', 'Projects', 'Projects/Deep']);

    const notesRow = $$<HTMLButtonElement>('sheet-move-folder').find(
      (row) => row.getAttribute('data-folder') === 'Notes',
    );
    if (!notesRow) throw new Error('Notes folder row missing');
    await act(async () => {
      notesRow.click();
      await flush();
    });
    await waitFor(() => engine.calls.move.length === 1);
    expect(engine.calls.move[0]).toMatchObject({ id: NOTE_ID, newPath: 'Notes/Third.md' });
    await waitFor(() => $('sheet-move') === null);
    expect(onBack).not.toHaveBeenCalled();
  });

  it('shows path, created, updated and word count in the Properties sheet', async () => {
    await renderScreen();
    await waitForEditor();
    await click('mobile-overflow');
    await click('sheet-overflow-properties');
    expect($('sheet-properties')).not.toBeNull();
    expect($('sheet-properties-path')?.textContent).toBe('Projects/Third.md');
    expect($('sheet-properties-created')?.textContent).not.toBe('—');
    expect($('sheet-properties-updated')?.textContent).not.toBe('—');
    expect($('sheet-properties-words')?.textContent).toBe(
      String(countWords('# Notes\n\nBody text\n')),
    );
  });

  it('renders trashed notes read-only with a 44 px Restore button', async () => {
    store.notes = [
      makeNote({
        id: NOTE_ID,
        deletedAt: '2026-12-19T12:00:00.000Z',
      }),
    ];
    const onBack = await renderScreen();
    await waitFor(() => $('preview-mock') !== null);
    expect($('mobile-dock')).toBeNull();
    expect($('mobile-preview-toggle')).toBeNull();
    expect(container.querySelector('.cm-editor')).toBeNull();
    const restore = $<HTMLButtonElement>('mobile-restore');
    expect(restore?.className).toContain('h-11');
    expect($('mobile-title')?.textContent).toBe('Third');
    expect($('mobile-title-input')).toBeNull();

    if (!restore) throw new Error('Restore button missing');
    await act(async () => {
      restore.click();
      await flush();
    });
    await waitFor(() => engine.calls.restore.length === 1);
    expect(engine.calls.restore).toEqual([NOTE_ID]);
    await waitFor(() => onBack.mock.calls.length === 1);
  });

  it('sends editor changes to the engine with the frontmatter preserved', async () => {
    await renderScreen();
    await waitForEditor();
    act(() => {
      const view = editorView();
      view.dispatch({ changes: { from: view.state.doc.length, insert: 'More' } });
    });
    await waitFor(() => engine.calls.edit.length === 1);
    const edit = engine.calls.edit[0];
    expect(edit?.id).toBe(NOTE_ID);
    expect(edit?.title).toBe('Third');
    expect(edit?.content).toContain('title: Third');
    expect(edit?.content).toContain('# Notes\n\nBody text\nMore');
  });

  it('keeps the store selection on a new note when the noteId prop follows it', async () => {
    const captured: { notes: ReturnType<typeof useNotesStoreApi> | null } = { notes: null };
    function Harness() {
      captured.notes = useNotesStoreApi();
      const selectedId = useNotesStore((state) => state.selectedId);
      return <MobileEditorScreen noteId={selectedId ?? NOTE_ID} onBack={() => {}} />;
    }
    const services: AppServices = { store, engine, assets: fakeAssets, configured: true };
    await act(async () => {
      root.render(
        <SyncProvider services={services}>
          <Harness />
        </SyncProvider>,
      );
      await flush();
    });
    await waitForEditor();
    await waitFor(() => captured.notes !== null);
    expect(captured.notes?.getState().selectedId).toBe(NOTE_ID);

    await act(async () => {
      await captured.notes?.getState().select(OTHER_ID);
      await flush();
    });
    await waitFor(() => captured.notes?.getState().selectedId === OTHER_ID);
    expect(captured.notes?.getState().selectedId).toBe(OTHER_ID);
    expect($('mobile-editor')?.getAttribute('data-note-id')).toBe(OTHER_ID);
  });

  it('opens History from the overflow sheet and restores a revision through engine.edit', async () => {
    const oldContent =
      '---\ntitle: Third\ncreated: 2026-12-01T10:00:00.000Z\nupdated: 2026-12-19T10:00:00.000Z\n---\n# Notes\n\nOld body\n';
    const note = makeNote();
    const summary = {
      id: NOTE_ID,
      path: note.path,
      title: note.title,
      rev: 2,
      hash: 'b'.repeat(64),
      size: 20,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      deletedAt: null,
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(`/api/v1/notes/${NOTE_ID}/history`)) {
        return new Response(
          JSON.stringify({
            note: summary,
            revisions: [
              { rev: 2, hash: 'b'.repeat(64), size: 20, changedAt: '2026-12-19T10:00:00.000Z' },
              { rev: 1, hash: 'a'.repeat(64), size: 20, changedAt: '2026-12-18T10:00:00.000Z' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/api/v1/notes/${NOTE_ID}/revisions/1`)) {
        return new Response(
          JSON.stringify({
            rev: 1,
            hash: 'a'.repeat(64),
            size: 20,
            changedAt: '2026-12-18T10:00:00.000Z',
            content: oldContent,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await renderScreen();
    await waitForEditor();
    await click('mobile-overflow');
    await click('sheet-overflow-history');
    await waitFor(() => $('history-dialog') !== null);
    await waitFor(() => $('history-rev-1') !== null);
    expect(fetchMock).toHaveBeenCalled();

    await click('history-rev-1');
    await waitFor(() => $('history-diff') !== null);
    expect($('history-diff')?.textContent).toContain('Old body');
    await click('history-restore');
    await click('history-restore-confirm');
    await waitFor(() => engine.calls.edit.length === 1);
    expect(engine.calls.edit[0]).toMatchObject({ id: NOTE_ID, content: oldContent });
    await waitFor(() => $('history-restored') !== null);
    expect($('history-restored')?.textContent).toContain('Restored');
  });
});
