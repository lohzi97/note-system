import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { MouseEvent } from 'react';
import { renderMarkdownAsync, type MarkdownTheme } from '@notes/markdown';
import '@notes/markdown/katex.css';
import './markdown.css';
import type { WikiTarget } from '../links/resolve';
import { useThemeStore, type ResolvedTheme } from '../theme';
import { patchRenderedLinks } from './links';

const DEBOUNCE_MS = 150;

export interface MarkdownPreviewProps {
  markdown: string;
  basePath?: string;
  resolveAsset?: (vaultPath: string) => string | undefined;
  onAssetMissing?: (vaultPath: string) => void;
  onOpenNote?: (vaultPath: string) => void;
  /** Active notes that `[[wiki links]]` resolve against. */
  wikiTargets?: WikiTarget[];
  /** Called with the raw target when a missing `[[wiki link]]` is clicked. */
  onCreateNote?: (title: string) => void;
  className?: string;
}

export interface MarkdownPreviewHandle {
  /** Scroll the preview so that its content is at `fraction` (0..1) of its scroll range. */
  scrollToFraction: (fraction: number) => void;
}

type DiagramResult = { ok: true; svg: string } | { ok: false; message: string };

interface DiagramEntry {
  promise: Promise<DiagramResult>;
  result?: DiagramResult;
}

type DiagramCache = Map<string, DiagramEntry>;

type MermaidApi = (typeof import('mermaid'))['default'];

let mermaidPromise: Promise<MermaidApi> | undefined;

// Mermaid only has a light "neutral" and a dark theme; the OS/theme choice picks one.
const MERMAID_THEMES: Record<MarkdownTheme, 'neutral' | 'dark'> = {
  light: 'neutral',
  dark: 'dark',
};

function loadMermaid(): Promise<MermaidApi> {
  mermaidPromise ??= import('mermaid')
    .then(({ default: mermaid }) => mermaid)
    .catch((error: unknown) => {
      mermaidPromise = undefined;
      throw error;
    });
  return mermaidPromise;
}

// Mermaid measures labels against the live document, so each render is queued and runs
// in a hidden, attached host; only the resulting SVG markup is kept and cached per
// diagram source so unchanged diagrams do not re-render on every edit.
let mermaidQueue: Promise<unknown> = Promise.resolve();

async function renderDiagram(source: string, theme: MarkdownTheme): Promise<DiagramResult> {
  try {
    const mermaid = await loadMermaid();
    const task = mermaidQueue.then(async (): Promise<DiagramResult> => {
      const host = document.createElement('pre');
      host.className = 'mermaid';
      host.textContent = source;
      host.style.cssText = 'position:absolute;left:-10000px;top:0;visibility:hidden;';
      document.body.append(host);
      try {
        // initialize() is global state, so it runs inside the serialized queue right before
        // the diagram renders; a theme switch cannot race an in-flight render.
        mermaid.initialize({
          startOnLoad: false,
          theme: MERMAID_THEMES[theme],
          securityLevel: 'strict',
        });
        await mermaid.run({ nodes: [host] });
        return { ok: true, svg: host.innerHTML };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      } finally {
        host.remove();
      }
    });
    mermaidQueue = task.catch(() => undefined);
    return await task;
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function getDiagramEntry(cache: DiagramCache, source: string, theme: MarkdownTheme): DiagramEntry {
  // The rendered SVG depends on the theme, so the cache keys on both.
  const key = `${theme}\u0000${source}`;
  const existing = cache.get(key);
  if (existing) return existing;
  const entry: DiagramEntry = { promise: renderDiagram(source, theme) };
  void entry.promise.then((result) => {
    entry.result = result;
  });
  cache.set(key, entry);
  return entry;
}

function applyDiagramResult(node: HTMLElement, result: DiagramResult): void {
  if (result.ok) {
    node.innerHTML = result.svg;
    node.setAttribute('data-processed', 'true');
    return;
  }
  const error = document.createElement('pre');
  error.className = 'mermaid-error';
  error.textContent = `Mermaid error: ${result.message}`;
  node.replaceChildren(error);
  node.setAttribute('data-processed', 'error');
}

// Once processed, a mermaid node's text is replaced by SVG/error markup. Keep its source
// around (weakly) so a theme switch can re-hydrate the same node without losing the diagram.
const diagramSources = new WeakMap<HTMLElement, string>();

function hydrateDiagrams(
  container: HTMLElement,
  cache: DiagramCache,
  theme: MarkdownTheme,
  isCancelled: () => boolean,
): void {
  const nodes = container.querySelectorAll<HTMLElement>('.mermaid:not([data-processed])');
  for (const node of nodes) {
    let source = diagramSources.get(node);
    if (source === undefined) {
      source = node.textContent ?? '';
      diagramSources.set(node, source);
    }
    const entry = getDiagramEntry(cache, source, theme);
    if (entry.result) {
      applyDiagramResult(node, entry.result);
      continue;
    }
    void entry.promise.then((result) => {
      if (!isCancelled() && node.isConnected) applyDiagramResult(node, result);
    });
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export const MarkdownPreview = forwardRef<MarkdownPreviewHandle, MarkdownPreviewProps>(
  function MarkdownPreview(
    {
      markdown,
      basePath = '',
      resolveAsset,
      onAssetMissing,
      onOpenNote,
      wikiTargets,
      onCreateNote,
      className,
    },
    ref,
  ) {
    const rootRef = useRef<HTMLDivElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const diagramCacheRef = useRef<DiagramCache>(new Map());
    const reportedMissingRef = useRef<Set<string>>(new Set());
    const hasRenderedRef = useRef(false);
    const onAssetMissingRef = useRef(onAssetMissing);
    const onOpenNoteRef = useRef(onOpenNote);
    const onCreateNoteRef = useRef(onCreateNote);
    const resolvedTheme = useThemeStore((state) => state.resolvedTheme);
    const hydratedThemeRef = useRef<ResolvedTheme>(resolvedTheme);
    const [html, setHtml] = useState('');

    onAssetMissingRef.current = onAssetMissing;
    onOpenNoteRef.current = onOpenNote;
    onCreateNoteRef.current = onCreateNote;

    useImperativeHandle(
      ref,
      () => ({
        scrollToFraction: (fraction: number) => {
          const root = rootRef.current;
          if (!root) return;
          const clamped = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
          const max = root.scrollHeight - root.clientHeight;
          if (max > 0) root.scrollTop = clamped * max;
        },
      }),
      [],
    );

    useEffect(() => {
      let cancelled = false;
      const render = () => {
        renderMarkdownAsync(markdown, { theme: resolvedTheme }).then(
          (result) => {
            if (!cancelled) setHtml(result);
          },
          (error: unknown) => {
            if (cancelled) return;
            const message = error instanceof Error ? error.message : String(error);
            setHtml(
              `<pre class="markdown-error">${escapeHtml(`Preview failed: ${message}`)}</pre>`,
            );
          },
        );
      };
      if (!hasRenderedRef.current) {
        // The first render skips the debounce so opening Preview shows content at once;
        // the previous HTML stays on screen while a later render is debouncing/pending.
        hasRenderedRef.current = true;
        render();
        return () => {
          cancelled = true;
        };
      }
      const timer = window.setTimeout(render, DEBOUNCE_MS);
      return () => {
        cancelled = true;
        window.clearTimeout(timer);
      };
    }, [markdown, resolvedTheme]);

    // Link/asset patching and mermaid hydration both run against the rendered DOM.
    // Re-running on a changed `basePath` or `resolveAsset` identity updates the existing
    // DOM in place without re-rendering the markdown.
    useLayoutEffect(() => {
      const container = containerRef.current;
      if (!container) return;
      for (const image of container.querySelectorAll<HTMLImageElement>('img')) {
        if (!image.hasAttribute('loading')) image.setAttribute('loading', 'lazy');
        if (!image.hasAttribute('decoding')) image.setAttribute('decoding', 'async');
      }
      patchRenderedLinks(container, {
        basePath,
        resolveAsset,
        onAssetMissing: (vaultPath) => onAssetMissingRef.current?.(vaultPath),
        reportedMissing: reportedMissingRef.current,
        wikiTargets,
      });
      if (hydratedThemeRef.current !== resolvedTheme) {
        hydratedThemeRef.current = resolvedTheme;
        // Mermaid blocks are placeholders whose HTML is identical in both themes, so React
        // can leave the previous theme's processed SVG in place. Clearing the marker
        // re-hydrates every diagram from the theme-keyed cache.
        for (const node of container.querySelectorAll<HTMLElement>('.mermaid[data-processed]')) {
          node.removeAttribute('data-processed');
        }
      }
      let cancelled = false;
      hydrateDiagrams(container, diagramCacheRef.current, resolvedTheme, () => cancelled);
      return () => {
        cancelled = true;
      };
    }, [html, basePath, resolveAsset, resolvedTheme, wikiTargets]);

    const handleClick = (event: MouseEvent<HTMLDivElement>) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest('a');
      if (!anchor || !containerRef.current?.contains(anchor)) return;
      const notePath = anchor.dataset.notePath;
      if (notePath) {
        event.preventDefault();
        onOpenNoteRef.current?.(notePath);
        return;
      }
      if (!anchor.classList.contains('wiki-link')) return;
      // Unresolved wiki links are "create on click" when a handler is provided;
      // either way the `#wiki:` fragment must not navigate.
      event.preventDefault();
      if (anchor.classList.contains('wiki-link-missing')) {
        const wikiTarget = anchor.dataset.wikiTarget ?? '';
        if (wikiTarget !== '') onCreateNoteRef.current?.(wikiTarget);
      }
    };

    const rootClassName = `markdown-preview h-full min-h-0 w-full min-w-0 overflow-y-auto${
      className ? ` ${className}` : ''
    }`;

    return (
      <div ref={rootRef} className={rootClassName} onClick={handleClick}>
        <div
          ref={containerRef}
          className="markdown-body"
          // Safe: markdown-it runs with html: false, so raw HTML in notes is escaped;
          // KaTeX renders with throwOnError: false and mermaid uses securityLevel 'strict'.
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    );
  },
);
