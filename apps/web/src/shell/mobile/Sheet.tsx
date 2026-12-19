import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useHistoryDismiss } from './use-mobile-history';

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  /** Small uppercase caption at the top of the sheet. */
  title?: string | undefined;
  /** Accessible name when there is no visible title. */
  ariaLabel?: string | undefined;
  testId?: string | undefined;
  children: ReactNode;
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Bottom sheet primitive: scrim, 200 ms slide-up, focus trap, Escape and system Back close.
 * Back is handled through a history sentinel (see useHistoryDismiss) so sheets close before
 * screens; opening/closing never leaves an extra entry behind.
 */
export function Sheet({ open, onClose, title, ariaLabel, testId = 'sheet', children }: SheetProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const headingId = useId();

  useHistoryDismiss(open, () => onCloseRef.current(), 'sheet');

  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (!panel) return;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusable = (): HTMLElement[] =>
      Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
    (focusable()[0] ?? panel).focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusable();
      if (items.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !panel.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !panel.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      previouslyFocused?.focus();
    };
  }, [open]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <>
      <div
        aria-hidden="true"
        data-testid={`${testId}-scrim`}
        onClick={() => onCloseRef.current()}
        className="sheet-scrim fixed inset-0 z-30 bg-scrim"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title ? undefined : (ariaLabel ?? 'Actions')}
        aria-labelledby={title ? headingId : undefined}
        data-testid={testId}
        tabIndex={-1}
        className="sheet-panel fixed inset-x-0 bottom-0 z-40 mx-auto flex max-h-[85dvh] w-full max-w-lg flex-col overflow-y-auto rounded-t-2xl border-t border-line bg-raised pb-[calc(0.5rem+env(safe-area-inset-bottom))] shadow-sheet outline-none"
      >
        <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-line-strong" />
        {title && (
          <h2
            id={headingId}
            className="px-4 pb-2 pt-3 text-[13px] leading-[18px] font-medium tracking-wide text-fg-muted uppercase"
          >
            {title}
          </h2>
        )}
        {children}
      </div>
    </>,
    document.body,
  );
}

/** 56 px action row used inside sheets. */
export function SheetRow({
  children,
  onClick,
  danger = false,
  testId,
  disabled,
}: {
  children: ReactNode;
  onClick: () => void;
  danger?: boolean;
  testId?: string | undefined;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      className={`flex h-14 w-full shrink-0 items-center gap-3 px-4 text-left text-base leading-6 transition-colors duration-150 active:bg-hover disabled:text-fg-muted ${
        danger ? 'text-danger' : 'text-fg'
      }`}
    >
      {children}
    </button>
  );
}
