import { indentLess, indentMore } from '@codemirror/commands';
import {
  EditorSelection,
  type ChangeSpec,
  type EditorState,
  type Line,
  type StateCommand,
} from '@codemirror/state';
import type { Command } from '@codemirror/view';

/**
 * Markdown formatting commands shared by the editor keymap and the toolbar.
 * Every command is a no-op returning false in a read-only editor so the
 * read-only state is respected even though we dispatch - and not the input
 * handler - applies the change.
 */
function editable(command: Command): Command {
  return (target) => (target.state.readOnly ? false : command(target));
}

type WrapMarker = '**' | '*' | '~~' | '`';

function textBetween(state: EditorState, from: number, to: number): string {
  const start = Math.max(0, Math.min(from, state.doc.length));
  const end = Math.max(0, Math.min(to, state.doc.length));
  return start < end ? state.sliceDoc(start, end) : '';
}

function charAt(state: EditorState, pos: number): string {
  return textBetween(state, pos, pos + 1);
}

/**
 * Toggle inline markup around each selection: remove the markers when the
 * selection is already wrapped, wrap a non-empty selection, or insert an empty
 * pair with the cursor between the markers.
 */
function toggleWrap(marker: WrapMarker): Command {
  return ({ state, dispatch }) => {
    const change = state.changeByRange((range) => {
      const before = textBetween(state, range.from - marker.length, range.from);
      const after = textBetween(state, range.to, range.to + marker.length);
      // For `*`, `**italic**` is bold rather than italic: wrapping it again makes `***…***`.
      const nested =
        marker === '*' &&
        (charAt(state, range.from - 2) === '*' || charAt(state, range.to + 1) === '*');
      if (before === marker && after === marker && !nested) {
        return {
          changes: [
            { from: range.from - marker.length, to: range.from },
            { from: range.to, to: range.to + marker.length },
          ],
          range: EditorSelection.range(range.from - marker.length, range.to - marker.length),
        };
      }
      if (range.empty) {
        return {
          changes: { from: range.from, insert: marker + marker },
          range: EditorSelection.cursor(range.from + marker.length),
        };
      }
      return {
        changes: [
          { from: range.from, insert: marker },
          { from: range.to, insert: marker },
        ],
        range: EditorSelection.range(range.from + marker.length, range.to + marker.length),
      };
    });
    if (change.changes.empty) return false;
    dispatch(state.update(change, { scrollIntoView: true, userEvent: 'input' }));
    return true;
  };
}

export const toggleBold = editable(toggleWrap('**'));
export const toggleItalic = editable(toggleWrap('*'));
export const toggleStrikethrough = editable(toggleWrap('~~'));
export const toggleInlineCode = editable(toggleWrap('`'));

const URL_PATTERN = /^(?:https?:\/\/|mailto:)\S+$/i;
const LINK_PATTERN = /^\[[^\]]*\]\([^)]*\)$/;

/**
 * Insert a link at the selection, or convert the selection into one:
 * - empty selection: `[]()` with the cursor inside the brackets;
 * - selected URL: `[url](url)`;
 * - selected text: `[text]()` with the cursor inside the parentheses;
 * - an existing `[text](target)` link is left alone.
 */
function insertOrConvertLink({ state, dispatch }: Parameters<Command>[0]): boolean {
  const range = state.selection.main;
  if (range.empty) {
    const insert = '[]()';
    dispatch(
      state.update({
        changes: { from: range.from, insert },
        selection: { anchor: range.from + 1 },
        scrollIntoView: true,
        userEvent: 'input',
      }),
    );
    return true;
  }
  const selected = state.sliceDoc(range.from, range.to);
  if (LINK_PATTERN.test(selected.trim())) return true;
  const trimmed = selected.trim();
  const isUrl = URL_PATTERN.test(trimmed);
  const insert = isUrl ? `[${trimmed}](${trimmed})` : `[${selected}]()`;
  const cursor = isUrl ? range.from + insert.length : range.from + selected.length + 3;
  dispatch(
    state.update({
      changes: { from: range.from, to: range.to, insert },
      selection: { anchor: cursor },
      scrollIntoView: true,
      userEvent: 'input',
    }),
  );
  return true;
}

export const insertLinkCommand = editable(insertOrConvertLink);

/** Lines touched by the selection, ignoring a trailing line the selection only reaches at its start. */
function selectedLines(state: EditorState): Line[] {
  const lines: Line[] = [];
  const seen = new Set<number>();
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from);
    const last = state.doc.lineAt(range.to);
    const endNumber =
      range.to > range.from && range.to === last.from ? last.number - 1 : last.number;
    for (let number = first.number; number <= Math.max(first.number, endNumber); number += 1) {
      if (seen.has(number)) continue;
      seen.add(number);
      lines.push(state.doc.line(number));
    }
  }
  return lines;
}

function lineIndent(text: string): string {
  return /^(\s*)/.exec(text)?.[1] ?? '';
}

const HEADING_PATTERN = /^(\s*)(#{1,6})\s+/;

/** Set the ATX heading level on the selected lines; pressing the current level removes it. */
function toggleHeading(level: 1 | 2 | 3): Command {
  return ({ state, dispatch }) => {
    const lines = selectedLines(state);
    const allAtLevel = lines.every((line) => {
      const match = HEADING_PATTERN.exec(line.text);
      return match?.[2]?.length === level;
    });
    const changes: ChangeSpec[] = [];
    for (const line of lines) {
      const match = HEADING_PATTERN.exec(line.text);
      if (allAtLevel) {
        if (!match) continue;
        changes.push({
          from: line.from + (match[1]?.length ?? 0),
          to: line.from + match[0].length,
          insert: '',
        });
      } else if (match) {
        const start = line.from + (match[1]?.length ?? 0);
        changes.push({
          from: start,
          to: start + (match[2]?.length ?? 0),
          insert: '#'.repeat(level),
        });
      } else {
        const indent = lineIndent(line.text).length;
        changes.push({ from: line.from + indent, insert: `${'#'.repeat(level)} ` });
      }
    }
    if (changes.length === 0) return false;
    dispatch(state.update({ changes, scrollIntoView: true, userEvent: 'input' }));
    return true;
  };
}

export const setHeading1 = editable(toggleHeading(1));
export const setHeading2 = editable(toggleHeading(2));
export const setHeading3 = editable(toggleHeading(3));

type ListKind = 'bullet' | 'ordered' | 'task';

const LIST_MARKER = /^(\s*)(?:[-+*]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/;

function listKindOf(text: string): ListKind | null {
  if (!LIST_MARKER.test(text)) return null;
  if (/^\s*[-+*][ \t]+\[[ xX]\][ \t]+/.test(text)) return 'task';
  if (/^\s*\d+[.)][ \t]+/.test(text)) return 'ordered';
  return 'bullet';
}

/**
 * Toggle a list kind on the selected lines: remove the marker when every selected
 * line already has it, otherwise replace any existing list marker with the requested
 * one. Ordered items are numbered from 1 across the selection.
 */
function toggleList(kind: ListKind): Command {
  return ({ state, dispatch }) => {
    const lines = selectedLines(state);
    if (lines.length === 0) return false;
    const allAtKind = lines.every((line) => listKindOf(line.text) === kind);
    const changes: ChangeSpec[] = [];
    let counter = 1;
    for (const line of lines) {
      const match = LIST_MARKER.exec(line.text);
      const indent = match?.[1] ?? lineIndent(line.text);
      const removeLength = match ? match[0].length : indent.length;
      if (allAtKind) {
        changes.push({ from: line.from, to: line.from + removeLength, insert: indent });
        continue;
      }
      let marker = '- ';
      if (kind === 'task') marker = '- [ ] ';
      if (kind === 'ordered') {
        marker = `${counter}. `;
        counter += 1;
      }
      changes.push({ from: line.from, to: line.from + removeLength, insert: indent + marker });
    }
    dispatch(state.update({ changes, scrollIntoView: true, userEvent: 'input' }));
    return true;
  };
}

export const toggleBulletList = editable(toggleList('bullet'));
export const toggleOrderedList = editable(toggleList('ordered'));
export const toggleTaskList = editable(toggleList('task'));

const QUOTE_PATTERN = /^(\s*)(>\s?)/;

/** Toggle one level of blockquote on the selected lines. */
function toggleQuote({ state, dispatch }: Parameters<Command>[0]): boolean {
  const lines = selectedLines(state);
  if (lines.length === 0) return false;
  const allQuoted = lines.every((line) => QUOTE_PATTERN.test(line.text));
  const changes: ChangeSpec[] = [];
  for (const line of lines) {
    const match = QUOTE_PATTERN.exec(line.text);
    if (allQuoted) {
      if (!match) continue;
      changes.push({
        from: line.from + (match[1]?.length ?? 0),
        to: line.from + match[0].length,
        insert: '',
      });
      continue;
    }
    const indent = lineIndent(line.text).length;
    if (match) continue;
    changes.push({ from: line.from + indent, insert: '> ' });
  }
  if (changes.length === 0) return false;
  dispatch(state.update({ changes, scrollIntoView: true, userEvent: 'input' }));
  return true;
}

export const toggleBlockquote = editable(toggleQuote);

interface BlockSpec {
  open: string;
  close: string;
  /** Offset of the empty line between the delimiters when nothing was selected. */
  cursorOffset: number;
}

function wrapBlock(spec: BlockSpec): Command {
  return ({ state, dispatch }) => {
    const range = state.selection.main;
    const selected = state.sliceDoc(range.from, range.to);
    const body = selected || '';
    const inner = body ? `${spec.open}\n${body}\n${spec.close}` : `${spec.open}\n\n${spec.close}`;
    const before = range.from > 0 ? state.sliceDoc(range.from - 1, range.from) : '\n';
    const after = range.to < state.doc.length ? state.sliceDoc(range.to, range.to + 1) : '\n';
    const prefix = before === '\n' ? '' : '\n';
    const suffix = after === '\n' ? '' : '\n';
    const insert = `${prefix}${inner}${suffix}`;
    const cursor = body
      ? range.from + insert.length
      : range.from + prefix.length + spec.cursorOffset;
    dispatch(
      state.update({
        changes: { from: range.from, to: range.to, insert },
        selection: { anchor: cursor },
        scrollIntoView: true,
        userEvent: 'input',
      }),
    );
    return true;
  };
}

export const insertCodeBlock = editable(wrapBlock({ open: '```', close: '```', cursorOffset: 4 }));
export const insertMathBlock = editable(wrapBlock({ open: '$$', close: '$$', cursorOffset: 3 }));
export const insertMermaidBlock = editable(
  wrapBlock({ open: '```mermaid', close: '```', cursorOffset: 11 }),
);

const LIST_LINE_PATTERN = /^\s*(?:[-+*]|\d+[.)])[ \t]+\S/;

function selectionTouchesList(state: EditorState): boolean {
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from).number;
    const last = state.doc.lineAt(range.to).number;
    for (let number = first; number <= last; number += 1) {
      if (LIST_LINE_PATTERN.test(state.doc.line(number).text)) return true;
    }
  }
  return false;
}

/**
 * Tab indents only when the selection touches a list item (two spaces nests the
 * item); elsewhere the key falls through so Tab keeps moving keyboard focus.
 * Shift-Tab mirrors it with outdent.
 */
const indentInList: StateCommand = (target) =>
  selectionTouchesList(target.state) ? indentMore(target) : false;
const outdentInList: StateCommand = (target) =>
  selectionTouchesList(target.state) ? indentLess(target) : false;

export const indentList = editable(indentInList);
export const outdentList = editable(outdentInList);
