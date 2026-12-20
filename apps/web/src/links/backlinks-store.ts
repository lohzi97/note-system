import type { Note } from '@notes/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNotesStore } from '../notes/notes-store';
import { useAppContext } from '../state';
import { createBacklinkIndexCache, type BacklinkIndex, type NoteContentEntry } from './backlinks';

const RELOAD_DEBOUNCE_MS = 300;

function entriesFromNotes(notes: readonly Note[]): NoteContentEntry[] {
  const entries: NoteContentEntry[] = [];
  for (const note of notes) {
    if (note.deletedAt !== null) continue;
    entries.push({ path: note.path, content: note.content });
  }
  return entries;
}

/**
 * Reads full note contents from the NotesBackend (the store summaries do not carry
 * content) and maintains the backlink index. The first read is immediate; later
 * refreshes are debounced so a burst of edit/sync notifications costs one read.
 * The selected note's live content is overlaid on the loaded contents so links
 * being typed show up without waiting for persistence.
 */
export function useBacklinkIndex(): BacklinkIndex {
  const { store } = useAppContext();
  const summaries = useNotesStore((state) => state.summaries);
  const selectedNote = useNotesStore((state) => state.selectedNote);
  const [loaded, setLoaded] = useState<NoteContentEntry[]>([]);
  const [cache] = useState(createBacklinkIndexCache);
  const hasLoadedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const load = (): void => {
      void store.listAll().then(
        (notes) => {
          if (cancelled) return;
          hasLoadedRef.current = true;
          setLoaded(entriesFromNotes(notes));
        },
        () => {
          // Keep the previous index; the next store change triggers another read.
        },
      );
    };
    if (!hasLoadedRef.current) {
      load();
      return () => {
        cancelled = true;
      };
    }
    const timer = window.setTimeout(load, RELOAD_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [store, summaries]);

  const entries = useMemo(() => {
    if (!selectedNote || selectedNote.deletedAt !== null) return loaded;
    const live: NoteContentEntry = {
      path: selectedNote.path,
      content: selectedNote.content,
    };
    let replaced = false;
    const next = loaded.map((entry) => {
      if (entry.path !== live.path) return entry;
      replaced = true;
      return entry.content === live.content ? entry : live;
    });
    if (!replaced) next.push(live);
    return next;
  }, [loaded, selectedNote]);

  return useMemo(() => cache.sync(entries), [cache, entries]);
}
