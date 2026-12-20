import { useCallback, useEffect, useRef, useState } from 'react';
import type { NoteSummary } from '@notes/protocol';
import {
  createClient,
  type NoteHistoryResponse,
  type NoteRevisionDetail,
  type NoteRevisionSummary,
} from '../api/client';
import { resolveBaseUrl, useSettingsStore } from '../settings';

/** The two REST calls the history UI needs; injected in tests and in isolated renders. */
export interface HistoryApi {
  noteHistory(id: string): Promise<NoteHistoryResponse>;
  noteRevision(id: string, rev: number): Promise<NoteRevisionDetail>;
}

/** Builds a REST client from the saved server URL and token (same origin by default). */
export function createHistoryApi(): HistoryApi {
  const { serverUrl, token } = useSettingsStore.getState();
  return createClient({ baseUrl: resolveBaseUrl(serverUrl), token: token.trim() });
}

export type HistoryStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface HistorySelection {
  status: HistoryStatus;
  revision: NoteRevisionDetail | null;
  error: string | null;
}

const IDLE_SELECTION: HistorySelection = { status: 'idle', revision: null, error: null };

export interface UseHistoryOptions {
  open: boolean;
  noteId: string | null;
  api?: HistoryApi;
}

export interface UseHistoryResult {
  status: HistoryStatus;
  error: string | null;
  /** The note summary returned alongside the revisions (its `rev` marks the current one). */
  note: NoteSummary | null;
  revisions: NoteRevisionSummary[];
  selectedRev: number | null;
  selected: HistorySelection;
  reload(): void;
  select(rev: number | null): void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Loads a note's revision list while the dialog/sheet is open, and lazily loads the content of
 * the selected revision. Selection details are cached for the lifetime of one open session so
 * switching back and forth does not refetch or flash a spinner.
 */
export function useHistory(options: UseHistoryOptions): UseHistoryResult {
  const { open, noteId, api } = options;
  const [status, setStatus] = useState<HistoryStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<NoteSummary | null>(null);
  const [revisions, setRevisions] = useState<NoteRevisionSummary[]>([]);
  const [selectedRev, setSelectedRev] = useState<number | null>(null);
  const [selected, setSelected] = useState<HistorySelection>(IDLE_SELECTION);

  const listRequest = useRef(0);
  const detailRequest = useRef(0);
  const cache = useRef(new Map<number, NoteRevisionDetail>());

  const load = useCallback(async (): Promise<void> => {
    if (noteId === null) return;
    const request = (listRequest.current += 1);
    setStatus('loading');
    setError(null);
    try {
      const history = await (api ?? createHistoryApi()).noteHistory(noteId);
      if (request !== listRequest.current) return;
      setNote(history.note);
      setRevisions(history.revisions);
      setStatus('ready');
    } catch (caught) {
      if (request !== listRequest.current) return;
      setError(errorMessage(caught));
      setStatus('error');
    }
  }, [noteId, api]);

  useEffect(() => {
    if (!open || noteId === null) {
      listRequest.current += 1;
      detailRequest.current += 1;
      cache.current = new Map();
      setStatus('idle');
      setError(null);
      setNote(null);
      setRevisions([]);
      setSelectedRev(null);
      setSelected(IDLE_SELECTION);
      return;
    }
    setSelectedRev(null);
    setSelected(IDLE_SELECTION);
    void load();
    return () => {
      listRequest.current += 1;
      detailRequest.current += 1;
    };
  }, [open, noteId, load]);

  const select = useCallback(
    (rev: number | null): void => {
      detailRequest.current += 1;
      setSelectedRev(rev);
      if (rev === null || noteId === null) {
        setSelected(IDLE_SELECTION);
        return;
      }
      const cached = cache.current.get(rev);
      if (cached) {
        setSelected({ status: 'ready', revision: cached, error: null });
        return;
      }
      const request = detailRequest.current;
      setSelected({ status: 'loading', revision: null, error: null });
      void (api ?? createHistoryApi()).noteRevision(noteId, rev).then(
        (revision) => {
          if (request !== detailRequest.current) return;
          cache.current.set(rev, revision);
          setSelected({ status: 'ready', revision, error: null });
        },
        (caught: unknown) => {
          if (request !== detailRequest.current) return;
          setSelected({ status: 'error', revision: null, error: errorMessage(caught) });
        },
      );
    },
    [noteId, api],
  );

  const reload = useCallback((): void => {
    void load();
  }, [load]);

  return { status, error, note, revisions, selectedRev, selected, reload, select };
}
