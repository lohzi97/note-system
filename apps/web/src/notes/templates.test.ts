import { describe, expect, it } from 'vitest';
import type { Note, NoteSummary } from '@notes/protocol';
import {
  TEMPLATES_DIR,
  defaultTemplateFor,
  isDefaultTemplate,
  isTemplatePath,
  nextTemplateDefaults,
  templateBody,
  templateOwner,
  templatesDirFor,
  templatesForFolder,
} from './templates';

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

function note(id: string, path: string, content: string, overrides: Partial<Note> = {}): Note {
  return { ...summary(id, path), content, ...overrides };
}

const TEMPLATE_WITH_DEFAULT = '---\ntitle: Meeting\ndefault: true\n---\n# Meeting\n\nAgenda\n';

describe('template paths', () => {
  it('detects a _templates segment at any depth', () => {
    expect(TEMPLATES_DIR).toBe('_templates');
    expect(isTemplatePath('_templates/Meeting.md')).toBe(true);
    expect(isTemplatePath('Projects/_templates/Meeting.md')).toBe(true);
    expect(isTemplatePath('Projects/Sub/_templates/Meeting.md')).toBe(true);
    expect(isTemplatePath('Projects/_templates/Sub/Meeting.md')).toBe(true);
    expect(isTemplatePath('Projects/Meeting.md')).toBe(false);
    expect(isTemplatePath('Projects/_templates.md')).toBe(false);
    expect(isTemplatePath('Templates/Meeting.md')).toBe(false);
  });

  it('derives the owner folder from the prefix before _templates', () => {
    expect(templateOwner('Projects/_templates/Meeting.md')).toBe('Projects');
    expect(templateOwner('_templates/Meeting.md')).toBe('');
    expect(templateOwner('Projects/Sub/_templates/Meeting.md')).toBe('Projects/Sub');
    expect(templateOwner('Projects/_templates/Sub/Meeting.md')).toBe('Projects');
    expect(templateOwner('Projects/Meeting.md')).toBe('');
  });

  it('computes the templates folder for a folder, including the vault root', () => {
    expect(templatesDirFor('')).toBe('_templates');
    expect(templatesDirFor('Projects')).toBe('Projects/_templates');
    expect(templatesDirFor('Projects/Sub')).toBe('Projects/Sub/_templates');
    expect(templatesDirFor('Projects/_templates')).toBe('Projects/_templates');
    expect(templatesDirFor('Projects/_templates/Sub')).toBe('Projects/_templates/Sub');
  });
});

describe('templatesForFolder', () => {
  const ownBeta = summary('11111111-1111-4111-8111-111111111111', 'Projects/_templates/beta.md', {
    title: 'beta',
  });
  const ownAlpha = summary('22222222-2222-4222-8222-222222222222', 'Projects/_templates/Alpha.md', {
    title: 'Alpha',
  });
  const ownDeleted = summary(
    '33333333-3333-4333-8333-333333333333',
    'Projects/_templates/Gone.md',
    { title: 'Gone', deletedAt: '2026-12-19T12:00:00.000Z' },
  );
  const local = summary(
    '44444444-4444-4444-8444-444444444444',
    'Projects/Sub/_templates/Local.md',
    {
      title: 'Local',
    },
  );
  const root = summary('55555555-5555-4555-8555-555555555555', '_templates/Root.md', {
    title: 'Root',
  });
  const normal = summary('66666666-6666-4666-8666-666666666666', 'Projects/Sub/Note.md', {
    title: 'Note',
  });
  const notes = [ownBeta, ownAlpha, ownDeleted, local, root, normal];

  it('puts the folder own group first, then ancestors up to the root, sorted by title', () => {
    expect(templatesForFolder(notes, 'Projects/Sub').map((item) => item.title)).toEqual([
      'Local',
      'Alpha',
      'beta',
      'Root',
    ]);
    expect(templatesForFolder(notes, 'Projects').map((item) => item.title)).toEqual([
      'Alpha',
      'beta',
      'Root',
    ]);
    expect(templatesForFolder(notes, '').map((item) => item.title)).toEqual(['Root']);
  });

  it('excludes tombstones and non-template notes', () => {
    const titles = templatesForFolder(notes, 'Projects/Sub').map((item) => item.title);
    expect(titles).not.toContain('Gone');
    expect(titles).not.toContain('Note');
  });

  it('returns no templates for an unrelated folder beyond the root group', () => {
    expect(templatesForFolder([ownAlpha, local], 'Other')).toEqual([]);
  });
});

describe('defaultTemplateFor', () => {
  const projectsDefault = summary(
    '11111111-1111-4111-8111-111111111111',
    'Projects/_templates/A.md',
  );
  const projectsPeer = summary('22222222-2222-4222-8222-222222222222', 'Projects/_templates/B.md');
  const rootDefault = summary('33333333-3333-4333-8333-333333333333', '_templates/R.md');
  const notes = [projectsDefault, projectsPeer, rootDefault];

  it('prefers the folder own default over ancestors', () => {
    const defaults = { Projects: projectsDefault.id, '': rootDefault.id };
    expect(defaultTemplateFor(notes, defaults, 'Projects')?.id).toBe(projectsDefault.id);
  });

  it('falls back to the nearest ancestor default', () => {
    const defaults = { Projects: projectsDefault.id, '': rootDefault.id };
    expect(defaultTemplateFor(notes, defaults, 'Projects/Sub')?.id).toBe(projectsDefault.id);
    expect(defaultTemplateFor(notes, defaults, 'Other')?.id).toBe(rootDefault.id);
  });

  it('returns null for missing, stale or inactive defaults', () => {
    expect(defaultTemplateFor(notes, {}, 'Projects')).toBeNull();
    expect(defaultTemplateFor(notes, { Projects: 'missing-id' }, 'Projects')).toBeNull();
    const nonTemplate = summary(projectsDefault.id, 'Projects/Note.md');
    expect(
      defaultTemplateFor([nonTemplate], { Projects: projectsDefault.id }, 'Projects'),
    ).toBeNull();
    const deleted = notes.map((item) =>
      item.id === projectsDefault.id ? { ...item, deletedAt: '2026-12-19T12:00:00.000Z' } : item,
    );
    expect(
      defaultTemplateFor(deleted, { Projects: projectsDefault.id }, 'Projects/Sub'),
    ).toBeNull();
    // A stale own entry falls through to the next ancestor that still resolves.
    expect(
      defaultTemplateFor(notes, { Projects: 'missing-id', '': rootDefault.id }, 'Projects/Sub')?.id,
    ).toBe(rootDefault.id);
    expect(
      defaultTemplateFor(
        [nonTemplate, rootDefault],
        { Projects: projectsDefault.id, '': rootDefault.id },
        'Projects/Sub',
      )?.id,
    ).toBe(rootDefault.id);
  });
});

describe('template documents', () => {
  it('reads the default flag from frontmatter', () => {
    expect(isDefaultTemplate(TEMPLATE_WITH_DEFAULT)).toBe(true);
    expect(isDefaultTemplate('---\ndefault: false\n---\nBody\n')).toBe(false);
    expect(isDefaultTemplate('---\ntitle: Meeting\n---\nBody\n')).toBe(false);
    expect(isDefaultTemplate('No frontmatter\n')).toBe(false);
  });

  it('returns only the body without frontmatter', () => {
    expect(templateBody(TEMPLATE_WITH_DEFAULT)).toBe('# Meeting\n\nAgenda\n');
    expect(templateBody('Plain body\n')).toBe('Plain body\n');
  });
});

describe('nextTemplateDefaults', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const otherId = '22222222-2222-4222-8222-222222222222';

  it('sets the owner default for an active template with default: true', () => {
    const defaults = {};
    const next = nextTemplateDefaults(
      defaults,
      note(id, 'Projects/_templates/Meeting.md', TEMPLATE_WITH_DEFAULT),
    );
    expect(next).toEqual({ Projects: id });
    expect(next).not.toBe(defaults);
    expect(
      nextTemplateDefaults({}, note(id, '_templates/Meeting.md', TEMPLATE_WITH_DEFAULT)),
    ).toEqual({ '': id });
  });

  it('removes the default when the template stops being the default', () => {
    const defaults = { Projects: id, '': otherId };
    const cleared = nextTemplateDefaults(
      defaults,
      note(id, 'Projects/_templates/Meeting.md', '---\ntitle: Meeting\n---\n# Meeting\n'),
    );
    expect(cleared).toEqual({ '': otherId });
  });

  it('moves the default off the old owner when a default template changes folders', () => {
    const moved = nextTemplateDefaults(
      { Projects: id },
      note(id, 'Projects/Sub/_templates/T.md', TEMPLATE_WITH_DEFAULT),
    );
    expect(moved).toEqual({ 'Projects/Sub': id });
    const withOther = nextTemplateDefaults(
      { Projects: id, '': otherId },
      note(id, 'Projects/Sub/_templates/T.md', TEMPLATE_WITH_DEFAULT),
    );
    expect(withOther).toEqual({ '': otherId, 'Projects/Sub': id });
  });

  it('removes the default for a non-template note or a tombstone with the same id', () => {
    const defaults = { Projects: id };
    expect(
      nextTemplateDefaults(defaults, note(id, 'Projects/Meeting.md', TEMPLATE_WITH_DEFAULT)),
    ).toEqual({});
    expect(
      nextTemplateDefaults(
        defaults,
        note(id, 'Projects/_templates/Meeting.md', TEMPLATE_WITH_DEFAULT, {
          deletedAt: '2026-12-19T12:00:00.000Z',
        }),
      ),
    ).toEqual({});
  });

  it('does not disturb other entries and returns the same object when nothing changes', () => {
    const defaults = { Projects: otherId };
    expect(
      nextTemplateDefaults(defaults, note(id, '_templates/Plain.md', '---\ntitle: Plain\n---\n')),
    ).toBe(defaults);
    expect(
      nextTemplateDefaults(
        defaults,
        note(id, 'Projects/Note.md', '---\ndefault: true\n---\nBody\n'),
      ),
    ).toBe(defaults);
    expect(nextTemplateDefaults(defaults, null)).toBe(defaults);
    expect(nextTemplateDefaults(defaults, undefined)).toBe(defaults);
    const same = { Projects: id };
    expect(
      nextTemplateDefaults(same, note(id, 'Projects/_templates/Meeting.md', TEMPLATE_WITH_DEFAULT)),
    ).toBe(same);
  });
});
