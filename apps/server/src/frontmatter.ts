import { posix } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { z } from 'zod';

export class FrontmatterError extends Error {}

export interface ParsedNote {
  /** All frontmatter keys, including unknown ones, preserved for rewriting. */
  frontmatter: Record<string, unknown>;
  /** Markdown body with the frontmatter block removed. */
  body: string;
  hasFrontmatter: boolean;
}

const OPENING_DELIMITER = /^---[ \t]*\r?\n/;
const CLOSING_DELIMITER = /^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m;
const UUID_SCHEMA = z.uuid();

/**
 * Splits a note file into frontmatter and body. Throws FrontmatterError when a delimited block is
 * present but is not valid YAML or not a mapping, so callers never overwrite a file they could not
 * understand.
 */
export function parseNote(text: string): ParsedNote {
  const open = OPENING_DELIMITER.exec(text);
  if (!open) return { frontmatter: {}, body: text, hasFrontmatter: false };

  const rest = text.slice(open[0].length);
  const close = CLOSING_DELIMITER.exec(rest);
  if (!close) return { frontmatter: {}, body: text, hasFrontmatter: false };

  const yamlText = rest.slice(0, close.index);
  const body = rest.slice(close.index + close[0].length);
  let value: unknown;
  try {
    value = yamlText.trim() === '' ? {} : parseYaml(yamlText);
  } catch (error) {
    throw new FrontmatterError(
      `invalid YAML frontmatter: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (value === null || value === undefined) value = {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new FrontmatterError('frontmatter must be a YAML mapping');
  }
  return { frontmatter: { ...(value as Record<string, unknown>) }, body, hasFrontmatter: true };
}

export function serializeNote(frontmatter: Record<string, unknown>, body: string): string {
  if (Object.keys(frontmatter).length === 0) return body;
  const yamlText = stringifyYaml(frontmatter, { lineWidth: 0 });
  return `---\n${yamlText.endsWith('\n') ? yamlText : `${yamlText}\n`}---\n${body}`;
}

/** Returns the frontmatter id when it is a valid uuid; missing or malformed ids yield undefined. */
export function frontmatterId(frontmatter: Record<string, unknown>): string | undefined {
  const value = frontmatter.id;
  return typeof value === 'string' && UUID_SCHEMA.safeParse(value).success ? value : undefined;
}

/** Serialises the note with the given id in frontmatter, keeping every other key. */
export function withFrontmatterId(
  frontmatter: Record<string, unknown>,
  body: string,
  id: string,
): string {
  const next: Record<string, unknown> =
    'id' in frontmatter ? { ...frontmatter, id } : { id, ...frontmatter };
  return serializeNote(next, body);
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

/** Title precedence: frontmatter title, first level-1 heading, filename without `.md`. */
export function deriveTitle(
  frontmatter: Record<string, unknown>,
  body: string,
  relativePath: string,
): string {
  const title = frontmatter.title;
  if (typeof title === 'string' && title.trim() !== '') return title.trim();
  const heading = firstHeading(body);
  if (heading) return heading;
  const basename = posix.basename(relativePath);
  return basename.toLowerCase().endsWith('.md') ? basename.slice(0, -3) : basename;
}

/** Normalises a frontmatter timestamp to an ISO 8601 instant; invalid/missing values yield undefined. */
export function parseTimestamp(value: unknown): string | undefined {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export function deriveTags(frontmatter: Record<string, unknown>): string[] {
  const tags = frontmatter.tags;
  if (!Array.isArray(tags)) return [];
  return tags.filter((tag): tag is string => typeof tag === 'string');
}
