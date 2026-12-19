import type { Command, EditorView } from '@codemirror/view';
import {
  useRef,
  useState,
  type ChangeEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { handleDrop } from '../../attachments';
import {
  insertCodeBlock,
  insertLinkCommand,
  insertMathBlock,
  insertMermaidBlock,
  setHeading1,
  setHeading2,
  setHeading3,
  toggleBlockquote,
  toggleBold,
  toggleBulletList,
  toggleInlineCode,
  toggleItalic,
  toggleOrderedList,
  toggleStrikethrough,
  toggleTaskList,
} from '../commands';
import type { EditorToolbarState } from '../EditorToolbar';
import { BottomSheet, SheetRow } from './BottomSheet';
import { useOverlayHistory } from './history-sentinel';
import { MoreIcon } from './icons';

/** Pointer travel (CSS px) under which a touch tap still runs the command. */
export const TOUCH_SLOP_PX = 8;

/** True when the primary pointer is coarse (touch); mirrors the `(pointer: coarse)` CSS query. */
export function isCoarsePointer(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches
  );
}

interface PendingPointer {
  id: number | undefined;
  x: number;
  y: number;
  moved: boolean;
}

interface DockButtonProps {
  view: EditorView | null;
  disabled: boolean;
  command: Command;
  ariaLabel: string;
  testId: string;
  pressed?: boolean;
  children: ReactNode;
}

const DOCK_BUTTON_BASE =
  'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[15px] leading-5 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40';
const DOCK_BUTTON_IDLE = 'text-fg-secondary active:bg-hover';
const DOCK_BUTTON_PRESSED = 'bg-accent-soft text-accent-text active:bg-accent-soft-hover';
const DOCK_ACTION_BASE =
  'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[15px] leading-5 text-fg-secondary transition-colors active:bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40';

/**
 * Formatting button for the mobile dock. Mouse pointers keep the desktop behaviour (format on
 * `pointerdown`); on coarse pointers the command runs on `pointerup` only when the pointer
 * moved less than {@link TOUCH_SLOP_PX} px, so a scroll started on the dock never formats.
 * `pointerdown` still prevents the default to keep the editor focused.
 */
function DockButton({
  view,
  disabled,
  command,
  ariaLabel,
  testId,
  pressed,
  children,
}: DockButtonProps) {
  const pointerRef = useRef<PendingPointer | null>(null);

  const run = () => {
    if (!view || disabled) return;
    command(view);
    view.focus();
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    if (isCoarsePointer()) {
      pointerRef.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        moved: false,
      };
      return;
    }
    run();
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const pending = pointerRef.current;
    if (!pending) return;
    if (
      pending.id !== undefined &&
      event.pointerId !== undefined &&
      event.pointerId !== pending.id
    ) {
      return;
    }
    if (Math.hypot(event.clientX - pending.x, event.clientY - pending.y) >= TOUCH_SLOP_PX) {
      pending.moved = true;
    }
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const pending = pointerRef.current;
    if (!pending) return;
    pointerRef.current = null;
    if (
      pending.id !== undefined &&
      event.pointerId !== undefined &&
      event.pointerId !== pending.id
    ) {
      return;
    }
    if (pending.moved) return;
    if (Math.hypot(event.clientX - pending.x, event.clientY - pending.y) >= TOUCH_SLOP_PX) return;
    run();
  };

  const handlePointerCancel = () => {
    pointerRef.current = null;
  };

  const handleClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    // Keyboard activation (Enter/Space on the button) produces a click with detail 0; mouse
    // and touch clicks were already handled on pointerdown/pointerup.
    if (event.detail !== 0) return;
    run();
  };

  return (
    <button
      type="button"
      disabled={disabled || !view}
      data-testid={testId}
      aria-label={ariaLabel}
      aria-pressed={pressed}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onClick={handleClick}
      className={`${DOCK_BUTTON_BASE} ${pressed ? DOCK_BUTTON_PRESSED : DOCK_BUTTON_IDLE}`}
    >
      <span aria-hidden="true" className="pointer-events-none">
        {children}
      </span>
    </button>
  );
}

type DockSheet = 'more' | 'attach' | null;

export interface MobileEditorToolbarProps {
  view: EditorView | null;
  active: EditorToolbarState;
  disabled?: boolean;
  /** Uploads one picked file and returns its link target; enables the Attach sheet. */
  uploadAsset?: ((file: File) => Promise<string | null>) | undefined;
}

/**
 * 56 px mobile editing dock: B · I · H1 · bullet · task · Link · Attach · More. One row of
 * eight 44 px buttons (scrolls horizontally inside the dock below 360 px wide). The More and
 * Attach sheets live here, over the same history sentinel key as the screen's overflow sheet.
 */
export function MobileEditorToolbar({
  view,
  active,
  disabled = false,
  uploadAsset,
}: MobileEditorToolbarProps) {
  const [sheet, setSheet] = useState<DockSheet>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const overlay = useOverlayHistory('mobileSheet', () => setSheet(null));
  const off = disabled || view === null;

  const openSheet = (next: Exclude<DockSheet, null>) => {
    overlay.opened();
    setSheet(next);
  };

  const closeSheet = () => {
    void overlay.closed();
    setSheet(null);
  };

  const runCommand = (command: Command) => {
    closeSheet();
    if (!view || disabled) return;
    command(view);
    view.focus();
  };

  const acceptFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const files = input.files ? Array.from(input.files) : [];
    // Clear the selection so picking the same photo again still fires `change`.
    input.value = '';
    closeSheet();
    if (files.length === 0 || !view || disabled || !uploadAsset) return;
    void handleDrop(view, files, uploadAsset);
    view.focus();
  };

  const openPicker = (input: HTMLInputElement | null) => {
    if (!input || off || !uploadAsset) return;
    input.click();
    closeSheet();
  };

  const moreRows: ReadonlyArray<{
    testId: string;
    label: string;
    command: Command;
    pressed?: boolean;
  }> = [
    {
      testId: 'sheet-more-h2',
      label: 'Heading 2',
      command: setHeading2,
      pressed: active.heading === 2,
    },
    {
      testId: 'sheet-more-h3',
      label: 'Heading 3',
      command: setHeading3,
      pressed: active.heading === 3,
    },
    {
      testId: 'sheet-more-strikethrough',
      label: 'Strikethrough',
      command: toggleStrikethrough,
      pressed: active.strikethrough,
    },
    {
      testId: 'sheet-more-numbered-list',
      label: 'Numbered list',
      command: toggleOrderedList,
      pressed: active.orderedList,
    },
    {
      testId: 'sheet-more-quote',
      label: 'Quote',
      command: toggleBlockquote,
      pressed: active.quote,
    },
    { testId: 'sheet-more-inline-code', label: 'Inline code', command: toggleInlineCode },
    { testId: 'sheet-more-code-block', label: 'Code block', command: insertCodeBlock },
    { testId: 'sheet-more-math', label: 'Math', command: insertMathBlock },
    { testId: 'sheet-more-mermaid', label: 'Mermaid', command: insertMermaidBlock },
  ];

  return (
    <>
      <div
        data-testid="mobile-dock"
        role="toolbar"
        aria-label="Formatting"
        className="mobile-dock flex shrink-0 items-center overflow-x-auto border-t border-line bg-pane px-1"
      >
        <div className="flex h-[55px] w-full min-w-max items-center justify-between">
          <DockButton
            view={view}
            disabled={disabled}
            command={toggleBold}
            ariaLabel="Bold"
            testId="mobile-dock-bold"
            pressed={active.bold}
          >
            <span className="font-bold">B</span>
          </DockButton>
          <DockButton
            view={view}
            disabled={disabled}
            command={toggleItalic}
            ariaLabel="Italic"
            testId="mobile-dock-italic"
            pressed={active.italic}
          >
            <span className="italic">I</span>
          </DockButton>
          <DockButton
            view={view}
            disabled={disabled}
            command={setHeading1}
            ariaLabel="Heading 1"
            testId="mobile-dock-h1"
            pressed={active.heading === 1}
          >
            <span className="font-semibold">H1</span>
          </DockButton>
          <DockButton
            view={view}
            disabled={disabled}
            command={toggleBulletList}
            ariaLabel="Bullet list"
            testId="mobile-dock-bullet"
            pressed={active.bulletList}
          >
            <span className="text-base">•</span>
          </DockButton>
          <DockButton
            view={view}
            disabled={disabled}
            command={toggleTaskList}
            ariaLabel="Task list"
            testId="mobile-dock-task"
            pressed={active.taskList}
          >
            <span className="text-base">☑</span>
          </DockButton>
          <DockButton
            view={view}
            disabled={disabled}
            command={insertLinkCommand}
            ariaLabel="Insert link"
            testId="mobile-dock-link"
          >
            <span className="text-base">🔗</span>
          </DockButton>
          <button
            type="button"
            disabled={off || !uploadAsset}
            data-testid="mobile-dock-attach"
            aria-label="Attach image"
            aria-haspopup="dialog"
            aria-expanded={sheet === 'attach'}
            // Keep the keyboard up and the editor focused while the sheet opens on top.
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => openSheet('attach')}
            className={DOCK_ACTION_BASE}
          >
            <span aria-hidden="true">📎</span>
          </button>
          <button
            type="button"
            disabled={off}
            data-testid="mobile-dock-more"
            aria-label="More formatting"
            aria-haspopup="dialog"
            aria-expanded={sheet === 'more'}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => openSheet('more')}
            className={DOCK_ACTION_BASE}
          >
            <MoreIcon />
          </button>
        </div>
      </div>

      <BottomSheet
        open={sheet === 'more'}
        title="Formatting"
        testId="sheet-more"
        onClose={closeSheet}
      >
        {moreRows.map((row) => (
          <SheetRow
            key={row.testId}
            testId={row.testId}
            label={row.label}
            pressed={row.pressed}
            disabled={off}
            onSelect={() => runCommand(row.command)}
          />
        ))}
      </BottomSheet>

      <BottomSheet
        open={sheet === 'attach'}
        title="Attach"
        testId="sheet-attach"
        onClose={closeSheet}
      >
        <SheetRow
          testId="attach-choose"
          label="Choose images"
          disabled={off || !uploadAsset}
          onSelect={() => openPicker(galleryInputRef.current)}
        />
        <SheetRow
          testId="attach-camera"
          label="Take photo"
          disabled={off || !uploadAsset}
          onSelect={() => openPicker(cameraInputRef.current)}
        />
      </BottomSheet>

      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*"
        multiple
        tabIndex={-1}
        aria-hidden="true"
        data-testid="attach-gallery-input"
        className="hidden"
        onChange={acceptFiles}
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="attach-camera-input"
        className="hidden"
        onChange={acceptFiles}
      />
    </>
  );
}
