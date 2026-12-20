import { extractWikiLinks } from '@notes/markdown';
import { normalizeWikiTarget, resolveWikiTarget, type WikiTarget } from './resolve';

/** Full content of one note, the input to the backlink index. */
export interface NoteContentEntry {
  path: string;
  content: string;
}

/** A note that links to the indexed target, optionally through an alias. */
export interface BacklinkRef {
  from: string;
  alias?: string;
}

/**
 * Normalised wiki-link target (as written in a note) mapped to the notes that
 * link to it. Targets may be paths, titles or basenames (`[[...]]` text).
 */
export type BacklinkIndex = ReadonlyMap<string, readonly BacklinkRef[]>;

interface SourceLink {
  key: string;
  alias?: string;
}

function collectSourceLinks(content: string): SourceLink[] {
  const links: SourceLink[] = [];
  const seen = new Set<string>();
  for (const link of extractWikiLinks(content)) {
    const key = normalizeWikiTarget(link.target);
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    links.push(link.alias ? { key, alias: link.alias } : { key });
  }
  return links;
}

function toRef(path: string, link: SourceLink): BacklinkRef {
  return link.alias ? { from: path, alias: link.alias } : { from: path };
}

export function buildBacklinkIndex(entries: readonly NoteContentEntry[]): BacklinkIndex {
  const index = new Map<string, BacklinkRef[]>();
  for (const entry of entries) {
    for (const link of collectSourceLinks(entry.content)) {
      const ref = toRef(entry.path, link);
      const refs = index.get(link.key);
      if (refs) refs.push(ref);
      else index.set(link.key, [ref]);
    }
  }
  return index;
}

/**
 * Store-friendly index that rescans only notes whose content changed. `sync`
 * returns the same index reference when nothing changed, so a React store or
 * selector can cheaply detect no-ops.
 */
export interface BacklinkIndexCache {
  sync(entries: readonly NoteContentEntry[]): BacklinkIndex;
}

interface IndexedSource {
  content: string;
  links: SourceLink[];
}

export function createBacklinkIndexCache(): BacklinkIndexCache {
  const sources = new Map<string, IndexedSource>();
  let current: BacklinkIndex = new Map();
  return {
    sync(entries) {
      let changed = false;
      const seen = new Set<string>();
      for (const entry of entries) {
        seen.add(entry.path);
        const existing = sources.get(entry.path);
        if (existing && existing.content === entry.content) continue;
        sources.set(entry.path, {
          content: entry.content,
          links: collectSourceLinks(entry.content),
        });
        changed = true;
      }
      for (const path of [...sources.keys()]) {
        if (seen.has(path)) continue;
        sources.delete(path);
        changed = true;
      }
      if (!changed) return current;

      const next = new Map<string, BacklinkRef[]>();
      for (const [path, source] of sources) {
        for (const link of source.links) {
          const ref = toRef(path, link);
          const refs = next.get(link.key);
          if (refs) refs.push(ref);
          else next.set(link.key, [ref]);
        }
      }
      current = next;
      return current;
    },
  };
}

/**
 * Notes linking to `notePath`: every indexed target is resolved with the same
 * precedence as the preview, and each linking note is listed once (first alias
 * wins) sorted by path.
 */
export function backlinksFor(
  notePath: string,
  index: BacklinkIndex,
  targets: readonly WikiTarget[],
): BacklinkRef[] {
  const wanted = notePath.normalize('NFC');
  const result: BacklinkRef[] = [];
  const seen = new Set<string>();
  for (const [target, refs] of index) {
    const resolved = resolveWikiTarget(target, targets);
    if (!resolved || resolved.path.normalize('NFC') !== wanted) continue;
    for (const ref of refs) {
      if (seen.has(ref.from)) continue;
      seen.add(ref.from);
      result.push(ref);
    }
  }
  result.sort((a, b) => a.from.localeCompare(b.from));
  return result;
}
