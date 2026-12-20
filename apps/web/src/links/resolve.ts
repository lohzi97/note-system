import type { NoteSummary } from '@notes/protocol';
import { stem } from '../notes/paths';

/** A note that a wiki link can resolve to. */
export interface WikiTarget {
  path: string;
  title: string;
}

/** One entry in the editor's `[[` autocomplete list. */
export interface WikiCompletion {
  label: string;
  path: string;
}

/** Canonical form of a wiki-link target as written in markdown. */
export function normalizeWikiTarget(target: string): string {
  return target
    .normalize('NFC')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/');
}

function stripMarkdownExtension(path: string): string {
  return path.toLowerCase().endsWith('.md') ? path.slice(0, -3) : path;
}

/** Filename without folders and without the `.md` extension. */
export function wikiTargetBasename(path: string): string {
  const slash = path.lastIndexOf('/');
  const name = slash === -1 ? path : path.slice(slash + 1);
  return stripMarkdownExtension(name);
}

function isEarlierPath(candidate: WikiTarget, current: WikiTarget | undefined): boolean {
  return current === undefined || candidate.path.localeCompare(current.path) < 0;
}

/**
 * Resolve a wiki-link target against the current note list, using the same
 * precedence as the preview:
 *
 * 1. exact vault path (with or without `.md`),
 * 2. case-insensitive title,
 * 3. case-insensitive basename.
 *
 * Ambiguous matches resolve to the lexicographically first path so preview and
 * backlinks agree.
 */
export function resolveWikiTarget(
  target: string,
  targets: readonly WikiTarget[],
): WikiTarget | undefined {
  const raw = normalizeWikiTarget(target);
  if (raw === '') return undefined;

  const pathKey = stripMarkdownExtension(raw.replace(/^\.\//, '').replace(/^\/+/, ''));
  let exact: WikiTarget | undefined;
  for (const item of targets) {
    const itemPath = stripMarkdownExtension(item.path.normalize('NFC'));
    if (itemPath === pathKey && isEarlierPath(item, exact)) exact = item;
  }
  if (exact) return exact;

  const lowered = raw.toLowerCase();
  let byTitle: WikiTarget | undefined;
  for (const item of targets) {
    if (item.title.trim().toLowerCase() === lowered && isEarlierPath(item, byTitle)) {
      byTitle = item;
    }
  }
  if (byTitle) return byTitle;

  const targetBasename = wikiTargetBasename(raw).toLowerCase();
  if (targetBasename === '') return undefined;
  let byBasename: WikiTarget | undefined;
  for (const item of targets) {
    if (wikiTargetBasename(item.path).toLowerCase() !== targetBasename) continue;
    if (isEarlierPath(item, byBasename)) byBasename = item;
  }
  return byBasename;
}

type SummaryForWiki = Pick<NoteSummary, 'path' | 'title' | 'deletedAt'>;

/** Active (non-trashed) summaries as wiki resolution targets, sorted by path. */
export function wikiTargetsFromSummaries(summaries: readonly SummaryForWiki[]): WikiTarget[] {
  const targets: WikiTarget[] = [];
  for (const summary of summaries) {
    if (summary.deletedAt !== null) continue;
    targets.push({
      path: summary.path,
      title: summary.title.trim() !== '' ? summary.title : stem(summary.path),
    });
  }
  targets.sort((a, b) => a.path.localeCompare(b.path));
  return targets;
}

/** Autocomplete entries (title as label, vault path as detail) for wiki links. */
export function wikiCompletionsFromTargets(targets: readonly WikiTarget[]): WikiCompletion[] {
  return targets
    .map((target) => ({
      label: target.title.trim() !== '' ? target.title : stem(target.path),
      path: target.path,
    }))
    .sort((a, b) => a.label.localeCompare(b.label) || a.path.localeCompare(b.path));
}

export function wikiCompletionsFromSummaries(
  summaries: readonly SummaryForWiki[],
): WikiCompletion[] {
  return wikiCompletionsFromTargets(wikiTargetsFromSummaries(summaries));
}
