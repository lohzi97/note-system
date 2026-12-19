import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_TOOLBAR_STATE, type EditorToolbarState } from '../EditorToolbar';
import { stubRangeLayout } from '../jsdom-range';
import { MobileEditorToolbar } from './MobileEditorToolbar';

function activeState(overrides: Partial<EditorToolbarState> = {}): EditorToolbarState {
  return { ...EMPTY_TOOLBAR_STATE, ...overrides };
}

function stubMatchMedia(coarse: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: coarse && query === '(pointer: coarse)',
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

describe('MobileEditorToolbar', () => {
  let container: HTMLDivElement;
  let toolbarRoot: Root;
  let editorParent: HTMLDivElement;
  let view: EditorView;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    stubRangeLayout();
    stubMatchMedia(false);
    window.history.replaceState(null, '');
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
    Reflect.deleteProperty(window, 'matchMedia');
    window.history.replaceState(null, '');
    document.querySelectorAll('.mobile-sheet-root').forEach((node) => node.remove());
  });

  async function renderToolbar(
    active: EditorToolbarState = activeState(),
    disabled = false,
    uploadAsset?: (file: File) => Promise<string | null>,
  ): Promise<void> {
    await act(async () => {
      toolbarRoot.render(
        <MobileEditorToolbar
          view={view}
          active={active}
          disabled={disabled}
          {...(uploadAsset ? { uploadAsset } : {})}
        />,
      );
    });
  }

  function button(label: string): HTMLButtonElement {
    const found = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (!found) throw new Error(`Button ${label} not found`);
    return found;
  }

  function byTestId<T extends HTMLElement>(testId: string): T {
    const found = document.querySelector<T>(`[data-testid="${testId}"]`);
    if (!found) throw new Error(`Element ${testId} not found`);
    return found;
  }

  async function pointer(
    target: Element,
    type: string,
    init: { x?: number; y?: number } = {},
  ): Promise<Event> {
    const event = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: init.x ?? 0,
      clientY: init.y ?? 0,
    });
    await act(async () => {
      target.dispatchEvent(event);
    });
    return event;
  }

  it('renders the 56 px dock with the eight required controls', async () => {
    await renderToolbar();
    const dock = byTestId('mobile-dock');
    expect(dock.getAttribute('role')).toBe('toolbar');
    expect(dock.getAttribute('aria-label')).toBe('Formatting');
    for (const label of [
      'Bold',
      'Italic',
      'Heading 1',
      'Bullet list',
      'Task list',
      'Insert link',
      'Attach image',
      'More formatting',
    ]) {
      expect(button(label)).toBeTruthy();
    }
    const buttons = dock.querySelectorAll('button');
    expect(buttons).toHaveLength(8);
    for (const control of buttons) {
      expect(control.className).toContain('h-11');
      expect(control.className).toContain('w-11');
    }
    expect(byTestId('mobile-dock-more')).toBeTruthy();
  });

  it('keeps the mouse behaviour: formats on pointerdown and prevents the default', async () => {
    await renderToolbar();
    const italic = button('Italic');
    const event = await pointer(italic, 'pointerdown');
    expect(event.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe('*word*');
    expect(document.activeElement).toBe(view.contentDOM);
  });

  it('on coarse pointers formats on pointerup only when the pointer stayed within 8 px', async () => {
    stubMatchMedia(true);
    await renderToolbar();
    const bold = button('Bold');

    const down = await pointer(bold, 'pointerdown', { x: 10, y: 10 });
    expect(down.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe('word');

    await pointer(bold, 'pointerup', { x: 12, y: 15 });
    expect(view.state.doc.toString()).toBe('**word**');
  });

  it('on coarse pointers ignores a press whose pointer moved more than 8 px', async () => {
    stubMatchMedia(true);
    await renderToolbar();
    const bold = button('Bold');

    await pointer(bold, 'pointerdown', { x: 10, y: 10 });
    await pointer(bold, 'pointermove', { x: 10, y: 30 });
    await pointer(bold, 'pointerup', { x: 10, y: 11 });
    expect(view.state.doc.toString()).toBe('word');

    // A release far from the press is ignored even without an intermediate move event.
    await pointer(bold, 'pointerdown', { x: 10, y: 10 });
    await pointer(bold, 'pointerup', { x: 40, y: 10 });
    expect(view.state.doc.toString()).toBe('word');

    // A cancelled pointer (scroll/gesture) never formats either.
    await pointer(bold, 'pointerdown', { x: 10, y: 10 });
    await pointer(bold, 'pointercancel', { x: 10, y: 10 });
    await pointer(bold, 'pointerup', { x: 10, y: 10 });
    expect(view.state.doc.toString()).toBe('word');
  });

  it('runs the command for a keyboard activation (click with detail 0)', async () => {
    stubMatchMedia(true);
    await renderToolbar();
    const bold = button('Bold');
    await act(async () => {
      bold.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
    });
    expect(view.state.doc.toString()).toBe('**word**');
  });

  it('reflects active state through aria-pressed and disables controls when asked', async () => {
    await renderToolbar(activeState({ bold: true, heading: 1, taskList: true }));
    expect(button('Bold').getAttribute('aria-pressed')).toBe('true');
    expect(button('Heading 1').getAttribute('aria-pressed')).toBe('true');
    expect(button('Task list').getAttribute('aria-pressed')).toBe('true');
    expect(button('Italic').getAttribute('aria-pressed')).toBe('false');
    expect(button('Insert link').hasAttribute('aria-pressed')).toBe(false);

    await renderToolbar(activeState(), true);
    expect(button('Bold').disabled).toBe(true);
    await pointer(button('Bold'), 'pointerdown');
    expect(view.state.doc.toString()).toBe('word');
  });

  it('opens the More sheet with the nine extra commands and applies one', async () => {
    await renderToolbar();
    await act(async () => {
      byTestId<HTMLButtonElement>('mobile-dock-more').click();
    });
    expect(byTestId('sheet-more').getAttribute('role')).toBeNull();
    expect(byTestId('sheet-more-dialog').getAttribute('role')).toBe('dialog');
    expect(byTestId('sheet-more-dialog').getAttribute('aria-modal')).toBe('true');
    for (const label of [
      'Heading 2',
      'Heading 3',
      'Strikethrough',
      'Numbered list',
      'Quote',
      'Inline code',
      'Code block',
      'Math',
      'Mermaid',
    ]) {
      const row = Array.from(
        document.querySelectorAll<HTMLButtonElement>('#never, [data-testid="sheet-more"] button'),
      ).find((candidate) => candidate.textContent?.trim() === label);
      expect(row, label).toBeTruthy();
      expect(row?.className).toContain('h-14');
    }

    await act(async () => {
      byTestId<HTMLButtonElement>('sheet-more-h2').click();
    });
    expect(view.state.doc.toString()).toBe('## word');
    expect(document.querySelector('[data-testid="sheet-more"]')).toBeNull();
    expect(document.activeElement).toBe(view.contentDOM);
  });

  it('marks pressed rows in the More sheet from the active state', async () => {
    await renderToolbar(activeState({ strikethrough: true, quote: true }));
    await act(async () => {
      byTestId<HTMLButtonElement>('mobile-dock-more').click();
    });
    expect(byTestId('sheet-more-strikethrough').getAttribute('aria-pressed')).toBe('true');
    expect(byTestId('sheet-more-quote').getAttribute('aria-pressed')).toBe('true');
    expect(byTestId('sheet-more-h2').getAttribute('aria-pressed')).toBe('false');
  });

  it('offers Choose images and Take photo in the Attach sheet and uploads picked files', async () => {
    const uploadAsset = vi.fn(async (file: File) =>
      file.name === 'first.png' ? 'attachments/first.png' : 'attachments/second.jpg',
    );
    await renderToolbar(activeState(), false, uploadAsset);
    const gallery = byTestId<HTMLInputElement>('attach-gallery-input');
    const camera = byTestId<HTMLInputElement>('attach-camera-input');
    expect(gallery.accept).toBe('image/*');
    expect(gallery.multiple).toBe(true);
    expect(camera.getAttribute('capture')).toBe('environment');

    await act(async () => {
      byTestId<HTMLButtonElement>('mobile-dock-attach').click();
    });
    const choose = byTestId<HTMLButtonElement>('attach-choose');
    const takePhoto = byTestId<HTMLButtonElement>('attach-camera');
    expect(choose.className).toContain('h-14');
    expect(takePhoto.className).toContain('h-14');

    const galleryClick = vi.spyOn(gallery, 'click');
    await act(async () => {
      choose.click();
    });
    expect(galleryClick).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-testid="sheet-attach"]')).toBeNull();

    await act(async () => {
      byTestId<HTMLButtonElement>('mobile-dock-attach').click();
    });
    const cameraClick = vi.spyOn(camera, 'click');
    await act(async () => {
      byTestId<HTMLButtonElement>('attach-camera').click();
    });
    expect(cameraClick).toHaveBeenCalledTimes(1);

    view.dispatch({ selection: { anchor: 4 } });
    const first = new File([new Uint8Array([1])], 'first.png', { type: 'image/png' });
    const second = new File([new Uint8Array([2])], 'second.jpg', { type: 'image/jpeg' });
    await act(async () => {
      Object.defineProperty(gallery, 'files', { configurable: true, value: [first, second] });
      gallery.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(uploadAsset).toHaveBeenCalledTimes(2);
    expect(uploadAsset).toHaveBeenNthCalledWith(1, first);
    expect(uploadAsset).toHaveBeenNthCalledWith(2, second);
    expect(view.state.doc.toString()).toBe(
      'word\n![first](attachments/first.png)\n![second](attachments/second.jpg)',
    );
    expect(gallery.value).toBe('');
  });

  it('closes the sheet on Escape and on a scrim tap', async () => {
    await renderToolbar(activeState(), false, async () => null);
    await act(async () => {
      byTestId<HTMLButtonElement>('mobile-dock-more').click();
    });
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(document.querySelector('[data-testid="sheet-more"]')).toBeNull();

    await act(async () => {
      byTestId<HTMLButtonElement>('mobile-dock-attach').click();
    });
    await act(async () => {
      byTestId('sheet-attach-scrim').click();
    });
    expect(document.querySelector('[data-testid="sheet-attach"]')).toBeNull();
  });
});
