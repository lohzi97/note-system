import { useMemo, useState, type FormEvent } from 'react';
import { buildFolderTree, useNotesStore, useNotesStoreApi, type FolderNode } from '../notes';
import { useAppContext } from '../state';
import { useNoteActions } from './use-note-actions';

function FolderRow({ node, depth }: { node: FolderNode; depth: number }) {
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
          className={`flex h-6 w-5 shrink-0 items-center justify-center rounded text-[10px] text-slate-400 ${
            hasChildren ? 'hover:bg-slate-100 hover:text-slate-700' : 'invisible'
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
          }}
          className={`flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-sm ${
            active
              ? 'bg-indigo-50 font-medium text-indigo-700'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <span className="truncate">{node.name}</span>
          <span className="shrink-0 text-xs tabular-nums text-slate-400">{node.count}</span>
        </button>
      </div>
      {!collapsed &&
        node.folders.map((child) => <FolderRow key={child.path} node={child} depth={depth + 1} />)}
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
      className="flex w-60 shrink-0 flex-col border-r border-slate-200 bg-slate-50"
    >
      <div className="flex items-center justify-between px-3 pb-2 pt-3">
        <h1 className="text-base font-semibold tracking-tight text-slate-900">Notes</h1>
      </div>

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
          className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none"
        />
      </div>

      <div className="mt-2 flex gap-1.5 px-3">
        <button
          type="button"
          data-testid="new-note-button"
          disabled={!engine}
          onClick={() => void createNote()}
          className="flex-1 rounded-md bg-indigo-600 px-2 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
        >
          + New note
        </button>
        <button
          type="button"
          data-testid="new-folder-button"
          disabled={!engine}
          onClick={() => setFolderFormOpen((open) => !open)}
          className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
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
            className="w-full rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-900 focus:border-indigo-400 focus:outline-none"
          />
          <div className="mt-1 flex gap-1">
            <button
              type="submit"
              data-testid="new-folder-create"
              disabled={!engine || folderName.trim() === ''}
              className="rounded bg-indigo-600 px-2 py-1 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              Create
            </button>
            <button
              type="button"
              onClick={() => {
                setFolderFormOpen(false);
                setFolderName('');
              }}
              className="rounded px-2 py-1 text-xs text-slate-500 hover:bg-slate-100"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      <nav aria-label="Notes navigation" className="mt-3 min-h-0 flex-1 overflow-y-auto px-2 pb-2">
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
              ? 'bg-indigo-50 font-medium text-indigo-700'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <span>All notes</span>
          <span className="text-xs tabular-nums text-slate-400">{activeCount}</span>
        </button>

        <div className="mt-1 space-y-0.5" data-testid="folder-tree">
          {folders.map((node) => (
            <FolderRow key={node.path} node={node} depth={0} />
          ))}
        </div>

        <button
          type="button"
          data-testid="nav-trash"
          aria-pressed={view === 'trash'}
          onClick={() => notes.getState().setView('trash')}
          className={`mt-2 flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-sm ${
            view === 'trash'
              ? 'bg-indigo-50 font-medium text-indigo-700'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <span>Trash</span>
          <span className="text-xs tabular-nums text-slate-400">{trashCount}</span>
        </button>
      </nav>

      <div className="border-t border-slate-200 px-2 py-2">
        <button
          type="button"
          data-testid="nav-settings"
          aria-pressed={view === 'settings'}
          onClick={() => notes.getState().setView('settings')}
          className={`flex w-full items-center rounded-md px-2 py-1 text-left text-sm ${
            view === 'settings'
              ? 'bg-indigo-50 font-medium text-indigo-700'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          Settings
        </button>
      </div>
    </aside>
  );
}
