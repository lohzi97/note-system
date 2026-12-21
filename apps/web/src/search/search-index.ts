import MiniSearch from 'minisearch';
import type { Note } from '@notes/protocol';
import { parseDocument } from '../notes/frontmatter';
import { isTemplatePath } from '../notes/templates';

interface SearchDocument {
  id: string;
  title: string;
  body: string;
  path: string;
}

/** MiniSearch index over note titles and markdown bodies, updated incrementally. */
export class NoteSearchIndex {
  readonly #index: MiniSearch<SearchDocument>;
  readonly #docs = new Map<string, SearchDocument>();

  constructor() {
    this.#index = new MiniSearch<SearchDocument>({
      fields: ['title', 'body'],
      storeFields: ['title', 'path'],
      idField: 'id',
      searchOptions: { boost: { title: 2 }, prefix: true, fuzzy: 0.2 },
    });
  }

  get size(): number {
    return this.#docs.size;
  }

  /** Adds or replaces a single document (cheap no-op when nothing changed). */
  update(id: string, title: string, body: string, path: string): void {
    if (isTemplatePath(path)) {
      this.remove(id);
      return;
    }
    const existing = this.#docs.get(id);
    if (existing && existing.title === title && existing.body === body && existing.path === path) {
      return;
    }
    if (existing) this.remove(id);
    const doc: SearchDocument = { id, title, body, path };
    this.#docs.set(id, doc);
    this.#index.add(doc);
  }

  /** Removes a document (also called for tombstones). */
  remove(id: string): void {
    const doc = this.#docs.get(id);
    if (!doc) return;
    this.#index.remove(doc);
    this.#docs.delete(id);
  }

  /** Brings the index in sync with the given notes, touching only changed documents. */
  sync(notes: Note[]): void {
    const seen = new Set<string>();
    for (const note of notes) {
      seen.add(note.id);
      if (note.deletedAt !== null) {
        this.remove(note.id);
        continue;
      }
      if (isTemplatePath(note.path)) {
        this.remove(note.id);
        continue;
      }
      const { frontmatter, body } = parseDocument(note.content);
      const title =
        typeof frontmatter.title === 'string' && frontmatter.title.trim() !== ''
          ? frontmatter.title.trim()
          : note.title;
      this.update(note.id, title, body, note.path);
    }
    for (const id of [...this.#docs.keys()]) {
      if (!seen.has(id)) this.remove(id);
    }
  }

  /** Returns matching note ids ordered by relevance. */
  search(query: string): string[] {
    const trimmed = query.trim();
    if (trimmed === '') return [];
    try {
      return this.#index.search(trimmed).map((result) => String(result.id));
    } catch {
      return [];
    }
  }
}
