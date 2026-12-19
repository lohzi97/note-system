import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAssetsStore } from '../assets';
import { MarkdownEditor } from '../editor/MarkdownEditor';
import {
  composeDocument,
  deriveTitle,
  dirname,
  joinVaultPath,
  notePathError,
  parseDocument,
  sanitizeName,
  stem,
  useNotesStore,
  useNotesStoreApi,
  withMarkdownExtension,
  type ViewMode,
} from '../notes';
import { MarkdownPreview } from '../preview/MarkdownPreview';
import { useAppContext } from '../state';
import { SplitPane } from './SplitPane';
import { useNoteActions } from './use-note-actions';

const MODES: ReadonlyArray<{ id: ViewMode; label: string }> = [
  { id: 'edit', label: 'Edit' },
  { id: 'split', label: 'Split' },
  { id: 'preview', label: 'Preview' },
];

function ViewModeToggle() {
  const notes = useNotesStoreApi();
  const viewMode = useNotesStore((state) => state.viewMode);
  return (
    <div
      role="group"
      aria-label="View mode"
      className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5"
    >
      {MODES.map((option) => {
        const active = option.id === viewMode;
        return (
          <button
            key={option.id}
            type="button"
            data-mode={option.id}
            aria-pressed={active}
            onClick={() => notes.getState().setViewMode(option.id)}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
              active ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-900'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export function NoteWorkspace() {
  const { engine, assets } = useAppContext();
  const notes = useNotesStoreApi();
  const { deleteNote, restoreNote } = useNoteActions();
  const selectedNote = useNotesStore((state) => state.selectedNote);
  const selectedId = useNotesStore((state) => state.selectedId);
  const viewMode = useNotesStore((state) => state.viewMode);
  const assetVersion = useAssetsStore((state) => state.version);

  const noteId = selectedNote?.id ?? null;
  const notePath = selectedNote?.path ?? '';
  const trashed = selectedNote !== null && selectedNote.deletedAt !== null;
  const content = selectedNote?.content ?? '';
  const parsed = useMemo(() => parseDocument(content), [content]);
  const currentStem = useMemo(() => stem(notePath), [notePath]);
  const folderPath = useMemo(() => dirname(notePath), [notePath]);

  const [titleDraft, setTitleDraft] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);

  useEffect(() => {
    setTitleDraft(currentStem);
    setRenameError(null);
  }, [noteId, currentStem]);

  const handleBodyChange = useCallback(
    (nextBody: string) => {
      if (!engine) return;
      const current = notes.getState().selectedNote;
      if (!current || current.deletedAt !== null) return;
      const { frontmatter } = parseDocument(current.content);
      const nextFrontmatter = { ...frontmatter, updated: new Date().toISOString() };
      const nextContent = composeDocument(nextFrontmatter, nextBody);
      const title = deriveTitle(nextFrontmatter, nextBody, current.path);
      notes.getState().applyLocalEdit(current.id, nextContent, title);
      void engine
        .edit(current.id, nextContent, { title })
        .finally(() => notes.getState().localEditSettled());
    },
    [engine, notes],
  );

  const handleSave = useCallback(() => {
    void engine?.flush();
  }, [engine]);

  const handleUpload = useCallback(
    async (file: File): Promise<string | null> => {
      const current = notes.getState().selectedNote;
      if (!current || !engine) return null;
      return assets.uploadAsset(file, current.path);
    },
    [assets, engine, notes],
  );

  // The identity of this resolver changes whenever asset URLs update so the preview can re-patch.
  const resolveAsset = useMemo(() => {
    void assetVersion;
    return (vaultPath: string) => assets.resolveAsset(vaultPath);
  }, [assets, assetVersion]);

  const handleAssetMissing = useCallback(
    (vaultPath: string) => {
      void (async () => {
        let asset = assets.lookupAsset(vaultPath);
        if (!asset) {
          await assets.refresh();
          asset = assets.lookupAsset(vaultPath);
        }
        if (asset) await assets.ensureAssets([{ path: asset.path, hash: asset.hash }]);
      })();
    },
    [assets],
  );

  const handleOpenNote = useCallback(
    (vaultPath: string) => {
      const state = notes.getState();
      const normalized = vaultPath.normalize('NFC');
      const candidates = [
        vaultPath,
        normalized,
        withMarkdownExtension(vaultPath),
        withMarkdownExtension(normalized),
      ];
      const target = state.summaries.find(
        (summary) => summary.deletedAt === null && candidates.includes(summary.path),
      );
      if (!target) return;
      void engine?.flush();
      state.setView('notes');
      void state.select(target.id);
    },
    [engine, notes],
  );

  const commitRename = useCallback(async () => {
    const current = notes.getState().selectedNote;
    if (!current || current.deletedAt !== null || !engine) return;
    const oldStem = stem(current.path);
    const typed = titleDraft.trim();
    if (typed === '') {
      setTitleDraft(oldStem);
      return;
    }
    if (typed === oldStem) {
      setRenameError(null);
      return;
    }
    const name = sanitizeName(typed);
    const nextPath = joinVaultPath(dirname(current.path), withMarkdownExtension(name));
    if (nextPath === current.path) {
      setTitleDraft(oldStem);
      return;
    }
    const pathError = notePathError(nextPath);
    if (pathError) {
      setRenameError(pathError);
      setTitleDraft(oldStem);
      return;
    }
    const taken = notes
      .getState()
      .summaries.some(
        (summary) =>
          summary.deletedAt === null && summary.path === nextPath && summary.id !== current.id,
      );
    if (taken) {
      setRenameError('A note already exists at that path.');
      setTitleDraft(oldStem);
      return;
    }
    const { frontmatter, body } = parseDocument(current.content);
    const newStem = stem(nextPath);
    const nextContent = composeDocument(
      { ...frontmatter, title: newStem, updated: new Date().toISOString() },
      body,
    );
    setRenameError(null);
    await engine.move(current.id, nextPath, { content: nextContent, title: newStem });
    await notes.getState().refresh();
  }, [engine, notes, titleDraft]);

  const crumbs = useMemo(() => {
    const parts = folderPath.split('/').filter((part) => part !== '');
    const result: { label: string; path: string }[] = [];
    let prefix = '';
    for (const part of parts) {
      prefix = prefix === '' ? part : `${prefix}/${part}`;
      result.push({ label: part, path: prefix });
    }
    return result;
  }, [folderPath]);

  if (!selectedNote || selectedId === null) {
    return (
      <section
        data-testid="empty-note"
        className="flex min-h-0 min-w-0 flex-1 items-center justify-center bg-white p-8 text-center text-sm text-slate-500"
      >
        Select a note or create one with “+ New note”.
      </section>
    );
  }

  const preview = (
    <MarkdownPreview
      markdown={parsed.body}
      basePath={folderPath}
      resolveAsset={resolveAsset}
      onAssetMissing={handleAssetMissing}
      onOpenNote={handleOpenNote}
    />
  );

  return (
    <section
      data-testid="note-workspace"
      data-note-id={selectedNote.id}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-white"
    >
      <header className="flex shrink-0 flex-wrap items-start gap-x-3 gap-y-2 border-b border-slate-200 px-4 py-2">
        <div className="flex min-w-0 flex-1 flex-col">
          {trashed ? (
            <h2 className="truncate text-lg font-semibold text-slate-900" data-testid="note-title">
              {selectedNote.title}
            </h2>
          ) : (
            <input
              type="text"
              data-testid="note-title-input"
              aria-label="Note title"
              value={titleDraft}
              disabled={!engine}
              spellCheck={false}
              onChange={(event) => setTitleDraft(event.target.value)}
              onBlur={() => void commitRename()}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  event.currentTarget.blur();
                } else if (event.key === 'Escape') {
                  setTitleDraft(currentStem);
                  setRenameError(null);
                }
              }}
              className="w-full max-w-md truncate rounded border border-transparent px-1 py-0.5 text-lg font-semibold text-slate-900 hover:border-slate-200 focus:border-indigo-400 focus:outline-none disabled:opacity-70"
            />
          )}
          <nav
            aria-label="Breadcrumb"
            data-testid="breadcrumb"
            className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1 px-1 text-xs text-slate-400"
          >
            {crumbs.map((crumb) => (
              <span key={crumb.path} className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    const state = notes.getState();
                    state.setSearchQuery('');
                    state.setCurrentFolder(crumb.path);
                  }}
                  className="truncate hover:text-slate-700 hover:underline"
                >
                  {crumb.label}
                </button>
                <span aria-hidden="true">/</span>
              </span>
            ))}
            <span className="truncate text-slate-500" data-testid="breadcrumb-current">
              {currentStem}
            </span>
          </nav>
          {renameError && (
            <p role="alert" data-testid="rename-error" className="mt-1 px-1 text-xs text-red-600">
              {renameError}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          {trashed ? (
            <button
              type="button"
              data-testid="restore-note"
              disabled={!engine}
              onClick={() => void restoreNote(selectedNote.id)}
              className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              Restore
            </button>
          ) : (
            <>
              <ViewModeToggle />
              <button
                type="button"
                data-testid="delete-note"
                disabled={!engine}
                onClick={() => void deleteNote(selectedNote.id)}
                className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-red-50 hover:text-red-700 disabled:opacity-50"
              >
                Delete
              </button>
            </>
          )}
        </div>
      </header>

      {trashed ? (
        <div className="flex min-h-0 flex-1 flex-col" data-testid="trash-preview">
          <div className="shrink-0 border-b border-slate-100 bg-slate-50 px-4 py-1.5 text-xs text-slate-500">
            This note is in Trash. Restore it to edit again.
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-white">{preview}</div>
        </div>
      ) : (
        <SplitPane
          mode={viewMode}
          editor={
            <section
              aria-label="Editor"
              data-testid="editor-pane"
              className="flex min-h-0 min-w-0 flex-col overflow-hidden bg-white"
            >
              <MarkdownEditor
                value={parsed.body}
                onChange={handleBodyChange}
                readOnly={!engine}
                placeholder="Write markdown here…"
                autoFocus
                documentKey={selectedNote.id}
                onSave={handleSave}
                {...(engine ? { uploadAsset: handleUpload } : {})}
              />
            </section>
          }
          preview={
            <section
              aria-label="Preview"
              data-testid="preview-pane"
              className="flex min-h-0 min-w-0 flex-col overflow-hidden bg-white"
            >
              {preview}
            </section>
          }
        />
      )}
    </section>
  );
}
