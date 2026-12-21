import { describe, expect, it } from 'vitest';
import type { Note } from '@notes/protocol';
import { NoteSearchIndex } from './search-index';

function note(id: string, path: string, content: string, overrides: Partial<Note> = {}): Note {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return {
    id,
    path,
    title: name.toLowerCase().endsWith('.md') ? name.slice(0, -3) : name,
    rev: 1,
    hash: 'a'.repeat(64),
    size: content.length,
    createdAt: '2026-12-19T10:00:00.000Z',
    updatedAt: '2026-12-19T10:00:00.000Z',
    deletedAt: null,
    content,
    ...overrides,
  };
}

const normalId = '11111111-1111-4111-8111-111111111111';
const templateId = '22222222-2222-4222-8222-222222222222';

describe('NoteSearchIndex', () => {
  it('finds normal notes by title and body', () => {
    const index = new NoteSearchIndex();
    index.sync([note(normalId, 'Projects/Guide.md', '---\ntitle: Guide\n---\nquokka notes\n')]);
    expect(index.search('quokka')).toEqual([normalId]);
    expect(index.search('Guide')).toEqual([normalId]);
  });

  it('never indexes template notes during sync', () => {
    const index = new NoteSearchIndex();
    index.sync([
      note(templateId, 'Projects/_templates/Meeting.md', 'quokka template body\n'),
      note(normalId, 'Projects/Guide.md', 'quokka normal body\n'),
    ]);
    expect(index.search('quokka')).toEqual([normalId]);
    expect(index.size).toBe(1);
  });

  it('skips template updates and removes an existing document for that id', () => {
    const index = new NoteSearchIndex();
    index.update(normalId, 'Guide', 'quokka body', 'Projects/Guide.md');
    expect(index.search('quokka')).toEqual([normalId]);
    index.update(normalId, 'Guide', 'quokka body', 'Projects/_templates/Guide.md');
    expect(index.search('quokka')).toEqual([]);
    expect(index.size).toBe(0);
  });

  it('keeps remove working by id', () => {
    const index = new NoteSearchIndex();
    index.update(templateId, 'Meeting', 'quokka body', 'Projects/_templates/Meeting.md');
    index.update(normalId, 'Guide', 'quokka body', 'Projects/Guide.md');
    expect(index.size).toBe(1);
    index.remove(normalId);
    expect(index.size).toBe(0);
    expect(index.search('quokka')).toEqual([]);
  });

  it('drops a note that moves into _templates and indexes it again when it moves out', () => {
    const index = new NoteSearchIndex();
    index.sync([note(normalId, 'Projects/Guide.md', 'quokka body\n')]);
    index.sync([note(normalId, 'Projects/_templates/Guide.md', 'quokka body\n')]);
    expect(index.size).toBe(0);
    index.sync([note(normalId, 'Projects/Guide.md', 'quokka body\n')]);
    expect(index.search('quokka')).toEqual([normalId]);
  });
});
