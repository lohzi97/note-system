import path from 'node:path';

const ID_SUFFIX_RE = /^(.*) ([0-9a-f]{32})$/i;
const ILLEGAL_FILENAME_CHARS = /[/\\:*?"<>|]/g;
const MAX_NAME_LENGTH = 200;

export interface FilenameParts {
  title: string;
  id: string | null;
}

export function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/** Splits the Notion "<Title> <32-hex-id>.md" filename convention. */
export function parseSourceFilename(relPath: string): FilenameParts {
  const base = path.posix.basename(relPath);
  const stem = base.toLowerCase().endsWith('.md') ? base.slice(0, -3) : base;
  const match = ID_SUFFIX_RE.exec(stem);
  if (match) {
    return { title: (match[1] ?? '').trim(), id: (match[2] ?? '').toLowerCase() };
  }
  return { title: stem.trim(), id: null };
}

export function sanitiseTitle(title: string): string {
  const cleaned = title.replace(ILLEGAL_FILENAME_CHARS, '-').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= MAX_NAME_LENGTH) return cleaned;
  return cleaned.slice(0, MAX_NAME_LENGTH).trim();
}

export function isUntitledTitle(title: string): boolean {
  return title.trim().toLowerCase() === 'untitled';
}

export function untitledName(id: string | null): string {
  return id === null ? 'Untitled' : `Untitled ${id.slice(0, 8)}`;
}

export interface PagePathInput {
  sourceRel: string;
  title: string;
  id: string | null;
}

export interface UntitledRename {
  page: string;
  to: string;
}

export interface CollisionEntry {
  source: string;
  output: string;
}

export interface Collision {
  dir: string;
  title: string;
  pages: CollisionEntry[];
}

export interface OutputPlan {
  /** source relative path -> output relative path (POSIX) */
  outputs: Map<string, string>;
  untitledRenames: UntitledRename[];
  collisions: Collision[];
}

function groupKey(dir: string, name: string): string {
  return `${dir}\u0000${name}`;
}

/**
 * Derives the output path for every page. Pages are processed in source-path order: the first
 * page claiming a name keeps it, later pages in the same folder keep their full Notion id suffix
 * (or a numeric suffix when they have no id).
 */
export function planOutputs(pages: PagePathInput[]): OutputPlan {
  const sorted = [...pages].sort((left, right) => compareStrings(left.sourceRel, right.sourceRel));

  const baseNames = new Map<string, string>();
  const untitledFlags = new Map<string, boolean>();
  const sanitisedTitles = new Map<string, string>();

  for (const page of sorted) {
    const sanitised = sanitiseTitle(page.title);
    sanitisedTitles.set(page.sourceRel, sanitised);
    if (sanitised.length === 0 || isUntitledTitle(sanitised)) {
      untitledFlags.set(page.sourceRel, true);
      baseNames.set(page.sourceRel, untitledName(page.id));
    } else {
      untitledFlags.set(page.sourceRel, false);
      baseNames.set(page.sourceRel, sanitised);
    }
  }

  const counts = new Map<string, number>();
  for (const page of sorted) {
    const dir = path.posix.dirname(page.sourceRel);
    const base = baseNames.get(page.sourceRel) ?? '';
    const key = groupKey(dir, base);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const used = new Set<string>();
  const finalNames = new Map<string, string>();
  const outputs = new Map<string, string>();
  const untitledRenames: UntitledRename[] = [];

  for (const page of sorted) {
    const dir = path.posix.dirname(page.sourceRel);
    const base = baseNames.get(page.sourceRel) ?? '';
    let candidate = base;

    if (used.has(groupKey(dir, candidate))) {
      if (page.id !== null) {
        const withId = `${base} ${page.id}`;
        if (!used.has(groupKey(dir, withId))) candidate = withId;
      }
      if (used.has(groupKey(dir, candidate))) {
        let counter = 2;
        let fallback = `${base} (${counter})`;
        while (used.has(groupKey(dir, fallback))) {
          counter += 1;
          fallback = `${base} (${counter})`;
        }
        candidate = fallback;
      }
    }

    used.add(groupKey(dir, candidate));
    finalNames.set(page.sourceRel, candidate);
    const outputRel = dir === '.' ? `${candidate}.md` : `${dir}/${candidate}.md`;
    outputs.set(page.sourceRel, outputRel);

    const sanitised = sanitisedTitles.get(page.sourceRel) ?? '';
    if (untitledFlags.get(page.sourceRel) === true && candidate !== sanitised) {
      untitledRenames.push({ page: page.sourceRel, to: `${candidate}.md` });
    }
  }

  const collisionGroups = new Map<string, Collision>();
  for (const page of sorted) {
    const dir = path.posix.dirname(page.sourceRel);
    const base = baseNames.get(page.sourceRel) ?? '';
    const key = groupKey(dir, base);
    if ((counts.get(key) ?? 0) <= 1) continue;
    let group = collisionGroups.get(key);
    if (!group) {
      group = { dir, title: base, pages: [] };
      collisionGroups.set(key, group);
    }
    group.pages.push({
      source: page.sourceRel,
      output: outputs.get(page.sourceRel) ?? finalNames.get(page.sourceRel) ?? '',
    });
  }

  return { outputs, untitledRenames, collisions: [...collisionGroups.values()] };
}
