import type { Note, NoteSummary } from '@notes/protocol';
import { parseDocument } from './frontmatter';
import { joinVaultPath } from './paths';

/** Folder segment (at any depth) that marks a note as a template. */
export const TEMPLATES_DIR = '_templates';

/** True when any segment of the vault path is the templates folder. */
export function isTemplatePath(path: string): boolean {
  return path.split('/').includes(TEMPLATES_DIR);
}

/**
 * Owner folder of a template: the vault folder prefix before the first `_templates` segment
 * (`''` for vault-root templates). Non-template paths have no owner and return `''`.
 */
export function templateOwner(path: string): string {
  const segments = path.split('/');
  const index = segments.indexOf(TEMPLATES_DIR);
  return index <= 0 ? '' : segments.slice(0, index).join('/');
}

/** The templates folder for `folder`; a folder already inside `_templates` is returned as is. */
export function templatesDirFor(folder: string): string {
  const normalized = folder
    .split('/')
    .filter((segment) => segment !== '')
    .join('/');
  if (isTemplatePath(normalized)) return normalized;
  return joinVaultPath(normalized, TEMPLATES_DIR);
}

/** `folder`, its nearest ancestor, …, the vault root, in resolution order. */
function ownerChain(folder: string): string[] {
  const segments = folder.split('/').filter((segment) => segment !== '');
  const chain: string[] = [];
  for (let length = segments.length; length >= 0; length -= 1) {
    chain.push(segments.slice(0, length).join('/'));
  }
  return chain;
}

/**
 * Active templates that apply to notes in `folder`: templates owned by the folder first, then by
 * its nearest ancestor, up to the vault root; each owner group is sorted by title.
 */
export function templatesForFolder(notes: NoteSummary[], folder: string): NoteSummary[] {
  const templates = notes.filter((note) => note.deletedAt === null && isTemplatePath(note.path));
  const result: NoteSummary[] = [];
  for (const owner of ownerChain(folder)) {
    const group = templates
      .filter((note) => templateOwner(note.path) === owner)
      .sort(
        (a, b) =>
          a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) ||
          a.path.localeCompare(b.path),
      );
    result.push(...group);
  }
  return result;
}

/**
 * Default template for `folder`: walks the folder and its ancestors using `defaults` (owner folder
 * -> template id) and returns the first referenced summary that still exists and is active.
 */
export function defaultTemplateFor(
  notes: NoteSummary[],
  defaults: Record<string, string>,
  folder: string,
): NoteSummary | null {
  for (const owner of ownerChain(folder)) {
    const id = defaults[owner];
    if (id === undefined) continue;
    const summary = notes.find(
      (note) => note.id === id && note.deletedAt === null && isTemplatePath(note.path),
    );
    if (summary) return summary;
  }
  return null;
}

/** True when the document's frontmatter marks it as the default template of its owner folder. */
export function isDefaultTemplate(content: string): boolean {
  return parseDocument(content).frontmatter.default === true;
}

/** Template content that gets copied into a note: the markdown body without frontmatter. */
export function templateBody(content: string): string {
  return parseDocument(content).body;
}

/**
 * Incrementally updates the owner -> default-template map for a single note: an active template
 * with `default: true` becomes the default of its owner folder; any other note stops being the
 * default. Returns the same object when nothing changed.
 */
export function nextTemplateDefaults(
  defaults: Record<string, string>,
  note: Note | null | undefined,
): Record<string, string> {
  if (
    note &&
    note.deletedAt === null &&
    isTemplatePath(note.path) &&
    isDefaultTemplate(note.content)
  ) {
    const owner = templateOwner(note.path);
    const stale = Object.keys(defaults).some((key) => key !== owner && defaults[key] === note.id);
    if (defaults[owner] === note.id && !stale) return defaults;
    const next: Record<string, string> = {};
    for (const [key, value] of Object.entries(defaults)) {
      if (value !== note.id) next[key] = value;
    }
    next[owner] = note.id;
    return next;
  }
  const id = note?.id;
  if (id === undefined) return defaults;
  let changed = false;
  const next: Record<string, string> = {};
  for (const [owner, value] of Object.entries(defaults)) {
    if (value === id) changed = true;
    else next[owner] = value;
  }
  return changed ? next : defaults;
}
