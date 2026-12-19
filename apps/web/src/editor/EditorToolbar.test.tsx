import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
  ): Promise<void> {
    await act(async () => {
      toolbarRoot.render(<EditorToolbar view={view} active={active} disabled={disabled} />);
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
});
