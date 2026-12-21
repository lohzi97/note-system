import { useMemo } from 'react';
import { defaultTemplateFor, templatesForFolder, useNotesStore } from '../notes';
import { useNoteActions } from './use-note-actions';

const CHIP_CLASS =
  'inline-flex items-center gap-1 rounded-lg border border-line bg-control px-3 py-1.5 text-xs font-medium text-fg-secondary transition-colors hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:opacity-50';

export interface TemplatePickerProps {
  /** Vault folder of the note being populated; templates are inherited from its ancestors. */
  folder: string;
}

/** Offers the templates that apply to an empty note, plus creating a new template. */
export function TemplatePicker({ folder }: TemplatePickerProps) {
  const summaries = useNotesStore((state) => state.summaries);
  const templateDefaults = useNotesStore((state) => state.templateDefaults);
  const selectedId = useNotesStore((state) => state.selectedId);
  const { applyTemplate, createTemplate } = useNoteActions();
  const templates = useMemo(() => templatesForFolder(summaries, folder), [summaries, folder]);
  const defaultTemplate = useMemo(
    () => defaultTemplateFor(summaries, templateDefaults, folder),
    [summaries, templateDefaults, folder],
  );

  return (
    <div
      data-testid="template-picker"
      role="group"
      aria-label="Templates"
      className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line bg-subtle px-4 py-2"
    >
      <span className="text-xs text-fg-muted">Start from a template:</span>
      {templates.length === 0 ? (
        <span data-testid="template-picker-empty" className="text-xs text-fg-faint">
          No templates for this folder yet.
        </span>
      ) : (
        templates.map((template) => (
          <button
            key={template.id}
            type="button"
            data-testid="template-option"
            data-template-id={template.id}
            onClick={() => {
              if (selectedId === null) return;
              void applyTemplate(selectedId, template.id);
            }}
            className={CHIP_CLASS}
          >
            <span className="truncate">{template.title}</span>
            {defaultTemplate?.id === template.id && <span className="text-fg-faint">default</span>}
          </button>
        ))
      )}
      <button
        type="button"
        data-testid="template-new"
        onClick={() => void createTemplate(folder)}
        className={CHIP_CLASS}
      >
        + New template
      </button>
    </div>
  );
}
