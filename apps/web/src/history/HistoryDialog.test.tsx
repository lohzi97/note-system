import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NoteSummary } from '@notes/protocol';
import type { NoteHistoryResponse, NoteRevisionDetail } from '../api/client';
import { HistoryDialog } from './HistoryDialog';
import { useHistory, type HistoryApi } from './use-history';

const NOTE_ID = '11111111-1111-4111-8111-111111111111';

const CURRENT =
  '---\nid: 11111111-1111-4111-8111-111111111111\ntitle: History\n---\n# History\n\nnew line\n';
const MIDDLE =
  '---\nid: 11111111-1111-4111-8111-111111111111\ntitle: History\n---\n# History\n\nold line\n';
const OLDEST =
  '---\nid: 11111111-1111-4111-8111-111111111111\ntitle: History\n---\n# History\n\nold line\n';

const NOTE: NoteSummary = {
  id: NOTE_ID,
  path: 'Notes/History.md',
  title: 'History',
  rev: 3,
  hash: 'c'.repeat(64),
  size: CURRENT.length,
  createdAt: '2026-12-19T10:00:00.000Z',
  updatedAt: '2026-12-19T10:02:00.000Z',
  deletedAt: null,
};

const REVISIONS = [
  { rev: 3, hash: 'c'.repeat(64), size: CURRENT.length, changedAt: '2026-12-19T10:02:00.000Z' },
  { rev: 2, hash: 'b'.repeat(64), size: MIDDLE.length, changedAt: '2026-12-19T10:01:00.000Z' },
  { rev: 1, hash: 'a'.repeat(64), size: OLDEST.length, changedAt: '2026-12-19T10:00:00.000Z' },
];

const CONTENTS: Record<number, string> = { 1: OLDEST, 2: MIDDLE, 3: CURRENT };

function detailOf(rev: number): NoteRevisionDetail {
  const summary = REVISIONS.find((revision) => revision.rev === rev) ?? REVISIONS[2];
  return { ...(summary as (typeof REVISIONS)[number]), content: CONTENTS[rev] ?? '' };
}

interface FakeApi extends HistoryApi {
  historyCalls: string[];
  revisionCalls: number[];
}

function makeApi(
  overrides: {
    history?: () => Promise<NoteHistoryResponse>;
    revision?: (rev: number) => Promise<NoteRevisionDetail>;
  } = {},
): FakeApi {
  const historyCalls: string[] = [];
  const revisionCalls: number[] = [];
  return {
    historyCalls,
    revisionCalls,
    async noteHistory(id) {
      historyCalls.push(id);
      if (overrides.history) return overrides.history();
      return { note: NOTE, revisions: REVISIONS };
    },
    async noteRevision(_id, rev) {
      revisionCalls.push(rev);
      if (overrides.revision) return overrides.revision(rev);
      return detailOf(rev);
    },
  };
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

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

describe('HistoryDialog', () => {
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
    await act(async () => {
      root.unmount();
      await flush();
    });
    container.remove();
    window.history.replaceState(null, '');
    vi.restoreAllMocks();
  });

  async function renderDialog(
    options: {
      api?: HistoryApi;
      currentContent?: string;
      onRestore?: (content: string) => Promise<void>;
      onClose?: () => void;
      form?: 'dialog' | 'sheet';
      open?: boolean;
    } = {},
  ): Promise<void> {
    const api = options.api ?? makeApi();
    await act(async () => {
      root.render(
        <HistoryDialog
          open={options.open ?? true}
          onClose={options.onClose ?? (() => undefined)}
          noteId={NOTE_ID}
          currentContent={options.currentContent ?? CURRENT}
          renderPreview={(markdown) => <div data-testid="preview-mock">{markdown}</div>}
          onRestore={options.onRestore ?? (async () => undefined)}
          {...(options.form === undefined ? {} : { form: options.form })}
          api={api}
        />,
      );
      await flush();
    });
  }

  async function click(testId: string): Promise<void> {
    const element = $(testId);
    if (!element) throw new Error(`Element ${testId} not found`);
    await act(async () => {
      element.click();
      await flush();
    });
  }

  it('lists revisions newest first with the current marker and diffs against the current note', async () => {
    const api = makeApi();
    await renderDialog({ api });
    await waitFor(() => $('history-rev-1') !== null);

    expect(api.historyCalls).toEqual([NOTE_ID]);
    expect($('history-dialog')?.getAttribute('role')).toBe('dialog');
    expect($$('history-rev-3')).toHaveLength(1);
    expect($$('history-rev-2')).toHaveLength(1);
    expect($$('history-rev-1')).toHaveLength(1);
    expect($('history-rev-3')?.querySelector('[data-testid="history-current"]')).not.toBeNull();
    expect($('history-rev-1')?.querySelector('[data-testid="history-current"]')).toBeNull();
    expect($('history-rev-1')?.textContent).toContain('Rev 1');
    expect($('history-rev-1')?.textContent).toContain('B');

    // Nothing is selected until a revision row is clicked.
    expect($('history-diff')).toBeNull();
    expect($('history-prompt')).not.toBeNull();
    expect(($('history-restore') as HTMLButtonElement).disabled).toBe(true);

    await click('history-rev-1');
    await waitFor(() => $('history-diff') !== null);
    expect(api.revisionCalls).toEqual([1]);
    const removed = Array.from(document.querySelectorAll('[data-diff="removed"]')).map(
      (node) => node.textContent,
    );
    const added = Array.from(document.querySelectorAll('[data-diff="added"]')).map(
      (node) => node.textContent,
    );
    expect(added.join('\n')).toContain('new line');
    expect(removed.some((text) => text?.includes('old line'))).toBe(true);
    expect(added.some((text) => text?.includes('old line'))).toBe(false);

    // The restore action is enabled for a past revision and disabled for the current one.
    expect(($('history-restore') as HTMLButtonElement).disabled).toBe(false);
    await click('history-rev-3');
    await waitFor(() => $('history-diff') !== null);
    expect(($('history-restore') as HTMLButtonElement).disabled).toBe(true);

    // Selecting revision 1 again is served from the per-session cache.
    await click('history-rev-1');
    await waitFor(() => $('history-diff') !== null);
    expect(api.revisionCalls).toEqual([1, 3]);
  });

  it('toggles between the diff and the rendered preview of the revision body', async () => {
    const api = makeApi();
    await renderDialog({ api });
    await waitFor(() => $('history-rev-1') !== null);
    await click('history-rev-1');
    await waitFor(() => $('history-diff') !== null);

    await click('history-mode-preview');
    expect($('history-diff')).toBeNull();
    expect($('preview-mock')?.textContent).toBe('# History\n\nold line\n');
    expect($('preview-mock')?.textContent).not.toContain('---');
    expect($('history-mode-preview')?.getAttribute('aria-pressed')).toBe('true');

    await click('history-mode-diff');
    expect($('history-diff')).not.toBeNull();
    expect($('history-mode-diff')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('restores the selected revision after an in-app confirm', async () => {
    const api = makeApi();
    const onRestore = vi.fn<(content: string) => Promise<void>>(async () => undefined);
    await renderDialog({ api, onRestore });
    await waitFor(() => $('history-rev-1') !== null);
    await click('history-rev-1');
    await waitFor(() => $('history-diff') !== null);

    await click('history-restore');
    expect($('history-confirm')).not.toBeNull();
    expect(onRestore).not.toHaveBeenCalled();
    await click('history-restore-cancel');
    expect($('history-confirm')).toBeNull();
    expect(onRestore).not.toHaveBeenCalled();

    await click('history-restore');
    await click('history-restore-confirm');
    await waitFor(() => onRestore.mock.calls.length === 1);
    expect(onRestore).toHaveBeenCalledWith(OLDEST);
    await waitFor(() => $('history-restored') !== null);
    expect($('history-restored')?.textContent).toBe('Restored');
    expect($('history-confirm')).toBeNull();
  });

  it('shows the error when onRestore rejects and allows closing', async () => {
    const api = makeApi();
    const onClose = vi.fn();
    const onRestore = vi.fn(async () => {
      throw new Error('offline');
    });
    await renderDialog({ api, onRestore, onClose });
    await waitFor(() => $('history-rev-1') !== null);
    await click('history-rev-1');
    await waitFor(() => $('history-diff') !== null);
    await click('history-restore');
    await click('history-restore-confirm');
    await waitFor(() => $('history-restore-error') !== null);
    expect($('history-restore-error')?.textContent).toContain('offline');
    expect($('history-restored')).toBeNull();

    await click('history-close');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows loading, empty and error states and retries the list', async () => {
    const pending = deferred<NoteHistoryResponse>();
    const api = makeApi({ history: () => pending.promise });
    await renderDialog({ api });
    expect($('history-loading')?.textContent).toContain('Loading history');
    await act(async () => {
      pending.resolve({ note: NOTE, revisions: REVISIONS });
      await flush();
    });
    await waitFor(() => $('history-rev-1') !== null);
    expect($('history-loading')).toBeNull();

    // Empty history for a note that exists.
    await renderDialog({ api: makeApi({ history: async () => ({ note: NOTE, revisions: [] }) }) });
    await waitFor(() => $('history-empty') !== null);
    expect($('history-empty')?.textContent).toContain('No history yet');

    // Error state with a working Retry.
    let fail = true;
    const flaky = makeApi({
      history: async () => {
        if (fail) throw new Error('history unavailable');
        return { note: NOTE, revisions: REVISIONS };
      },
    });
    await renderDialog({ api: flaky });
    await waitFor(() => $('history-error') !== null);
    expect($('history-error')?.textContent).toContain('history unavailable');
    fail = false;
    await click('history-retry');
    await waitFor(() => $('history-rev-1') !== null);
    expect($('history-error')).toBeNull();
  });

  it('renders the bottom sheet form with a Close action', async () => {
    const api = makeApi();
    const onClose = vi.fn();
    await renderDialog({ api, form: 'sheet', onClose });
    await waitFor(() => $('history-rev-1') !== null);
    expect($('history-dialog')?.getAttribute('role')).toBe('dialog');
    expect($('history-dialog')?.textContent).toContain('History');
    await click('history-close');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

function HookProbe({
  open,
  noteId,
  api,
}: {
  open: boolean;
  noteId: string | null;
  api: HistoryApi;
}) {
  const history = useHistory({ open, noteId, api });
  return (
    <div>
      <span data-testid="probe-status">{history.status}</span>
      <span data-testid="probe-error">{history.error ?? ''}</span>
      <span data-testid="probe-count">{history.revisions.length}</span>
      <span data-testid="probe-selected-status">{history.selected.status}</span>
      <span data-testid="probe-selected-content">{history.selected.revision?.content ?? ''}</span>
      <span data-testid="probe-selected-error">{history.selected.error ?? ''}</span>
      <button type="button" data-testid="probe-select" onClick={() => history.select(1)}>
        select
      </button>
      <button type="button" data-testid="probe-reload" onClick={() => history.reload()}>
        reload
      </button>
    </div>
  );
}

describe('useHistory', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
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
  });

  async function renderProbe(open: boolean, noteId: string | null, api: HistoryApi): Promise<void> {
    await act(async () => {
      root.render(<HookProbe open={open} noteId={noteId} api={api} />);
      await flush();
    });
  }

  it('loads while open, loads revision details on select and resets when closed', async () => {
    const api = makeApi();
    await renderProbe(true, NOTE_ID, api);
    await waitFor(() => $('probe-status')?.textContent === 'ready');
    expect($('probe-count')?.textContent).toBe('3');
    expect(api.historyCalls).toEqual([NOTE_ID]);

    await act(async () => {
      $<HTMLButtonElement>('probe-select')?.click();
      await flush();
    });
    await waitFor(() => $('probe-selected-status')?.textContent === 'ready');
    expect($('probe-selected-content')?.textContent).toBe(OLDEST);
    expect(api.revisionCalls).toEqual([1]);

    await renderProbe(false, NOTE_ID, api);
    expect($('probe-status')?.textContent).toBe('idle');
    expect($('probe-count')?.textContent).toBe('0');
    expect($('probe-selected-content')?.textContent).toBe('');
  });

  it('surfaces list and revision errors', async () => {
    const failingList = makeApi({
      history: async () => {
        throw new Error('list failed');
      },
    });
    await renderProbe(true, NOTE_ID, failingList);
    await waitFor(() => $('probe-status')?.textContent === 'error');
    expect($('probe-error')?.textContent).toBe('list failed');

    const failingDetail = makeApi({
      revision: async () => {
        throw new Error('revision failed');
      },
    });
    await renderProbe(true, NOTE_ID, failingDetail);
    await waitFor(() => $('probe-status')?.textContent === 'ready');
    await act(async () => {
      $<HTMLButtonElement>('probe-select')?.click();
      await flush();
    });
    await waitFor(() => $('probe-selected-status')?.textContent === 'error');
    expect($('probe-selected-error')?.textContent).toBe('revision failed');
  });

  it('stays idle without a note id', async () => {
    const api = makeApi();
    await renderProbe(true, null, api);
    expect($('probe-status')?.textContent).toBe('idle');
    expect(api.historyCalls).toEqual([]);
  });
});
