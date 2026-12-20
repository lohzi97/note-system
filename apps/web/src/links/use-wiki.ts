import { useMemo } from 'react';
import { useNotesStore } from '../notes/notes-store';
import {
  wikiCompletionsFromTargets,
  wikiTargetsFromSummaries,
  type WikiCompletion,
  type WikiTarget,
} from './resolve';

/** Active notes as preview resolution targets, memoised on the notes summaries. */
export function useWikiTargets(): WikiTarget[] {
  const summaries = useNotesStore((state) => state.summaries);
  return useMemo(() => wikiTargetsFromSummaries(summaries), [summaries]);
}

/** Editor autocomplete entries for `[[wiki links]]`, memoised on the notes summaries. */
export function useWikiCompletions(): WikiCompletion[] {
  const targets = useWikiTargets();
  return useMemo(() => wikiCompletionsFromTargets(targets), [targets]);
}
