import { StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';

/** Uploads one file and returns the markdown link target (vault path or URL), or null to cancel. */
export type UploadAsset = (file: File) => Promise<string | null>;

export interface PendingUpload {
  id: number;
  /** Document position of the link placeholder, mapped through user edits. */
  pos: number;
  name: string;
}

const addUpload = StateEffect.define<PendingUpload>();
const removeUpload = StateEffect.define<number>();

class UploadPlaceholderWidget extends WidgetType {
  constructor(readonly name: string) {
    super();
  }

  override eq(other: WidgetType): boolean {
    return other instanceof UploadPlaceholderWidget && other.name === this.name;
  }

  override toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-upload-placeholder';
    span.textContent = `Uploading ${this.name}…`;
    return span;
  }

  // The placeholder is decoration only; clicks and drags around it belong to the editor.
  override ignoreEvent(): boolean {
    return true;
  }
}

/**
 * Tracks in-flight uploads as decorations, not document text: the
 * "Uploading <name>…" placeholder never enters the document or the undo history,
 * and its position follows the user's typing while the upload runs.
 */
export const uploadsField = StateField.define<readonly PendingUpload[]>({
  create: () => [],
  update(uploads, tr) {
    let next: readonly PendingUpload[] = uploads;
    if (tr.docChanged && uploads.length > 0) {
      next = uploads.map((upload) => ({ ...upload, pos: tr.changes.mapPos(upload.pos, 1) }));
    }
    for (const effect of tr.effects) {
      if (effect.is(addUpload)) next = [...next, effect.value];
      else if (effect.is(removeUpload)) next = next.filter((upload) => upload.id !== effect.value);
    }
    return next;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (uploads) =>
      Decoration.set(
        uploads.map((upload) =>
          Decoration.widget({
            widget: new UploadPlaceholderWidget(upload.name),
            side: 1,
          }).range(upload.pos),
        ),
        true,
      ),
    ),
});

export const uploadsExtension: Extension = uploadsField;

function ensureUploadsField(view: EditorView): void {
  if (!view.state.field(uploadsField, false)) {
    view.dispatch({ effects: StateEffect.appendConfig.of(uploadsExtension) });
  }
}

export function isImageFile(file: File): boolean {
  return file.type.startsWith('image/');
}

/** Alt text for an image: the file name without its extension. */
export function imageAlt(file: File): string {
  const dot = file.name.lastIndexOf('.');
  const stem = dot > 0 ? file.name.slice(0, dot) : file.name;
  return stem || file.name;
}

export interface InsertLinkOptions {
  image?: boolean | undefined;
}

interface LinkInsertion {
  from: number;
  to: number;
  insert: string;
  cursor: number;
}

/**
 * The link goes on its own line: a newline is added before/after when the
 * surrounding text would otherwise touch it. The cursor ends after the inserted
 * text (so on the new line when a trailing newline was added).
 */
function linkInsertion(state: EditorState, from: number, to: number, link: string): LinkInsertion {
  const before = from > 0 ? state.doc.sliceString(from - 1, from) : '\n';
  const after = to < state.doc.length ? state.doc.sliceString(to, to + 1) : '\n';
  const prefix = before === '\n' ? '' : '\n';
  const suffix = after === '\n' ? '' : '\n';
  const insert = `${prefix}${link}${suffix}`;
  return { from, to, insert, cursor: from + insert.length };
}

/** Insert a markdown link (or image when `options.image`) at the current selection. */
export function insertLink(
  view: EditorView,
  text: string,
  target: string,
  options: InsertLinkOptions = {},
): void {
  const { state } = view;
  const range = state.selection.main;
  const link = `${options.image ? '!' : ''}[${text}](${target})`;
  const insertion = linkInsertion(state, range.from, range.to, link);
  view.dispatch({
    changes: { from: insertion.from, to: insertion.to, insert: insertion.insert },
    selection: { anchor: insertion.cursor },
    scrollIntoView: true,
    userEvent: 'input.paste',
  });
}

function linkForFile(file: File, target: string): string {
  return isImageFile(file) ? `![${imageAlt(file)}](${target})` : `[${file.name}](${target})`;
}

let nextUploadId = 0;

/**
 * Upload `files` one after another and insert a markdown link for each at the
 * cursor. A transient placeholder (see `uploadsField`) marks the insertion point
 * while an upload is in flight; it is replaced by the link, or removed when the
 * upload fails or returns null. Typing is never blocked.
 */
export async function handleDrop(
  view: EditorView,
  files: readonly File[],
  uploadAsset: UploadAsset,
): Promise<void> {
  if (files.length === 0) return;
  ensureUploadsField(view);

  for (const file of files) {
    const id = (nextUploadId += 1);
    const range = view.state.selection.main;
    view.dispatch({ effects: addUpload.of({ id, pos: range.from, name: file.name }) });

    let target: string | null;
    try {
      target = await uploadAsset(file);
    } catch {
      target = null;
    }

    // The entry disappears when the document was replaced (documentKey remount)
    // while the upload ran, so a stale upload never leaks into the new note.
    const pending = view.state.field(uploadsField, false)?.find((upload) => upload.id === id);
    if (!pending) continue;

    if (target === null || target === undefined || target === '') {
      view.dispatch({ effects: removeUpload.of(id) });
      continue;
    }

    const insertion = linkInsertion(
      view.state,
      pending.pos,
      pending.pos,
      linkForFile(file, target),
    );
    view.dispatch({
      changes: { from: insertion.from, to: insertion.to, insert: insertion.insert },
      selection: { anchor: insertion.cursor },
      effects: removeUpload.of(id),
      scrollIntoView: true,
      userEvent: 'input.paste',
    });
  }
}

/** Files carried by a clipboard or drag `DataTransfer`, including clipboard items without `files`. */
export function filesFromTransfer(transfer: DataTransfer | null | undefined): File[] {
  if (!transfer) return [];
  const files: File[] = [];
  if (transfer.files) files.push(...Array.from(transfer.files));
  if (files.length === 0 && transfer.items) {
    for (const item of Array.from(transfer.items)) {
      if (item.kind !== 'file') continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  return files;
}

/**
 * Wire paste and drag-drop of files on the editor root (`.cm-editor`) to
 * `handleDrop`. Capture-phase listeners on the root run before CodeMirror's own
 * paste/drop handlers on `.cm-content`; calling `preventDefault` makes
 * CodeMirror ignore the event, which matters because its built-in drop handler
 * would otherwise insert a dropped file's raw text into the note.
 *
 * File events are swallowed even without an uploader (so dropping an image does
 * not paste its bytes as text); non-file events are left to CodeMirror.
 */
export function attachFileHandlers(
  view: EditorView,
  getUploadAsset: () => UploadAsset | undefined,
): () => void {
  const dom = view.dom;

  const acceptFiles = (files: File[]): void => {
    const uploadAsset = getUploadAsset();
    if (uploadAsset) void handleDrop(view, files, uploadAsset);
  };

  const onPaste = (event: ClipboardEvent) => {
    const files = filesFromTransfer(event.clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    acceptFiles(files);
  };

  const onDragOver = (event: DragEvent) => {
    if (filesFromTransfer(event.dataTransfer).length === 0) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  };

  const onDrop = (event: DragEvent) => {
    const files = filesFromTransfer(event.dataTransfer);
    if (files.length === 0) return;
    event.preventDefault();
    // `clientX/Y` are 0 for synthetic drops; keep the caret where it is then.
    if (
      typeof event.clientX === 'number' &&
      typeof event.clientY === 'number' &&
      (event.clientX !== 0 || event.clientY !== 0)
    ) {
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (typeof pos === 'number') view.dispatch({ selection: { anchor: pos } });
    }
    acceptFiles(files);
  };

  dom.addEventListener('paste', onPaste, true);
  dom.addEventListener('dragover', onDragOver, true);
  dom.addEventListener('drop', onDrop, true);
  return () => {
    dom.removeEventListener('paste', onPaste, true);
    dom.removeEventListener('dragover', onDragOver, true);
    dom.removeEventListener('drop', onDrop, true);
  };
}
