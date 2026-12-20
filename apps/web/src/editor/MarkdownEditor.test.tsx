import { undo, undoDepth } from '@codemirror/commands';
import { acceptCompletion, startCompletion } from '@codemirror/autocomplete';
import { EditorView } from '@codemirror/view';
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarkdownEditor, type MarkdownEditorHandle } from './MarkdownEditor';
import { stubRangeLayout } from './jsdom-range';

function getView(container: HTMLElement): EditorView {
  const editor = container.querySelector<HTMLElement>('.cm-editor');
  if (!editor) throw new Error('Editor was not mounted');
  const view = EditorView.findFromDOM(editor);
  if (!view) throw new Error('EditorView instance not found');
  return view;
}

async function waitForElement<T extends Element>(
  container: HTMLElement,
  selector: string,
  timeoutMs = 3_000,
): Promise<T> {
  const start = Date.now();
  for (;;) {
    const element = container.querySelector<T>(selector);
    if (element) return element;
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${selector}`);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
}

const modKey = /Mac/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };

function pressKey(view: EditorView, init: KeyboardEventInit): void {
  view.contentDOM.dispatchEvent(
    new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
  );
}

function filesTransfer(files: File[]) {
  return { files, items: [], getData: () => '' };
}

function pasteFiles(view: EditorView, files: File[]): Event {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: filesTransfer(files) });
  view.contentDOM.dispatchEvent(event);
  return event;
}

function dropFiles(target: HTMLElement, files: File[]): Event {
  const event = new MouseEvent('drop', {
    bubbles: true,
    cancelable: true,
    clientX: 0,
    clientY: 0,
  });
  Object.defineProperty(event, 'dataTransfer', {
    value: { ...filesTransfer(files), dropEffect: 'none' },
  });
  target.dispatchEvent(event);
  return event;
}

describe('MarkdownEditor', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    stubRangeLayout();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('mounts a CodeMirror view and reports document changes through onChange', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(<MarkdownEditor value="# Title" onChange={onChange} />);
    });

    const view = getView(container);
    expect(view.state.doc.toString()).toBe('# Title');

    act(() => {
      view.dispatch({ changes: { from: view.state.doc.length, insert: '\n\nBody' } });
    });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('# Title\n\nBody');
  });

  it('applies external value changes without echoing them back to onChange', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(<MarkdownEditor value="one" onChange={onChange} />);
    });
    const view = getView(container);
    act(() => {
      view.dispatch({ selection: { anchor: 1 } });
    });

    await act(async () => {
      root.render(<MarkdownEditor value="one two" onChange={onChange} />);
    });

    expect(view.state.doc.toString()).toBe('one two');
    expect(view.state.selection.main.head).toBe(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('recreates the view and clears undo history when documentKey changes', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(<MarkdownEditor value="first" onChange={onChange} documentKey="a" />);
    });
    const firstView = getView(container);
    act(() => {
      firstView.dispatch({ changes: { from: 5, insert: ' edit' }, userEvent: 'input' });
    });
    expect(firstView.state.doc.toString()).toBe('first edit');
    expect(undoDepth(firstView.state)).toBe(1);
    onChange.mockClear();

    await act(async () => {
      root.render(<MarkdownEditor value="second" onChange={onChange} documentKey="b" />);
    });
    const secondView = getView(container);
    expect(secondView).not.toBe(firstView);
    expect(secondView.state.doc.toString()).toBe('second');
    expect(undoDepth(secondView.state)).toBe(0);
    act(() => {
      expect(undo(secondView)).toBe(false);
    });
    expect(secondView.state.doc.toString()).toBe('second');
    expect(onChange).not.toHaveBeenCalled();

    // A new value for the same document keeps the view (and its history) alive.
    await act(async () => {
      root.render(<MarkdownEditor value="second edited" onChange={onChange} documentKey="b" />);
    });
    expect(getView(container)).toBe(secondView);
    expect(secondView.state.doc.toString()).toBe('second edited');
  });

  it('renders the formatting toolbar and applies bold from it', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(<MarkdownEditor value="word" onChange={onChange} />);
    });
    const view = getView(container);
    expect(container.querySelector('[role="toolbar"]')).not.toBeNull();

    act(() => {
      view.dispatch({ selection: { anchor: 0, head: 4 } });
    });
    const bold = container.querySelector<HTMLButtonElement>('button[aria-label="Bold"]');
    if (!bold) throw new Error('Bold button not found');
    await act(async () => {
      bold.click();
    });

    expect(view.state.doc.toString()).toBe('**word**');
    expect(onChange).toHaveBeenLastCalledWith('**word**');
  });

  it('derives toolbar pressed states from the cursor position', async () => {
    await act(async () => {
      root.render(<MarkdownEditor value={'**bold** plain\n## Section'} onChange={() => {}} />);
    });
    const view = getView(container);
    const bold = container.querySelector<HTMLButtonElement>('button[aria-label="Bold"]');
    const heading2 = container.querySelector<HTMLButtonElement>('button[aria-label="Heading 2"]');
    if (!bold || !heading2) throw new Error('Toolbar buttons not found');
    expect(bold.getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      view.dispatch({ selection: { anchor: 3 } });
    });
    expect(bold.getAttribute('aria-pressed')).toBe('true');
    expect(heading2.getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      view.dispatch({ selection: { anchor: view.state.doc.length } });
    });
    expect(bold.getAttribute('aria-pressed')).toBe('false');
    expect(heading2.getAttribute('aria-pressed')).toBe('true');
  });

  it('hides the toolbar when hideToolbar is set', async () => {
    await act(async () => {
      root.render(<MarkdownEditor value="text" onChange={() => {}} hideToolbar />);
    });
    expect(container.querySelector('[role="toolbar"]')).toBeNull();
    expect(container.querySelector('.cm-editor')).not.toBeNull();
  });

  it('turns off OS spellcheck/autocorrect/autocapitalize and labels the content', async () => {
    await act(async () => {
      root.render(<MarkdownEditor value="text" onChange={() => {}} hideToolbar />);
    });
    const view = getView(container);
    expect(view.contentDOM.getAttribute('spellcheck')).toBe('false');
    expect(view.contentDOM.getAttribute('autocorrect')).toBe('off');
    expect(view.contentDOM.getAttribute('autocapitalize')).toBe('off');
    expect(view.contentDOM.getAttribute('enterkeyhint')).toBe('enter');
    expect(view.contentDOM.getAttribute('aria-label')).toBe('Markdown editor');
  });

  it('only focuses the editor on mount when autoFocus is set', async () => {
    await act(async () => {
      root.render(<MarkdownEditor value="text" onChange={() => {}} hideToolbar />);
    });
    const view = getView(container);
    expect(document.activeElement).not.toBe(view.contentDOM);
    expect(view.hasFocus).toBe(false);

    await act(async () => {
      root.render(<MarkdownEditor value="text" onChange={() => {}} hideToolbar autoFocus />);
    });
    // autoFocus is applied when the view is created for a document, not on later prop changes.
    await act(async () => {
      root.render(
        <MarkdownEditor
          value="text"
          onChange={() => {}}
          hideToolbar
          autoFocus
          documentKey="fresh"
        />,
      );
    });
    expect(getView(container).hasFocus).toBe(true);
  });

  it('wraps the selection in bold with Mod-B and unwraps it on a second press', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(<MarkdownEditor value="hello world" onChange={onChange} />);
    });
    const view = getView(container);
    act(() => {
      view.dispatch({ selection: { anchor: 0, head: 5 } });
    });
    act(() => {
      pressKey(view, { key: 'b', ...modKey });
    });

    expect(view.state.doc.toString()).toBe('**hello** world');
    expect(view.state.selection.main.from).toBe(2);
    expect(view.state.selection.main.to).toBe(7);

    act(() => {
      pressKey(view, { key: 'b', ...modKey });
    });
    expect(view.state.doc.toString()).toBe('hello world');
  });

  it('inserts a markdown link from the selection with Mod-K', async () => {
    await act(async () => {
      root.render(<MarkdownEditor value="see notes" onChange={() => {}} />);
    });
    const view = getView(container);
    act(() => {
      view.dispatch({ selection: { anchor: 4, head: 9 } });
    });
    act(() => {
      pressKey(view, { key: 'k', ...modKey });
    });
    expect(view.state.doc.toString()).toBe('see [notes]()');
    expect(view.state.selection.main.head).toBe(12);
  });

  it('continues bullet and task lists on Enter', async () => {
    await act(async () => {
      root.render(<MarkdownEditor value={'- item'} onChange={() => {}} />);
    });
    const view = getView(container);
    act(() => {
      view.dispatch({ selection: { anchor: view.state.doc.length } });
    });
    act(() => {
      pressKey(view, { key: 'Enter' });
    });
    expect(view.state.doc.toString()).toBe('- item\n- ');

    await act(async () => {
      root.render(<MarkdownEditor value={'- [ ] task'} onChange={() => {}} documentKey="task" />);
    });
    const taskView = getView(container);
    act(() => {
      taskView.dispatch({ selection: { anchor: taskView.state.doc.length } });
    });
    act(() => {
      pressKey(taskView, { key: 'Enter' });
    });
    expect(taskView.state.doc.toString()).toBe('- [ ] task\n- [ ] ');
  });

  it('indents a list item with Tab but leaves non-list lines to focus navigation', async () => {
    await act(async () => {
      root.render(<MarkdownEditor value="- item" onChange={() => {}} />);
    });
    const view = getView(container);
    act(() => {
      view.dispatch({ selection: { anchor: view.state.doc.length } });
    });
    act(() => {
      pressKey(view, { key: 'Tab' });
    });
    expect(view.state.doc.toString()).toBe('  - item');

    act(() => {
      pressKey(view, { key: 'Tab', shiftKey: true });
    });
    expect(view.state.doc.toString()).toBe('- item');

    await act(async () => {
      root.render(<MarkdownEditor value="plain" onChange={() => {}} documentKey="plain" />);
    });
    const plainView = getView(container);
    act(() => {
      pressKey(plainView, { key: 'Tab' });
    });
    expect(plainView.state.doc.toString()).toBe('plain');
  });

  it('calls onSave when Mod-S is pressed inside the editor', async () => {
    const onSave = vi.fn();
    await act(async () => {
      root.render(<MarkdownEditor value="note" onChange={() => {}} onSave={onSave} />);
    });
    const view = getView(container);
    act(() => {
      pressKey(view, { key: 's', ...modKey });
    });
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('pastes an image through uploadAsset and inserts an image link', async () => {
    const onChange = vi.fn();
    const uploadAsset = vi.fn(async () => 'attachments/2026/12/photo.png');
    await act(async () => {
      root.render(
        <MarkdownEditor value="intro" onChange={onChange} uploadAsset={uploadAsset} hideToolbar />,
      );
    });
    const view = getView(container);
    act(() => {
      view.dispatch({ selection: { anchor: 5 } });
    });
    const file = new File([new Uint8Array([1, 2, 3])], 'My Photo.png', { type: 'image/png' });
    let event: Event | undefined;
    await act(async () => {
      event = pasteFiles(view, [file]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(event?.defaultPrevented).toBe(true);
    expect(uploadAsset).toHaveBeenCalledTimes(1);
    expect(uploadAsset).toHaveBeenCalledWith(file);
    expect(view.state.doc.toString()).toBe('intro\n![My Photo](attachments/2026/12/photo.png)');
    expect(onChange).toHaveBeenLastCalledWith('intro\n![My Photo](attachments/2026/12/photo.png)');
  });

  it('shows a transient placeholder while uploading and maps it through typing', async () => {
    let resolveUpload: (value: string | null) => void = () => {};
    const uploadAsset = vi.fn(
      () =>
        new Promise<string | null>((resolve) => {
          resolveUpload = resolve;
        }),
    );
    await act(async () => {
      root.render(
        <MarkdownEditor value="intro" onChange={() => {}} uploadAsset={uploadAsset} hideToolbar />,
      );
    });
    const view = getView(container);
    act(() => {
      view.dispatch({ selection: { anchor: 5 } });
    });
    await act(async () => {
      pasteFiles(view, [new File(['x'], 'shot.png', { type: 'image/png' })]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(container.querySelector('.cm-upload-placeholder')?.textContent).toBe(
      'Uploading shot.png…',
    );
    expect(view.state.doc.toString()).toBe('intro');

    // Typing while the upload runs is never blocked; the placeholder follows the caret.
    act(() => {
      view.dispatch({ changes: { from: 5, insert: '!' } });
    });
    expect(view.state.doc.toString()).toBe('intro!');

    await act(async () => {
      resolveUpload('attachments/shot.png');
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.state.doc.toString()).toBe('intro!\n![shot](attachments/shot.png)');
    expect(container.querySelector('.cm-upload-placeholder')).toBeNull();
  });

  it('drops files on the editor root and inserts a link, removing the placeholder on cancel', async () => {
    const uploadAsset = vi
      .fn<(file: File) => Promise<string | null>>()
      .mockResolvedValueOnce('attachments/2026/12/report.pdf')
      .mockResolvedValueOnce(null);
    await act(async () => {
      root.render(
        <MarkdownEditor value="body" onChange={() => {}} uploadAsset={uploadAsset} hideToolbar />,
      );
    });
    const view = getView(container);
    act(() => {
      view.dispatch({ selection: { anchor: 4 } });
    });

    let event: Event | undefined;
    await act(async () => {
      event = dropFiles(view.dom, [new File(['pdf'], 'report.pdf', { type: 'application/pdf' })]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(event?.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe('body\n[report.pdf](attachments/2026/12/report.pdf)');

    await act(async () => {
      dropFiles(view.dom, [new File(['png'], 'skip.png', { type: 'image/png' })]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(uploadAsset).toHaveBeenCalledTimes(2);
    expect(view.state.doc.toString()).toBe('body\n[report.pdf](attachments/2026/12/report.pdf)');
    expect(container.querySelector('.cm-upload-placeholder')).toBeNull();
  });

  it('leaves plain text paste to CodeMirror when there are no files', async () => {
    const uploadAsset = vi.fn(async () => 'unused');
    await act(async () => {
      root.render(
        <MarkdownEditor value="start" onChange={() => {}} uploadAsset={uploadAsset} hideToolbar />,
      );
    });
    const view = getView(container);
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', {
      value: { files: [], items: [], getData: () => 'plain' },
    });
    act(() => {
      view.contentDOM.dispatchEvent(event);
    });
    expect(uploadAsset).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toContain('plain');
  });

  it('attaches images picked from the toolbar through uploadAsset', async () => {
    const uploadAsset = vi.fn(async () => 'attachments/2026/12/photo.png');
    await act(async () => {
      root.render(<MarkdownEditor value="intro" onChange={() => {}} uploadAsset={uploadAsset} />);
    });
    const view = getView(container);
    act(() => {
      view.dispatch({ selection: { anchor: 5 } });
    });
    const attach = container.querySelector<HTMLButtonElement>('button[aria-label="Attach image"]');
    if (!attach) throw new Error('Attach button not found');
    await act(async () => {
      attach.click();
    });
    const gallery = container.querySelector<HTMLInputElement>(
      'input[data-testid="attach-gallery-input"]',
    );
    if (!gallery) throw new Error('Gallery input not found');
    const file = new File([new Uint8Array([1, 2, 3])], 'photo.png', { type: 'image/png' });
    await act(async () => {
      Object.defineProperty(gallery, 'files', { configurable: true, value: [file] });
      gallery.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(uploadAsset).toHaveBeenCalledTimes(1);
    expect(uploadAsset).toHaveBeenCalledWith(file);
    expect(view.state.doc.toString()).toBe('intro\n![photo](attachments/2026/12/photo.png)');
  });

  it('reports scroll fractions and accepts programmatic scrolling through the handle', async () => {
    const onScrollFraction = vi.fn();
    const handle = createRef<MarkdownEditorHandle>();
    await act(async () => {
      root.render(
        <MarkdownEditor
          value={'line\n'.repeat(100)}
          onChange={() => {}}
          hideToolbar
          onScrollFraction={onScrollFraction}
          ref={handle}
        />,
      );
    });
    const view = getView(container);
    const scroller = view.scrollDOM;
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 200 });
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, writable: true, value: 0 });

    act(() => {
      scroller.scrollTop = 400;
      scroller.dispatchEvent(new Event('scroll'));
    });
    expect(onScrollFraction).toHaveBeenLastCalledWith(0.5);
    expect(handle.current?.getScrollFraction()).toBe(0.5);
  });

  it('completes wiki links after [[ with the title and closes the brackets', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        <MarkdownEditor
          value="See [[Tar"
          onChange={onChange}
          hideToolbar
          wikiCompletions={[
            { label: 'Target Note', path: 'Notes/Target Note.md' },
            { label: 'Other Note', path: 'Notes/Other Note.md' },
          ]}
        />,
      );
    });
    const view = getView(container);
    act(() => {
      view.dispatch({ selection: { anchor: view.state.doc.length } });
    });
    act(() => {
      startCompletion(view);
    });
    const label = await waitForElement<HTMLElement>(container, '.cm-completionLabel');
    expect(label.textContent).toBe('Target Note');
    expect(container.querySelector('.cm-completionDetail')?.textContent).toBe(
      'Notes/Target Note.md',
    );

    // Completion ignores accept commands for interactionDelay (75 ms) after opening.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    act(() => {
      expect(acceptCompletion(view)).toBe(true);
    });
    expect(view.state.doc.toString()).toBe('See [[Target Note]]');
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
    expect(onChange).toHaveBeenLastCalledWith('See [[Target Note]]');
  });

  it('offers no completions after [[ when wikiCompletions is absent', async () => {
    await act(async () => {
      root.render(<MarkdownEditor value="See [[Tar" onChange={() => {}} hideToolbar />);
    });
    const view = getView(container);
    act(() => {
      view.dispatch({ selection: { anchor: view.state.doc.length } });
    });
    act(() => {
      startCompletion(view);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    expect(container.querySelector('.cm-tooltip-autocomplete')).toBeNull();
    expect(view.state.doc.toString()).toBe('See [[Tar');
  });

  it('replaces only the typed wiki query and follows the latest completion list', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        <MarkdownEditor
          value="[["
          onChange={onChange}
          hideToolbar
          wikiCompletions={[{ label: 'Old', path: 'Old.md' }]}
        />,
      );
    });
    const view = getView(container);
    await act(async () => {
      root.render(
        <MarkdownEditor
          value="[["
          onChange={onChange}
          hideToolbar
          wikiCompletions={[{ label: 'New', path: 'Folder/New.md' }]}
        />,
      );
    });
    act(() => {
      view.dispatch({ selection: { anchor: view.state.doc.length } });
    });
    act(() => {
      startCompletion(view);
    });
    const label = await waitForElement<HTMLElement>(container, '.cm-completionLabel');
    expect(label.textContent).toBe('New');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    act(() => {
      expect(acceptCompletion(view)).toBe(true);
    });
    expect(view.state.doc.toString()).toBe('[[New]]');
    expect(onChange).toHaveBeenLastCalledWith('[[New]]');
  });
});
