import { useMemo, useState } from 'react';
import { buildFolderTree, isTemplatePath, useNotesStore, useNotesStoreApi } from '../../notes';
import type { MobileScope } from '../../notes/notes-store';
import { useAppContext } from '../../state';
import { FolderTree } from '../FolderTree';
import { useNoteActions } from '../use-note-actions';
import { FolderIcon, NewFolderIcon, SettingsIcon, TrashIcon } from './icons';
import { MobileAppBar, MobileIconButton } from './MobileAppBar';
import { Sheet } from './Sheet';

const ROW_CLASS =
  'flex h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-base leading-6 transition-colors duration-150 active:bg-hover';

/** Full-screen folder picker: All notes, folder tree with counts, Trash, Settings. */
export function MobileBrowse() {
  const { engine } = useAppContext();
  const notes = useNotesStoreApi();
  const summaries = useNotesStore((state) => state.summaries);
  const mobileScope = useNotesStore((state) => state.mobileScope);
  const { createFolder } = useNoteActions();
  const [folderOpen, setFolderOpen] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [folderError, setFolderError] = useState<string | null>(null);

  const folders = useMemo(() => buildFolderTree(summaries), [summaries]);
  const allCount = useMemo(
    () =>
      summaries.filter((summary) => summary.deletedAt === null && !isTemplatePath(summary.path))
        .length,
    [summaries],
  );
  const trashCount = useMemo(
    () => summaries.filter((summary) => summary.deletedAt !== null).length,
    [summaries],
  );

  const chooseScope = (scope: MobileScope) => {
    notes.getState().setMobileScope(scope);
  };

  const closeFolderSheet = () => {
    setFolderOpen(false);
    setFolderError(null);
  };

  const submitFolder = async () => {
    if (folderName.trim() === '') return;
    const created = await createFolder(folderName);
    if (!created) {
      setFolderError('Enter a folder name.');
      return;
    }
    setFolderName('');
    setFolderError(null);
    setFolderOpen(false);
  };

  const selected = (scope: MobileScope): boolean => {
    if (mobileScope.kind !== scope.kind) return false;
    if (mobileScope.kind === 'folder' && scope.kind === 'folder') {
      return mobileScope.folder === scope.folder;
    }
    return true;
  };

  return (
    <section
      data-testid="mobile-browse"
      className="mobile-screen-up absolute inset-0 z-20 flex flex-col bg-app"
    >
      <MobileAppBar
        title="Browse"
        onBack={() => notes.getState().closeBrowse()}
        backLabel="Close browse"
        right={
          <MobileIconButton
            label="New folder"
            testId="browse-new-folder"
            disabled={!engine}
            onClick={() => {
              setFolderError(null);
              setFolderOpen(true);
            }}
          >
            <NewFolderIcon className="h-5 w-5" />
          </MobileIconButton>
        }
      />

      <div className="mobile-scroll min-h-0 flex-1 overflow-y-auto pb-6">
        <h2 className="px-4 pt-6 pb-2 text-[13px] leading-[18px] font-medium tracking-wide text-fg-muted uppercase">
          Folders
        </h2>
        <div className="px-2">
          <button
            type="button"
            data-testid="browse-all-notes"
            aria-pressed={selected({ kind: 'all' })}
            onClick={() => chooseScope({ kind: 'all' })}
            className={`${ROW_CLASS} justify-between ${
              selected({ kind: 'all' }) ? 'bg-selected text-accent-text' : 'text-fg'
            }`}
          >
            <span className="flex min-w-0 flex-1 items-center gap-3">
              <FolderIcon className="h-5 w-5 shrink-0" />
              <span className="truncate">All notes</span>
            </span>
            <span className="shrink-0 text-[13px] leading-[18px] tabular-nums text-fg-muted">
              {allCount}
            </span>
          </button>
        </div>

        <FolderTree nodes={folders} variant="mobile" />

        <div className="mx-4 my-2 border-t border-line-subtle" />

        <div className="px-2">
          <button
            type="button"
            data-testid="browse-trash"
            aria-pressed={selected({ kind: 'trash' })}
            onClick={() => chooseScope({ kind: 'trash' })}
            className={`${ROW_CLASS} justify-between ${
              selected({ kind: 'trash' }) ? 'bg-selected text-accent-text' : 'text-fg'
            }`}
          >
            <span className="flex min-w-0 flex-1 items-center gap-3">
              <TrashIcon className="h-5 w-5 shrink-0" />
              <span className="truncate">Trash</span>
            </span>
            <span className="shrink-0 text-[13px] leading-[18px] tabular-nums text-fg-muted">
              {trashCount}
            </span>
          </button>
        </div>
      </div>

      <div className="shrink-0 border-t border-line bg-pane pb-[env(safe-area-inset-bottom)]">
        <button
          type="button"
          data-testid="browse-settings"
          onClick={() => notes.getState().openSettings()}
          className="flex h-12 w-full items-center gap-3 px-4 text-left text-base leading-6 text-fg transition-colors duration-150 active:bg-hover"
        >
          <SettingsIcon className="h-5 w-5 shrink-0 text-fg-muted" />
          <span className="min-w-0 flex-1 truncate">Settings</span>
        </button>
      </div>

      <Sheet
        open={folderOpen}
        onClose={closeFolderSheet}
        title="New folder"
        testId="sheet-new-folder"
      >
        <form
          className="px-4 pb-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submitFolder();
          }}
        >
          <input
            type="text"
            data-testid="new-folder-input"
            aria-label="New folder name"
            placeholder="Folder name"
            value={folderName}
            spellCheck={false}
            onChange={(event) => {
              setFolderName(event.target.value);
              setFolderError(null);
            }}
            className="h-11 w-full rounded-xl border border-line-strong bg-raised px-3 text-base text-fg focus:border-accent focus:outline-none"
          />
          {folderError && (
            <p
              role="alert"
              data-testid="new-folder-error"
              className="mt-2 text-[13px] leading-[18px] text-danger"
            >
              {folderError}
            </p>
          )}
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              data-testid="new-folder-cancel"
              onClick={closeFolderSheet}
              className="h-11 flex-1 rounded-xl border border-line-strong bg-raised text-[15px] leading-5 font-medium text-fg-secondary transition-colors duration-150 active:bg-hover"
            >
              Cancel
            </button>
            <button
              type="submit"
              data-testid="new-folder-create"
              disabled={!engine || folderName.trim() === ''}
              className="h-11 flex-1 rounded-xl bg-accent-solid text-[15px] leading-5 font-medium text-accent-fg transition-colors duration-150 active:bg-accent-solid-hover disabled:bg-control disabled:text-fg-muted"
            >
              Create
            </button>
          </div>
        </form>
      </Sheet>
    </section>
  );
}
