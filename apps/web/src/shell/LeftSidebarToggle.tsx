import { useEffect, useRef } from 'react';
import { useNotesStore, useNotesStoreApi } from '../notes';

function PanelLeftIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-5 w-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
    </svg>
  );
}

export function LeftSidebarToggle() {
  const notes = useNotesStoreApi();
  const collapsed = useNotesStore((state) => state.leftSidebarCollapsed);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.code !== 'Backslash') return;
      if (!event.metaKey && !event.ctrlKey) return;
      if (event.altKey || event.shiftKey || event.repeat || event.isComposing) return;
      if (event.defaultPrevented) return;
      // Dialogs are modal: keep the workspace shortcut from changing the layout behind them.
      if (document.querySelector('[aria-modal="true"]') !== null) return;
      event.preventDefault();
      const active = document.activeElement;
      const sidebar = document.getElementById('left-sidebar');
      const focusWasInSidebar = active !== null && sidebar !== null && sidebar.contains(active);
      notes.getState().toggleLeftSidebar();
      if (focusWasInSidebar) buttonRef.current?.focus();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [notes]);

  const label = collapsed ? 'Show left sidebar' : 'Hide left sidebar';

  return (
    <button
      ref={buttonRef}
      type="button"
      data-testid="left-sidebar-toggle"
      aria-expanded={!collapsed}
      aria-controls="left-sidebar"
      aria-label={label}
      title={`${label} (Ctrl/Cmd+\\)`}
      onClick={() => notes.getState().toggleLeftSidebar()}
      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-fg-secondary hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
    >
      <PanelLeftIcon />
    </button>
  );
}
