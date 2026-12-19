import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note, NoteSummary } from '@notes/protocol';
import { NotesStoreContext, createNotesStore, type NotesBackend } from '../../notes/notes-store';
import { Sheet } from './Sheet';
import { useHistoryDismiss, useMobileHistory } from './use-mobile-history';

function makeBackend(): NotesBackend {
  const items: Note[] = [];
  const summaries: NoteSummary[] = [];
  return {
    async listNotes() {
      return summaries;
    },
    async getNote(id) {
      return items.find((item) => item.id === id);
    },
    async listAll() {
      return items;
    },
  };
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 5));
}

describe('useMobileHistory', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    window.history.replaceState(null, '');
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    window.history.replaceState(null, '');
  });

  function Screen({ store }: { store: ReturnType<typeof createNotesStore> }) {
    const screen = store.getState().mobileScreen;
    useMobileHistory(screen);
    return <div data-screen={screen} />;
  }

  it('writes a history entry for every push and restores the screen from popstate', async () => {
    const store = createNotesStore({ store: makeBackend() });
    const render = async () =>
      act(async () => {
        root.render(
          <NotesStoreContext.Provider value={store}>
            <Screen store={store} />
          </NotesStoreContext.Provider>,
        );
        await flush();
      });

    await render();
    expect(window.history.state).toEqual({ noteScreen: 'list' });

    await act(async () => {
      await store.getState().openNote('x');
    });
    await render();
    expect(window.history.state).toEqual({ noteScreen: 'editor' });
    expect(store.getState().mobileScreen).toBe('editor');

    // Browser/Android Back: popstate carries the target entry's state.
    await act(async () => {
      window.history.replaceState({ noteScreen: 'list' }, '');
      window.dispatchEvent(new PopStateEvent('popstate', { state: { noteScreen: 'list' } }));
      await flush();
    });
    await render();
    expect(store.getState().mobileScreen).toBe('list');
  });

  it('does not push a new entry when popstate already moved the screen', async () => {
    const store = createNotesStore({ store: makeBackend() });
    let pushes = 0;
    const originalPush = window.history.pushState.bind(window.history);
    vi.spyOn(window.history, 'pushState').mockImplementation((...args) => {
      pushes += 1;
      return originalPush(...args);
    });
    await act(async () => {
      root.render(
        <NotesStoreContext.Provider value={store}>
          <Screen store={store} />
        </NotesStoreContext.Provider>,
      );
      await flush();
    });

    store.getState().openBrowse();
    await act(async () => {
      root.render(
        <NotesStoreContext.Provider value={store}>
          <Screen store={store} />
        </NotesStoreContext.Provider>,
      );
      await flush();
    });
    expect(pushes).toBe(1);

    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: { noteScreen: 'list' } }));
      await flush();
    });
    expect(pushes).toBe(1);
    expect(store.getState().mobileScreen).toBe('list');
  });
});

describe('useHistoryDismiss', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    window.history.replaceState(null, '');
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    window.history.replaceState(null, '');
  });

  it('pushes a token sentinel and dismisses when a popstate lands outside it', async () => {
    const onDismiss = vi.fn();
    function Overlay({ open }: { open: boolean }) {
      useHistoryDismiss(open, onDismiss, 'sheet');
      return null;
    }
    await act(async () => {
      root.render(<Overlay open={true} />);
      await flush();
    });
    const pushed = window.history.state as { noteOverlay?: string; noteOverlayKind?: string };
    expect(typeof pushed.noteOverlay).toBe('string');
    expect(pushed.noteOverlayKind).toBe('sheet');

    // A popstate that lands on the sentinel entry keeps the overlay open.
    await act(async () => {
      window.dispatchEvent(
        new PopStateEvent('popstate', { state: { noteOverlay: pushed.noteOverlay } }),
      );
      await flush();
    });
    expect(onDismiss).not.toHaveBeenCalled();

    // A popstate that leaves the sentinel closes the overlay.
    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: { noteScreen: 'list' } }));
      await flush();
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('pops the sentinel with history.back() when closed programmatically', async () => {
    function Overlay({ open }: { open: boolean }) {
      useHistoryDismiss(open, () => undefined, 'sheet');
      return null;
    }
    await act(async () => {
      root.render(<Overlay open={true} />);
      await flush();
    });
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => undefined);
    await act(async () => {
      root.render(<Overlay open={false} />);
    });
    await act(async () => {
      await flush();
    });
    expect(back).toHaveBeenCalledTimes(1);
  });
});

describe('Sheet', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    window.history.replaceState(null, '');
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    window.history.replaceState(null, '');
  });

  it('renders a modal dialog that closes on scrim, Escape and Back', async () => {
    const onClose = vi.fn();
    await act(async () => {
      root.render(
        <Sheet open={true} onClose={onClose} title="Actions" testId="sheet-test">
          <button type="button">First action</button>
          <button type="button">Second action</button>
        </Sheet>,
      );
      await flush();
    });
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(document.querySelector('[data-testid="sheet-test"]')).not.toBeNull();
    // Focus lands on the first focusable inside the sheet.
    expect(document.activeElement?.textContent).toBe('First action');

    await act(async () => {
      (document.querySelector('[data-testid="sheet-test-scrim"]') as HTMLElement).click();
      await flush();
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await flush();
    });
    expect(onClose).toHaveBeenCalledTimes(2);

    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: { noteScreen: 'list' } }));
      await flush();
    });
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
