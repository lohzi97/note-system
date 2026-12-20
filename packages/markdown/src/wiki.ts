import type MarkdownIt from 'markdown-it';
import type { RuleInline } from 'markdown-it/lib/parser_inline.mjs';

/**
 * Wiki links: `[[Target]]`, `[[Target|alias]]`, `[[folder/Target]]` and
 * `[[folder/Target|alias]]`. Rendered as an anchor carrying the raw target in
 * `data-wiki-target`; resolution against the vault happens in the web app.
 */
export interface WikiLinkMeta {
  target: string;
  alias?: string;
}

const OPEN_BRACKET = 0x5b; // [
const CLOSE_BRACKET = 0x5d; // ]
const NEWLINE = 0x0a;

/** Parses the text between `[[` and `]]`; returns null when the target is empty. */
export function parseWikiLinkContent(content: string): WikiLinkMeta | null {
  const pipe = content.indexOf('|');
  const rawTarget = pipe === -1 ? content : content.slice(0, pipe);
  const target = rawTarget.trim();
  if (target === '') return null;
  const rawAlias = pipe === -1 ? '' : content.slice(pipe + 1).trim();
  return rawAlias === '' ? { target } : { target, alias: rawAlias };
}

const wikiInline: RuleInline = (state, silent) => {
  const src = state.src;
  const start = state.pos;
  if (start + 2 > state.posMax) return false;
  if (src.charCodeAt(start) !== OPEN_BRACKET || src.charCodeAt(start + 1) !== OPEN_BRACKET) {
    return false;
  }

  let close = -1;
  for (let pos = start + 2; pos < state.posMax; pos += 1) {
    const code = src.charCodeAt(pos);
    // Wiki links are single-line, single-bracket pairs; anything else stays literal.
    if (code === NEWLINE || code === OPEN_BRACKET) return false;
    if (code === CLOSE_BRACKET) {
      if (src.charCodeAt(pos + 1) === CLOSE_BRACKET) {
        close = pos;
        break;
      }
      return false;
    }
  }
  if (close < 0) return false;

  const parsed = parseWikiLinkContent(src.slice(start + 2, close));
  if (!parsed) return false;

  if (!silent) {
    const token = state.push('wiki_link', 'a', 0);
    token.meta = parsed satisfies WikiLinkMeta;
    token.markup = '[[';
    token.content = parsed.alias ?? parsed.target;
  }
  state.pos = close + 2;
  return true;
};

export function wikiLinks(md: MarkdownIt): void {
  // Registered before `escape` so the backticks rule (and fences/blocks) still
  // consume code verbatim, while `\[\[` is turned into literal text by `escape`.
  md.inline.ruler.before('escape', 'wiki_link', wikiInline);

  md.renderer.rules.wiki_link = (tokens, idx) => {
    const meta = tokens[idx]?.meta as WikiLinkMeta | null | undefined;
    const target = meta?.target ?? '';
    const text = meta?.alias ?? target;
    const href = `#wiki:${encodeURIComponent(target)}`;
    return `<a class="wiki-link" data-wiki-target="${md.utils.escapeHtml(target)}" href="${href}">${md.utils.escapeHtml(text)}</a>`;
  };
}
