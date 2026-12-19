import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import '../editor.css';

export interface BottomSheetProps {
  open: boolean;
  /** Header title and the dialog's accessible name; changing it refocuses the first control. */
  title: string;
  /**
   * Root test id. The dialog is `${testId}-dialog`, the scrim `${testId}-scrim` and the close
   * button `${testId}-close`.
   */
  testId: string;
  onClose: () => void;
  children: ReactNode;
}

export interface SheetRowProps {
  testId?: string | undefined;
  label: string;
  /** Optional secondary text shown under the label. */
  detail?: string | undefined;
  danger?: boolean;
  /** Present only for toggle rows; renders the active check and `aria-pressed`. */
  pressed?: boolean | undefined;
  disabled?: boolean;
  /** Extra indentation (folder tree depth) applied to the row's content. */
  indent?: number;
  /** Extra data-* attributes (for example `data-folder` on folder picker rows). */
  dataAttrs?: Record<string, string | undefined> | undefined;
  onSelect: () => void;
}

/** One 56 px sheet row; the touch target spans the full sheet width. */
export function SheetRow({
  testId,
  label,
  detail,
  danger = false,
  pressed,
  disabled = false,
  indent = 0,
  dataAttrs,
  onSelect,
}: SheetRowProps) {
  return (
    <button
      type="button"
      data-testid={testId}
      {...dataAttrs}
      disabled={disabled}
      aria-pressed={pressed}
      onClick={onSelect}
      style={indent > 0 ? { paddingLeft: 16 + indent * 16 } : undefined}
      className={`flex h-14 w-full shrink-0 items-center justify-between gap-3 px-4 text-left text-[15px] leading-5 active:bg-hover disabled:opacity-40 ${
        danger ? 'text-danger' : pressed ? 'text-accent-text' : 'text-fg'
      }`}
    >
      <span className="flex min-w-0 flex-1 flex-col justify-center">
        <span className="truncate">{label}</span>
        {detail && (
          <span className="truncate text-[13px] leading-[18px] text-fg-muted">{detail}</span>
        )}
      </span>
      {pressed === true && (
        <span aria-hidden="true" className="shrink-0 text-accent-text">
          ✓
        </span>
      )}
    </button>
  );
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
}

/**
 * Bottom sheet used by the mobile editor (formatting More, attach, overflow, move,
 * properties, delete confirm). Slides up in 200 ms, traps focus, closes on Escape or a scrim
 * tap, and honours reduced motion. The history sentinel that makes Back close the sheet first
 * lives in the calling component (see `useOverlayHistory`), because the caller may need to
 * await the sentinel removal before navigating away.
 */
export function BottomSheet({ open, title, testId, onClose, children }: BottomSheetProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Focus the dialog itself first (announced as "dialog + title") so opening a sheet with a
    // tap does not paint a keyboard focus ring on the first control.
    dialog?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const root = dialogRef.current;
      if (!root) return;
      const items = focusables(root);
      if (items.length === 0) {
        event.preventDefault();
        root.focus();
        return;
      }
      const first = items[0] as HTMLElement;
      const last = items[items.length - 1] as HTMLElement;
      const active = document.activeElement;
      const outside = active === null || !root.contains(active);
      if (event.shiftKey) {
        if (active === first || active === root || outside) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || outside) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      const previous = restoreFocusRef.current;
      restoreFocusRef.current = null;
      // Only take focus back when closing did not move it somewhere deliberate (a toolbar
      // command that put the caret back in the editor, for example).
      const active = document.activeElement;
      const free =
        active === null || active === document.body || (dialog?.contains(active) ?? false);
      if (previous?.isConnected && free) previous.focus();
    };
  }, [open]);

  // Switching sheet content (overflow -> move/properties/delete) unmounts the focused row;
  // move focus to the first control of the new content.
  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && dialog.contains(active)) return;
    dialog.focus();
  }, [open, title]);

  if (!open) return null;

  return createPortal(
    <div className="mobile-sheet-root fixed inset-0 z-50" data-testid={testId}>
      <div
        className="mobile-sheet-scrim absolute inset-0"
        aria-hidden="true"
        data-testid={`${testId}-scrim`}
        onClick={() => onCloseRef.current()}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        data-testid={`${testId}-dialog`}
        className="mobile-sheet absolute inset-x-0 bottom-0 z-10 flex max-h-[85vh] flex-col rounded-t-2xl border-t border-line bg-pane text-fg focus:outline-none"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-subtle py-1 pl-4 pr-1">
          <h2 className="truncate text-[15px] leading-5 font-semibold text-fg-secondary">
            {title}
          </h2>
          <button
            type="button"
            aria-label="Close"
            data-testid={`${testId}-close`}
            onClick={() => onCloseRef.current()}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-fg-muted active:bg-hover"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="h-5 w-5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
