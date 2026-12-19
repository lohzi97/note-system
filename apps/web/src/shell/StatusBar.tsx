import { useNotesStore } from '../notes';
import { useAppContext, useOnlineStatus } from '../state';
import { formatClock } from './format';

export function StatusBar() {
  const { engine } = useAppContext();
  const sync = useNotesStore((state) => state.sync);
  const lastError = useNotesStore((state) => state.lastError);
  const dirtyIds = useNotesStore((state) => state.dirtyIds);
  const online = useOnlineStatus();
  // Editing while offline changes the engine's pending set without changing its status, so no
  // status event fires; fall back to the store's locally dirty notes to keep the count current.
  const pendingCount = Math.max(sync.pendingCount, dirtyIds.length);

  let label: string;
  let dot: string;

  if (!engine) {
    label = 'Not connected';
    dot = 'bg-slate-400';
  } else if (sync.status === 'live') {
    label =
      sync.lastSyncedAt !== undefined ? `Live · synced ${formatClock(sync.lastSyncedAt)}` : 'Live';
    dot = 'bg-emerald-500';
  } else if (sync.status === 'syncing') {
    label = 'Syncing…';
    dot = 'bg-amber-400';
  } else if (sync.status === 'connecting') {
    label =
      sync.retryDelayMs !== undefined
        ? `Reconnecting in ${Math.max(1, Math.ceil(sync.retryDelayMs / 1000))} s`
        : 'Connecting…';
    dot = 'bg-amber-400';
  } else if (sync.status === 'offline' || !online) {
    label = pendingCount > 0 ? `Offline · ${pendingCount} pending` : 'Offline';
    dot = 'bg-slate-400';
  } else if (sync.status === 'error') {
    label = `Error: ${lastError ?? 'connection failed'}`;
    dot = 'bg-red-500';
  } else {
    label = 'Not connected';
    dot = 'bg-slate-400';
  }

  const title = pendingCount > 0 ? `${pendingCount} pending change(s)` : undefined;

  return (
    <footer
      data-testid="status-bar"
      data-status={sync.status}
      className="flex shrink-0 items-center gap-2 border-t border-slate-200 bg-white px-3 py-1 text-xs text-slate-600"
    >
      <span aria-hidden="true" data-testid="status-dot" className={`h-2 w-2 rounded-full ${dot}`} />
      <span data-testid="status-text" role="status" title={title} className="truncate">
        {label}
      </span>
      {lastError && sync.status !== 'error' && (
        <span className="ml-auto truncate text-slate-400" title={lastError}>
          Last error: {lastError}
        </span>
      )}
    </footer>
  );
}
