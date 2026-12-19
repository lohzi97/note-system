import { EditorView } from '@codemirror/view';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useThemeStore } from '../theme';
import { MarkdownEditor } from './MarkdownEditor';
import { stubRangeLayout } from './jsdom-range';

function getView(container: HTMLElement): EditorView {
  const editor = container.querySelector<HTMLElement>('.cm-editor');
  if (!editor) throw new Error('Editor was not mounted');
  const view = EditorView.findFromDOM(editor);
  if (!view) throw new Error('EditorView instance not found');
  return view;
}

describe('MarkdownEditor theme switching', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    stubRangeLayout();
    useThemeStore.setState({ preference: 'light', resolvedTheme: 'light' });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    useThemeStore.setState({ preference: 'system', resolvedTheme: 'light' });
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.style.colorScheme = '';
  });

  it('swaps the theme compartment without remounting or losing the document and selection', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(<MarkdownEditor value="# Title" onChange={onChange} hideToolbar />);
    });
    const view = getView(container);
    act(() => {
      view.dispatch({
        changes: { from: view.state.doc.length, insert: '\n\nBody' },
        selection: { anchor: 3 },
        userEvent: 'input',
      });
    });
    expect(view.state.doc.toString()).toBe('# Title\n\nBody');
    expect(view.state.selection.main.head).toBe(3);
    expect(view.state.facet(EditorView.darkTheme)).toBe(false);
    onChange.mockClear();

    await act(async () => {
      useThemeStore.getState().setTheme('dark');
    });

    expect(getView(container)).toBe(view);
    expect(view.state.facet(EditorView.darkTheme)).toBe(true);
    expect(view.state.doc.toString()).toBe('# Title\n\nBody');
    expect(view.state.selection.main.head).toBe(3);
    expect(onChange).not.toHaveBeenCalled();

    await act(async () => {
      useThemeStore.getState().setTheme('light');
    });

    expect(getView(container)).toBe(view);
    expect(view.state.facet(EditorView.darkTheme)).toBe(false);
    expect(view.state.doc.toString()).toBe('# Title\n\nBody');
    expect(view.state.selection.main.head).toBe(3);
  });
});
