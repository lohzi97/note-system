import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAssetsStore } from '../assets';
import { MarkdownEditor } from '../editor/MarkdownEditor';
import { HistoryDialog } from '../history';
import {
  BacklinksList,
  backlinksFor,
  useBacklinkIndex,
  useWikiCompletions,
  useWikiTargets,
} from '../links';
import {
  composeDocument,
  deriveTitle,
  dirname,
  isDefaultTemplate,
  isTemplatePath,
  joinVaultPath,
  notePathError,
  parseDocument,
  sanitizeName,
  stem,
  templateOwner,
  useNotesStore,
  useNotesStoreApi,
  withMarkdownExtension,
  type ViewMode,
} from '../notes';
import { MarkdownPreview } from '../preview/MarkdownPreview';
import { useAppContext } from '../state';
import { LeftSidebarToggle } from './LeftSidebarToggle';
import { SplitPane } from './SplitPane';
import { TemplatePicker } from './TemplatePicker';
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
      className="inline-flex rounded-lg border border-line bg-control p-0.5"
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
              active ? 'bg-raised text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function HistoryIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-5 w-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

export function NoteWorkspace() {
  const { engine, assets } = useAppContext();
  const notes = useNotesStoreApi();
  const { createNote, deleteNote, restoreNote, setTemplateDefault } = useNoteActions();
  const selectedNote = useNotesStore((state) => state.selectedNote);
  const selectedId = useNotesStore((state) => state.selectedId);
  const viewMode = useNotesStore((state) => state.viewMode);
  const assetVersion = useAssetsStore((state) => state.version);
  const wikiTargets = useWikiTargets();
  const wikiCompletions = useWikiCompletions();
  const backlinkIndex = useBacklinkIndex();

  const noteId = selectedNote?.id ?? null;
  const notePath = selectedNote?.path ?? '';
  const trashed = selectedNote !== null && selectedNote.deletedAt !== null;
  const content = selectedNote?.content ?? '';
  const parsed = useMemo(() => parseDocument(content), [content]);
  const currentStem = useMemo(() => stem(notePath), [notePath]);
  const folderPath = useMemo(() => dirname(notePath), [notePath]);
  const noteIsTemplate = isTemplatePath(notePath);
  const templateIsDefault = selectedNote !== null && isDefaultTemplate(selectedNote.content);
  const templateOwnerLabel = templateOwner(notePath) || 'this folder';

  const [titleDraft, setTitleDraft] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [backlinksOpen, setBacklinksOpen] = useState<boolean | null>(null);

  useEffect(() => {
    setTitleDraft(currentStem);
    setRenameError(null);
    setHistoryOpen(false);
    setBacklinksOpen(null);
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

  const handleCreateFromWiki = useCallback(
    (title: string) => {
      void createNote(folderPath, { title });
    },
    [createNote, folderPath],
  );

  const handleRestoreRevision = useCallback(
    async (revisionContent: string): Promise<void> => {
      const current = notes.getState().selectedNote;
      if (!current || current.deletedAt !== null || !engine) {
        throw new Error('Not connected.');
      }
      const { frontmatter, body } = parseDocument(revisionContent);
      const title = deriveTitle(frontmatter, body, current.path);
      notes.getState().applyLocalEdit(current.id, revisionContent, title);
      try {
        await engine.edit(current.id, revisionContent, { title });
        await engine.flush();
      } finally {
        notes.getState().localEditSettled();
      }
    },
    [engine, notes],
  );

  const backlinks = useMemo(
    () => (notePath === '' ? [] : backlinksFor(notePath, backlinkIndex, wikiTargets)),
    [notePath, backlinkIndex, wikiTargets],
  );
  const backlinksExpanded = backlinksOpen ?? backlinks.length > 0;

  const renderHistoryPreview = useCallback(
    (markdown: string) => (
      <MarkdownPreview
        markdown={markdown}
        basePath={folderPath}
        resolveAsset={resolveAsset}
        onAssetMissing={handleAssetMissing}
        onOpenNote={(vaultPath) => {
          setHistoryOpen(false);
          handleOpenNote(vaultPath);
        }}
        wikiTargets={wikiTargets}
        onCreateNote={(title) => {
          setHistoryOpen(false);
          handleCreateFromWiki(title);
        }}
      />
    ),
    [
      folderPath,
      resolveAsset,
      handleAssetMissing,
      handleOpenNote,
      handleCreateFromWiki,
      wikiTargets,
    ],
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
        className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center bg-pane p-8 text-center text-sm text-fg-muted"
      >
        <div className="absolute left-4 top-2">
          <LeftSidebarToggle />
        </div>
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
      wikiTargets={wikiTargets}
      onCreateNote={handleCreateFromWiki}
    />
  );

  return (
    <section
      data-testid="note-workspace"
      data-note-id={selectedNote.id}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-pane"
    >
      <header className="flex shrink-0 flex-wrap items-start gap-x-3 gap-y-2 border-b border-line px-4 py-2">
        <LeftSidebarToggle />
        <div className="flex min-w-0 flex-1 flex-col">
          {trashed ? (
            <h2 className="truncate text-lg font-semibold text-fg" data-testid="note-title">
              {selectedNote.title}
            </h2>
          ) : (
            <div className="flex min-w-0 items-center gap-2">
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
                className="w-full min-w-0 max-w-md truncate rounded border border-transparent px-1 py-0.5 text-lg font-semibold text-fg hover:border-line focus:border-accent focus:outline-none disabled:opacity-70"
              />
              {noteIsTemplate && (
                <span
                  data-testid="template-badge"
                  className="shrink-0 rounded-full bg-accent-soft px-1.5 py-0.5 text-[10px] leading-none font-medium text-accent-text"
                >
                  Template
                </span>
              )}
            </div>
          )}
          <nav
            aria-label="Breadcrumb"
            data-testid="breadcrumb"
            className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1 px-1 text-xs text-fg-faint"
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
                  className="truncate hover:text-fg-secondary hover:underline"
                >
                  {crumb.label}
                </button>
                <span aria-hidden="true">/</span>
              </span>
            ))}
            <span className="truncate text-fg-muted" data-testid="breadcrumb-current">
              {currentStem}
            </span>
          </nav>
          {renameError && (
            <p role="alert" data-testid="rename-error" className="mt-1 px-1 text-xs text-danger">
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
              className="rounded-md bg-accent-solid px-3 py-1.5 text-xs font-medium text-accent-fg hover:bg-accent-solid-hover disabled:opacity-50"
            >
              Restore
            </button>
          ) : (
            <>
              {noteIsTemplate && (
                <button
                  type="button"
                  data-testid="template-default-toggle"
                  aria-pressed={templateIsDefault}
                  title={
                    templateIsDefault
                      ? `New notes in ${templateOwnerLabel} no longer start with this template`
                      : `New notes in ${templateOwnerLabel} start with this template`
                  }
                  disabled={!engine}
                  onClick={() => void setTemplateDefault(selectedNote.id, !templateIsDefault)}
                  className={`rounded-lg border border-line px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                    templateIsDefault
                      ? 'bg-raised text-fg shadow-sm'
                      : 'bg-control text-fg-secondary hover:bg-hover hover:text-fg'
                  }`}
                >
                  Default template
                </button>
              )}
              <button
                type="button"
                data-testid="history-open"
                title="History"
                aria-label="History"
                disabled={!engine}
                onClick={() => setHistoryOpen(true)}
                className="inline-flex h-11 w-11 items-center justify-center rounded-full text-fg-secondary hover:bg-hover hover:text-fg disabled:opacity-40"
              >
                <HistoryIcon />
              </button>
              <ViewModeToggle />
              <button
                type="button"
                data-testid="delete-note"
                disabled={!engine}
                onClick={() => void deleteNote(selectedNote.id)}
                className="rounded-md border border-line-strong px-2.5 py-1 text-xs font-medium text-fg-secondary hover:bg-danger-soft hover:text-danger disabled:opacity-50"
              >
                Delete
              </button>
            </>
          )}
        </div>
      </header>

      {!trashed && (
        <div
          data-testid="backlinks-strip"
          className="flex shrink-0 flex-col border-b border-line bg-subtle"
        >
          <button
            type="button"
            data-testid="backlinks-toggle"
            aria-expanded={backlinksExpanded}
            onClick={() => setBacklinksOpen(!backlinksExpanded)}
            className="flex h-9 items-center gap-1.5 px-4 text-left text-xs font-semibold text-fg-secondary hover:bg-hover hover:text-fg"
          >
            <span
              aria-hidden="true"
              className={`text-[10px] transition-transform ${backlinksExpanded ? 'rotate-90' : ''}`}
            >
              ▸
            </span>
            Backlinks ({backlinks.length})
          </button>
          {backlinksExpanded && (
            <div className="px-4 pb-2 [&_h3]:hidden">
              <BacklinksList notePath={notePath} onOpenNote={handleOpenNote} />
            </div>
          )}
        </div>
      )}

      {!trashed && !noteIsTemplate && parsed.body.trim() === '' && (
        <TemplatePicker folder={folderPath} />
      )}

      {trashed ? (
        <div className="flex min-h-0 flex-1 flex-col" data-testid="trash-preview">
          <div className="shrink-0 border-b border-line-subtle bg-subtle px-4 py-1.5 text-xs text-fg-muted">
            This note is in Trash. Restore it to edit again.
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-pane">{preview}</div>
        </div>
      ) : (
        <SplitPane
          mode={viewMode}
          editor={
            <section
              aria-label="Editor"
              data-testid="editor-pane"
              className="flex min-h-0 min-w-0 flex-col overflow-hidden bg-pane"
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
                wikiCompletions={wikiCompletions}
              />
            </section>
          }
          preview={
            <section
              aria-label="Preview"
              data-testid="preview-pane"
              className="flex min-h-0 min-w-0 flex-col overflow-hidden bg-pane"
            >
              {preview}
            </section>
          }
        />
      )}

      {!trashed && (
        <HistoryDialog
          open={historyOpen}
          onClose={() => setHistoryOpen(false)}
          noteId={selectedNote.id}
          currentContent={selectedNote.content}
          renderPreview={renderHistoryPreview}
          onRestore={handleRestoreRevision}
        />
      )}
    </section>
  );
}
