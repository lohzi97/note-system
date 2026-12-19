import { describe, expect, it } from 'vitest';
import { renderMarkdown, renderMarkdownAsync } from './index';

describe('renderMarkdown', () => {
  it('renders headings', () => {
    const html = renderMarkdown('# Title\n\n## Subtitle\n');
    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('<h2>Subtitle</h2>');
  });

  it('renders GFM tables and strikethrough', () => {
    const table = renderMarkdown('| a | b |\n| - | - |\n| 1 | 2 |\n');
    expect(table).toContain('<table>');
    expect(table).toContain('<th>a</th>');
    expect(table).toContain('<td>2</td>');
    expect(renderMarkdown('~~gone~~')).toContain('<s>gone</s>');
  });

  it('renders task list items as disabled checkboxes', () => {
    const html = renderMarkdown('- [ ] todo\n- [x] done\n');
    expect(html).toContain('<li class="task-list-item">');
    expect(html).toContain('<input type="checkbox" class="task-list-item-checkbox" disabled> todo');
    expect(html).toContain(
      '<input type="checkbox" class="task-list-item-checkbox" disabled checked> done',
    );
  });

  it('renders fenced code blocks without highlighting', () => {
    const html = renderMarkdown('```ts\nconst x = 1;\n```\n');
    expect(html).toContain('<pre><code class="language-ts">const x = 1;\n</code></pre>');
  });

  it('escapes raw HTML', () => {
    const html = renderMarkdown('<script>alert(1)</script>\n');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('linkifies bare URLs', () => {
    expect(renderMarkdown('see https://example.com')).toContain('href="https://example.com"');
  });

  it('renders inline math with KaTeX', () => {
    const html = renderMarkdown('Euler: $e^{i\\pi} + 1 = 0$ is neat.\n');
    expect(html).toContain('class="katex"');
    expect(html).toContain(' is neat.</p>');
    expect(html).not.toContain('katex-display');
    expect(html).not.toContain('$e^{i\\pi}');
  });

  it('renders block math on its own lines and on a single line', () => {
    const multi = renderMarkdown('$$\n\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n$$\n');
    expect(multi).toContain('<div class="math-block"><span class="katex-display">');
    expect(multi).toContain('</span></div>');
    expect(multi).not.toContain('$$');

    const single = renderMarkdown('$$a^2 + b^2 = c^2$$\n');
    expect(single).toContain('<div class="math-block"><span class="katex-display">');
  });

  it('keeps a block math expression inside a paragraph', () => {
    const html = renderMarkdown('The identity\n$$\na = b\n$$\nholds.\n');
    expect(html).toContain('<p>The identity</p>');
    expect(html).toContain('<div class="math-block">');
    expect(html).toContain('<p>holds.</p>');
  });

  it('leaves escaped dollars, currency and code untouched', () => {
    const escaped = renderMarkdown('Costs \\$5 and \\$10.\n');
    expect(escaped).toContain('$5 and $10');
    expect(escaped).not.toContain('katex');

    const currency = renderMarkdown('It costs $5 and $10 today.\n');
    expect(currency).not.toContain('katex');

    const codeSpan = renderMarkdown('Use `$x$` literally.\n');
    expect(codeSpan).toContain('<code>$x$</code>');
    expect(codeSpan).not.toContain('katex');

    const fenced = renderMarkdown('```ts\nconst price = "$x$";\n```\n');
    expect(fenced).toContain('const price = &quot;$x$&quot;;');
    expect(fenced).not.toContain('katex');

    const indented = renderMarkdown('    $x$\n');
    expect(indented).toContain('<pre><code>$x$\n</code></pre>');
    expect(indented).not.toContain('katex');
  });

  it('renders a broken math expression as a KaTeX error instead of throwing', () => {
    const html = renderMarkdown('$\\frac{1}{$\n');
    expect(html).toContain('katex');
  });

  it('emits a mermaid fence as a pre element with escaped source', () => {
    const source = 'flowchart LR\n  A["<b>"] --> B\n';
    const html = renderMarkdown('```mermaid\n' + source + '```\n');
    expect(html).toContain(
      '<pre class="mermaid">flowchart LR\n  A[&quot;&lt;b&gt;&quot;] --&gt; B\n</pre>',
    );
    expect(html).not.toContain('shiki');
  });
});

describe('renderMarkdownAsync', () => {
  it('highlights fenced code blocks with shiki', async () => {
    const html = await renderMarkdownAsync('```ts\nconst x: number = 1;\n```\n');
    expect(html).toContain('class="shiki');
    expect(html).toContain('github-light');
    expect(html).toContain('<span style="color:');
  }, 30_000);

  it('highlights with the github-dark shiki theme when asked', async () => {
    const source = '```ts\nconst x: number = 1;\n```\n';
    const [light, dark] = await Promise.all([
      renderMarkdownAsync(source, { theme: 'light' }),
      renderMarkdownAsync(source, { theme: 'dark' }),
    ]);
    expect(light).toContain('class="shiki github-light"');
    expect(dark).toContain('class="shiki github-dark"');
    expect(dark).toContain('background-color:#24292e');
    expect(dark).not.toBe(light);

    // The same theme is served from the memoised renderer.
    expect(await renderMarkdownAsync(source, { theme: 'dark' })).toBe(dark);
  }, 30_000);

  it('falls back to plain code for languages the highlighter does not load', async () => {
    const html = await renderMarkdownAsync('```toml\nanswer = 42\n```\n');
    expect(html).toContain('<pre><code class="language-toml">answer = 42\n</code></pre>');
    expect(html).not.toContain('shiki');
  });

  it('leaves mermaid, math and task lists to their dedicated renderers', async () => {
    const html = await renderMarkdownAsync(
      '```mermaid\nflowchart LR\n  A --> B\n```\n\n$y = mx + b$\n\n- [x] done\n',
    );
    expect(html).toContain('<pre class="mermaid">flowchart LR\n  A --&gt; B\n</pre>');
    expect(html).toContain('class="katex"');
    expect(html).toContain('class="task-list-item-checkbox" disabled checked');
  }, 30_000);
});
