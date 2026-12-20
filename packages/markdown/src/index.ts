import { renderToString as renderKatex } from 'katex';
import MarkdownIt from 'markdown-it';
import type { RuleBlock } from 'markdown-it/lib/parser_block.mjs';
import type { RuleInline } from 'markdown-it/lib/parser_inline.mjs';
import { createHighlighter, type BundledLanguage, type Highlighter } from 'shiki';
import { wikiLinks } from './wiki';

export { isRelativeTarget, resolveRelativeLink } from './links';
export type { WikiLinkMeta } from './wiki';

export type MarkdownTheme = 'light' | 'dark';

const SHIKI_THEMES: Record<MarkdownTheme, 'github-light' | 'github-dark'> = {
  light: 'github-light',
  dark: 'github-dark',
};

const SHIKI_LANGUAGES: BundledLanguage[] = [
  'bash',
  'css',
  'go',
  'html',
  'javascript',
  'json',
  'markdown',
  'python',
  'rust',
  'sql',
  'tsx',
  'typescript',
  'yaml',
];

const MERMAID_LANGUAGE = 'mermaid';
const MATH_MARKUP = '$';
const DISPLAY_MATH_MARKUP = '$$';

function renderMath(content: string, displayMode: boolean): string {
  return renderKatex(content, { displayMode, throwOnError: false, output: 'html' });
}

/**
 * Inline math: `$...$` (inline) and `$$...$$` (display). Like Pandoc, the opening
 * delimiter may not be followed by whitespace, the closing `$` may not be preceded by
 * whitespace and may not be followed by a digit, which keeps prices such as `$5 and $10`
 * as plain text. `\$` never reaches this rule because markdown-it's escape rule runs at
 * the backslash; code spans are consumed whole by the backticks rule, so `$x$` inside
 * backticks stays literal.
 */
const mathInline: RuleInline = (state, silent) => {
  const src = state.src;
  const start = state.pos;
  if (src.charCodeAt(start) !== 0x24 /* $ */) return false;

  const isDouble = src.charCodeAt(start + 1) === 0x24;
  const openLength = isDouble ? 2 : 1;
  const contentStart = start + openLength;
  if (contentStart >= state.posMax) return false;
  if (/\s/.test(src[contentStart] ?? '')) return false;

  let pos = contentStart;
  let close = -1;
  while (pos < state.posMax) {
    const char = src[pos];
    if (char === '\\') {
      pos += 2;
      continue;
    }
    if (char === '$' && pos > contentStart) {
      const previous = src[pos - 1] ?? '';
      if (isDouble) {
        if (src.charCodeAt(pos + 1) === 0x24 && !/\s/.test(previous)) {
          close = pos;
          break;
        }
      } else {
        const next = src[pos + 1] ?? '';
        if (!/\s/.test(previous) && !(next >= '0' && next <= '9')) {
          close = pos;
          break;
        }
      }
    }
    pos += 1;
  }
  if (close < 0) return false;

  const content = src.slice(contentStart, close);
  if (!content.trim()) return false;
  if (!silent) {
    const token = state.push(isDouble ? 'math_inline_display' : 'math_inline', 'math', 0);
    token.content = content;
    token.markup = isDouble ? DISPLAY_MATH_MARKUP : MATH_MARKUP;
  }
  state.pos = close + openLength;
  return true;
};

/**
 * Block math: a line starting with `$$` closes at the next line ending with `$$`
 * (or on the same line, `$$x$$`). Code fences are consumed by the fence rule and
 * indented code is rejected by the indentation check, so neither is ever math-processed.
 */
const mathBlock: RuleBlock = (state, startLine, endLine, silent) => {
  if (state.sCount[startLine]! - state.blkIndent >= 4) return false;
  const start = state.bMarks[startLine]! + state.tShift[startLine]!;
  const max = state.eMarks[startLine]!;
  if (start + 2 > max) return false;
  if (state.src.slice(start, start + 2) !== DISPLAY_MATH_MARKUP) return false;
  if (silent) return true;

  const firstRest = state.src.slice(start + 2, max);
  let content: string;
  let lastLine = startLine;

  if (firstRest.trimEnd().endsWith(DISPLAY_MATH_MARKUP)) {
    content = firstRest.trimEnd().slice(0, -2).trim();
  } else {
    const lines = [firstRest];
    let closed = false;
    let nextLine = startLine + 1;
    while (nextLine < endLine) {
      if (state.sCount[nextLine]! < state.blkIndent) break;
      const lineStart = state.bMarks[nextLine]! + state.tShift[nextLine]!;
      const lineEnd = state.eMarks[nextLine]!;
      const text = state.src.slice(lineStart, lineEnd);
      const trimmed = text.trimEnd();
      if (trimmed.endsWith(DISPLAY_MATH_MARKUP)) {
        lines.push(trimmed.slice(0, -2));
        closed = true;
        lastLine = nextLine;
        break;
      }
      lines.push(text);
      nextLine += 1;
    }
    if (!closed) return false;
    content = lines.join('\n').trim();
  }

  if (!content) return false;
  state.line = lastLine + 1;
  const token = state.push('math_block', 'math', 0);
  token.block = true;
  token.content = content;
  token.markup = DISPLAY_MATH_MARKUP;
  token.map = [startLine, state.line];
  return true;
};

function math(md: MarkdownIt): void {
  md.inline.ruler.before('escape', 'math_inline', mathInline);
  md.block.ruler.before('fence', 'math_block', mathBlock, {
    alt: ['paragraph', 'reference', 'blockquote', 'list'],
  });

  md.renderer.rules.math_inline = (tokens, idx) => renderMath(tokens[idx]?.content ?? '', false);
  md.renderer.rules.math_inline_display = (tokens, idx) =>
    renderMath(tokens[idx]?.content ?? '', true);
  md.renderer.rules.math_block = (tokens, idx) => {
    const html = renderMath(tokens[idx]?.content ?? '', true);
    return `<div class="math-block">${html}</div>\n`;
  };
}

function taskLists(md: MarkdownIt): void {
  md.core.ruler.after('inline', 'task-lists', (state) => {
    const tokens = state.tokens;
    for (let i = 2; i < tokens.length; i += 1) {
      const inline = tokens[i];
      const paragraphOpen = tokens[i - 1];
      const listItemOpen = tokens[i - 2];
      if (!inline || !paragraphOpen || !listItemOpen) continue;
      if (inline.type !== 'inline') continue;
      if (paragraphOpen.type !== 'paragraph_open' || listItemOpen.type !== 'list_item_open')
        continue;

      const first = inline.children?.[0];
      if (!first || first.type !== 'text') continue;

      const match = /^\[([ xX])\]\s+/.exec(first.content);
      if (!match) continue;

      first.content = first.content.slice(match[0].length);
      const checkbox = new state.Token('task_checkbox', 'input', 0);
      checkbox.meta = { checked: match[1] === 'x' || match[1] === 'X' };
      inline.children?.unshift(checkbox);
      listItemOpen.attrJoin('class', 'task-list-item');
    }
  });

  md.renderer.rules.task_checkbox = (tokens, idx) => {
    const checked = tokens[idx]?.meta?.checked ? ' checked' : '';
    return `<input type="checkbox" class="task-list-item-checkbox" disabled${checked}> `;
  };
}

type HighlightCode = (code: string, lang: string) => string;

function createRenderer(highlight?: HighlightCode): MarkdownIt {
  const md = new MarkdownIt({
    html: false,
    linkify: true,
    typographer: false,
  });
  md.use(taskLists);
  md.use(math);
  md.use(wikiLinks);

  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx];
    if (!token) return '';
    const info = token.info ? md.utils.unescapeAll(token.info).trim() : '';
    const language = info.split(/\s+/)[0] ?? '';
    const code = token.content;

    if (language === MERMAID_LANGUAGE) {
      return `<pre class="${MERMAID_LANGUAGE}">${md.utils.escapeHtml(code)}</pre>\n`;
    }

    const highlighted = highlight && language ? highlight(code, language) : '';
    if (highlighted) return `${highlighted}\n`;

    const className = language ? ` class="language-${md.utils.escapeHtml(language)}"` : '';
    return `<pre><code${className}>${md.utils.escapeHtml(code)}</code></pre>\n`;
  };

  return md;
}

const defaultRenderer = createRenderer();

export function renderMarkdown(md: string): string {
  return defaultRenderer.render(md);
}

export interface WikiLinkReference {
  target: string;
  alias?: string;
}

interface WikiToken {
  type: string;
  meta: unknown;
  children?: readonly WikiToken[] | null;
}

/**
 * Extracts the wiki links from markdown using the same parser and rules as the
 * renderer, so code spans/fences and escaped brackets are skipped identically.
 */
export function extractWikiLinks(markdown: string): WikiLinkReference[] {
  const tokens = defaultRenderer.parse(markdown, {}) as unknown as readonly WikiToken[];
  const links: WikiLinkReference[] = [];
  const visit = (list: readonly WikiToken[] | null | undefined): void => {
    if (!list) return;
    for (const token of list) {
      if (token.type === 'wiki_link') {
        const meta = token.meta as { target?: unknown; alias?: unknown } | null | undefined;
        if (typeof meta?.target === 'string' && meta.target !== '') {
          links.push(
            typeof meta.alias === 'string' && meta.alias !== ''
              ? { target: meta.target, alias: meta.alias }
              : { target: meta.target },
          );
        }
      }
      visit(token.children);
    }
  };
  visit(tokens);
  return links;
}

let highlighterPromise: Promise<Highlighter> | undefined;

function getHighlighter(): Promise<Highlighter> {
  highlighterPromise ??= createHighlighter({
    themes: [SHIKI_THEMES.light, SHIKI_THEMES.dark],
    langs: SHIKI_LANGUAGES,
  }).catch((error: unknown) => {
    highlighterPromise = undefined;
    throw error;
  });
  return highlighterPromise;
}

const highlightedRenderers: Partial<Record<MarkdownTheme, Promise<MarkdownIt>>> = {};

function getHighlightedRenderer(theme: MarkdownTheme): Promise<MarkdownIt> {
  const existing = highlightedRenderers[theme];
  if (existing) return existing;
  const renderer = getHighlighter()
    .then((highlighter) => {
      const loaded = new Set(highlighter.getLoadedLanguages());
      return createRenderer((code, lang) => {
        if (!loaded.has(lang)) return '';
        return highlighter.codeToHtml(code, {
          lang: lang as BundledLanguage,
          theme: SHIKI_THEMES[theme],
        });
      });
    })
    .catch((error: unknown) => {
      delete highlightedRenderers[theme];
      throw error;
    });
  highlightedRenderers[theme] = renderer;
  return renderer;
}

export async function renderMarkdownAsync(
  md: string,
  options?: { theme?: MarkdownTheme },
): Promise<string> {
  const renderer = await getHighlightedRenderer(options?.theme ?? 'light');
  return renderer.render(md);
}
