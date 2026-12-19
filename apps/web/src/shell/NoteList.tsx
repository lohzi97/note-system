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
      className="flex min-h-0 w-64 shrink-0 flex-col border-r border-line bg-pane max-md:h-40 max-md:w-full max-md:border-b max-md:border-r-0"
    >
      <div className="flex items-center justify-between border-b border-line-subtle px-3 py-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
          {trashed ? 'Trash' : 'Notes'}
        </h2>
        <span className="text-xs tabular-nums text-fg-faint">{items.length}</span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {!ready && items.length === 0 && (
          <p className="p-4 text-sm text-fg-faint" data-testid="note-list-loading">
            Loading…
          </p>
        )}
        {ready && items.length === 0 && (
          <p className="p-4 text-sm text-fg-faint" data-testid="note-list-empty">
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
              className={`group flex items-stretch border-b border-line-subtle ${
                selected ? 'bg-active' : 'hover:bg-hover'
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
                      selected ? 'font-medium text-accent-text' : 'text-fg'
                    }`}
                  >
                    {item.title}
                  </span>
                  {dirty && (
                    <span
                      data-testid="note-dirty"
                      title="Unsynced changes"
                      aria-label="Unsynced changes"
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-syncing"
                    />
                  )}
                </span>
                <span className="flex min-w-0 items-center gap-1 text-xs text-fg-faint">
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
                  className="shrink-0 px-2 text-xs font-medium text-accent-text hover:bg-accent-soft-hover disabled:opacity-50"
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
