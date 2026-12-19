import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  basename,
  buildFolderTree,
  trashedNotes,
  useNotesStore,
  useNotesStoreApi,
  visibleNotes,
} from '../../notes';
import { useAppContext } from '../../state';
import { MobileSyncBanner } from '../Banners';
import { FolderIcon, MoreIcon, SearchIcon, CloseIcon, DirtyIcon } from './icons';
import { Fab } from './Fab';
import { MobileAppBar, MobileIconButton, SyncDot } from './MobileAppBar';
import { Sheet, SheetRow } from './Sheet';
import { useHistoryDismiss } from './use-mobile-history';
import { useMobileNoteActions } from './use-mobile-note-actions';
import { formatRelativeTime } from '../format';
import { flattenFolders } from '../FolderTree';
import { useNoteActions } from '../use-note-actions';

type RowMenu =
  | { noteId: string; mode: 'actions' }
  | { noteId: string; mode: 'rename'; draft: string; error: string | null }
  | { noteId: string; mode: 'move'; error: string | null }
  | { noteId: string; mode: 'delete' };

const LONG_PRESS_MS = 450;
const LONG_PRESS_SLOP_PX = 10;

/** List screen (home): scope title, inline search, 64 px rows, FAB. */
export function MobileList({ active }: { active: boolean }) {
  const { engine } = useAppContext();
  const notes = useNotesStoreApi();
  const ready = useNotesStore((state) => state.ready);
  const summaries = useNotesStore((state) => state.summaries);
  const snippets = useNotesStore((state) => state.snippets);
  const dirtyIds = useNotesStore((state) => state.dirtyIds);
  const searchQuery = useNotesStore((state) => state.searchQuery);
  const searchIds = useNotesStore((state) => state.searchIds);
  const mobileScope = useNotesStore((state) => state.mobileScope);
  const { createNote } = useNoteActions();
  const {
    deleteNote,
    renameNote,
    moveNote,
    restoreNote: restoreFromActions,
  } = useMobileNoteActions();

  const [searching, setSearching] = useState(false);
  const [menu, setMenu] = useState<RowMenu | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pullStart = useRef<number | null>(null);
  const pressTimer = useRef<number | null>(null);
  const pressStart = useRef<{ x: number; y: number } | null>(null);
  const clickBlocker = useRef<(() => void) | null>(null);

  const trashed = mobileScope.kind === 'trash';

  const closeSearch = useCallback(() => {
    setSearching(false);
    notes.getState().setSearchQuery('');
  }, [notes]);

  useHistoryDismiss(searching, closeSearch, 'search');

  useEffect(() => {
    if (!searching) return;
    searchInputRef.current?.focus();
  }, [searching]);

  const scopeTitle =
    mobileScope.kind === 'all'
      ? 'All notes'
      : mobileScope.kind === 'trash'
        ? 'Trash'
        : basename(mobileScope.folder);

  const items = useMemo(() => {
    if (trashed) {
      const all = trashedNotes(summaries);
      const query = searchQuery.trim().toLowerCase();
      if (query === '') return all;
      return all.filter(
        (summary) =>
          summary.title.toLowerCase().includes(query) ||
          (snippets[summary.id] ?? '').toLowerCase().includes(query),
      );
    }
    const folder = mobileScope.kind === 'folder' ? mobileScope.folder : '';
    return visibleNotes(summaries, { folder, searchIds });
  }, [trashed, summaries, mobileScope, searchIds, searchQuery, snippets]);

  const folders = useMemo(() => buildFolderTree(summaries), [summaries]);
  const flatFolders = useMemo(() => flattenFolders(folders), [folders]);
  const menuNote = menu ? summaries.find((summary) => summary.id === menu.noteId) : undefined;

  const clearPress = () => {
    if (pressTimer.current !== null) {
      window.clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
    pressStart.current = null;
  };

  useEffect(
    () => () => {
      if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
      clickBlocker.current?.();
    },
    [],
  );

  const releaseClickBlocker = () => {
    const release = clickBlocker.current;
    if (!release) return;
    release();
    clickBlocker.current = null;
  };

  // A long-press opens the sheet before the finger lifts; the synthetic click on release then
  // lands on the freshly mounted scrim (or the row) and would immediately close the sheet. Swallow
  // exactly that next click in the capture phase, wherever it is dispatched, and release the
  // guard on the next pointer/key interaction (or pointer cancel) so it never eats a later tap.
  const blockNextClick = () => {
    releaseClickBlocker();
    const swallow = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      release();
    };
    const release = () => {
      document.removeEventListener('click', swallow, true);
      document.removeEventListener('pointerdown', release, true);
      document.removeEventListener('pointercancel', release, true);
      document.removeEventListener('keydown', release, true);
      if (clickBlocker.current === release) clickBlocker.current = null;
    };
    clickBlocker.current = release;
    document.addEventListener('click', swallow, true);
    document.addEventListener('pointerdown', release, true);
    document.addEventListener('pointercancel', release, true);
    document.addEventListener('keydown', release, true);
  };

  const startPress = (event: ReactPointerEvent<HTMLButtonElement>, noteId: string) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    clearPress();
    pressStart.current = { x: event.clientX, y: event.clientY };
    pressTimer.current = window.setTimeout(() => {
      pressTimer.current = null;
      blockNextClick();
      navigator.vibrate?.(10);
      setMenu({ noteId, mode: 'actions' });
    }, LONG_PRESS_MS);
  };

  const movePress = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const start = pressStart.current;
    if (!start) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > LONG_PRESS_SLOP_PX) {
      clearPress();
    }
  };

  const handleRowClick = (id: string) => {
    void notes.getState().openNote(id);
  };

  const handleCreate = async () => {
    if (searching) closeSearch();
    const folder = mobileScope.kind === 'folder' ? mobileScope.folder : '';
    const id = await createNote(folder);
    if (id) await notes.getState().openNote(id, { focusTitle: true });
  };

  const closeMenu = () => setMenu(null);

  const commitRename = async (noteId: string, draft: string) => {
    const error = await renameNote(noteId, draft);
    if (error) setMenu({ noteId, mode: 'rename', draft, error });
    else setMenu(null);
  };

  const commitMove = async (noteId: string, folder: string) => {
    const error = await moveNote(noteId, folder);
    if (error) setMenu({ noteId, mode: 'move', error });
    else setMenu(null);
  };

  const confirmDelete = async (noteId: string) => {
    await deleteNote(noteId);
    setMenu(null);
  };

  return (
    <section
      data-testid="mobile-list"
      aria-hidden={active ? undefined : true}
      inert={active ? undefined : true}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-app"
    >
      <MobileAppBar
        title={scopeTitle}
        titleTestId="mobile-scope-title"
        right={
          <>
            <SyncDot />
            <MobileIconButton
              label={searching ? 'Close search' : 'Search notes'}
              testId="mobile-search-toggle"
              pressed={searching}
              onClick={() => {
                if (searching) closeSearch();
                else setSearching(true);
              }}
            >
              <SearchIcon className="h-5 w-5" />
            </MobileIconButton>
          </>
        }
      />
      <MobileSyncBanner />

      {searching && (
        <div className="mx-4 my-2 flex h-11 shrink-0 items-center gap-2 rounded-full bg-control px-4 focus-within:bg-pane focus-within:ring-2 focus-within:ring-accent">
          <SearchIcon className="h-5 w-5 shrink-0 text-fg-muted" />
          <input
            ref={searchInputRef}
            type="search"
            data-testid="mobile-search-input"
            aria-label="Search notes"
            placeholder="Search notes"
            value={searchQuery}
            onChange={(event) => notes.getState().setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') closeSearch();
            }}
            className="h-11 min-w-0 flex-1 bg-transparent text-base text-fg outline-none placeholder:text-fg-muted"
          />
          <button
            type="button"
            aria-label="Clear search"
            data-testid="mobile-search-close"
            onClick={closeSearch}
            className="-mr-3 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors duration-150 active:bg-hover active:text-fg"
          >
            <CloseIcon className="h-5 w-5" />
          </button>
        </div>
      )}

      {!searching && (
        <button
          type="button"
          data-testid="mobile-scope-row"
          onClick={() => notes.getState().openBrowse()}
          className="flex h-11 shrink-0 items-center gap-3 border-b border-line-subtle px-4 text-left text-[15px] leading-5 font-medium text-fg-secondary transition-colors duration-150 active:bg-hover"
        >
          <FolderIcon className="h-5 w-5 shrink-0 text-fg-muted" />
          <span className="min-w-0 flex-1 truncate">Browse</span>
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-5 w-5 shrink-0 text-fg-muted"
          >
            <path d="m9 6 6 6-6 6" />
          </svg>
        </button>
      )}

      <div
        ref={scrollRef}
        data-testid="mobile-list-scroll"
        className="mobile-scroll min-h-0 flex-1 overflow-y-auto pb-[calc(6rem+env(safe-area-inset-bottom))]"
        onTouchStart={(event) => {
          if (searching) return;
          if ((scrollRef.current?.scrollTop ?? 0) <= 0) {
            pullStart.current = event.touches[0]?.clientY ?? null;
          }
        }}
        onTouchMove={(event) => {
          const start = pullStart.current;
          if (start === null) return;
          const y = event.touches[0]?.clientY ?? start;
          if (y - start > 56 && (scrollRef.current?.scrollTop ?? 0) <= 0) {
            pullStart.current = null;
            setSearching(true);
          }
        }}
        onTouchEnd={() => {
          pullStart.current = null;
        }}
        onTouchCancel={() => {
          pullStart.current = null;
        }}
      >
        {!ready && items.length === 0 && (
          <p className="px-4 py-6 text-[15px] text-fg-muted" data-testid="mobile-list-loading">
            Loading…
          </p>
        )}
        {ready && items.length === 0 && (
          <div
            data-testid="mobile-list-empty"
            className="flex flex-col items-center gap-4 px-6 py-12 text-center"
          >
            {searching ? (
              <>
                <p className="text-[15px] leading-5 text-fg-muted">No notes found.</p>
                <button
                  type="button"
                  onClick={closeSearch}
                  className="inline-flex h-11 items-center rounded-xl border border-line-strong bg-raised px-5 text-[15px] leading-5 font-medium text-fg-secondary transition-colors duration-150 active:bg-hover"
                >
                  Clear search
                </button>
              </>
            ) : trashed ? (
              <p className="text-[15px] leading-5 text-fg-muted">Trash is empty.</p>
            ) : (
              <>
                <p className="text-base leading-6 font-medium text-fg">No notes yet</p>
                <button
                  type="button"
                  data-testid="mobile-empty-new-note"
                  disabled={!engine}
                  onClick={() => void handleCreate()}
                  className="inline-flex h-11 items-center rounded-xl bg-accent-solid px-5 text-[15px] leading-5 font-medium text-accent-fg transition-colors duration-150 active:bg-accent-solid-hover disabled:bg-control disabled:text-fg-muted"
                >
                  New note
                </button>
              </>
            )}
          </div>
        )}
        {items.length > 0 && (
          <ul data-testid="mobile-list-rows" className="divide-y divide-line-subtle">
            {items.map((item) => {
              const dirty = dirtyIds.includes(item.id);
              const snippet = snippets[item.id] ?? '';
              return (
                <li
                  key={item.id}
                  data-testid={`mobile-row-${item.id}`}
                  data-note-id={item.id}
                  data-note-path={item.path}
                  className="flex items-center pr-1"
                >
                  <button
                    type="button"
                    data-testid="mobile-row-select"
                    onClick={() => handleRowClick(item.id)}
                    onPointerDown={(event) => startPress(event, item.id)}
                    onPointerMove={movePress}
                    onPointerUp={clearPress}
                    onPointerCancel={clearPress}
                    onPointerLeave={clearPress}
                    onContextMenu={(event) => event.preventDefault()}
                    className="flex min-h-16 min-w-0 flex-1 flex-col justify-center gap-0.5 px-4 py-2 text-left transition-colors duration-150 active:bg-hover"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-base leading-[22px] font-semibold text-fg">
                        {item.title}
                      </span>
                      {dirty && <DirtyIcon className="h-4 w-4 shrink-0 text-syncing" />}
                      <span className="shrink-0 text-[13px] leading-[18px] tabular-nums text-fg-muted">
                        {formatRelativeTime(
                          trashed ? (item.deletedAt ?? item.updatedAt) : item.updatedAt,
                        )}
                      </span>
                    </span>
                    {snippet !== '' && (
                      <span className="truncate text-sm leading-5 text-fg-muted">{snippet}</span>
                    )}
                  </button>
                  {trashed ? (
                    <button
                      type="button"
                      data-testid="mobile-row-restore"
                      disabled={!engine}
                      onClick={() => void restoreFromActions(item.id)}
                      className="inline-flex h-11 shrink-0 items-center rounded-lg px-3 text-[15px] leading-5 font-medium text-accent-text transition-colors duration-150 active:bg-hover disabled:text-fg-muted"
                    >
                      Restore
                    </button>
                  ) : (
                    <MobileIconButton
                      label={`Actions for ${item.title}`}
                      testId="mobile-row-menu"
                      onClick={() => setMenu({ noteId: item.id, mode: 'actions' })}
                    >
                      <MoreIcon className="h-5 w-5" />
                    </MobileIconButton>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <Fab disabled={!engine} onClick={() => void handleCreate()} />

      <Sheet
        open={menu !== null}
        onClose={closeMenu}
        title={
          menu === null
            ? undefined
            : menu.mode === 'actions'
              ? 'Note actions'
              : menu.mode === 'rename'
                ? 'Rename note'
                : menu.mode === 'move'
                  ? 'Move to folder'
                  : 'Move to Trash'
        }
        testId="sheet-row-actions"
      >
        {menu !== null && menu.mode === 'actions' && (
          <>
            <SheetRow
              testId="sheet-row-open"
              onClick={() => {
                const id = menu.noteId;
                setMenu(null);
                void notes.getState().openNote(id);
              }}
            >
              Open
            </SheetRow>
            <SheetRow
              testId="sheet-row-rename"
              onClick={() =>
                setMenu({
                  noteId: menu.noteId,
                  mode: 'rename',
                  draft: menuNote?.title ?? '',
                  error: null,
                })
              }
            >
              Rename
            </SheetRow>
            <SheetRow
              testId="sheet-row-move"
              onClick={() => setMenu({ noteId: menu.noteId, mode: 'move', error: null })}
            >
              Move to folder
            </SheetRow>
            <SheetRow
              testId="sheet-row-delete"
              danger
              onClick={() => setMenu({ noteId: menu.noteId, mode: 'delete' })}
            >
              Delete
            </SheetRow>
          </>
        )}
        {menu !== null && menu.mode === 'rename' && (
          <form
            className="px-4 pb-2"
            onSubmit={(event) => {
              event.preventDefault();
              void commitRename(menu.noteId, menu.draft);
            }}
          >
            <input
              type="text"
              data-testid="sheet-rename-input"
              aria-label="Note title"
              value={menu.draft}
              spellCheck={false}
              onChange={(event) =>
                setMenu({
                  noteId: menu.noteId,
                  mode: 'rename',
                  draft: event.target.value,
                  error: null,
                })
              }
              className="h-11 w-full rounded-xl border border-line-strong bg-raised px-3 text-base text-fg focus:border-accent focus:outline-none"
            />
            {menu.error && (
              <p
                role="alert"
                data-testid="sheet-rename-error"
                className="mt-2 text-[13px] leading-[18px] text-danger"
              >
                {menu.error}
              </p>
            )}
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                data-testid="sheet-rename-cancel"
                onClick={closeMenu}
                className="h-11 flex-1 rounded-xl border border-line-strong bg-raised text-[15px] leading-5 font-medium text-fg-secondary transition-colors duration-150 active:bg-hover"
              >
                Cancel
              </button>
              <button
                type="submit"
                data-testid="sheet-rename-save"
                disabled={menu.draft.trim() === ''}
                className="h-11 flex-1 rounded-xl bg-accent-solid text-[15px] leading-5 font-medium text-accent-fg transition-colors duration-150 active:bg-accent-solid-hover disabled:bg-control disabled:text-fg-muted"
              >
                Save
              </button>
            </div>
          </form>
        )}
        {menu !== null && menu.mode === 'move' && (
          <div className="pb-2">
            {menu.error && (
              <p
                role="alert"
                data-testid="sheet-move-error"
                className="px-4 pb-2 text-[13px] leading-[18px] text-danger"
              >
                {menu.error}
              </p>
            )}
            <SheetRow testId="sheet-move-root" onClick={() => void commitMove(menu.noteId, '')}>
              Notes (root)
            </SheetRow>
            {flatFolders.map((folder) => (
              <SheetRow
                key={folder.path}
                testId={`sheet-move-${folder.path}`}
                onClick={() => void commitMove(menu.noteId, folder.path)}
              >
                <span style={{ paddingLeft: folder.depth * 16 }}>{folder.name}</span>
              </SheetRow>
            ))}
          </div>
        )}
        {menu !== null && menu.mode === 'delete' && (
          <div className="px-4 pb-2">
            <p className="text-[15px] leading-5 text-fg-secondary">
              Move “{menuNote?.title ?? 'this note'}” to Trash?
            </p>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                data-testid="sheet-delete-cancel"
                onClick={closeMenu}
                className="h-11 flex-1 rounded-xl border border-line-strong bg-raised text-[15px] leading-5 font-medium text-fg-secondary transition-colors duration-150 active:bg-hover"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="sheet-delete-confirm"
                onClick={() => void confirmDelete(menu.noteId)}
                className="h-11 flex-1 rounded-xl bg-danger text-[15px] leading-5 font-medium text-app transition-colors duration-150 active:bg-danger/90"
              >
                Delete
              </button>
            </div>
          </div>
        )}
      </Sheet>
    </section>
  );
}
