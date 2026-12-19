import type { ReactNode } from 'react';
import { useNotesStore } from '../../notes';
import { useAppContext, useOnlineStatus } from '../../state';
import { ChevronLeftIcon } from './icons';

interface MobileIconButtonProps {
  label: string;
  onClick: () => void;
  children: ReactNode;
  testId?: string | undefined;
  className?: string | undefined;
  disabled?: boolean | undefined;
  pressed?: boolean | undefined;
}

/** 44×44 icon button with a pressed state; the only icon-button shape on mobile. */
export function MobileIconButton({
  label,
  onClick,
  children,
  testId,
  className = '',
  disabled,
  pressed,
}: MobileIconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-fg-secondary transition-colors duration-150 active:bg-hover active:text-fg disabled:text-fg-muted ${className}`}
    >
      {children}
    </button>
  );
}

/** 8 px sync-health dot shown in mobile app bars in place of the desktop status bar. */
export function SyncDot() {
  const { engine } = useAppContext();
  const status = useNotesStore((state) => state.sync.status);
  const online = useOnlineStatus();

  let tone: string;
  let label: string;
  let value: string;
  if (!engine) {
    value = 'offline';
    label = 'Not connected';
    tone = 'bg-offline';
  } else if (status === 'live') {
    value = 'live';
    label = 'Synced';
    tone = 'bg-live';
  } else if (status === 'syncing' || status === 'connecting') {
    value = 'syncing';
    label = 'Syncing';
    tone = 'bg-syncing';
  } else if (status === 'error') {
    value = 'error';
    label = 'Sync error';
    tone = 'bg-error';
  } else if (status === 'offline' || !online) {
    value = 'offline';
    label = 'Offline';
    tone = 'bg-offline';
  } else {
    value = 'offline';
    label = 'Not connected';
    tone = 'bg-offline';
  }

  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-testid="mobile-sync-dot"
      data-status={value}
      className={`h-2 w-2 shrink-0 rounded-full ${tone}`}
    />
  );
}

export interface MobileAppBarProps {
  title: ReactNode;
  titleTestId?: string | undefined;
  titleClassName?: string | undefined;
  left?: ReactNode;
  right?: ReactNode;
  /** Renders the standard 44 px back chevron (`mobile-back` unless overridden). */
  onBack?: (() => void) | undefined;
  backLabel?: string | undefined;
  backTestId?: string | undefined;
}

/** 56 px app bar shared by every mobile screen. */
export function MobileAppBar({
  title,
  titleTestId,
  titleClassName = 'text-xl leading-7 font-semibold',
  left,
  right,
  onBack,
  backLabel = 'Back',
  backTestId = 'mobile-back',
}: MobileAppBarProps) {
  return (
    <header
      data-testid="mobile-app-bar"
      className="flex h-14 shrink-0 items-center gap-1 border-b border-line bg-pane px-2"
    >
      {onBack && (
        <MobileIconButton label={backLabel} testId={backTestId} onClick={onBack}>
          <ChevronLeftIcon className="h-6 w-6" />
        </MobileIconButton>
      )}
      {left}
      <h1
        data-testid={titleTestId}
        className={`min-w-0 flex-1 truncate px-1 text-fg ${titleClassName}`}
      >
        {title}
      </h1>
      {right}
    </header>
  );
}
