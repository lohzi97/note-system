import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useThemeStore } from '../theme';
import { MarkdownPreview } from './MarkdownPreview';

const mermaidMock = vi.hoisted(() => {
  const state = { theme: 'neutral', renderCalls: 0 };
  return {
    state,
    module: {
      initialize: vi.fn((config: { theme?: string }) => {
        state.theme = config.theme ?? 'neutral';
      }),
      run: vi.fn(async ({ nodes }: { nodes: HTMLElement[] }) => {
        state.renderCalls += 1;
        for (const node of nodes) {
          node.innerHTML = `<svg data-mermaid-theme="${state.theme}"></svg>`;
        }
      }),
    },
  };
});

vi.mock('mermaid', () => ({ default: mermaidMock.module }));

async function waitForCondition(check: () => boolean, timeoutMs = 20_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for condition');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  }
}

describe('MarkdownPreview theme switching', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    useThemeStore.setState({ preference: 'light', resolvedTheme: 'light' });
    mermaidMock.state.theme = 'neutral';
    mermaidMock.state.renderCalls = 0;
    mermaidMock.module.initialize.mockClear();
    mermaidMock.module.run.mockClear();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    useThemeStore.setState({ preference: 'system', resolvedTheme: 'light' });
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.style.colorScheme = '';
  });

  it('re-renders mermaid with the dark theme and caches each theme separately', async () => {
    const diagram = '```mermaid\nflowchart LR\n  A --> B\n```\n';
    await act(async () => {
      root.render(<MarkdownPreview markdown={diagram} />);
    });

    await waitForCondition(
      () =>
        container.querySelector('pre.mermaid[data-processed] svg[data-mermaid-theme="neutral"]') !==
        null,
    );
    expect(mermaidMock.module.initialize).toHaveBeenLastCalledWith(
      expect.objectContaining({ theme: 'neutral' }),
    );
    expect(mermaidMock.state.renderCalls).toBe(1);

    await act(async () => {
      useThemeStore.getState().setTheme('dark');
    });
    await waitForCondition(
      () =>
        container.querySelector('pre.mermaid[data-processed] svg[data-mermaid-theme="dark"]') !==
        null,
    );
    expect(mermaidMock.module.initialize).toHaveBeenLastCalledWith(
      expect.objectContaining({ theme: 'dark' }),
    );
    expect(mermaidMock.state.renderCalls).toBe(2);

    // Switching back to light is served from the light cache entry: no third mermaid render.
    await act(async () => {
      useThemeStore.getState().setTheme('light');
    });
    await waitForCondition(
      () =>
        container.querySelector('pre.mermaid[data-processed] svg[data-mermaid-theme="neutral"]') !==
        null,
    );
    expect(mermaidMock.state.renderCalls).toBe(2);
  }, 30_000);

  it('re-renders highlighted code with the github-dark shiki theme', async () => {
    const markdown = '```ts\nconst x: number = 1;\n```\n';
    await act(async () => {
      root.render(<MarkdownPreview markdown={markdown} />);
    });
    await waitForCondition(() => container.querySelector('pre.shiki.github-light') !== null);

    await act(async () => {
      useThemeStore.getState().setTheme('dark');
    });
    await waitForCondition(() => container.querySelector('pre.shiki.github-dark') !== null);
    expect(container.querySelector('pre.shiki.github-light')).toBeNull();
  }, 30_000);
});
