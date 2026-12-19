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
