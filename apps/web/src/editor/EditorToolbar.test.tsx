import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_TOOLBAR_STATE, EditorToolbar, type EditorToolbarState } from './EditorToolbar';
import { stubRangeLayout } from './jsdom-range';

function activeState(overrides: Partial<EditorToolbarState> = {}): EditorToolbarState {
  return { ...EMPTY_TOOLBAR_STATE, ...overrides };
}

describe('EditorToolbar', () => {
  let container: HTMLDivElement;
  let toolbarRoot: Root;
  let editorParent: HTMLDivElement;
  let view: EditorView;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    stubRangeLayout();
    editorParent = document.createElement('div');
    document.body.append(editorParent);
    view = new EditorView({
      parent: editorParent,
      state: EditorState.create({
        doc: 'word',
        selection: { anchor: 0, head: 4 },
      }),
    });
    container = document.createElement('div');
    document.body.append(container);
    toolbarRoot = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      toolbarRoot.unmount();
    });
    view.destroy();
    container.remove();
    editorParent.remove();
  });

  async function renderToolbar(
    active: EditorToolbarState = activeState(),
    disabled = false,
    uploadAsset?: (file: File) => Promise<string | null>,
  ): Promise<void> {
    await act(async () => {
      toolbarRoot.render(
        <EditorToolbar view={view} active={active} disabled={disabled} uploadAsset={uploadAsset} />,
      );
    });
  }

  function button(label: string): HTMLButtonElement {
    const found = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (!found) throw new Error(`Button ${label} not found`);
    return found;
  }

  it('exposes a labelled toolbar with the required formatting buttons', async () => {
    await renderToolbar();
    expect(container.querySelector('[role="toolbar"]')?.getAttribute('aria-label')).toBe(
      'Formatting',
    );
    for (const label of [
      'Bold',
      'Italic',
      'Strikethrough',
      'Heading 1',
      'Heading 2',
      'Heading 3',
      'Bullet list',
      'Numbered list',
      'Task list',
      'Insert link',
      'Inline code',
      'Code block',
      'Blockquote',
      'Math block',
      'Mermaid diagram',
    ]) {
      expect(button(label)).toBeTruthy();
    }
  });

  it('wraps the selection in bold when Bold is clicked', async () => {
    await renderToolbar();
    button('Bold').click();
    expect(view.state.doc.toString()).toBe('**word**');
  });

  it('runs the command on pointerdown and keeps the default from firing twice', async () => {
    await renderToolbar();
    const italic = button('Italic');
    let prevented = false;
    await act(async () => {
      const event = new MouseEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
      });
      italic.dispatchEvent(event);
      prevented = event.defaultPrevented;
    });
    expect(prevented).toBe(true);
    expect(view.state.doc.toString()).toBe('*word*');
  });

  it('reflects active state through aria-pressed and disables buttons when asked', async () => {
    await renderToolbar(activeState({ bold: true, heading: 2 }));
    expect(button('Bold').getAttribute('aria-pressed')).toBe('true');
    expect(button('Heading 2').getAttribute('aria-pressed')).toBe('true');
    expect(button('Heading 1').getAttribute('aria-pressed')).toBe('false');
    expect(button('Insert link').hasAttribute('aria-pressed')).toBe(false);

    await renderToolbar(activeState(), true);
    expect(button('Bold').disabled).toBe(true);
    button('Bold').click();
    expect(view.state.doc.toString()).toBe('word');
  });

  it('toggles a heading off when the current level is pressed again', async () => {
    view.dispatch({ changes: { from: 0, insert: '## ' } });
    await renderToolbar();
    button('Heading 2').click();
    expect(view.state.doc.toString()).toBe('word');
    button('Heading 1').click();
    expect(view.state.doc.toString()).toBe('# word');
    button('Heading 3').click();
    expect(view.state.doc.toString()).toBe('### word');
  });

  it('inserts a math block from the toolbar', async () => {
    view.dispatch({ selection: { anchor: 4, head: 4 } });
    await renderToolbar();
    button('Math block').click();
    expect(view.state.doc.toString()).toBe('word\n$$\n\n$$');
  });

  it('hides the Attach control when there is no uploader', async () => {
    await renderToolbar();
    expect(container.querySelector('[aria-label="Attach image"]')).toBeNull();
    expect(container.querySelector('input[type="file"]')).toBeNull();
  });

  it('offers gallery and camera pickers with the right input attributes', async () => {
    await renderToolbar(activeState(), false, async () => null);
    const attach = container.querySelector<HTMLButtonElement>('button[aria-label="Attach image"]');
    if (!attach) throw new Error('Attach button not found');
    expect(attach.getAttribute('aria-haspopup')).toBe('menu');
    expect(attach.getAttribute('aria-expanded')).toBe('false');

    const gallery = container.querySelector<HTMLInputElement>(
      'input[data-testid="attach-gallery-input"]',
    );
    const camera = container.querySelector<HTMLInputElement>(
      'input[data-testid="attach-camera-input"]',
    );
    if (!gallery || !camera) throw new Error('File inputs not found');
    expect(gallery.accept).toBe('image/*');
    expect(gallery.multiple).toBe(true);
    expect(gallery.hasAttribute('capture')).toBe(false);
    expect(camera.accept).toBe('image/*');
    expect(camera.getAttribute('capture')).toBe('environment');
    expect(camera.multiple).toBe(false);

    await act(async () => {
      attach.click();
    });
    expect(attach.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('[role="menu"]')).not.toBeNull();

    const galleryClick = vi.spyOn(gallery, 'click');
    const choose = container.querySelector<HTMLButtonElement>('[data-testid="attach-choose"]');
    await act(async () => {
      choose?.click();
    });
    expect(galleryClick).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="menu"]')).toBeNull();

    await act(async () => {
      attach.click();
    });
    const cameraClick = vi.spyOn(camera, 'click');
    const takePhoto = container.querySelector<HTMLButtonElement>('[data-testid="attach-camera"]');
    await act(async () => {
      takePhoto?.click();
    });
    expect(cameraClick).toHaveBeenCalledTimes(1);
  });

  it('uploads every picked image through uploadAsset and inserts links at the cursor', async () => {
    const uploadAsset = vi.fn(async (file: File) =>
      file.name === 'first.png'
        ? 'attachments/2026/12/first.png'
        : 'attachments/2026/12/second.jpg',
    );
    view.dispatch({ selection: { anchor: 4, head: 4 } });
    await renderToolbar(activeState(), false, uploadAsset);
    const gallery = container.querySelector<HTMLInputElement>(
      'input[data-testid="attach-gallery-input"]',
    );
    if (!gallery) throw new Error('Gallery input not found');
    const first = new File([new Uint8Array([1])], 'first.png', { type: 'image/png' });
    const second = new File([new Uint8Array([2])], 'second.jpg', { type: 'image/jpeg' });

    await act(async () => {
      Object.defineProperty(gallery, 'files', {
        configurable: true,
        value: [first, second],
      });
      gallery.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(uploadAsset).toHaveBeenCalledTimes(2);
    expect(uploadAsset).toHaveBeenNthCalledWith(1, first);
    expect(uploadAsset).toHaveBeenNthCalledWith(2, second);
    expect(view.state.doc.toString()).toBe(
      'word\n![first](attachments/2026/12/first.png)\n![second](attachments/2026/12/second.jpg)',
    );
    expect(gallery.value).toBe('');
  });

  it('disables the Attach control while the editor is read-only', async () => {
    const uploadAsset = vi.fn(async () => 'attachments/skip.png');
    await renderToolbar(activeState(), true, uploadAsset);
    const attach = container.querySelector<HTMLButtonElement>('button[aria-label="Attach image"]');
    if (!attach) throw new Error('Attach button not found');
    expect(attach.disabled).toBe(true);
  });
});
