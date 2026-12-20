import type { Note, NoteSummary } from '@notes/protocol';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NotesStoreContext,
  createNotesStore,
  type NotesBackend,
  type NotesStoreApi,
} from '../notes/notes-store';
import { BacklinksList } from './BacklinksList';

const mocks = vi.hoisted(() => ({
  store: null as NotesBackend | null,
}));

vi.mock('../state', () => ({
  useAppContext: () => ({ store: mocks.store }),
}));

const TARGET_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const SECOND_ID = '33333333-3333-4333-8333-333333333333';
const UNRELATED_ID = '44444444-4444-4444-8444-444444444444';

function makeNote(id: string, path: string, title: string, content: string): Note {
  const stamp = '2026-12-01T10:00:00.000Z';
  return {
    id,
    path,
    title,
    rev: 1,
    hash: 'a'.repeat(64),
    size: content.length,
    createdAt: stamp,
    updatedAt: stamp,
    deletedAt: null,
    content,
  };
}

class MemoryBackend implements NotesBackend {
  notes: Note[] = [];

  async listNotes(): Promise<NoteSummary[]> {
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
    return this.notes.map((note) => ({ ...note }));
  }

  async getDirty(): Promise<Note[]> {
    return [];
  }
}

async function waitForCondition(check: () => boolean, timeoutMs = 3_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for condition');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
}

describe('BacklinksList', () => {
  let container: HTMLDivElement;
  let root: Root;
  let backend: MemoryBackend;
  let store: NotesStoreApi;

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    backend = new MemoryBackend();
    backend.notes = [
      makeNote(TARGET_ID, 'Notes/Target.md', 'Target', '# Target\n'),
      makeNote(OTHER_ID, 'Notes/Other.md', 'Other', 'See [[Target]] and [[Notes/Target|alias]]'),
      makeNote(SECOND_ID, 'Projects/Second.md', 'Second', 'Also [[Target|the target]]'),
      makeNote(UNRELATED_ID, 'Misc/Unrelated.md', 'Unrelated', 'No links here.'),
    ];
    mocks.store = backend;
    store = createNotesStore({ store: backend });
    await store.getState().refresh();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  async function renderList(notePath: string, onOpenNote: (path: string) => void): Promise<void> {
    await act(async () => {
      root.render(
        <NotesStoreContext.Provider value={store}>
          <BacklinksList notePath={notePath} onOpenNote={onOpenNote} />
        </NotesStoreContext.Provider>,
      );
    });
  }

  it('lists linking notes as title + path rows and opens them on click', async () => {
    const onOpenNote = vi.fn();
    await renderList('Notes/Target.md', onOpenNote);
    const other = `[data-testid="backlink-${OTHER_ID}"]`;
    await waitForCondition(() => container.querySelector(other) !== null);

    expect(container.querySelector('[data-testid="backlinks-list"] h3')?.textContent).toBe(
      'Backlinks (2)',
    );
    const otherRow = container.querySelector<HTMLButtonElement>(other);
    expect(otherRow?.textContent).toContain('Other');
    expect(otherRow?.textContent).toContain('Notes/Other.md');
    expect(otherRow?.className).toContain('h-11');

    const secondRow = container.querySelector<HTMLButtonElement>(
      `[data-testid="backlink-${SECOND_ID}"]`,
    );
    expect(secondRow?.textContent).toContain('Second');
    expect(secondRow?.textContent).toContain('Projects/Second.md');
    expect(container.querySelector(`[data-testid="backlink-${UNRELATED_ID}"]`)).toBeNull();

    await act(async () => {
      otherRow?.click();
    });
    expect(onOpenNote).toHaveBeenCalledWith('Notes/Other.md');
  });

  it('shows the empty state when no note links to the current one', async () => {
    const onOpenNote = vi.fn();
    await renderList('Misc/Unrelated.md', onOpenNote);
    await waitForCondition(
      () => container.querySelector('[data-testid="backlinks-empty"]') !== null,
    );

    expect(container.querySelector('[data-testid="backlinks-list"] h3')?.textContent).toBe(
      'Backlinks (0)',
    );
    expect(container.querySelector('[data-testid="backlinks-empty"]')?.textContent).toBe(
      'No backlinks yet',
    );
  });

  it('picks up links in the selected note before they are persisted', async () => {
    await renderList('Notes/Other.md', () => {});
    await waitForCondition(
      () =>
        container.querySelector('[data-testid="backlinks-list"] h3')?.textContent ===
        'Backlinks (0)',
    );

    const target = backend.notes[0];
    if (!target) throw new Error('Target note missing');
    act(() => {
      store.setState({ selectedNote: { ...target, content: 'Now links to [[Other]]' } });
    });
    await waitForCondition(
      () => container.querySelector(`[data-testid="backlink-${TARGET_ID}"]`) !== null,
    );
    expect(container.querySelector('[data-testid="backlinks-list"] h3')?.textContent).toBe(
      'Backlinks (1)',
    );
  });
});
