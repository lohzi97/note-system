import type { EditorView } from '@codemirror/view';
import type { SyncStatus } from '@notes/sync-engine';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAssetsStore } from '../../assets';
import { HistoryDialog } from '../../history';
import { BacklinksList, useWikiCompletions, useWikiTargets } from '../../links';
import {
  basename,
  buildFolderTree,
  composeDocument,
  defaultTemplateFor,
  deriveTitle,
  dirname,
  isDefaultTemplate,
  isTemplatePath,
  joinVaultPath,
  notePathError,
  parseDocument,
  sanitizeName,
  stem,
  templatesForFolder,
  useNotesStore,
  useNotesStoreApi,
  withMarkdownExtension,
  type FolderNode,
} from '../../notes';
import { MarkdownPreview } from '../../preview/MarkdownPreview';
import { useNoteActions } from '../../shell/use-note-actions';
import { useAppContext } from '../../state';
import { EMPTY_TOOLBAR_STATE, type EditorToolbarState } from '../EditorToolbar';
import { MarkdownEditor } from '../MarkdownEditor';
import { BottomSheet, SheetRow } from './BottomSheet';
import { useOverlayHistory } from './history-sentinel';
import { ChevronLeftIcon, EyeIcon, MoreIcon } from './icons';
import { MobileEditorToolbar } from './MobileEditorToolbar';

export interface MobileEditorScreenProps {
  noteId: string;
  onBack: () => void;
  /** Focus the inline title editor on mount (newly created notes only). */
  focusTitleOnMount?: boolean;
}

type Sheet = 'overflow' | 'move' | 'properties' | 'delete' | 'templates' | null;

interface FolderOption {
  path: string;
  name: string;
  depth: number;
}

function flattenFolders(nodes: FolderNode[], depth = 0): FolderOption[] {
  const result: FolderOption[] = [];
  for (const node of nodes) {
    result.push({ path: node.path, name: node.name, depth });
    result.push(...flattenFolders(node.folders, depth + 1));
  }
  return result;
}

function syncDotClass(status: SyncStatus, connected: boolean): string {
  if (!connected) return 'bg-offline';
  if (status === 'live') return 'bg-live';
  if (status === 'syncing' || status === 'connecting') return 'bg-syncing';
  if (status === 'error') return 'bg-error';
  return 'bg-offline';
}

function syncLabel(status: SyncStatus, connected: boolean): string {
  if (!connected) return 'Not connected';
  if (status === 'live') return 'Synced';
  if (status === 'syncing') return 'Syncing';
  if (status === 'connecting') return 'Connecting';
  if (status === 'error') return 'Sync error';
  if (status === 'offline') return 'Offline';
  return 'Not connected';
}

/** Word count for the Properties sheet: whitespace-separated tokens that contain text. */
export function countWords(markdown: string): number {
  return markdown
    .trim()
    .split(/\s+/)
    .filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

function formatDateTime(iso: string | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/**
 * Full-screen mobile note editor (spec §2.2): 56 px app bar (back, inline-rename title, sync
 * dot, preview toggle, overflow), one body pane (MarkdownEditor with the dock hidden, or
 * MarkdownPreview), and the 56 px formatting dock in edit mode. Reads the selected note from
 * the notes store and the engine/assets from the app context, so the shell only has to render
 * `<MobileEditorScreen noteId={selectedId} onBack={closeEditor} />`.
 */
export function MobileEditorScreen({
  noteId,
  onBack,
  focusTitleOnMount = false,
}: MobileEditorScreenProps) {
  const { engine, assets } = useAppContext();
  const { applyTemplate, createNote, createTemplate, restoreNote, setTemplateDefault } =
    useNoteActions();
  const notes = useNotesStoreApi();
  const selectedNote = useNotesStore((state) => state.selectedNote);
  const selectedId = useNotesStore((state) => state.selectedId);
  const summaries = useNotesStore((state) => state.summaries);
  const templateDefaults = useNotesStore((state) => state.templateDefaults);
  const syncStatus = useNotesStore((state) => state.sync.status);
  const assetVersion = useAssetsStore((state) => state.version);
  const wikiTargets = useWikiTargets();
  const wikiCompletions = useWikiCompletions();

  const [activeId, setActiveId] = useState(noteId);
  const note = selectedNote && selectedNote.id === activeId ? selectedNote : null;

  const [preview, setPreview] = useState(false);
  const [editingTitle, setEditingTitle] = useState(focusTitleOnMount === true);
  // `null` means "show the note's current name"; typing replaces it with an explicit draft.
  const [titleDraftInput, setTitleDraftInput] = useState<string | null>(null);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<EditorView | null>(null);
  const [active, setActive] = useState<EditorToolbarState>(EMPTY_TOOLBAR_STATE);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const requestedIdRef = useRef<string | null>(null);
  const lastActiveIdRef = useRef(activeId);

  const overlay = useOverlayHistory('mobileSheet', () => {
    setSheet(null);
    setSheetError(null);
  });
  const previewOverlay = useOverlayHistory('mobilePreview', () => setPreview(false));

  useEffect(() => {
    setActiveId(noteId);
  }, [noteId]);

  // Keep the store's selection on the note being edited. The guard makes this a no-op when
  // the shell already selected the note, and stops retries when the id does not resolve.
  // While the shell's selection differs from `activeId` the prop effect above is following it
  // (for example a newly created template), so re-selecting `activeId` here would fight it.
  useEffect(() => {
    if (noteId !== activeId) return;
    if (selectedNote?.id === activeId) return;
    if (selectedId === activeId) return;
    if (requestedIdRef.current === activeId && selectedId === null) return;
    requestedIdRef.current = activeId;
    void notes.getState().select(activeId);
  }, [activeId, noteId, notes, selectedId, selectedNote?.id]);

  const content = note?.content ?? '';
  const parsed = useMemo(() => parseDocument(content), [content]);
  const notePath = note?.path ?? '';
  const currentStem = useMemo(() => (notePath === '' ? '' : stem(notePath)), [notePath]);
  const folderPath = useMemo(() => (notePath === '' ? '' : dirname(notePath)), [notePath]);
  const trashed = note !== null && note.deletedAt !== null;
  const titleDraft = titleDraftInput ?? currentStem;
  const noteIsTemplate = isTemplatePath(notePath);
  const templateIsDefault = note !== null && isDefaultTemplate(note.content);
  const templates = useMemo(
    () => templatesForFolder(summaries, folderPath),
    [summaries, folderPath],
  );
  const defaultTemplate = useMemo(
    () => defaultTemplateFor(summaries, templateDefaults, folderPath),
    [summaries, templateDefaults, folderPath],
  );

  useEffect(() => {
    if (!editingTitle) return;
    const input = titleInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [editingTitle, note?.id]);

  // Switching notes resets the per-note chrome (preview, title edit, sheet) and releases the
  // preview history sentinel. The initial mount keeps its `focusTitleOnMount` state.
  useEffect(() => {
    if (lastActiveIdRef.current === activeId) return;
    lastActiveIdRef.current = activeId;
    void previewOverlay.closed();
    setPreview(false);
    setEditingTitle(false);
    setTitleDraftInput(null);
    setRenameError(null);
    setSheet(null);
    setSheetError(null);
    setHistoryOpen(false);
  }, [activeId, previewOverlay]);

  const handleBack = useCallback(() => {
    if (preview) {
      void previewOverlay.closed();
      setPreview(false);
      return;
    }
    void engine?.flush();
    onBack();
  }, [engine, onBack, preview, previewOverlay]);

  const setPreviewMode = useCallback(
    (next: boolean) => {
      if (next === preview) return;
      if (next) {
        previewOverlay.opened();
        setPreview(true);
      } else {
        void previewOverlay.closed();
        setPreview(false);
      }
    },
    [preview, previewOverlay],
  );

  const handleBodyChange = useCallback(
    (nextBody: string) => {
      if (!engine) return;
      const current = notes.getState().selectedNote;
      if (!current || current.id !== activeId || current.deletedAt !== null) return;
      const { frontmatter } = parseDocument(current.content);
      const nextFrontmatter = { ...frontmatter, updated: new Date().toISOString() };
      const nextContent = composeDocument(nextFrontmatter, nextBody);
      const title = deriveTitle(nextFrontmatter, nextBody, current.path);
      notes.getState().applyLocalEdit(current.id, nextContent, title);
      void engine
        .edit(current.id, nextContent, { title })
        .finally(() => notes.getState().localEditSettled());
    },
    [activeId, engine, notes],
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
      void previewOverlay.closed();
      setPreview(false);
      setActiveId(target.id);
      void state.select(target.id);
    },
    [engine, notes, previewOverlay],
  );

  const startTitleEdit = useCallback(() => {
    if (trashed || !engine) return;
    setRenameError(null);
    setTitleDraftInput(null);
    setEditingTitle(true);
  }, [engine, trashed]);

  const commitRename = useCallback(async (): Promise<void> => {
    const current = notes.getState().selectedNote;
    if (!current || current.id !== activeId || current.deletedAt !== null || !engine) {
      setEditingTitle(false);
      return;
    }
    const oldStem = stem(current.path);
    const typed = titleDraft.trim();
    if (typed === '' || typed === oldStem) {
      setTitleDraftInput(null);
      setRenameError(null);
      setEditingTitle(false);
      return;
    }
    const name = sanitizeName(typed);
    const nextPath = joinVaultPath(dirname(current.path), withMarkdownExtension(name));
    if (nextPath === current.path) {
      setTitleDraftInput(null);
      setRenameError(null);
      setEditingTitle(false);
      return;
    }
    const pathError = notePathError(nextPath);
    if (pathError) {
      setRenameError(pathError);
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
      return;
    }
    const { frontmatter, body } = parseDocument(current.content);
    const newStem = stem(nextPath);
    const nextContent = composeDocument(
      { ...frontmatter, title: newStem, updated: new Date().toISOString() },
      body,
    );
    setRenameError(null);
    try {
      await engine.move(current.id, nextPath, { content: nextContent, title: newStem });
      await notes.getState().refresh();
      setTitleDraftInput(null);
      setEditingTitle(false);
    } catch (error) {
      setRenameError(error instanceof Error ? error.message : String(error));
    }
  }, [activeId, engine, notes, titleDraft]);

  const openSheet = useCallback(
    (next: Exclude<Sheet, null>) => {
      setSheetError(null);
      overlay.opened();
      setSheet(next);
    },
    [overlay],
  );

  const closeSheet = useCallback((): Promise<void> => {
    setSheetError(null);
    setSheet(null);
    return overlay.closed();
  }, [overlay]);

  // The history sheet owns its own history entry (the shared Sheet primitive), so the
  // editor's sheet sentinel must be released before it opens.
  const openHistory = useCallback(() => {
    void closeSheet().then(() => setHistoryOpen(true));
  }, [closeSheet]);

  const applyTemplateFromSheet = useCallback(
    (templateId: string) => {
      const current = notes.getState().selectedNote;
      void closeSheet();
      if (!current || current.id !== activeId || current.deletedAt !== null) return;
      void applyTemplate(current.id, templateId);
    },
    [activeId, applyTemplate, closeSheet, notes],
  );

  const createTemplateFromSheet = useCallback(() => {
    void closeSheet();
    void createTemplate(folderPath);
  }, [closeSheet, createTemplate, folderPath]);

  const openBacklink = useCallback(
    (vaultPath: string) => {
      void closeSheet();
      handleOpenNote(vaultPath);
    },
    [closeSheet, handleOpenNote],
  );

  const handleCreateFromWiki = useCallback(
    (title: string) => {
      void (async () => {
        const id = await createNote(folderPath, { title });
        if (id === null) return;
        await notes.getState().openNote(id);
      })();
    },
    [createNote, folderPath, notes],
  );

  const handleRestoreRevision = useCallback(
    async (revisionContent: string): Promise<void> => {
      const current = notes.getState().selectedNote;
      if (!current || current.id !== activeId || current.deletedAt !== null || !engine) {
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
    [activeId, engine, notes],
  );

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

  const moveNote = useCallback(
    async (folder: string): Promise<void> => {
      const current = notes.getState().selectedNote;
      if (!current || current.id !== activeId || current.deletedAt !== null || !engine) return;
      if (dirname(current.path) === folder) {
        await closeSheet();
        return;
      }
      const nextPath = joinVaultPath(folder, basename(current.path));
      const pathError = notePathError(nextPath);
      if (pathError) {
        setSheetError(pathError);
        return;
      }
      const taken = notes
        .getState()
        .summaries.some(
          (summary) =>
            summary.deletedAt === null && summary.path === nextPath && summary.id !== current.id,
        );
      if (taken) {
        setSheetError('A note already exists at that path.');
        return;
      }
      setBusy(true);
      try {
        await engine.move(current.id, nextPath);
        await notes.getState().refresh();
        await closeSheet();
      } catch (error) {
        setSheetError(error instanceof Error ? error.message : String(error));
      } finally {
        setBusy(false);
      }
    },
    [activeId, closeSheet, engine, notes],
  );

  const deleteCurrent = useCallback(async (): Promise<void> => {
    const current = notes.getState().selectedNote;
    if (!current || current.id !== activeId || !engine) return;
    setBusy(true);
    try {
      await engine.delete(current.id);
      await notes.getState().refresh();
      // Release the sheet's history entry before leaving so the shell's route push lands on
      // top of the editor entry rather than racing our history.back().
      await closeSheet();
      onBack();
    } catch (error) {
      setSheetError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }, [activeId, closeSheet, engine, notes, onBack]);

  const restoreCurrent = useCallback(async (): Promise<void> => {
    if (!note || !engine) return;
    setBusy(true);
    try {
      await restoreNote(note.id);
      onBack();
    } finally {
      setBusy(false);
    }
  }, [engine, note, onBack, restoreNote]);

  const folderOptions = useMemo(() => flattenFolders(buildFolderTree(summaries)), [summaries]);
  const connected = engine !== null;
  const dotClass = syncDotClass(syncStatus, connected);
  const dotLabel = `Sync: ${syncLabel(syncStatus, connected)}`;

  const previewElement = (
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
      data-testid="mobile-editor"
      data-note-id={note?.id ?? activeId}
      className="mobile-editor mobile-screen-push absolute inset-0 z-20 flex min-h-0 min-w-0 flex-col bg-pane text-fg"
    >
      <header
        data-testid="mobile-app-bar"
        className="flex h-14 shrink-0 items-center border-b border-line bg-pane px-1"
      >
        <button
          type="button"
          data-testid="mobile-back"
          aria-label="Back"
          onClick={handleBack}
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-fg active:bg-hover"
        >
          <ChevronLeftIcon />
        </button>

        {note ? (
          <div className="flex min-w-0 flex-1 items-center">
            {trashed ? (
              <h1
                data-testid="mobile-title"
                className="min-w-0 flex-1 truncate px-2 text-[17px] leading-[22px] font-semibold text-fg"
              >
                {note.title || currentStem}
              </h1>
            ) : editingTitle ? (
              <input
                ref={titleInputRef}
                type="text"
                data-testid="mobile-title-input"
                aria-label="Note title"
                value={titleDraft}
                disabled={!engine}
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="off"
                enterKeyHint="done"
                onChange={(event) => {
                  setTitleDraftInput(event.target.value);
                  setRenameError(null);
                }}
                onBlur={() => void commitRename()}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void commitRename();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    setTitleDraftInput(null);
                    setRenameError(null);
                    setEditingTitle(false);
                  }
                }}
                className="h-11 min-w-0 flex-1 rounded-t-md border-b-2 border-accent bg-control px-2 text-[17px] leading-[22px] font-semibold text-fg outline-none disabled:opacity-70"
              />
            ) : (
              <button
                type="button"
                data-testid="mobile-title"
                aria-label="Rename note"
                disabled={!engine}
                onClick={startTitleEdit}
                className="h-11 min-w-0 flex-1 truncate rounded-lg px-2 text-left text-[17px] leading-[22px] font-semibold text-fg active:bg-hover disabled:opacity-70"
              >
                {currentStem}
              </button>
            )}
          </div>
        ) : (
          <div className="min-w-0 flex-1 truncate px-2 text-[17px] leading-[22px] text-fg-muted">
            Loading…
          </div>
        )}

        <span
          data-testid="mobile-sync-dot"
          data-status={syncStatus}
          role="img"
          aria-label={dotLabel}
          title={dotLabel}
          className={`mx-1 h-2 w-2 shrink-0 rounded-full ${dotClass}`}
        />
        {!trashed && (
          <button
            type="button"
            data-testid="mobile-preview-toggle"
            aria-label="Preview"
            aria-pressed={preview}
            disabled={!note}
            onClick={() => setPreviewMode(!preview)}
            className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full active:bg-hover disabled:opacity-40 ${
              preview ? 'bg-accent-soft text-accent-text' : 'text-fg-secondary'
            }`}
          >
            <EyeIcon />
          </button>
        )}
        {!trashed && (
          <button
            type="button"
            data-testid="mobile-overflow"
            aria-label="More actions"
            aria-haspopup="dialog"
            aria-expanded={sheet !== null}
            disabled={!note}
            // Keep the caret in the editor when the sheet opens over it.
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => openSheet('overflow')}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-fg-secondary active:bg-hover disabled:opacity-40"
          >
            <MoreIcon />
          </button>
        )}
      </header>

      {renameError && (
        <p
          role="alert"
          data-testid="mobile-rename-error"
          className="shrink-0 border-b border-line-subtle bg-pane px-4 py-1 text-[13px] leading-[18px] text-danger"
        >
          {renameError}
        </p>
      )}

      {note ? (
        trashed ? (
          <>
            <div className="min-h-0 min-w-0 flex-1 overflow-hidden">{previewElement}</div>
            <div className="mobile-dock flex shrink-0 items-center justify-center border-t border-line bg-pane px-4 py-1">
              <button
                type="button"
                data-testid="mobile-restore"
                disabled={!engine || busy}
                onClick={() => void restoreCurrent()}
                className="inline-flex h-11 min-w-32 items-center justify-center rounded-lg bg-accent-solid px-4 text-[15px] leading-5 font-medium text-accent-fg active:bg-accent-solid-hover disabled:opacity-50"
              >
                Restore
              </button>
            </div>
          </>
        ) : preview ? (
          <div className="min-h-0 min-w-0 flex-1 overflow-hidden">{previewElement}</div>
        ) : (
          <>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              <MarkdownEditor
                value={parsed.body}
                onChange={handleBodyChange}
                readOnly={!engine}
                placeholder="Write markdown here…"
                documentKey={note.id}
                onSave={handleSave}
                {...(engine ? { uploadAsset: handleUpload } : {})}
                wikiCompletions={wikiCompletions}
                hideToolbar
                onViewChange={setView}
                onToolbarStateChange={setActive}
              />
            </div>
            <MobileEditorToolbar
              view={view}
              active={active}
              disabled={!engine}
              {...(engine ? { uploadAsset: handleUpload } : {})}
            />
          </>
        )
      ) : (
        <div
          data-testid="mobile-editor-loading"
          className="flex min-h-0 flex-1 items-center justify-center p-6 text-[15px] leading-5 text-fg-muted"
        >
          Loading…
        </div>
      )}

      <BottomSheet
        open={sheet === 'overflow'}
        title={currentStem || 'Note'}
        testId="sheet-overflow"
        onClose={() => void closeSheet()}
      >
        <SheetRow
          testId="sheet-overflow-rename"
          label="Rename"
          onSelect={() => {
            void closeSheet();
            startTitleEdit();
          }}
        />
        <SheetRow
          testId="sheet-overflow-move"
          label="Move to folder…"
          onSelect={() => openSheet('move')}
        />
        <SheetRow
          testId="sheet-overflow-properties"
          label="Properties"
          onSelect={() => openSheet('properties')}
        />
        <SheetRow testId="sheet-overflow-history" label="History" onSelect={openHistory} />
        {note !== null && !trashed && !noteIsTemplate && parsed.body.trim() === '' && (
          <SheetRow
            testId="sheet-overflow-template"
            label="Apply template…"
            onSelect={() => openSheet('templates')}
          />
        )}
        {note !== null && !trashed && noteIsTemplate && (
          <SheetRow
            testId="sheet-overflow-default"
            label="Default template"
            pressed={templateIsDefault}
            // Toggling keeps the sheet open so the check mark and aria-pressed update in place.
            onSelect={() => void setTemplateDefault(note.id, !templateIsDefault)}
          />
        )}
        <div aria-hidden="true" className="mx-4 my-1 h-px bg-line" />
        <SheetRow
          testId="sheet-overflow-delete"
          label="Delete"
          danger
          onSelect={() => openSheet('delete')}
        />
      </BottomSheet>

      <BottomSheet
        open={sheet === 'templates'}
        title="Templates"
        testId="sheet-templates"
        onClose={() => void closeSheet()}
      >
        {templates.length === 0 ? (
          <div
            data-testid="sheet-templates-empty"
            className="flex h-14 items-center px-4 text-[15px] leading-5 text-fg-muted"
          >
            No templates for this folder yet.
          </div>
        ) : (
          templates.map((template) => (
            <SheetRow
              key={template.id}
              testId="sheet-template"
              dataAttrs={{ 'data-template-id': template.id }}
              label={template.title}
              detail={defaultTemplate?.id === template.id ? 'Default' : undefined}
              onSelect={() => applyTemplateFromSheet(template.id)}
            />
          ))
        )}
        <SheetRow
          testId="sheet-templates-new"
          label="New template"
          onSelect={createTemplateFromSheet}
        />
      </BottomSheet>

      <BottomSheet
        open={sheet === 'move'}
        title="Move to folder"
        testId="sheet-move"
        onClose={() => void closeSheet()}
      >
        {sheetError && (
          <p
            role="alert"
            data-testid="sheet-move-error"
            className="px-4 pb-1 text-[13px] leading-[18px] text-danger"
          >
            {sheetError}
          </p>
        )}
        <SheetRow
          testId="sheet-move-folder"
          dataAttrs={{ 'data-folder': '' }}
          label="Vault root"
          pressed={folderPath === ''}
          disabled={busy}
          onSelect={() => void moveNote('')}
        />
        {folderOptions.map((option) => (
          <SheetRow
            key={option.path}
            testId="sheet-move-folder"
            dataAttrs={{ 'data-folder': option.path }}
            label={option.name}
            indent={option.depth}
            pressed={folderPath === option.path}
            disabled={busy}
            onSelect={() => void moveNote(option.path)}
          />
        ))}
      </BottomSheet>

      <BottomSheet
        open={sheet === 'properties'}
        title="Properties"
        testId="sheet-properties"
        onClose={() => void closeSheet()}
      >
        <dl className="px-4 py-2 text-[15px] leading-5">
          <div className="flex gap-3 py-2">
            <dt className="w-20 shrink-0 text-fg-muted">Path</dt>
            <dd data-testid="sheet-properties-path" className="min-w-0 flex-1 break-words text-fg">
              {note?.path ?? ''}
            </dd>
          </div>
          <div className="flex gap-3 py-2">
            <dt className="w-20 shrink-0 text-fg-muted">Created</dt>
            <dd data-testid="sheet-properties-created" className="min-w-0 flex-1 text-fg">
              {formatDateTime(note?.createdAt)}
            </dd>
          </div>
          <div className="flex gap-3 py-2">
            <dt className="w-20 shrink-0 text-fg-muted">Updated</dt>
            <dd data-testid="sheet-properties-updated" className="min-w-0 flex-1 text-fg">
              {formatDateTime(note?.updatedAt)}
            </dd>
          </div>
          <div className="flex gap-3 py-2">
            <dt className="w-20 shrink-0 text-fg-muted">Words</dt>
            <dd data-testid="sheet-properties-words" className="min-w-0 flex-1 text-fg">
              {countWords(parsed.body)}
            </dd>
          </div>
        </dl>
        <div className="border-t border-line px-4 py-3">
          <BacklinksList notePath={notePath} onOpenNote={openBacklink} />
        </div>
      </BottomSheet>

      <BottomSheet
        open={sheet === 'delete'}
        title="Delete note?"
        testId="sheet-delete"
        onClose={() => void closeSheet()}
      >
        <div className="px-4 py-3">
          <p className="text-[15px] leading-5 text-fg">
            Move “{note?.title || currentStem}” to Trash? You can restore it later from Trash.
          </p>
          {sheetError && (
            <p
              role="alert"
              data-testid="sheet-delete-error"
              className="mt-2 text-[13px] leading-[18px] text-danger"
            >
              {sheetError}
            </p>
          )}
          <div className="mt-3 flex gap-3">
            <button
              type="button"
              data-testid="sheet-delete-cancel"
              disabled={busy}
              onClick={() => void closeSheet()}
              className="h-11 flex-1 rounded-lg border border-line-strong bg-raised text-[15px] leading-5 font-medium text-fg-secondary active:bg-hover disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="sheet-delete-confirm"
              disabled={busy || !engine}
              onClick={() => void deleteCurrent()}
              className="mobile-danger-button h-11 flex-1 rounded-lg text-[15px] leading-5 font-medium active:opacity-85 disabled:opacity-50"
            >
              Delete
            </button>
          </div>
        </div>
      </BottomSheet>

      <HistoryDialog
        form="sheet"
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        noteId={note?.id ?? activeId}
        currentContent={content}
        renderPreview={renderHistoryPreview}
        onRestore={handleRestoreRevision}
      />
    </section>
  );
}
