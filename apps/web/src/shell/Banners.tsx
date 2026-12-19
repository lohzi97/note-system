import { useState } from 'react';
import { useNotesStore, useNotesStoreApi, withMarkdownExtension } from '../notes';
import { useAppContext, useOnlineStatus } from '../state';
import { useNoteActions } from './use-note-actions';

export function OfflineBanner() {
  const { engine } = useAppContext();
  const status = useNotesStore((state) => state.sync.status);
  const online = useOnlineStatus();
  if (!engine) return null;
  if (online && status !== 'offline') return null;
  return (
    <div
      data-testid="offline-banner"
      role="status"
      className="shrink-0 border-b border-warning-border bg-warning-bg px-4 py-1.5 text-center text-xs text-warning-text"
    >
      You are offline. Edits are saved on this device and will sync when the connection returns.
    </div>
  );
}

export function ConflictBanners() {
  const { engine } = useAppContext();
  const notes = useNotesStoreApi();
  const banners = useNotesStore((state) => state.conflictBanners);
  const { selectNote } = useNoteActions();
  if (banners.length === 0) return null;

  const openCopy = async (conflictId: string, path: string) => {
    const state = notes.getState();
    state.dismissConflict(conflictId);
    state.setView('notes');
    const findTarget = () => {
      const current = notes.getState();
      return (
        current.summaries.find((summary) => summary.id === conflictId) ??
        current.summaries.find(
          (summary) => summary.path === path || summary.path === path.normalize('NFC'),
        ) ??
        current.summaries.find(
          (summary) => summary.path === withMarkdownExtension(path) && summary.deletedAt === null,
        )
      );
    };
    let target = findTarget();
    if (!target) {
      await state.refresh();
      target = findTarget();
    }
    if (target) {
      void engine?.flush();
      await selectNote(target.id);
    }
  };

  return (
    <div className="shrink-0 space-y-px">
      {banners.map((banner) => (
        <div
          key={banner.key}
          data-testid="conflict-banner"
          data-conflict-path={banner.path}
          role="status"
          className="flex flex-wrap items-center gap-2 border-b border-conflict-border bg-conflict-bg px-4 py-1.5 text-xs text-conflict-text"
        >
          <span className="min-w-0 flex-1 truncate">
            Conflict copy created: <span className="font-medium">{banner.path}</span>
          </span>
          <button
            type="button"
            data-testid="conflict-open"
            onClick={() => void openCopy(banner.conflictId, banner.path)}
            className="rounded border border-conflict-border bg-raised px-2 py-0.5 font-medium text-conflict-text hover:bg-conflict-hover"
          >
            Open
          </button>
          <button
            type="button"
            data-testid="conflict-dismiss"
            aria-label="Dismiss conflict notice"
            onClick={() => notes.getState().dismissConflict(banner.key)}
            className="rounded px-1.5 py-0.5 text-conflict-accent hover:bg-conflict-hover"
          >
            Dismiss
          </button>
        </div>
      ))}
    </div>
  );
}

/**
 * Phone replacement for the offline/conflict/status footer: at most one compact 44 px banner
 * under the app bar, only for non-live states with impact (conflict, error, offline with
 * pending edits). Live/syncing/connecting are represented by the app-bar sync dot alone.
 */
export function MobileSyncBanner() {
  const { engine } = useAppContext();
  const notes = useNotesStoreApi();
  const sync = useNotesStore((state) => state.sync);
  const lastError = useNotesStore((state) => state.lastError);
  const dirtyIds = useNotesStore((state) => state.dirtyIds);
  const conflicts = useNotesStore((state) => state.conflictBanners);
  const online = useOnlineStatus();
  const [dismissed, setDismissed] = useState<string | null>(null);

  if (!engine) return null;

  const conflict = conflicts[0];
  const pendingCount = Math.max(sync.pendingCount, dirtyIds.length);
  const offline = !online || sync.status === 'offline';

  let key: string;
  let tone: 'conflict' | 'error' | 'warning';
  let text: string;
  if (conflict) {
    key = `conflict:${conflict.key}`;
    tone = 'conflict';
    text = `Conflict copy created: ${conflict.path}`;
  } else if (sync.status === 'error') {
    key = `error:${lastError ?? ''}`;
    tone = 'error';
    text = `Sync error: ${lastError ?? 'connection failed'}`;
  } else if (offline && pendingCount > 0) {
    key = `offline:${pendingCount}`;
    tone = 'warning';
    text = `Offline · ${pendingCount} pending`;
  } else {
    return null;
  }
  if (dismissed === key) return null;

  const openConflictCopy = async () => {
    if (!conflict) return;
    const state = notes.getState();
    state.dismissConflict(conflict.key);
    state.setView('notes');
    const findTarget = () => {
      const current = notes.getState();
      return (
        current.summaries.find((summary) => summary.id === conflict.conflictId) ??
        current.summaries.find(
          (summary) =>
            summary.path === conflict.path || summary.path === conflict.path.normalize('NFC'),
        ) ??
        current.summaries.find(
          (summary) =>
            summary.path === withMarkdownExtension(conflict.path) && summary.deletedAt === null,
        )
      );
    };
    let target = findTarget();
    if (!target) {
      await state.refresh();
      target = findTarget();
    }
    if (target) {
      void engine.flush();
      await state.openNote(target.id);
    }
  };

  const retry = () => {
    engine.handleOnline();
  };

  const dismiss = () => {
    if (conflict) notes.getState().dismissConflict(conflict.key);
    else setDismissed(key);
  };

  const toneClass =
    tone === 'error'
      ? 'border-danger-border bg-danger-soft text-danger'
      : tone === 'conflict'
        ? 'border-conflict-border bg-conflict-bg text-conflict-text'
        : 'border-warning-border bg-warning-bg text-warning-text';
  const actionClass =
    'inline-flex h-11 shrink-0 items-center rounded-lg px-3 text-[13px] leading-[18px] font-medium transition-colors duration-150 active:bg-hover';

  return (
    <div
      data-testid="mobile-banner"
      data-tone={tone}
      role="status"
      className={`flex min-h-11 shrink-0 items-center gap-1 border-b pr-1 pl-4 text-[13px] leading-[18px] ${toneClass}`}
    >
      <span className="min-w-0 flex-1 truncate">{text}</span>
      {conflict ? (
        <button
          type="button"
          data-testid="conflict-open"
          onClick={() => void openConflictCopy()}
          className={actionClass}
        >
          Open
        </button>
      ) : (
        <button
          type="button"
          data-testid="mobile-banner-retry"
          onClick={retry}
          className={actionClass}
        >
          Retry
        </button>
      )}
      <button
        type="button"
        data-testid={conflict ? 'conflict-dismiss' : 'mobile-banner-dismiss'}
        onClick={dismiss}
        className={actionClass}
      >
        Dismiss
      </button>
    </div>
  );
}
