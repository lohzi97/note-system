import { PlusIcon } from './icons';

export interface FabProps {
  onClick: () => void;
  disabled?: boolean | undefined;
  label?: string | undefined;
}

/** 56 px floating "New note" action, inset from the bottom safe area. */
export function Fab({ onClick, disabled, label = 'New note' }: FabProps) {
  return (
    <button
      type="button"
      aria-label={label}
      data-testid="fab-new-note"
      disabled={disabled}
      onClick={onClick}
      className="mobile-fab fixed right-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-20 inline-flex h-14 w-14 items-center justify-center rounded-full bg-accent-solid text-accent-fg shadow-fab transition-transform duration-150 active:scale-95 active:bg-accent-solid-hover disabled:bg-control disabled:text-fg-muted disabled:shadow-none"
    >
      <PlusIcon className="h-6 w-6" />
    </button>
  );
}
