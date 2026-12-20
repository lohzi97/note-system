import { describe, expect, it } from 'vitest';
import { extractWikiLinks, renderMarkdown } from './index';

describe('wiki links', () => {
  it('renders a plain target as a wiki-link anchor', () => {
    const html = renderMarkdown('See [[Target]].');
    expect(html).toContain(
      '<a class="wiki-link" data-wiki-target="Target" href="#wiki:Target">Target</a>',
    );
  });

  it('renders an alias as the link text and keeps the target', () => {
    const html = renderMarkdown('See [[Target|the alias]].');
    expect(html).toContain(
      '<a class="wiki-link" data-wiki-target="Target" href="#wiki:Target">the alias</a>',
    );
  });

  it('supports folder targets with and without aliases', () => {
    const folder = renderMarkdown('[[folder/Target]]');
    expect(folder).toContain(
      '<a class="wiki-link" data-wiki-target="folder/Target" href="#wiki:folder%2FTarget">folder/Target</a>',
    );

    const folderAlias = renderMarkdown('[[folder/My Note|My Alias]]');
    expect(folderAlias).toContain(
      '<a class="wiki-link" data-wiki-target="folder/My Note" href="#wiki:folder%2FMy%20Note">My Alias</a>',
    );
  });

  it('trims the target and alias and ignores an empty alias', () => {
    const html = renderMarkdown('[[ Target | Alias ]] [[Other|]]');
    expect(html).toContain('data-wiki-target="Target" href="#wiki:Target">Alias</a>');
    expect(html).toContain('data-wiki-target="Other" href="#wiki:Other">Other</a>');
  });

  it('escapes html in targets and aliases', () => {
    const html = renderMarkdown('[[A & B|<b>alias</b>]] [[x"y]]');
    expect(html).toContain(
      'data-wiki-target="A &amp; B" href="#wiki:A%20%26%20B">&lt;b&gt;alias&lt;/b&gt;</a>',
    );
    expect(html).toContain('data-wiki-target="x&quot;y" href="#wiki:x%22y">x&quot;y</a>');
  });

  it('leaves malformed wiki syntax as plain text', () => {
    for (const source of ['[[Target', '[[|alias]]', '[[a[b]]', '[[a]b]]', '[[Target]]]']) {
      const html = renderMarkdown(source);
      if (source === '[[Target]]]') {
        // The extra `]` is ordinary text after a valid wiki link.
        expect(html).toContain('href="#wiki:Target"');
      } else {
        expect(html).not.toContain('wiki-link');
      }
    }
  });

  it('does not process wiki syntax inside code spans or fences', () => {
    const codeSpan = renderMarkdown('Use `[[Target]]` literally.');
    expect(codeSpan).toContain('<code>[[Target]]</code>');
    expect(codeSpan).not.toContain('wiki-link');

    const fenced = renderMarkdown('```md\n[[Target|alias]]\n```\n');
    expect(fenced).toContain('[[Target|alias]]');
    expect(fenced).not.toContain('wiki-link');

    const indented = renderMarkdown('    [[Target]]\n');
    expect(indented).toContain('[[Target]]');
    expect(indented).not.toContain('wiki-link');
  });

  it('keeps escaped brackets literal', () => {
    const html = renderMarkdown('\\[\\[Target]]');
    expect(html).toContain('[[Target]]');
    expect(html).not.toContain('wiki-link');
  });
});

describe('extractWikiLinks', () => {
  it('extracts targets and aliases outside code and escapes', () => {
    const markdown = [
      '[[Target]] and [[folder/Other|Alias]]',
      '`[[InCode]]`',
      '```md',
      '[[InFence]]',
      '```',
      '\\[\\[Escaped]]',
    ].join('\n');
    expect(extractWikiLinks(markdown)).toEqual([
      { target: 'Target' },
      { target: 'folder/Other', alias: 'Alias' },
    ]);
  });

  it('returns an empty list when there are no wiki links', () => {
    expect(extractWikiLinks('# Heading\n\nPlain [link](note.md)')).toEqual([]);
  });
});
