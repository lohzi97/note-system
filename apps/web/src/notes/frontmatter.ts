import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { randomUuid } from './ids';
import { stem } from './paths';

export interface ParsedDocument {
  frontmatter: Record<string, unknown>;
  body: string;
  hasFrontmatter: boolean;
}

const OPENING_DELIMITER = /^---[ \t]*\r?\n/;
const CLOSING_DELIMITER = /^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m;

const KEY_ORDER = ['id', 'title', 'created', 'updated', 'tags', 'source'];

/**
 * Splits a note file into frontmatter and markdown body, mirroring the server parser. A block
 * that is not a valid YAML mapping is treated as part of the body so the editor shows the raw
 * text instead of failing.
 */
export function parseDocument(text: string): ParsedDocument {
  const opening = OPENING_DELIMITER.exec(text);
  if (!opening) return { frontmatter: {}, body: text, hasFrontmatter: false };
  const rest = text.slice(opening[0].length);
  const closing = CLOSING_DELIMITER.exec(rest);
  if (!closing) return { frontmatter: {}, body: text, hasFrontmatter: false };
  const yamlText = rest.slice(0, closing.index);
  const body = rest.slice(closing.index + closing[0].length);
  let value: unknown;
  try {
    value = yamlText.trim() === '' ? {} : parseYaml(yamlText);
  } catch {
    return { frontmatter: {}, body: text, hasFrontmatter: false };
  }
  if (value === null || value === undefined) value = {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    return { frontmatter: {}, body: text, hasFrontmatter: false };
  }
  return { frontmatter: { ...(value as Record<string, unknown>) }, body, hasFrontmatter: true };
}

/** Serialises frontmatter + body, keeping unknown keys and preferring the standard key order. */
export function composeDocument(frontmatter: Record<string, unknown>, body: string): string {
  const keys = Object.keys(frontmatter);
  if (keys.length === 0) return body;
  const ordered: Record<string, unknown> = {};
  for (const key of KEY_ORDER) {
    if (key in frontmatter) ordered[key] = frontmatter[key];
  }
  for (const key of keys) {
    if (!(key in ordered)) ordered[key] = frontmatter[key];
  }
  const yamlText = stringifyYaml(ordered, { lineWidth: 0 });
  const block = yamlText.endsWith('\n') ? yamlText : `${yamlText}\n`;
  return `---\n${block}---\n${body}`;
}

/**
 * A fresh note document: id, title from the filename, created/updated timestamps and an optional
 * initial markdown body (used to seed a note from a template). Pass the same `id` that is given
 * to `engine.create` so the frontmatter id matches the note id.
 */
export function newNoteDocument(
  path: string,
  now: Date = new Date(),
  id: string = randomUuid(),
  body = '',
): string {
  const stamp = now.toISOString();
  return composeDocument({ id, title: stem(path), created: stamp, updated: stamp }, body);
}

function firstHeading(body: string): string | undefined {
  let fence: string | undefined;
  for (const line of body.split(/\r?\n/)) {
    const fenceMarker = /^\s*(```+|~~~+)/.exec(line);
    if (fenceMarker) {
      const marker = fenceMarker[1] ?? '';
      if (fence === undefined) fence = marker;
      else if (marker.startsWith(fence)) fence = undefined;
      continue;
    }
    if (fence !== undefined) continue;
    const match = /^#\s+(.+?)\s*#*\s*$/.exec(line);
    if (match?.[1]?.trim()) return match[1].trim();
  }
  return undefined;
}

/** Title precedence used by the server: frontmatter title, first H1, filename stem. */
export function deriveTitle(
  frontmatter: Record<string, unknown>,
  body: string,
  path: string,
): string {
  const title = frontmatter.title;
  if (typeof title === 'string' && title.trim() !== '') return title.trim();
  const heading = firstHeading(body);
  if (heading) return heading;
  return stem(path);
}

/** Title for a full note document (whole file text). */
export function documentTitle(content: string, path: string): string {
  const { frontmatter, body } = parseDocument(content);
  return deriveTitle(frontmatter, body, path);
}
