import { describe, expect, it } from 'vitest';
import type { NoteSummary } from '@notes/protocol';
import { buildFolderTree, visibleNotes } from './tree';

function summary(id: string, path: string, overrides: Partial<NoteSummary> = {}): NoteSummary {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return {
    id,
    path,
    title: name.toLowerCase().endsWith('.md') ? name.slice(0, -3) : name,
    rev: 1,
    hash: 'a'.repeat(64),
    size: 10,
    createdAt: '2026-12-19T10:00:00.000Z',
    updatedAt: '2026-12-19T10:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

const noteProject = summary('11111111-1111-4111-8111-111111111111', 'Projects/Note.md', {
  updatedAt: '2026-12-19T12:00:00.000Z',
});
const noteOther = summary('22222222-2222-4222-8222-222222222222', 'Projects/Sub/Other.md', {
  updatedAt: '2026-12-19T11:00:00.000Z',
});
const templateProject = summary(
  '33333333-3333-4333-8333-333333333333',
  'Projects/_templates/Meeting.md',
);
const templateNested = summary(
  '44444444-4444-4444-8444-444444444444',
  'Projects/_templates/Sub/Nested.md',
);
const templateRoot = summary('55555555-5555-4555-8555-555555555555', '_templates/Root.md');

describe('buildFolderTree', () => {
  it('keeps template notes out of ancestor counts and counts them on the _templates node', () => {
    const tree = buildFolderTree([noteProject, noteOther, templateProject, templateNested]);
    const projects = tree.find((node) => node.path === 'Projects');
    expect(projects).toBeDefined();
    // Two normal notes (Note.md and Sub/Other.md), neither template contributes to Projects.
    expect(projects?.count).toBe(2);
    const templates = projects?.folders.find((node) => node.path === 'Projects/_templates');
    expect(templates?.name).toBe('_templates');
    expect(templates?.count).toBe(2);
    expect(templates?.folders.find((node) => node.path === 'Projects/_templates/Sub')?.count).toBe(
      1,
    );
    expect(projects?.folders.find((node) => node.path === 'Projects/Sub')?.count).toBe(1);
  });

  it('creates the root-level _templates node with its own template count', () => {
    const tree = buildFolderTree([noteProject, templateRoot]);
    const templates = tree.find((node) => node.path === '_templates');
    expect(templates?.count).toBe(1);
    const projects = tree.find((node) => node.path === 'Projects');
    expect(projects?.count).toBe(1);
  });

  it('creates a _templates node even when it only contains templates', () => {
    const tree = buildFolderTree([templateProject]);
    const projects = tree.find((node) => node.path === 'Projects');
    expect(projects?.count).toBe(0);
    expect(projects?.folders.map((node) => node.path)).toEqual(['Projects/_templates']);
  });
});

describe('visibleNotes', () => {
  const notes = [noteProject, noteOther, templateProject, templateRoot];

  it('hides template notes from the folder list and the all-notes list', () => {
    const all = visibleNotes(notes, { folder: '', searchIds: null });
    expect(all.map((note) => note.path)).toEqual(['Projects/Note.md', 'Projects/Sub/Other.md']);
    const projects = visibleNotes(notes, { folder: 'Projects', searchIds: null });
    expect(projects.map((note) => note.path)).toEqual([
      'Projects/Note.md',
      'Projects/Sub/Other.md',
    ]);
  });

  it('shows template notes when the folder is inside a _templates directory', () => {
    const templates = visibleNotes(notes, { folder: 'Projects/_templates', searchIds: null });
    expect(templates.map((note) => note.path)).toEqual(['Projects/_templates/Meeting.md']);
    const rootTemplates = visibleNotes(notes, { folder: '_templates', searchIds: null });
    expect(rootTemplates.map((note) => note.path)).toEqual(['_templates/Root.md']);
  });

  it('defensively hides template notes from search results outside _templates', () => {
    const searchIds = [templateProject.id, noteProject.id];
    const results = visibleNotes(notes, { folder: '', searchIds });
    expect(results.map((note) => note.path)).toEqual(['Projects/Note.md']);
    const inside = visibleNotes(notes, { folder: 'Projects/_templates', searchIds });
    expect(inside.map((note) => note.path)).toEqual([
      'Projects/_templates/Meeting.md',
      'Projects/Note.md',
    ]);
  });
});
