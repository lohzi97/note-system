import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  type Completion,
  type CompletionContext,
  type CompletionSource,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { insertNewlineContinueMarkup, markdown } from '@codemirror/lang-markdown';
import {
  HighlightStyle,
  bracketMatching,
  defaultHighlightStyle,
  syntaxHighlighting,
} from '@codemirror/language';
import { searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, Transaction, type Extension } from '@codemirror/state';
import {
  EditorView,
  drawSelection,
  dropCursor,
  keymap,
  placeholder as placeholderExtension,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { attachFileHandlers, uploadsExtension } from '../attachments';
import { onKeyboardViewportChange } from '../state/use-keyboard-viewport';
import { useThemeStore, type ResolvedTheme } from '../theme';
import {
  indentList,
  insertLinkCommand,
  outdentList,
  setHeading1,
  setHeading2,
  setHeading3,
  toggleBold,
  toggleInlineCode,
  toggleItalic,
} from './commands';
import {
  EMPTY_TOOLBAR_STATE,
  EditorToolbar,
  computeToolbarState,
  sameToolbarState,
  type EditorToolbarState,
} from './EditorToolbar';
import './editor.css';

export interface MarkdownEditorHandle {
  focus: () => void;
  /** Current scroll position as a fraction (0..1) of the editor's scroll range. */
  getScrollFraction: () => number;
}

export interface MarkdownEditorProps {
  value: string;
  onChange: (next: string) => void;
  readOnly?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  documentKey?: string;
  onSave?: () => void;
  uploadAsset?: (file: File) => Promise<string | null>;
  className?: string;
  hideToolbar?: boolean;
  onScrollFraction?: (fraction: number) => void;
  /** Receives the live EditorView (or null when it is destroyed) for external toolbars. */
  onViewChange?: (view: EditorView | null) => void;
  /** Receives the toolbar toggle state for external (mobile) toolbars. */
  onToolbarStateChange?: (state: EditorToolbarState) => void;
  /** Notes offered after `[[`; absent/empty disables wiki-link completions. */
  wikiCompletions?: Array<{ label: string; path: string }>;
}

const MONO_FONT =
  'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace';

const readOnlyCompartment = new Compartment();
const placeholderCompartment = new Compartment();
const themeCompartment = new Compartment();

function readOnlyExtensions(readOnly: boolean): Extension {
  return [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)];
}

function scrollFraction(element: HTMLElement): number {
  const max = element.scrollHeight - element.clientHeight;
  if (max <= 0) return 0;
  return Math.min(1, Math.max(0, element.scrollTop / max));
}

const markdownHighlightStyleLight = HighlightStyle.define([
  { tag: tags.heading1, fontWeight: '700', fontSize: '1.5em' },
  { tag: tags.heading2, fontWeight: '700', fontSize: '1.28em' },
  { tag: tags.heading3, fontWeight: '600', fontSize: '1.14em' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], fontWeight: '600' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.link, color: '#1d4ed8' },
  { tag: tags.url, color: '#1d4ed8', textDecoration: 'underline' },
  { tag: tags.monospace, color: '#b91c1c', fontFamily: MONO_FONT },
  { tag: tags.quote, color: '#4b5563' },
  { tag: [tags.processingInstruction, tags.contentSeparator, tags.meta], color: '#94a3b8' },
  { tag: tags.labelName, color: '#0f766e' },
  { tag: tags.comment, color: '#6b7280', fontStyle: 'italic' },
]);

const markdownHighlightStyleDark = HighlightStyle.define([
  { tag: tags.heading1, fontWeight: '700', fontSize: '1.5em' },
  { tag: tags.heading2, fontWeight: '700', fontSize: '1.28em' },
  { tag: tags.heading3, fontWeight: '600', fontSize: '1.14em' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], fontWeight: '600' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.link, color: '#93c5fd' },
  { tag: tags.url, color: '#93c5fd', textDecoration: 'underline' },
  { tag: tags.monospace, color: '#fca5a5', fontFamily: MONO_FONT },
  { tag: tags.quote, color: '#a1a1aa' },
  { tag: [tags.processingInstruction, tags.contentSeparator, tags.meta], color: '#71717a' },
  { tag: tags.labelName, color: '#5eead4' },
  { tag: tags.comment, color: '#a1a1aa', fontStyle: 'italic' },
]);

const editorThemeLight = EditorView.theme({
  '&': {
    height: '100%',
    color: '#1f2937',
    backgroundColor: '#ffffff',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: MONO_FONT,
    lineHeight: '1.6',
    overflow: 'auto',
  },
  '.cm-content': {
    padding: '18px 22px',
    maxWidth: 'none',
    caretColor: '#0f172a',
  },
  '.cm-line': { padding: '0 2px' },
  '.cm-activeLine': { backgroundColor: 'rgba(15, 23, 42, 0.035)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#0f172a', borderLeftWidth: '2px' },
  '.cm-selectionBackground': { backgroundColor: '#dbeafe' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    backgroundColor: '#bfdbfe',
  },
  '.cm-placeholder': { color: '#9ca3af' },
  '.cm-tooltip': { border: '1px solid #e2e8f0', backgroundColor: '#ffffff' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: '#eff6ff',
    color: '#0f172a',
  },
});

const editorThemeDark = EditorView.theme(
  {
    '&': {
      height: '100%',
      color: '#e4e4e7',
      backgroundColor: '#18181b',
    },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': {
      fontFamily: MONO_FONT,
      lineHeight: '1.6',
      overflow: 'auto',
    },
    '.cm-content': {
      padding: '18px 22px',
      maxWidth: 'none',
      caretColor: '#f4f4f5',
    },
    '.cm-line': { padding: '0 2px' },
    '.cm-activeLine': { backgroundColor: 'rgba(255, 255, 255, 0.045)' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#f4f4f5', borderLeftWidth: '2px' },
    '.cm-selectionBackground': { backgroundColor: 'rgba(129, 140, 248, 0.3)' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
      backgroundColor: 'rgba(129, 140, 248, 0.45)',
    },
    '.cm-placeholder': { color: '#8b8b94' },
    '.cm-tooltip': { border: '1px solid #3f3f46', backgroundColor: '#27272a' },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
      backgroundColor: '#312e81',
      color: '#f4f4f5',
    },
  },
  { dark: true },
);

/** Theme + syntax highlighting for one resolved theme, swapped in via `themeCompartment`. */
function editorThemeExtensions(theme: ResolvedTheme): Extension {
  return theme === 'dark'
    ? [editorThemeDark, syntaxHighlighting(markdownHighlightStyleDark)]
    : [
        editorThemeLight,
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        syntaxHighlighting(markdownHighlightStyleLight),
      ];
}

interface MarkdownSnippet {
  label: string;
  detail: string;
  insert: string;
  /** Where the cursor lands inside `insert`; defaults to the end. */
  cursorOffset?: number;
}

const SNIPPETS: readonly MarkdownSnippet[] = [
  { label: '- [ ] ', detail: 'Task list item', insert: '- [ ] ' },
  { label: '```ts', detail: 'TypeScript code fence', insert: '```ts\n\n```', cursorOffset: 6 },
  { label: '$$', detail: 'Display math block', insert: '$$\n\n$$', cursorOffset: 3 },
  {
    label: '| col | col |',
    detail: 'Two-column table',
    insert: '| col | col |\n| --- | --- |\n|  |  |',
    cursorOffset: 2,
  },
];

const snippetByLabel = new Map(SNIPPETS.map((snippet) => [snippet.label, snippet]));

function applySnippet(view: EditorView, completion: Completion, from: number, to: number): void {
  const snippet = snippetByLabel.get(completion.label);
  if (!snippet) return;
  view.dispatch({
    changes: { from, to, insert: snippet.insert },
    selection: { anchor: from + (snippet.cursorOffset ?? snippet.insert.length) },
    userEvent: 'input.complete',
  });
}

const markdownCompletionSource: CompletionSource = (context: CompletionContext) => {
  const typed = context.matchBefore(/[^\s]*/);
  if (!typed || (typed.from === typed.to && !context.explicit)) return null;
  return {
    from: typed.from,
    options: SNIPPETS.map((snippet) => ({
      label: snippet.label,
      detail: snippet.detail,
      type: 'text',
      apply: applySnippet,
    })),
  };
};

const WIKI_QUERY_PATTERN = /\[\[[^[\]|\n]*$/;

function createCompletionSource(
  getWikiCompletions: () => Array<{ label: string; path: string }> | undefined,
): CompletionSource {
  return (context: CompletionContext) => {
    const match = context.matchBefore(WIKI_QUERY_PATTERN);
    if (match) {
      const wikiCompletions = getWikiCompletions();
      if (!wikiCompletions || wikiCompletions.length === 0) return null;
      return {
        // `[[` stays in the document; the accepted title replaces only the typed query.
        from: match.from + 2,
        options: wikiCompletions.map((item) => ({
          label: item.label,
          detail: item.path,
          type: 'text',
          apply: (view, completion, from, to) => {
            const insert = `${completion.label}]]`;
            view.dispatch({
              changes: { from, to, insert },
              selection: { anchor: from + insert.length },
              userEvent: 'input.complete',
            });
          },
        })),
      };
    }
    return markdownCompletionSource(context);
  };
}

interface TextChange {
  from: number;
  to: number;
  insert: string;
}

/**
 * Smallest single replacement turning `oldText` into `newText`: strip the common
 * prefix and suffix. CodeMirror maps the existing selection through the change, so the
 * cursor stays put when the external edit happens elsewhere in the document; a cursor
 * inside the replaced range collapses to the end of the inserted text. External
 * replacements are kept out of the undo history so undo cannot resurrect another
 * document's contents.
 */
function diffChange(oldText: string, newText: string): TextChange | null {
  if (oldText === newText) return null;
  const minLength = Math.min(oldText.length, newText.length);
  let start = 0;
  while (start < minLength && oldText.charCodeAt(start) === newText.charCodeAt(start)) {
    start += 1;
  }
  let oldEnd = oldText.length;
  let newEnd = newText.length;
  while (
    oldEnd > start &&
    newEnd > start &&
    oldText.charCodeAt(oldEnd - 1) === newText.charCodeAt(newEnd - 1)
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  return { from: start, to: oldEnd, insert: newText.slice(start, newEnd) };
}

export const MarkdownEditor = forwardRef<MarkdownEditorHandle, MarkdownEditorProps>(
  function MarkdownEditor(
    {
      value,
      onChange,
      readOnly = false,
      placeholder,
      autoFocus = false,
      documentKey,
      onSave,
      uploadAsset,
      className,
      hideToolbar = false,
      onScrollFraction,
      onViewChange,
      onToolbarStateChange,
      wikiCompletions,
    },
    ref,
  ) {
    const containerRef = useRef<HTMLDivElement>(null);
    const viewRef = useRef<EditorView | null>(null);
    const onChangeRef = useRef(onChange);
    const onSaveRef = useRef(onSave);
    const uploadAssetRef = useRef(uploadAsset);
    const onScrollFractionRef = useRef(onScrollFraction);
    const onViewChangeRef = useRef(onViewChange);
    const onToolbarStateChangeRef = useRef(onToolbarStateChange);
    const wikiCompletionsRef = useRef(wikiCompletions);
    const applyingExternalRef = useRef(false);
    const valueRef = useRef(value);
    const readOnlyRef = useRef(readOnly);
    const placeholderRef = useRef(placeholder);
    const autoFocusRef = useRef(autoFocus);
    const resolvedTheme = useThemeStore((state) => state.resolvedTheme);
    const resolvedThemeRef = useRef(resolvedTheme);
    const activeRef = useRef<EditorToolbarState>(EMPTY_TOOLBAR_STATE);
    const applyActiveRef = useRef<(state: EditorState) => void>(() => {});
    const [view, setView] = useState<EditorView | null>(null);
    const [active, setActive] = useState<EditorToolbarState>(EMPTY_TOOLBAR_STATE);

    onChangeRef.current = onChange;
    onSaveRef.current = onSave;
    uploadAssetRef.current = uploadAsset;
    onScrollFractionRef.current = onScrollFraction;
    onViewChangeRef.current = onViewChange;
    onToolbarStateChangeRef.current = onToolbarStateChange;
    wikiCompletionsRef.current = wikiCompletions;
    valueRef.current = value;
    readOnlyRef.current = readOnly;
    placeholderRef.current = placeholder;
    autoFocusRef.current = autoFocus;
    resolvedThemeRef.current = resolvedTheme;
    applyActiveRef.current = (state) => {
      const next = computeToolbarState(state);
      if (sameToolbarState(activeRef.current, next)) return;
      activeRef.current = next;
      setActive(next);
      onToolbarStateChangeRef.current?.(next);
    };

    useImperativeHandle(
      ref,
      () => ({
        focus: () => {
          viewRef.current?.focus();
        },
        getScrollFraction: () => {
          const current = viewRef.current;
          return current ? scrollFraction(current.scrollDOM) : 0;
        },
      }),
      [],
    );

    // The view is created once per document: changing `documentKey` destroys it and
    // builds a fresh EditorState, so undo history and cursor never leak between
    // notes. Other prop changes are applied through compartments/transactions below
    // so the instance survives re-renders.
    useEffect(() => {
      const container = containerRef.current;
      if (!container) return;
      const view = new EditorView({
        parent: container,
        state: EditorState.create({
          doc: valueRef.current,
          extensions: [
            history(),
            drawSelection(),
            dropCursor(),
            markdown(),
            EditorView.lineWrapping,
            EditorState.tabSize.of(2),
            bracketMatching(),
            closeBrackets(),
            autocompletion({
              override: [createCompletionSource(() => wikiCompletionsRef.current)],
              icons: false,
            }),
            uploadsExtension,
            keymap.of([
              { key: 'Mod-b', run: toggleBold },
              { key: 'Mod-i', run: toggleItalic },
              { key: 'Mod-k', run: insertLinkCommand },
              { key: 'Mod-Shift-`', run: toggleInlineCode },
              { key: 'Mod-Alt-1', run: setHeading1 },
              { key: 'Mod-Alt-2', run: setHeading2 },
              { key: 'Mod-Alt-3', run: setHeading3 },
              // `markdown()` already adds markdownKeymap (Enter continues lists and task
              // lists, Backspace removes markup); Enter is bound explicitly too so the
              // behaviour does not depend on that default.
              { key: 'Enter', run: insertNewlineContinueMarkup },
              { key: 'Tab', run: indentList },
              { key: 'Shift-Tab', run: outdentList },
              {
                key: 'Mod-s',
                preventDefault: true,
                run: () => {
                  onSaveRef.current?.();
                  return true;
                },
              },
              ...closeBracketsKeymap,
              ...defaultKeymap,
              ...historyKeymap,
              ...searchKeymap,
            ]),
            readOnlyCompartment.of(readOnlyExtensions(readOnlyRef.current)),
            placeholderCompartment.of(
              placeholderRef.current ? placeholderExtension(placeholderRef.current) : [],
            ),
            EditorView.updateListener.of((update) => {
              if (update.docChanged && !applyingExternalRef.current) {
                onChangeRef.current(update.state.doc.toString());
              }
              if (update.docChanged || update.selectionSet) {
                applyActiveRef.current(update.state);
              }
            }),
            EditorView.contentAttributes.of({
              'aria-label': 'Markdown editor',
              // Markdown is source text: OS autocorrect/capitalisation would mangle syntax.
              spellcheck: 'false',
              autocorrect: 'off',
              autocapitalize: 'off',
              enterkeyhint: 'enter',
            }),
            EditorView.scrollMargins.of(() => ({ top: 8, bottom: 96 })),
            themeCompartment.of(editorThemeExtensions(resolvedThemeRef.current)),
          ],
        }),
      });
      viewRef.current = view;
      setView(view);
      onViewChangeRef.current?.(view);
      const initialActive = computeToolbarState(view.state);
      activeRef.current = initialActive;
      setActive(initialActive);
      onToolbarStateChangeRef.current?.(initialActive);
      if (autoFocusRef.current) view.focus();

      const detachFiles = attachFileHandlers(view, () => uploadAssetRef.current);
      const scroller = view.scrollDOM;
      const handleScroll = () => {
        onScrollFractionRef.current?.(scrollFraction(scroller));
      };
      scroller.addEventListener('scroll', handleScroll, { passive: true });

      return () => {
        detachFiles();
        scroller.removeEventListener('scroll', handleScroll);
        view.destroy();
        if (viewRef.current === view) viewRef.current = null;
        onViewChangeRef.current?.(null);
        setView(null);
      };
    }, [documentKey]);

    // When the soft keyboard opens (or the visual viewport resizes), keep the caret clear of
    // the dock/keyboard. `scrollMargins` (bottom 96 px) supplies the clearance.
    useEffect(() => {
      return onKeyboardViewportChange(({ open }) => {
        const view = viewRef.current;
        if (!view || !open || !view.hasFocus) return;
        view.dispatch({
          effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: 'nearest' }),
        });
      });
    }, []);

    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      const change = diffChange(view.state.doc.toString(), value);
      if (!change) return;
      // The flag keeps this programmatic replacement from echoing back through onChange;
      // dispatch runs update listeners synchronously, so the flag covers the whole update.
      applyingExternalRef.current = true;
      try {
        view.dispatch({
          changes: change,
          annotations: Transaction.addToHistory.of(false),
          userEvent: 'external',
        });
      } finally {
        applyingExternalRef.current = false;
      }
    }, [value]);

    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({ effects: readOnlyCompartment.reconfigure(readOnlyExtensions(readOnly)) });
    }, [readOnly]);

    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: placeholderCompartment.reconfigure(
          placeholder ? placeholderExtension(placeholder) : [],
        ),
      });
    }, [placeholder]);

    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: themeCompartment.reconfigure(editorThemeExtensions(resolvedTheme)),
      });
    }, [resolvedTheme]);

    const rootClassName = `markdown-editor flex h-full min-h-0 w-full min-w-0 flex-col${
      className ? ` ${className}` : ''
    }`;

    return (
      <div className={rootClassName}>
        {!hideToolbar && (
          <EditorToolbar
            view={view}
            active={active}
            disabled={readOnly}
            uploadAsset={uploadAsset}
          />
        )}
        <div ref={containerRef} className="min-h-0 min-w-0 flex-1 overflow-hidden" />
      </div>
    );
  },
);
