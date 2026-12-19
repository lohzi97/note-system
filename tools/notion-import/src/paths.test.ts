import { describe, expect, it } from 'vitest';
import { parseSourceFilename, planOutputs, sanitiseTitle } from './paths';

const ID_1 = '1'.repeat(32);
const ID_2 = '2'.repeat(32);
const ID_3 = '3'.repeat(32);

describe('parseSourceFilename', () => {
  it('strips the Notion id suffix', () => {
    expect(parseSourceFilename(`Notes/FVM (Flutter Version Management) ${ID_1}.md`)).toEqual({
      title: 'FVM (Flutter Version Management)',
      id: ID_1,
    });
  });

  it('keeps the whole stem when there is no id suffix', () => {
    expect(parseSourceFilename('Notes/Plain Page.md')).toEqual({
      title: 'Plain Page',
      id: null,
    });
  });

  it('handles Untitled pages', () => {
    expect(parseSourceFilename(`Notes/Untitled ${ID_1}.md`)).toEqual({
      title: 'Untitled',
      id: ID_1,
    });
  });
});

describe('sanitiseTitle', () => {
  it('replaces characters that are invalid in filenames', () => {
    expect(sanitiseTitle('A/B\\C:D*E?F"G<H>I|J')).toBe('A-B-C-D-E-F-G-H-I-J');
  });

  it('trims and collapses whitespace', () => {
    expect(sanitiseTitle('  Hello   \t  world  ')).toBe('Hello world');
  });

  it('caps the length at 200 characters', () => {
    const long = 'x'.repeat(250);
    expect(sanitiseTitle(long)).toHaveLength(200);
    expect(sanitiseTitle('y'.repeat(200))).toHaveLength(200);
  });

  it('can produce an empty string', () => {
    expect(sanitiseTitle('   ')).toBe('');
  });
});

describe('planOutputs', () => {
  it('strips ids and preserves folders', () => {
    const plan = planOutputs([
      { sourceRel: `Notes/Alpha ${ID_1}.md`, title: 'Alpha', id: ID_1 },
      { sourceRel: `Notes/Sub/Gamma ${ID_2}.md`, title: 'Gamma', id: ID_2 },
      { sourceRel: `Root Page ${ID_3}.md`, title: 'Root Page', id: ID_3 },
    ]);

    expect(plan.outputs.get(`Notes/Alpha ${ID_1}.md`)).toBe('Notes/Alpha.md');
    expect(plan.outputs.get(`Notes/Sub/Gamma ${ID_2}.md`)).toBe('Notes/Sub/Gamma.md');
    expect(plan.outputs.get(`Root Page ${ID_3}.md`)).toBe('Root Page.md');
    expect(plan.collisions).toEqual([]);
    expect(plan.untitledRenames).toEqual([]);
  });

  it('turns Untitled pages into Untitled <first 8 hex of id>', () => {
    const id = 'abcdef0123456789abcdef0123456789';
    const plan = planOutputs([{ sourceRel: `Notes/Untitled ${id}.md`, title: 'Untitled', id }]);

    expect(plan.outputs.get(`Notes/Untitled ${id}.md`)).toBe('Notes/Untitled abcdef01.md');
    expect(plan.untitledRenames).toEqual([
      { page: `Notes/Untitled ${id}.md`, to: 'Untitled abcdef01.md' },
    ]);
  });

  it('keeps the full id suffix for later colliding pages in the same folder', () => {
    const plan = planOutputs([
      { sourceRel: `Notes/Collide ${ID_2}.md`, title: 'Collide', id: ID_2 },
      { sourceRel: `Notes/Collide ${ID_1}.md`, title: 'Collide', id: ID_1 },
    ]);

    // Processed in source-path order, so ID_1 is the first claimant.
    expect(plan.outputs.get(`Notes/Collide ${ID_1}.md`)).toBe('Notes/Collide.md');
    expect(plan.outputs.get(`Notes/Collide ${ID_2}.md`)).toBe(`Notes/Collide ${ID_2}.md`);
    expect(plan.collisions).toEqual([
      {
        dir: 'Notes',
        title: 'Collide',
        pages: [
          { source: `Notes/Collide ${ID_1}.md`, output: 'Notes/Collide.md' },
          { source: `Notes/Collide ${ID_2}.md`, output: `Notes/Collide ${ID_2}.md` },
        ],
      },
    ]);
  });

  it('does not treat equal titles in different folders as collisions', () => {
    const plan = planOutputs([
      { sourceRel: `A/Page ${ID_1}.md`, title: 'Page', id: ID_1 },
      { sourceRel: `B/Page ${ID_2}.md`, title: 'Page', id: ID_2 },
    ]);

    expect(plan.outputs.get(`A/Page ${ID_1}.md`)).toBe('A/Page.md');
    expect(plan.outputs.get(`B/Page ${ID_2}.md`)).toBe('B/Page.md');
    expect(plan.collisions).toEqual([]);
  });

  it('uses a numeric suffix for colliding pages without an id', () => {
    const plan = planOutputs([
      { sourceRel: 'Notes/First.md', title: 'Same', id: null },
      { sourceRel: 'Notes/Second.md', title: 'Same', id: null },
    ]);

    expect(plan.outputs.get('Notes/First.md')).toBe('Notes/Same.md');
    expect(plan.outputs.get('Notes/Second.md')).toBe('Notes/Same (2).md');
  });

  it('sanitises derived filenames', () => {
    const plan = planOutputs([
      { sourceRel: `Notes/Original ${ID_1}.md`, title: 'Guides/Intro: Part 1', id: ID_1 },
    ]);

    expect(plan.outputs.get(`Notes/Original ${ID_1}.md`)).toBe('Notes/Guides-Intro- Part 1.md');
  });

  it('falls back to Untitled for an empty title', () => {
    const plan = planOutputs([
      { sourceRel: `Notes/Blank ${ID_1}.md`, title: '', id: ID_1 },
      { sourceRel: 'Notes/Blank2.md', title: '', id: null },
    ]);

    expect(plan.outputs.get(`Notes/Blank ${ID_1}.md`)).toBe('Notes/Untitled 11111111.md');
    expect(plan.outputs.get('Notes/Blank2.md')).toBe('Notes/Untitled.md');
  });
});
