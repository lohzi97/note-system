import { useMemo, useState, type FormEvent } from 'react';
import { buildFolderTree, useNotesStore, useNotesStoreApi, type FolderNode } from '../notes';
import { useAppContext } from '../state';
import { ThemeToggle } from '../theme';
import { useNoteActions } from './use-note-actions';

function FolderRow({
  node,
  depth,
  onNavigate,
}: {
  node: FolderNode;
  depth: number;
  onNavigate?: (() => void) | undefined;
}) {
  const notes = useNotesStoreApi();
  const collapsed = useNotesStore((state) => state.collapsedFolders[node.path] === true);
  const active = useNotesStore(
    (state) => state.currentFolder === node.path && state.view === 'notes',
  );
  const hasChildren = node.folders.length > 0;

  return (
    <div>
      <div className="flex items-center" style={{ paddingLeft: depth * 12 }}>
        <button
          type="button"
          aria-label={collapsed ? `Expand ${node.name}` : `Collapse ${node.name}`}
          aria-expanded={!collapsed}
          data-testid="folder-toggle"
          disabled={!hasChildren}
          onClick={() => notes.getState().toggleFolder(node.path)}
          className={`flex h-6 w-5 shrink-0 items-center justify-center rounded text-[10px] text-fg-faint ${
            hasChildren ? 'hover:bg-hover hover:text-fg-secondary' : 'invisible'
          }`}
        >
          {collapsed ? '▸' : '▾'}
        </button>
        <button
          type="button"
          data-testid="folder-row"
          data-folder={node.path}
          aria-pressed={active}
          onClick={() => {
            const state = notes.getState();
            state.setSearchQuery('');
            state.setCurrentFolder(node.path);
            state.setView('notes');
            onNavigate?.();
          }}
          className={`flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-sm ${
            active ? 'bg-active font-medium text-accent-text' : 'text-fg-secondary hover:bg-hover'
          }`}
        >
          <span className="truncate">{node.name}</span>
          <span className="shrink-0 text-xs tabular-nums text-fg-faint">{node.count}</span>
        </button>
      </div>
      {!collapsed &&
        node.folders.map((child) => (
          <FolderRow key={child.path} node={child} depth={depth + 1} onNavigate={onNavigate} />
        ))}
    </div>
  );
}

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
  // Below the `md` breakpoint the sidebar collapses to two compact rows and its navigation
  // (search, folders, trash) opens as an overlay below them, so the note list and workspace
  // keep the full width of a phone screen.
  const [navOpen, setNavOpen] = useState(false);
  const closeNav = () => setNavOpen(false);

  const folders = useMemo(() => buildFolderTree(summaries), [summaries]);
  const activeCount = useMemo(
    () => summaries.filter((summary) => summary.deletedAt === null).length,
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
      className="relative flex w-60 shrink-0 flex-col border-r border-line bg-sidebar max-md:w-full max-md:border-b max-md:border-r-0"
    >
      <div className="flex items-center justify-between gap-2 px-3 pb-2 pt-3 max-md:py-2">
        <h1 className="text-base font-semibold tracking-tight text-fg">Notes</h1>
        <button
          type="button"
          data-testid="mobile-nav-toggle"
          aria-expanded={navOpen}
          aria-controls="sidebar-nav"
          onClick={() => setNavOpen((open) => !open)}
          className="rounded-md border border-line-strong bg-raised px-2.5 py-1 text-xs font-medium text-fg-secondary hover:bg-hover md:hidden"
        >
          {navOpen ? 'Hide' : 'Browse'}
        </button>
      </div>

      <div
        id="sidebar-nav"
        className={`min-h-0 flex-1 flex-col md:flex ${
          navOpen
            ? 'flex max-md:absolute max-md:inset-x-0 max-md:top-full max-md:z-30 max-md:max-h-[70vh] max-md:border-b max-md:border-line max-md:bg-sidebar max-md:shadow-lg'
            : 'hidden'
        }`}
      >
        <div className="px-3 max-md:pt-2">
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
            onKeyDown={(event) => {
              if (event.key === 'Enter') closeNav();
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
              closeNav();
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
              closeNav();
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

          <div className="mt-1 space-y-0.5" data-testid="folder-tree">
            {folders.map((node) => (
              <FolderRow key={node.path} node={node} depth={0} onNavigate={closeNav} />
            ))}
          </div>

          <button
            type="button"
            data-testid="nav-trash"
            aria-pressed={view === 'trash'}
            onClick={() => {
              notes.getState().setView('trash');
              closeNav();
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
