import { useMemo, useState, type FormEvent } from 'react';
import { buildFolderTree, isTemplatePath, useNotesStore, useNotesStoreApi } from '../notes';
import { useAppContext } from '../state';
import { ThemeToggle } from '../theme';
import { FolderTree } from './FolderTree';
import { useNoteActions } from './use-note-actions';

export function Sidebar() {
  const { engine } = useAppContext();
  const notes = useNotesStoreApi();
  const summaries = useNotesStore((state) => state.summaries);
  const view = useNotesStore((state) => state.view);
  const currentFolder = useNotesStore((state) => state.currentFolder);
  const searchQuery = useNotesStore((state) => state.searchQuery);
  const { createNote, createFolder } = useNoteActions();
  const [folderFormOpen, setFolderFormOpen] = useState(false);
  const [folderName, setFolderName] = useState('');

  const folders = useMemo(() => buildFolderTree(summaries), [summaries]);
  const activeCount = useMemo(
    () =>
      summaries.filter((summary) => summary.deletedAt === null && !isTemplatePath(summary.path))
        .length,
    [summaries],
  );
  const trashCount = useMemo(
    () => summaries.filter((summary) => summary.deletedAt !== null).length,
    [summaries],
  );

  const handleCreateFolder = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const created = await createFolder(folderName);
    if (created) {
      setFolderName('');
      setFolderFormOpen(false);
    }
  };

  return (
    <aside
      data-testid="sidebar"
      className="relative flex w-60 shrink-0 flex-col border-r border-line bg-sidebar"
    >
      <div className="flex items-center justify-between gap-2 px-3 pb-2 pt-3">
        <h1 className="text-base font-semibold tracking-tight text-fg">NoteSy</h1>
      </div>

      <div id="sidebar-nav" className="flex min-h-0 flex-1 flex-col">
        <div className="px-3">
          <input
            type="search"
            data-testid="search-input"
            aria-label="Search notes"
            placeholder="Search notes"
            value={searchQuery}
            onChange={(event) => {
              notes.getState().setSearchQuery(event.target.value);
              notes.getState().setView('notes');
            }}
            className="w-full rounded-md border border-line bg-raised px-2.5 py-1.5 text-sm text-fg placeholder:text-fg-faint focus:border-accent focus:outline-none"
          />
        </div>

        <div className="mt-2 flex gap-1.5 px-3">
          <button
            type="button"
            data-testid="new-note-button"
            disabled={!engine}
            onClick={() => {
              void createNote();
            }}
            className="flex-1 rounded-md bg-accent-solid px-2 py-1.5 text-xs font-medium text-accent-fg hover:bg-accent-solid-hover disabled:opacity-50"
          >
            + New note
          </button>
          <button
            type="button"
            data-testid="new-folder-button"
            disabled={!engine}
            onClick={() => setFolderFormOpen((open) => !open)}
            className="rounded-md border border-line-strong bg-raised px-2 py-1.5 text-xs font-medium text-fg-secondary hover:bg-hover disabled:opacity-50"
          >
            + New folder
          </button>
        </div>

        {folderFormOpen && (
          <form onSubmit={(event) => void handleCreateFolder(event)} className="mt-2 px-3">
            <input
              type="text"
              data-testid="new-folder-input"
              aria-label="New folder name"
              placeholder="Folder name"
              value={folderName}
              autoFocus
              onChange={(event) => setFolderName(event.target.value)}
              className="w-full rounded-md border border-line bg-raised px-2 py-1 text-xs text-fg focus:border-accent focus:outline-none"
            />
            <div className="mt-1 flex gap-1">
              <button
                type="submit"
                data-testid="new-folder-create"
                disabled={!engine || folderName.trim() === ''}
                className="rounded bg-accent-solid px-2 py-1 text-xs font-medium text-accent-fg hover:bg-accent-solid-hover disabled:opacity-50"
              >
                Create
              </button>
              <button
                type="button"
                onClick={() => {
                  setFolderFormOpen(false);
                  setFolderName('');
                }}
                className="rounded px-2 py-1 text-xs text-fg-muted hover:bg-hover"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        <nav
          aria-label="Notes navigation"
          className="mt-3 min-h-0 flex-1 overflow-y-auto px-2 pb-2"
        >
          <button
            type="button"
            data-testid="nav-all-notes"
            aria-pressed={view === 'notes' && currentFolder === '' && searchQuery === ''}
            onClick={() => {
              const state = notes.getState();
              state.setSearchQuery('');
              state.setCurrentFolder('');
              state.setView('notes');
            }}
            className={`flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-sm ${
              view === 'notes' && currentFolder === '' && searchQuery === ''
                ? 'bg-active font-medium text-accent-text'
                : 'text-fg-secondary hover:bg-hover'
            }`}
          >
            <span>All notes</span>
            <span className="text-xs tabular-nums text-fg-faint">{activeCount}</span>
          </button>

          <FolderTree nodes={folders} variant="desktop" />

          <button
            type="button"
            data-testid="nav-trash"
            aria-pressed={view === 'trash'}
            onClick={() => {
              notes.getState().setView('trash');
            }}
            className={`mt-2 flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-sm ${
              view === 'trash'
                ? 'bg-active font-medium text-accent-text'
                : 'text-fg-secondary hover:bg-hover'
            }`}
          >
            <span>Trash</span>
            <span className="text-xs tabular-nums text-fg-faint">{trashCount}</span>
          </button>
        </nav>
      </div>

      <div className="flex items-center justify-between gap-1 border-t border-line px-2 py-2">
        <button
          type="button"
          data-testid="nav-settings"
          aria-pressed={view === 'settings'}
          onClick={() => notes.getState().setView('settings')}
          className={`flex min-w-0 flex-1 items-center rounded-md px-2 py-1 text-left text-sm ${
            view === 'settings'
              ? 'bg-active font-medium text-accent-text'
              : 'text-fg-secondary hover:bg-hover'
          }`}
        >
          Settings
        </button>
        <ThemeToggle />
      </div>
    </aside>
  );
}
