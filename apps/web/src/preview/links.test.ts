import { describe, expect, it, vi } from 'vitest';
import { patchRenderedLinks } from './links';

function render(html: string): HTMLDivElement {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
}

describe('patchRenderedLinks', () => {
  it('patches nested images and keeps the original target', () => {
    const root = render('<img src="My%20Image.png?v=3">');
    const resolveAsset = vi.fn((vaultPath: string) => `blob:${vaultPath}`);
    patchRenderedLinks(root, {
      basePath: 'Notes/Sub',
      resolveAsset,
      onAssetMissing: undefined,
      reportedMissing: new Set(),
    });
    const image = root.querySelector('img');
    expect(resolveAsset).toHaveBeenCalledWith('Notes/Sub/My Image.png');
    expect(image?.getAttribute('src')).toBe('blob:Notes/Sub/My Image.png');
    expect(image?.getAttribute('data-original-src')).toBe('My%20Image.png?v=3');
  });

  it('leaves targets that escape the vault root untouched', () => {
    const root = render('<img src="../outside.png">');
    const resolveAsset = vi.fn(() => 'blob:x');
    const onAssetMissing = vi.fn();
    patchRenderedLinks(root, {
      basePath: '',
      resolveAsset,
      onAssetMissing,
      reportedMissing: new Set(),
    });
    expect(resolveAsset).not.toHaveBeenCalled();
    expect(onAssetMissing).not.toHaveBeenCalled();
    expect(root.querySelector('img')?.getAttribute('src')).toBe('../outside.png');
  });

  it('reports each missing vault path once across repeated runs', () => {
    const root = render('<img src="missing.png"><img src="missing.png">');
    const onAssetMissing = vi.fn();
    const reportedMissing = new Set<string>();
    const options = {
      basePath: 'Folder',
      resolveAsset: () => undefined,
      onAssetMissing,
      reportedMissing,
    };
    patchRenderedLinks(root, options);
    patchRenderedLinks(root, options);
    expect(onAssetMissing).toHaveBeenCalledTimes(1);
    expect(onAssetMissing).toHaveBeenCalledWith('Folder/missing.png');
  });

  it('marks .md anchors and opens external links in a new tab', () => {
    const root = render(
      '<a href="Sub%20Note.md#top">note</a> <a href="https://example.com">ex</a> <a href="mailto:a@b.c">mail</a>',
    );
    patchRenderedLinks(root, {
      basePath: 'Folder',
      resolveAsset: undefined,
      onAssetMissing: undefined,
      reportedMissing: new Set(),
    });
    const anchors = Array.from(root.querySelectorAll('a'));
    expect(anchors[0]?.dataset.notePath).toBe('Folder/Sub Note.md');
    expect(anchors[0]?.getAttribute('href')).toBe('Sub%20Note.md#top');
    expect(anchors[1]?.getAttribute('target')).toBe('_blank');
    expect(anchors[1]?.getAttribute('rel')).toBe('noopener');
    expect(anchors[2]?.hasAttribute('target')).toBe(false);
  });

  it('resolves wiki links against targets and marks missing ones', () => {
    const root = render(
      [
        '<a class="wiki-link" data-wiki-target="Target" href="#wiki:Target">Target</a>',
        '<a class="wiki-link" data-wiki-target="Other Title" href="#wiki:Other%20Title">Alias</a>',
        '<a class="wiki-link" data-wiki-target="Missing" href="#wiki:Missing">Missing</a>',
      ].join(''),
    );
    patchRenderedLinks(root, {
      basePath: '',
      resolveAsset: undefined,
      onAssetMissing: undefined,
      reportedMissing: new Set(),
      wikiTargets: [
        { path: 'Folder/Target.md', title: 'Target' },
        { path: 'Elsewhere/Other.md', title: 'Other Title' },
      ],
    });
    const anchors = Array.from(root.querySelectorAll<HTMLAnchorElement>('a.wiki-link'));
    expect(anchors[0]?.dataset.notePath).toBe('Folder/Target.md');
    expect(anchors[0]?.classList.contains('wiki-link-missing')).toBe(false);
    expect(anchors[1]?.dataset.notePath).toBe('Elsewhere/Other.md');
    expect(anchors[2]?.hasAttribute('data-note-path')).toBe(false);
    expect(anchors[2]?.classList.contains('wiki-link-missing')).toBe(true);
  });

  it('re-resolves wiki links idempotently when targets change', () => {
    const root = render(
      '<a class="wiki-link" data-wiki-target="Target" href="#wiki:Target">Target</a>',
    );
    const options = {
      basePath: '',
      resolveAsset: undefined,
      onAssetMissing: undefined,
      reportedMissing: new Set<string>(),
    };
    patchRenderedLinks(root, options);
    const anchor = root.querySelector<HTMLAnchorElement>('a.wiki-link');
    expect(anchor?.classList.contains('wiki-link-missing')).toBe(true);

    patchRenderedLinks(root, {
      ...options,
      wikiTargets: [{ path: 'Target.md', title: 'Target' }],
    });
    expect(anchor?.dataset.notePath).toBe('Target.md');
    expect(anchor?.classList.contains('wiki-link-missing')).toBe(false);

    patchRenderedLinks(root, options);
    expect(anchor?.hasAttribute('data-note-path')).toBe(false);
    expect(anchor?.classList.contains('wiki-link-missing')).toBe(true);
  });
});
