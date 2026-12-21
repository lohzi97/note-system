import type { NoteSummary } from '@notes/protocol';
import { dirname } from './paths';
import { TEMPLATES_DIR, isTemplatePath } from './templates';

export interface FolderNode {
  path: string;
  name: string;
  /** Active notes in this folder and its descendants. */
  count: number;
  folders: FolderNode[];
}

interface MutableFolder {
  path: string;
  name: string;
  count: number;
  folders: Map<string, MutableFolder>;
}

/**
 * Builds the folder tree implied by note paths, counting active notes in each subtree. Template
 * notes are only counted on their `_templates` folder node and the nodes below it, so the owner
 * folder and its ancestors do not include them in their counts.
 */
export function buildFolderTree(summaries: NoteSummary[]): FolderNode[] {
  const roots = new Map<string, MutableFolder>();
  for (const summary of summaries) {
    if (summary.deletedAt !== null) continue;
    const folder = dirname(summary.path);
    if (folder === '') continue;
    let level = roots;
    let currentPath = '';
    let counting = !isTemplatePath(summary.path);
    for (const segment of folder.split('/')) {
      currentPath = currentPath === '' ? segment : `${currentPath}/${segment}`;
      let node = level.get(segment);
      if (!node) {
        node = { path: currentPath, name: segment, count: 0, folders: new Map() };
        level.set(segment, node);
      }
      if (segment === TEMPLATES_DIR) counting = true;
      if (counting) node.count += 1;
      level = node.folders;
    }
  }
  const toList = (level: Map<string, MutableFolder>): FolderNode[] =>
    [...level.values()]
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
      .map((node) => ({
        path: node.path,
        name: node.name,
        count: node.count,
        folders: toList(node.folders),
      }));
  return toList(roots);
}

export interface NoteFilterOptions {
  /** Vault folder ('' = all notes). Notes in subfolders are included. */
  folder: string;
  /** Search result ids in relevance order, or null when no search is active. */
  searchIds: string[] | null;
}

/**
 * Active notes for the notes view, filtered by folder or search and sorted for display.
 * Template notes stay hidden unless the selected folder is itself inside a `_templates` folder.
 */
export function visibleNotes(summaries: NoteSummary[], options: NoteFilterOptions): NoteSummary[] {
  const showTemplates = isTemplatePath(options.folder);
  const active = summaries.filter(
    (note) => note.deletedAt === null && (showTemplates || !isTemplatePath(note.path)),
  );
  if (options.searchIds !== null) {
    const byId = new Map(active.map((note) => [note.id, note]));
    return options.searchIds
      .map((id) => byId.get(id))
      .filter((note): note is NoteSummary => note !== undefined);
  }
  const scoped =
    options.folder === ''
      ? active
      : active.filter((note) => note.path.startsWith(`${options.folder}/`));
  return [...scoped].sort(
    (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.path.localeCompare(b.path),
  );
}

/** Tombstoned notes for the trash view, most recently deleted first. */
export function trashedNotes(summaries: NoteSummary[]): NoteSummary[] {
  return summaries
    .filter((note) => note.deletedAt !== null)
    .sort(
      (a, b) =>
        (b.deletedAt ?? '').localeCompare(a.deletedAt ?? '') || a.path.localeCompare(b.path),
    );
}
