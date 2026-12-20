export { BacklinksList } from './BacklinksList';
export type { BacklinksListProps } from './BacklinksList';
export { backlinksFor, buildBacklinkIndex, createBacklinkIndexCache } from './backlinks';
export type { BacklinkIndex, BacklinkIndexCache, BacklinkRef, NoteContentEntry } from './backlinks';
export { useBacklinkIndex } from './backlinks-store';
export {
  normalizeWikiTarget,
  resolveWikiTarget,
  wikiCompletionsFromSummaries,
  wikiCompletionsFromTargets,
  wikiTargetBasename,
  wikiTargetsFromSummaries,
} from './resolve';
export type { WikiCompletion, WikiTarget } from './resolve';
export { useWikiCompletions, useWikiTargets } from './use-wiki';
