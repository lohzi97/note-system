import { diffLines } from 'diff';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { NoteRevisionSummary } from '../api/client';
import { parseDocument } from '../notes';
import { formatRelativeTime } from '../shell/format';
import { Sheet } from '../shell/mobile/Sheet';
import { useHistory, type HistoryApi } from './use-history';

export interface HistoryDialogProps {
  open: boolean;
  onClose: () => void;
  noteId: string;
  /** Full current markdown of the note (frontmatter included); the diff compares against it. */
  currentContent: string;
  /** Renders a revision's markdown body in the preview toggle. */
  renderPreview: (markdown: string) => ReactNode;
  /** Restores a revision's full content as a new edit. Rejects on failure. */
  onRestore: (content: string) => Promise<void>;
  /** `dialog` is the desktop modal; `sheet` is the mobile bottom sheet. */
  form?: 'dialog' | 'sheet';
  /** Test seam: injects the REST calls instead of using the configured client. */
  api?: HistoryApi;
}

type DiffKind = 'added' | 'removed' | 'unchanged';

interface DiffLine {
  kind: DiffKind;
  text: string;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit] ?? 'GB'}`;
}

function formatAbsolute(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Line diff from the selected revision (old) to the current note (new). */
export function revisionDiffLines(revision: string, current: string): DiffLine[] {
  const lines: DiffLine[] = [];
  for (const change of diffLines(revision, current)) {
    const kind: DiffKind = change.added ? 'added' : change.removed ? 'removed' : 'unchanged';
    const parts = change.value.split('\n');
    if (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
    for (const part of parts) lines.push({ kind, text: part });
  }
  return lines;
}

const DIFF_ROW_CLASS: Record<DiffKind, string> = {
  added: 'bg-accent-soft text-accent-text',
  removed: 'bg-danger-soft text-danger',
  unchanged: 'text-fg-secondary',
};

const DIFF_MARKER: Record<DiffKind, string> = {
  added: '+',
  removed: '-',
  unchanged: ' ',
};

function DiffView({ revision, current }: { revision: string; current: string }) {
  const lines = useMemo(() => revisionDiffLines(revision, current), [revision, current]);
  return (
    <div
      data-testid="history-diff"
      className="min-h-0 flex-1 overflow-auto bg-pane font-mono text-xs leading-5"
    >
      {lines.length === 0 ? (
        <p className="m-0 px-3 py-2 text-fg-muted">No differences.</p>
      ) : (
        lines.map((line, index) => (
          <div
            key={index}
            data-diff={line.kind}
            className={`flex whitespace-pre-wrap break-words px-3 ${DIFF_ROW_CLASS[line.kind]}`}
          >
            <span aria-hidden="true" className="mr-2 shrink-0 select-none">
              {DIFF_MARKER[line.kind]}
            </span>
            <span>{line.text === '' ? ' ' : line.text}</span>
          </div>
        ))
      )}
    </div>
  );
}

function RevisionRow({
  revision,
  currentRev,
  selected,
  onSelect,
}: {
  revision: NoteRevisionSummary;
  currentRev: number | null;
  selected: boolean;
  onSelect: () => void;
}) {
  const isCurrent = currentRev !== null && revision.rev === currentRev;
  return (
    <li>
      <button
        type="button"
        data-testid={`history-rev-${revision.rev}`}
        aria-pressed={selected}
        onClick={onSelect}
        className={`flex min-h-12 w-full flex-col items-start justify-center gap-0.5 px-3 py-2 text-left transition-colors ${
          selected ? 'bg-selected text-accent-text' : 'text-fg hover:bg-hover active:bg-hover'
        }`}
      >
        <span className="flex w-full items-center gap-2">
          <span className="text-xs font-semibold tabular-nums">Rev {revision.rev}</span>
          {isCurrent && (
            <span
              data-testid="history-current"
              className="rounded-full bg-accent-soft px-1.5 py-0.5 text-[10px] leading-none font-medium text-accent-text"
            >
              Current
            </span>
          )}
          <span className="ml-auto shrink-0 text-[11px] leading-4 text-fg-muted tabular-nums">
            {formatRelativeTime(revision.changedAt)}
          </span>
        </span>
        <span className="text-[11px] leading-4 text-fg-muted">
          {formatAbsolute(revision.changedAt)} · {formatSize(revision.size)}
        </span>
      </button>
    </li>
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Version history for one note: lists the server revisions, diffs a selected revision against
 * the current note, previews it rendered, and restores it as a new edit. One implementation,
 * two shells: a centred modal on desktop and a bottom sheet on phones.
 */
export function HistoryDialog({
  open,
  onClose,
  noteId,
  currentContent,
  renderPreview,
  onRestore,
  form = 'dialog',
  api,
}: HistoryDialogProps) {
  const headingId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const history = useHistory({ open, noteId, ...(api === undefined ? {} : { api }) });
  const [mode, setMode] = useState<'diff' | 'preview'>('diff');
  const [confirming, setConfirming] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);

  useEffect(() => {
    setMode('diff');
    setConfirming(false);
    setRestoring(false);
    setRestoreError(null);
    setRestored(false);
  }, [open]);

  const requestClose = useCallback(() => {
    if (!restoring) onClose();
  }, [onClose, restoring]);

  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;

  useEffect(() => {
    if (!open || form !== 'dialog') return;
    dialogRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        requestCloseRef.current();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, form]);

  const selected = history.selected;
  const detail = selected.revision;
  const currentRev = history.note?.rev ?? null;
  const isCurrent = history.selectedRev !== null && history.selectedRev === currentRev;
  const canRestore = detail !== null && selected.status === 'ready' && !isCurrent && !restoring;
  const previewBody = useMemo(
    () => (detail === null ? '' : parseDocument(detail.content).body),
    [detail],
  );

  const handleSelect = (rev: number): void => {
    history.select(rev);
    setMode('diff');
    setConfirming(false);
    setRestoreError(null);
    setRestored(false);
  };

  const confirmRestore = async (): Promise<void> => {
    if (detail === null || restoring) return;
    setRestoring(true);
    setRestoreError(null);
    try {
      await onRestore(detail.content);
      setConfirming(false);
      setRestored(true);
    } catch (caught) {
      setRestoreError(errorMessage(caught));
    } finally {
      setRestoring(false);
    }
  };

  const listPane =
    history.status === 'error' ? (
      <div className="flex flex-col items-start gap-2 p-4">
        <p role="alert" data-testid="history-error" className="m-0 text-xs text-danger">
          {history.error ?? 'Could not load history.'}
        </p>
        <button
          type="button"
          data-testid="history-retry"
          onClick={() => history.reload()}
          className="inline-flex h-11 items-center rounded-lg border border-line-strong px-3 text-xs font-medium text-fg-secondary hover:bg-hover"
        >
          Retry
        </button>
      </div>
    ) : history.status === 'loading' && history.revisions.length === 0 ? (
      <p data-testid="history-loading" className="m-0 p-4 text-xs text-fg-muted">
        Loading history…
      </p>
    ) : history.revisions.length === 0 ? (
      <p data-testid="history-empty" className="m-0 p-4 text-xs text-fg-muted">
        No history yet.
      </p>
    ) : (
      <ul className="m-0 flex list-none flex-col p-0">
        {history.revisions.map((revision) => (
          <RevisionRow
            key={revision.rev}
            revision={revision}
            currentRev={currentRev}
            selected={revision.rev === history.selectedRev}
            onSelect={() => handleSelect(revision.rev)}
          />
        ))}
      </ul>
    );

  const detailHeader =
    history.selectedRev === null ? null : (
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <span className="text-xs font-semibold text-fg tabular-nums">
          Revision {history.selectedRev}
        </span>
        {detail !== null && (
          <span className="text-[11px] leading-4 text-fg-muted">
            {formatAbsolute(detail.changedAt)} · {formatSize(detail.size)}
          </span>
        )}
        {selected.status === 'ready' && detail !== null && (
          <div
            role="group"
            aria-label="Revision view"
            className="ml-auto inline-flex rounded-lg border border-line bg-control p-0.5"
          >
            <button
              type="button"
              data-testid="history-mode-diff"
              aria-pressed={mode === 'diff'}
              onClick={() => setMode('diff')}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                mode === 'diff' ? 'bg-raised text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
              }`}
            >
              Changes
            </button>
            <button
              type="button"
              data-testid="history-mode-preview"
              aria-pressed={mode === 'preview'}
              onClick={() => setMode('preview')}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                mode === 'preview' ? 'bg-raised text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
              }`}
            >
              Preview
            </button>
          </div>
        )}
      </div>
    );

  let detailBody: ReactNode;
  if (history.selectedRev === null) {
    detailBody = (
      <p data-testid="history-prompt" className="m-0 p-4 text-xs text-fg-muted">
        Select a revision to compare it with the current note.
      </p>
    );
  } else if (selected.status === 'loading') {
    detailBody = (
      <p data-testid="history-revision-loading" className="m-0 p-4 text-xs text-fg-muted">
        Loading revision…
      </p>
    );
  } else if (selected.status === 'error') {
    detailBody = (
      <p role="alert" data-testid="history-revision-error" className="m-0 p-4 text-xs text-danger">
        {selected.error ?? 'Could not load this revision.'}
      </p>
    );
  } else if (detail !== null) {
    detailBody =
      mode === 'preview' ? (
        <div data-testid="history-preview" className="min-h-0 flex-1 overflow-hidden">
          {renderPreview(previewBody)}
        </div>
      ) : (
        <DiffView revision={detail.content} current={currentContent} />
      );
  } else {
    detailBody = null;
  }

  const detailPane = (
    <div
      className={
        form === 'sheet' ? 'flex min-h-0 min-w-0 flex-col' : 'flex min-h-0 min-w-0 flex-1 flex-col'
      }
    >
      {detailHeader}
      {detailBody}
      {history.status === 'ready' && history.revisions.length === 0 && (
        <p className="m-0 px-4 pb-3 text-xs text-fg-muted">
          This note has no stored revisions yet.
        </p>
      )}
      {confirming && detail !== null && (
        <div
          data-testid="history-confirm"
          className="shrink-0 border-t border-line bg-subtle px-3 py-2"
        >
          <p className="m-0 text-xs text-fg-secondary">
            Restore revision {detail.rev}? The note is replaced with this version and the current
            content stays restorable as a newer revision.
          </p>
          <div className="mt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              data-testid="history-restore-cancel"
              disabled={restoring}
              onClick={() => setConfirming(false)}
              className="inline-flex h-11 items-center rounded-lg border border-line-strong px-3 text-xs font-medium text-fg-secondary hover:bg-hover disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="history-restore-confirm"
              disabled={restoring}
              onClick={() => void confirmRestore()}
              className="inline-flex h-11 items-center rounded-lg bg-accent-solid px-3 text-xs font-medium text-accent-fg hover:bg-accent-solid-hover disabled:opacity-50"
            >
              {restoring ? 'Restoring…' : 'Restore'}
            </button>
          </div>
        </div>
      )}
      {restoreError !== null && (
        <p
          role="alert"
          data-testid="history-restore-error"
          className="m-0 shrink-0 px-3 pb-2 text-xs text-danger"
        >
          {restoreError}
        </p>
      )}
    </div>
  );

  const body = (
    <div
      className={form === 'sheet' ? 'flex min-h-0 flex-col' : 'flex min-h-0 flex-1 overflow-hidden'}
    >
      <div
        className={
          form === 'sheet'
            ? 'max-h-64 shrink-0 overflow-y-auto border-b border-line bg-subtle'
            : 'w-60 shrink-0 overflow-y-auto border-r border-line bg-subtle'
        }
      >
        {listPane}
      </div>
      {detailPane}
    </div>
  );

  const footer = (
    <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line px-3 py-2">
      {restored && (
        <span
          role="status"
          data-testid="history-restored"
          className="mr-auto text-xs font-medium text-live"
        >
          Restored
        </span>
      )}
      {form === 'sheet' && (
        <button
          type="button"
          data-testid="history-close"
          disabled={restoring}
          onClick={requestClose}
          className="inline-flex h-11 items-center rounded-lg border border-line-strong px-3 text-[15px] leading-5 font-medium text-fg-secondary active:bg-hover disabled:opacity-50"
        >
          Close
        </button>
      )}
      <button
        type="button"
        data-testid="history-restore"
        disabled={!canRestore}
        onClick={() => {
          setConfirming(true);
          setRestoreError(null);
          setRestored(false);
        }}
        className="inline-flex h-11 items-center rounded-lg bg-accent-solid px-3 text-xs font-medium text-accent-fg hover:bg-accent-solid-hover disabled:opacity-50"
      >
        Restore this version
      </button>
    </footer>
  );

  if (form === 'sheet') {
    return (
      <Sheet open={open} onClose={requestClose} title="History" testId="history-dialog">
        {body}
        {footer}
      </Sheet>
    );
  }

  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        aria-hidden="true"
        data-testid="history-dialog-scrim"
        onClick={requestClose}
        className="absolute inset-0 bg-scrim"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        tabIndex={-1}
        data-testid="history-dialog"
        className="relative z-10 flex h-[min(80vh,720px)] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-line bg-raised text-fg shadow-sheet outline-none"
      >
        <header className="flex shrink-0 items-center justify-between border-b border-line px-4 py-2">
          <h2 id={headingId} className="m-0 text-sm font-semibold text-fg">
            History
          </h2>
          <button
            type="button"
            data-testid="history-close"
            disabled={restoring}
            onClick={requestClose}
            className="inline-flex h-8 items-center rounded-md px-2 text-xs font-medium text-fg-secondary hover:bg-hover hover:text-fg disabled:opacity-50"
          >
            Close
          </button>
        </header>
        {body}
        {footer}
      </div>
    </div>,
    document.body,
  );
}
