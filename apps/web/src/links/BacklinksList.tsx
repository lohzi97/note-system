import { useMemo } from 'react';
import { stem, useNotesStore } from '../notes';
import { backlinksFor } from './backlinks';
import { useBacklinkIndex } from './backlinks-store';
import { wikiTargetsFromSummaries } from './resolve';

export interface BacklinksListProps {
  notePath: string;
  onOpenNote: (path: string) => void;
}

/**
 * Notes that link to `notePath` through a `[[wiki link]]`. Reads the notes store
 * for note metadata (title/path/id) and the shared backlink index for contents.
 */
export function BacklinksList({ notePath, onOpenNote }: BacklinksListProps) {
  const summaries = useNotesStore((state) => state.summaries);
  const targets = useMemo(() => wikiTargetsFromSummaries(summaries), [summaries]);
  const index = useBacklinkIndex();
  const backlinks = useMemo(
    () => (notePath === '' ? [] : backlinksFor(notePath, index, targets)),
    [notePath, index, targets],
  );
  const summaryByPath = useMemo(
    () => new Map(summaries.map((summary) => [summary.path, summary])),
    [summaries],
  );

  return (
    <section
      data-testid="backlinks-list"
      aria-label="Backlinks"
      className="flex min-w-0 flex-col gap-1.5"
    >
      <h3 className="m-0 text-xs font-semibold tracking-wide text-fg-muted uppercase">
        Backlinks ({backlinks.length})
      </h3>
      {backlinks.length === 0 ? (
        <p data-testid="backlinks-empty" className="m-0 text-[13px] leading-5 text-fg-muted">
          No backlinks yet
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {backlinks.map((link) => {
            const summary = summaryByPath.get(link.from);
            const title = summary && summary.title.trim() !== '' ? summary.title : stem(link.from);
            const key = summary?.id ?? link.from;
            return (
              <li key={link.from} className="min-w-0">
                <button
                  type="button"
                  data-testid={`backlink-${key}`}
                  onClick={() => onOpenNote(link.from)}
                  className="flex h-11 w-full min-w-0 items-center rounded-lg border border-line bg-raised px-3 text-left transition-colors hover:bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <span className="flex min-w-0 flex-1 flex-col justify-center">
                    <span className="truncate text-[13px] leading-4 font-medium text-fg">
                      {title}
                    </span>
                    <span className="truncate text-[11px] leading-[14px] text-fg-muted">
                      {link.from}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
