import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarkdownPreview, type MarkdownPreviewHandle } from './MarkdownPreview';

/** Polls while letting React flush updates inside act(), so debounced renders stay quiet. */
async function waitForElement<T extends Element>(
  container: HTMLElement,
  selector: string,
): Promise<T> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const element = container.querySelector<T>(selector);
    if (element) return element;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  }
  throw new Error(`Timed out waiting for ${selector}`);
}

async function waitForCondition(check: () => boolean, timeoutMs = 15_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for condition');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  }
}

describe('MarkdownPreview', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('renders markdown, math and code after the debounce', async () => {
    await act(async () => {
      root.render(
        <MarkdownPreview markdown={'# Hi\n\nMath $x^2$.\n\n```ts\nconst n = 1;\n```\n'} />,
      );
    });

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
    });

    const body = container.querySelector('.markdown-body');
    expect(body?.innerHTML).toContain('<h1>Hi</h1>');
    expect(body?.innerHTML).toContain('class="katex"');
    expect(body?.innerHTML).toContain('class="shiki');
  }, 15_000);

  it('hydrates a mermaid fence once and reuses the result after an edit', async () => {
    const diagram = '```mermaid\nflowchart LR\n  A --> B\n```\n';
    await act(async () => {
      root.render(<MarkdownPreview markdown={diagram} />);
    });

    const node = await waitForElement<HTMLElement>(container, 'pre.mermaid[data-processed]');
    const firstOutput = node.innerHTML;
    expect(firstOutput.includes('<svg') || node.querySelector('.mermaid-error') !== null).toBe(
      true,
    );

    // Editing the surrounding text replaces the DOM, but the unchanged diagram is
    // restored from the cache with the same output and marked processed again.
    await act(async () => {
      root.render(<MarkdownPreview markdown={`Intro\n\n${diagram}`} />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
    });

    expect(container.querySelector('.markdown-body')?.textContent).toContain('Intro');
    const restored = container.querySelector<HTMLElement>('pre.mermaid[data-processed]');
    expect(restored?.innerHTML).toBe(firstOutput);
  }, 20_000);

  it('resolves relative images with percent-encoding and nested folders against basePath', async () => {
    const resolveAsset = vi.fn((vaultPath: string) => `asset://${vaultPath}`);
    await act(async () => {
      root.render(
        <MarkdownPreview
          markdown={'![one](My%20Image.png)\n\n![two](assets/pic.png)\n'}
          basePath="Projects/My Notes"
          resolveAsset={resolveAsset}
        />,
      );
    });

    await waitForCondition(() => container.querySelector('img[data-original-src]') !== null);
    const images = Array.from(container.querySelectorAll<HTMLImageElement>('img'));
    expect(images.map((image) => image.getAttribute('src'))).toEqual([
      'asset://Projects/My Notes/My Image.png',
      'asset://Projects/My Notes/assets/pic.png',
    ]);
    expect(images[0]?.getAttribute('data-original-src')).toBe('My%20Image.png');
    expect(images[1]?.getAttribute('data-original-src')).toBe('assets/pic.png');
    expect(resolveAsset).toHaveBeenCalledWith('Projects/My Notes/My Image.png');
    expect(resolveAsset).toHaveBeenCalledWith('Projects/My Notes/assets/pic.png');
  }, 20_000);

  it('reports a missing asset once with its vault path and leaves the original src', async () => {
    const onAssetMissing = vi.fn();
    await act(async () => {
      root.render(
        <MarkdownPreview
          markdown={'![gone](missing%20image.png)'}
          basePath="Folder"
          resolveAsset={() => undefined}
          onAssetMissing={onAssetMissing}
        />,
      );
    });

    await waitForCondition(() => onAssetMissing.mock.calls.length > 0);
    expect(onAssetMissing).toHaveBeenCalledWith('Folder/missing image.png');

    // Re-patching for a new resolveAsset identity must not report the same path again.
    await act(async () => {
      root.render(
        <MarkdownPreview
          markdown={'![gone](missing%20image.png)'}
          basePath="Folder"
          resolveAsset={() => undefined}
          onAssetMissing={onAssetMissing}
        />,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    expect(onAssetMissing).toHaveBeenCalledTimes(1);
    const image = container.querySelector('img');
    expect(image?.getAttribute('src')).toBe('missing%20image.png');
    expect(image?.hasAttribute('data-original-src')).toBe(false);
  }, 20_000);

  it('patches the image src when resolveAsset later returns a URL without re-rendering', async () => {
    const markdown = '![pic](pic.png)';
    await act(async () => {
      root.render(
        <MarkdownPreview markdown={markdown} basePath="Notes" resolveAsset={() => undefined} />,
      );
    });
    await waitForCondition(() => container.querySelector('img') !== null);
    const image = container.querySelector<HTMLImageElement>('img');
    expect(image?.getAttribute('src')).toBe('pic.png');

    await act(async () => {
      root.render(
        <MarkdownPreview
          markdown={markdown}
          basePath="Notes"
          resolveAsset={(vaultPath) => `blob:${vaultPath}`}
        />,
      );
    });
    await waitForCondition(() => image?.getAttribute('src') === 'blob:Notes/pic.png');
    expect(container.querySelector('img')).toBe(image);
    expect(image?.getAttribute('data-original-src')).toBe('pic.png');
  }, 20_000);

  it('opens relative .md links through onOpenNote and prevents the default click', async () => {
    const onOpenNote = vi.fn();
    await act(async () => {
      root.render(
        <MarkdownPreview
          markdown={'[Other](Other%20Note.md)'}
          basePath="Folder"
          onOpenNote={onOpenNote}
        />,
      );
    });

    const anchor = await waitForElement<HTMLAnchorElement>(container, 'a[data-note-path]');
    expect(anchor.dataset.notePath).toBe('Folder/Other Note.md');

    let notPrevented = true;
    await act(async () => {
      notPrevented = anchor.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      );
    });
    expect(notPrevented).toBe(false);
    expect(onOpenNote).toHaveBeenCalledTimes(1);
    expect(onOpenNote).toHaveBeenCalledWith('Folder/Other Note.md');
  }, 20_000);

  it('opens external links in a new tab and leaves mailto links untouched', async () => {
    await act(async () => {
      root.render(
        <MarkdownPreview markdown={'[ex](https://example.com) [mail](mailto:a@example.com)'} />,
      );
    });
    await waitForCondition(() => container.querySelector('a[target="_blank"]') !== null);

    const external = container.querySelector<HTMLAnchorElement>('a[href^="https://"]');
    expect(external?.getAttribute('target')).toBe('_blank');
    expect(external?.getAttribute('rel')).toBe('noopener');

    const mail = container.querySelector<HTMLAnchorElement>('a[href^="mailto:"]');
    expect(mail?.hasAttribute('target')).toBe(false);
    expect(mail?.hasAttribute('rel')).toBe(false);
  }, 20_000);

  it('rescales a non-markdown asset link through resolveAsset', async () => {
    const resolveAsset = vi.fn((vaultPath: string) => `asset://${vaultPath}`);
    await act(async () => {
      root.render(
        <MarkdownPreview
          markdown={'[report](files/report.pdf)'}
          basePath="Docs"
          resolveAsset={resolveAsset}
        />,
      );
    });
    await waitForCondition(
      () => container.querySelector('a[data-original-href]')?.getAttribute('href') !== null,
    );
    const anchor = container.querySelector<HTMLAnchorElement>('a[data-original-href]');
    expect(anchor?.getAttribute('href')).toBe('asset://Docs/files/report.pdf');
    expect(anchor?.getAttribute('data-original-href')).toBe('files/report.pdf');
    expect(anchor?.hasAttribute('data-note-path')).toBe(false);
  }, 20_000);

  it('scrolls its own container by fraction through the imperative handle', async () => {
    const ref = createRef<MarkdownPreviewHandle>();
    await act(async () => {
      root.render(<MarkdownPreview ref={ref} markdown="hello" />);
    });
    const preview = container.querySelector<HTMLElement>('.markdown-preview');
    if (!preview) throw new Error('Preview root not found');
    Object.defineProperty(preview, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(preview, 'clientHeight', { configurable: true, value: 200 });
    Object.defineProperty(preview, 'scrollTop', { configurable: true, writable: true, value: 0 });

    act(() => {
      ref.current?.scrollToFraction(0.5);
    });
    expect(preview.scrollTop).toBe(400);
    act(() => {
      ref.current?.scrollToFraction(2);
    });
    expect(preview.scrollTop).toBe(800);
    act(() => {
      ref.current?.scrollToFraction(-1);
    });
    expect(preview.scrollTop).toBe(0);
  });

  it('resolves wiki links with aliases, precedence and missing styling', async () => {
    await act(async () => {
      root.render(
        <MarkdownPreview
          markdown={'[[Same]] [[Z/Target]] [[other title]] [[Basename]] [[Nowhere|Alias Text]]'}
          wikiTargets={[
            { path: 'Z/Target.md', title: 'Same' },
            { path: 'A/Target.md', title: 'Same' },
            { path: 'Other/Note.md', title: 'Other Title' },
            { path: 'B/Basename.md', title: 'First' },
            { path: 'A/Basename.md', title: 'Second' },
          ]}
        />,
      );
    });

    await waitForElement<HTMLAnchorElement>(container, 'a.wiki-link[data-note-path]');
    const anchors = Array.from(container.querySelectorAll<HTMLAnchorElement>('a.wiki-link'));
    expect(anchors).toHaveLength(5);
    expect(anchors.map((anchor) => anchor.dataset.notePath)).toEqual([
      'A/Target.md',
      'Z/Target.md',
      'Other/Note.md',
      'A/Basename.md',
      undefined,
    ]);
    expect(anchors[4]?.textContent).toBe('Alias Text');
    expect(anchors[4]?.classList.contains('wiki-link-missing')).toBe(true);
    expect(anchors[0]?.classList.contains('wiki-link-missing')).toBe(false);
  }, 20_000);

  it('opens resolved wiki links and creates missing ones through the callbacks', async () => {
    const onOpenNote = vi.fn();
    const onCreateNote = vi.fn();
    await act(async () => {
      root.render(
        <MarkdownPreview
          markdown={'[[Target|Go]] and [[Missing]]'}
          wikiTargets={[{ path: 'Folder/Target.md', title: 'Target' }]}
          onOpenNote={onOpenNote}
          onCreateNote={onCreateNote}
        />,
      );
    });

    const resolved = await waitForElement<HTMLAnchorElement>(
      container,
      'a.wiki-link[data-note-path]',
    );
    const missing = container.querySelector<HTMLAnchorElement>('a.wiki-link-missing');
    if (!missing) throw new Error('Missing wiki link was not marked');

    let notPrevented = true;
    await act(async () => {
      notPrevented = resolved.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      );
    });
    expect(notPrevented).toBe(false);
    expect(onOpenNote).toHaveBeenCalledWith('Folder/Target.md');
    expect(onCreateNote).not.toHaveBeenCalled();

    await act(async () => {
      notPrevented = missing.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      );
    });
    expect(notPrevented).toBe(false);
    expect(onCreateNote).toHaveBeenCalledWith('Missing');
    expect(onOpenNote).toHaveBeenCalledTimes(1);
  }, 20_000);

  it('re-patches wiki links when wikiTargets arrives later', async () => {
    const markdown = '[[Target]]';
    await act(async () => {
      root.render(<MarkdownPreview markdown={markdown} />);
    });
    const anchor = await waitForElement<HTMLAnchorElement>(container, 'a.wiki-link');
    expect(anchor.classList.contains('wiki-link-missing')).toBe(true);

    await act(async () => {
      root.render(
        <MarkdownPreview
          markdown={markdown}
          wikiTargets={[{ path: 'Folder/Target.md', title: 'Target' }]}
        />,
      );
    });
    await waitForCondition(() => anchor.dataset.notePath === 'Folder/Target.md');
    expect(anchor.classList.contains('wiki-link-missing')).toBe(false);
  }, 20_000);
});
