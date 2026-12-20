import { isRelativeTarget, resolveRelativeLink } from '@notes/markdown';
import { resolveWikiTarget, type WikiTarget } from '../links/resolve';

export interface PatchLinksOptions {
  /** Folder of the current note inside the vault (`""` for the root). */
  basePath: string;
  resolveAsset: ((vaultPath: string) => string | undefined) | undefined;
  onAssetMissing: ((vaultPath: string) => void) | undefined;
  /** Vault paths already reported through `onAssetMissing` for this preview. */
  reportedMissing: Set<string>;
  /** Active notes that `[[wiki links]]` resolve against; missing targets get a class. */
  wikiTargets?: readonly WikiTarget[] | undefined;
}

export function isNotePath(vaultPath: string): boolean {
  return vaultPath.toLowerCase().endsWith('.md');
}

/**
 * Rewrite links and images in freshly rendered preview HTML:
 *
 * - `img[src]` with a relative target resolves to a vault path; when
 *   `resolveAsset` returns a displayable URL the `src` is replaced and the raw
 *   markdown target is kept in `data-original-src` so the patch can be re-run
 *   whenever `resolveAsset` changes. A path with no URL is reported once through
 *   `onAssetMissing` and the original `src` is left alone.
 * - `a[href]` with a relative target: `.md` notes are marked with
 *   `data-note-path` for the click handler; other files (pdf, …) are treated like
 *   images. External `http(s)` links open in a new tab; `mailto:` and other
 *   schemes are untouched.
 * - `a.wiki-link`: the raw `data-wiki-target` resolves against `wikiTargets`;
 *   resolved links are marked with `data-note-path`, unresolved ones get
 *   `wiki-link-missing` (dashed underline) so the click handler can create them.
 *
 * Idempotent: running it again over the same DOM recomputes everything from the
 * original target, so changed `basePath`/`resolveAsset` values are picked up.
 */
export function patchRenderedLinks(root: HTMLElement, options: PatchLinksOptions): void {
  const { basePath, resolveAsset, onAssetMissing, reportedMissing, wikiTargets } = options;

  const reportMissing = (vaultPath: string): void => {
    if (reportedMissing.has(vaultPath)) return;
    reportedMissing.add(vaultPath);
    onAssetMissing?.(vaultPath);
  };

  for (const anchor of root.querySelectorAll<HTMLAnchorElement>('a.wiki-link')) {
    const resolved = resolveWikiTarget(anchor.dataset.wikiTarget ?? '', wikiTargets ?? []);
    if (resolved) {
      anchor.dataset.notePath = resolved.path;
      anchor.classList.remove('wiki-link-missing');
    } else {
      delete anchor.dataset.notePath;
      anchor.classList.add('wiki-link-missing');
    }
  }

  for (const image of root.querySelectorAll<HTMLImageElement>('img[src]')) {
    const original = image.dataset.originalSrc ?? image.getAttribute('src') ?? '';
    if (!isRelativeTarget(original)) continue;
    const vaultPath = resolveRelativeLink(basePath, original);
    if (!vaultPath) continue;
    if (!resolveAsset) continue;
    const url = resolveAsset(vaultPath);
    if (url !== undefined) {
      image.dataset.originalSrc = original;
      image.setAttribute('src', url);
    } else {
      reportMissing(vaultPath);
    }
  }

  for (const anchor of root.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const href = anchor.getAttribute('href') ?? '';
    if (/^https?:\/\//i.test(href) || href.startsWith('//')) {
      anchor.setAttribute('target', '_blank');
      anchor.setAttribute('rel', 'noopener');
      continue;
    }
    const original = anchor.dataset.originalHref ?? href;
    if (!isRelativeTarget(original)) continue;
    const vaultPath = resolveRelativeLink(basePath, original);
    if (!vaultPath) continue;
    if (isNotePath(vaultPath)) {
      anchor.dataset.notePath = vaultPath;
      continue;
    }
    delete anchor.dataset.notePath;
    if (!resolveAsset) continue;
    const url = resolveAsset(vaultPath);
    if (url !== undefined) {
      anchor.dataset.originalHref = original;
      anchor.setAttribute('href', url);
    } else {
      reportMissing(vaultPath);
    }
  }
}
