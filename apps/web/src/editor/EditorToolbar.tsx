import { syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { Command, EditorView } from '@codemirror/view';
import { memo } from 'react';
import {
  insertCodeBlock,
  insertLinkCommand,
  insertMathBlock,
  insertMermaidBlock,
  setHeading1,
  setHeading2,
  setHeading3,
  toggleBlockquote,
  toggleBold,
  toggleBulletList,
  toggleInlineCode,
  toggleItalic,
  toggleOrderedList,
  toggleStrikethrough,
  toggleTaskList,
} from './commands';

export interface EditorToolbarState {
  bold: boolean;
  italic: boolean;
  strikethrough: boolean;
  /** Current ATX heading level of the line under the cursor; 0 when it is not a heading. */
  heading: number;
  bulletList: boolean;
  orderedList: boolean;
  taskList: boolean;
  quote: boolean;
}

export const EMPTY_TOOLBAR_STATE: EditorToolbarState = {
  bold: false,
  italic: false,
  strikethrough: false,
  heading: 0,
  bulletList: false,
  orderedList: false,
  taskList: false,
  quote: false,
};

export function sameToolbarState(a: EditorToolbarState, b: EditorToolbarState): boolean {
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.strikethrough === b.strikethrough &&
    a.heading === b.heading &&
    a.bulletList === b.bulletList &&
    a.orderedList === b.orderedList &&
    a.taskList === b.taskList &&
    a.quote === b.quote
  );
}

/**
 * Derive the toolbar's toggled states from the editor state: line-based markers
 * come from a cheap regex on the cursor line, inline emphasis from the markdown
 * syntax tree around the cursor.
 */
export function computeToolbarState(state: EditorState): EditorToolbarState {
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  const next: EditorToolbarState = { ...EMPTY_TOOLBAR_STATE };

  const headingMatch = /^\s{0,3}(#{1,6})\s/.exec(line.text);
  if (headingMatch?.[1]) next.heading = headingMatch[1].length;
  if (/^\s*>/.test(line.text)) next.quote = true;
  if (/^\s*[-+*][ \t]+\[[ xX]\][ \t]+/.test(line.text)) next.taskList = true;
  else if (/^\s*[-+*][ \t]+/.test(line.text)) next.bulletList = true;
  else if (/^\s*\d+[.)][ \t]+/.test(line.text)) next.orderedList = true;

  let node = syntaxTree(state).resolveInner(head, -1);
  for (;;) {
    if (node.name === 'StrongEmphasis') next.bold = true;
    else if (node.name === 'Emphasis') next.italic = true;
    else if (node.name === 'Strikethrough') next.strikethrough = true;
    const parent = node.parent;
    if (!parent) break;
    node = parent;
  }
  return next;
}

export interface EditorToolbarProps {
  view: EditorView | null;
  active: EditorToolbarState;
  disabled?: boolean;
}

interface ToolbarButtonProps {
  view: EditorView | null;
  disabled: boolean;
  command: Command;
  label: string;
  labelClassName: string;
  ariaLabel: string;
  hint: string;
  pressed: boolean | undefined;
}

const BUTTON_CLASS =
  'inline-flex h-8 min-w-8 items-center justify-center rounded px-1.5 text-[13px] leading-none transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-500 disabled:opacity-40';
const IDLE_CLASS = 'text-slate-600 hover:bg-slate-200 hover:text-slate-900';
const PRESSED_CLASS = 'bg-sky-100 text-sky-800 hover:bg-sky-200';

function ToolbarButton({
  view,
  disabled,
  command,
  label,
  labelClassName,
  ariaLabel,
  hint,
  pressed,
}: ToolbarButtonProps) {
  const run = () => {
    if (!view || disabled) return;
    command(view);
    view.focus();
  };
  return (
    <button
      type="button"
      disabled={disabled || !view}
      aria-label={ariaLabel}
      aria-pressed={pressed}
      title={hint}
      // pointerdown keeps focus in the editor (touch included) and runs the command;
      // the click that follows carries detail > 0 and is ignored. Keyboard activation
      // (Enter/Space on the button) produces a click with detail 0.
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        run();
      }}
      onClick={(event) => {
        if (event.detail !== 0) return;
        run();
      }}
      className={`${BUTTON_CLASS} ${pressed ? PRESSED_CLASS : IDLE_CLASS}`}
    >
      <span aria-hidden="true" className={labelClassName}>
        {label}
      </span>
    </button>
  );
}

function Separator() {
  return <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-slate-200" />;
}

export const EditorToolbar = memo(function EditorToolbar({
  view,
  active,
  disabled = false,
}: EditorToolbarProps) {
  const off = disabled || view === null;
  return (
    <div
      role="toolbar"
      aria-label="Formatting"
      className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-slate-200 bg-slate-50 px-1.5"
    >
      <ToolbarButton
        view={view}
        disabled={off}
        command={toggleBold}
        label="B"
        labelClassName="font-bold"
        ariaLabel="Bold"
        hint="Bold (Ctrl/Cmd+B)"
        pressed={active.bold}
      />
      <ToolbarButton
        view={view}
        disabled={off}
        command={toggleItalic}
        label="I"
        labelClassName="italic"
        ariaLabel="Italic"
        hint="Italic (Ctrl/Cmd+I)"
        pressed={active.italic}
      />
      <ToolbarButton
        view={view}
        disabled={off}
        command={toggleStrikethrough}
        label="S"
        labelClassName="line-through"
        ariaLabel="Strikethrough"
        hint="Strikethrough"
        pressed={active.strikethrough}
      />
      <Separator />
      <ToolbarButton
        view={view}
        disabled={off}
        command={setHeading1}
        label="H1"
        labelClassName="font-semibold"
        ariaLabel="Heading 1"
        hint="Heading 1 (Ctrl/Cmd+Alt+1)"
        pressed={active.heading === 1}
      />
      <ToolbarButton
        view={view}
        disabled={off}
        command={setHeading2}
        label="H2"
        labelClassName="font-semibold"
        ariaLabel="Heading 2"
        hint="Heading 2 (Ctrl/Cmd+Alt+2)"
        pressed={active.heading === 2}
      />
      <ToolbarButton
        view={view}
        disabled={off}
        command={setHeading3}
        label="H3"
        labelClassName="font-semibold"
        ariaLabel="Heading 3"
        hint="Heading 3 (Ctrl/Cmd+Alt+3)"
        pressed={active.heading === 3}
      />
      <Separator />
      <ToolbarButton
        view={view}
        disabled={off}
        command={toggleBulletList}
        label="•"
        labelClassName="text-base"
        ariaLabel="Bullet list"
        hint="Bullet list"
        pressed={active.bulletList}
      />
      <ToolbarButton
        view={view}
        disabled={off}
        command={toggleOrderedList}
        label="1."
        labelClassName="font-mono"
        ariaLabel="Numbered list"
        hint="Numbered list"
        pressed={active.orderedList}
      />
      <ToolbarButton
        view={view}
        disabled={off}
        command={toggleTaskList}
        label="☑"
        labelClassName="text-base"
        ariaLabel="Task list"
        hint="Task list"
        pressed={active.taskList}
      />
      <Separator />
      <ToolbarButton
        view={view}
        disabled={off}
        command={insertLinkCommand}
        label="Link"
        labelClassName=""
        ariaLabel="Insert link"
        hint="Insert link (Ctrl/Cmd+K)"
        pressed={undefined}
      />
      <ToolbarButton
        view={view}
        disabled={off}
        command={toggleInlineCode}
        label="`code`"
        labelClassName="font-mono"
        ariaLabel="Inline code"
        hint="Inline code (Ctrl/Cmd+Shift+`)"
        pressed={undefined}
      />
      <ToolbarButton
        view={view}
        disabled={off}
        command={insertCodeBlock}
        label="```"
        labelClassName="font-mono"
        ariaLabel="Code block"
        hint="Code block"
        pressed={undefined}
      />
      <ToolbarButton
        view={view}
        disabled={off}
        command={toggleBlockquote}
        label="❝"
        labelClassName="text-base"
        ariaLabel="Blockquote"
        hint="Blockquote"
        pressed={active.quote}
      />
      <Separator />
      <ToolbarButton
        view={view}
        disabled={off}
        command={insertMathBlock}
        label="$$"
        labelClassName="font-mono"
        ariaLabel="Math block"
        hint="Math block"
        pressed={undefined}
      />
      <ToolbarButton
        view={view}
        disabled={off}
        command={insertMermaidBlock}
        label="Mermaid"
        labelClassName=""
        ariaLabel="Mermaid diagram"
        hint="Mermaid diagram"
        pressed={undefined}
      />
    </div>
  );
});
