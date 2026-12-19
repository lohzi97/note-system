import { describe, expect, it } from 'vitest';
import { isRelativeTarget, resolveRelativeLink } from './links';

describe('isRelativeTarget', () => {
  it('accepts vault-relative paths', () => {
    expect(isRelativeTarget('image.png')).toBe(true);
    expect(isRelativeTarget('./image.png')).toBe(true);
    expect(isRelativeTarget('assets/My%20Image.png?v=2')).toBe(true);
    expect(isRelativeTarget('Other Note.md#heading')).toBe(true);
  });

  it('rejects URLs, fragments, root-absolute paths and empty targets', () => {
    expect(isRelativeTarget('https://example.com/a.png')).toBe(false);
    expect(isRelativeTarget('http://example.com')).toBe(false);
    expect(isRelativeTarget('mailto:someone@example.com')).toBe(false);
    expect(isRelativeTarget('data:image/png;base64,AAAA')).toBe(false);
    expect(isRelativeTarget('//example.com/a.png')).toBe(false);
    expect(isRelativeTarget('/absolute/path.png')).toBe(false);
    expect(isRelativeTarget('#section')).toBe(false);
    expect(isRelativeTarget('')).toBe(false);
    expect(isRelativeTarget('   ')).toBe(false);
  });
});

describe('resolveRelativeLink', () => {
  it('resolves against the folder of the current note', () => {
    expect(resolveRelativeLink('Projects/note-system', 'diagram.png')).toBe(
      'Projects/note-system/diagram.png',
    );
    expect(resolveRelativeLink('', 'diagram.png')).toBe('diagram.png');
    expect(resolveRelativeLink('Projects/note-system/', './diagram.png')).toBe(
      'Projects/note-system/diagram.png',
    );
    expect(resolveRelativeLink('', './a/b/../c.png')).toBe('a/c.png');
  });

  it('decodes percent-encoding and drops query and fragment parts', () => {
    expect(resolveRelativeLink('IT/FVM (Flutter Version Management)', 'Untitled%201.png')).toBe(
      'IT/FVM (Flutter Version Management)/Untitled 1.png',
    );
    expect(resolveRelativeLink('Notes', 'My%20Image.png?v=3')).toBe('Notes/My Image.png');
    expect(resolveRelativeLink('Notes', 'My%20Image.png#top')).toBe('Notes/My Image.png');
    expect(resolveRelativeLink('Notes', 'a%3Fb.png')).toBe('Notes/a?b.png');
  });

  it('rejects targets that escape the vault root', () => {
    expect(resolveRelativeLink('Notes', '../outside.png')).toBe('outside.png');
    expect(resolveRelativeLink('', '../outside.png')).toBeNull();
    expect(resolveRelativeLink('Notes', '../../outside.png')).toBeNull();
    expect(resolveRelativeLink('', '%2E%2E/outside.png')).toBeNull();
    expect(resolveRelativeLink('..', 'x.png')).toBeNull();
  });

  it('returns null for non-relative targets and malformed escapes', () => {
    expect(resolveRelativeLink('Notes', 'https://example.com/a.png')).toBeNull();
    expect(resolveRelativeLink('Notes', 'mailto:a@example.com')).toBeNull();
    expect(resolveRelativeLink('Notes', '#heading')).toBeNull();
    expect(resolveRelativeLink('Notes', '?x=1')).toBeNull();
    expect(resolveRelativeLink('Notes', 'bad%E0%A4%A.png')).toBeNull();
    expect(resolveRelativeLink('', '%2Fabsolute.png')).toBeNull();
  });
});
