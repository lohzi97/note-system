import { useMemo } from 'react';
import { trashedNotes, useNotesStore, visibleNotes } from '../notes';
import { useAppContext } from '../state';
import { formatRelativeTime } from './format';
import { useNoteActions } from './use-note-actions';

export function NoteList() {
  const { engine } = useAppContext();
  const ready = useNotesStore((state) => state.ready);
  const view = useNotesStore((state) => state.view);
  const summaries = useNotesStore((state) => state.summaries);
  const currentFolder = useNotesStore((state) => state.currentFolder);
  const searchIds = useNotesStore((state) => state.searchIds);
  const selectedId = useNotesStore((state) => state.selectedId);
  const dirtyIds = useNotesStore((state) => state.dirtyIds);
  const { selectNote, restoreNote } = useNoteActions();

  const trashed = view === 'trash';
  const items = useMemo(
    () =>
      trashed
        ? trashedNotes(summaries)
        : visibleNotes(summaries, { folder: currentFolder, searchIds }),
    [trashed, summaries, currentFolder, searchIds],
  );

  return (
    <section
      data-testid="note-list"
      aria-label={trashed ? 'Trash' : 'Notes'}
      className="flex w-64 shrink-0 flex-col border-r border-slate-200 bg-white"
    >
      <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          {trashed ? 'Trash' : 'Notes'}
        </h2>
        <span className="text-xs tabular-nums text-slate-400">{items.length}</span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {!ready && items.length === 0 && (
          <p className="p-4 text-sm text-slate-400" data-testid="note-list-loading">
            Loading…
          </p>
        )}
        {ready && items.length === 0 && (
          <p className="p-4 text-sm text-slate-400" data-testid="note-list-empty">
            {trashed ? 'Trash is empty.' : 'No notes here yet.'}
          </p>
        )}
        {items.map((item) => {
          const selected = item.id === selectedId;
          const dirty = dirtyIds.includes(item.id);
          return (
            <div
              key={item.id}
              data-testid="note-item"
              data-note-id={item.id}
              data-note-path={item.path}
              aria-current={selected ? 'true' : undefined}
              className={`group flex items-stretch border-b border-slate-50 ${
                selected ? 'bg-indigo-50' : 'hover:bg-slate-50'
              }`}
            >
              <button
                type="button"
                data-testid="note-item-select"
                onClick={() => void selectNote(item.id)}
                className="flex min-w-0 flex-1 flex-col gap-0.5 px-3 py-2 text-left"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span
                    data-testid="note-item-title"
                    className={`truncate text-sm ${
                      selected ? 'font-medium text-indigo-800' : 'text-slate-800'
                    }`}
                  >
                    {item.title}
                  </span>
                  {dirty && (
                    <span
                      data-testid="note-dirty"
                      title="Unsynced changes"
                      aria-label="Unsynced changes"
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500"
                    />
                  )}
                </span>
                <span className="flex min-w-0 items-center gap-1 text-xs text-slate-400">
                  <span className="truncate">{item.path}</span>
                  <span aria-hidden="true">·</span>
                  <span className="shrink-0">
                    {formatRelativeTime(
                      trashed ? (item.deletedAt ?? item.updatedAt) : item.updatedAt,
                    )}
                  </span>
                </span>
              </button>
              {trashed && (
                <button
                  type="button"
                  data-testid="note-item-restore"
                  disabled={!engine}
                  onClick={() => void restoreNote(item.id)}
                  className="shrink-0 px-2 text-xs font-medium text-indigo-600 hover:bg-indigo-100 disabled:opacity-50"
                >
                  Restore
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
