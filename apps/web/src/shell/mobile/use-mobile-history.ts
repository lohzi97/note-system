import { useEffect, useRef } from 'react';
import { useNotesStoreApi } from '../../notes';
import type { MobileScreen } from '../../notes/notes-store';

interface NoteHistoryState {
  noteScreen?: unknown;
  noteOverlay?: unknown;
  noteOverlayKind?: unknown;
  [key: string]: unknown;
}

const SCREENS: readonly MobileScreen[] = ['list', 'editor', 'browse', 'settings'];

export function isMobileScreen(value: unknown): value is MobileScreen {
  return typeof value === 'string' && (SCREENS as readonly string[]).includes(value);
}

function currentState(): NoteHistoryState {
  if (typeof window === 'undefined') return {};
  const state: unknown = window.history.state;
  return typeof state === 'object' && state !== null ? (state as NoteHistoryState) : {};
}

/** The mobile screens form a small stack: list → editor | browse → settings. */
function isBackTransition(from: MobileScreen, to: MobileScreen): boolean {
  return (
    (from === 'editor' && to === 'list') ||
    (from === 'browse' && to === 'list') ||
    (from === 'settings' && to === 'browse')
  );
}

/**
 * Keeps `mobileScreen` and the browser history stack in sync. Each forward screen change writes
 * a `history.pushState({ noteScreen })` entry; a popstate sets the screen from the entry's state
 * (missing/unknown → list), so Android/browser Back pops exactly one screen and any pop back to
 * the entry already on screen is a no-op. Back transitions triggered by the UI reuse
 * `history.back()` so the forward stack is not polluted with duplicate entries.
 */
export function useMobileHistory(screen: MobileScreen): void {
  const notes = useNotesStoreApi();
  const previous = useRef<MobileScreen | null>(null);
  const historyScreen = useRef<MobileScreen | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const initial = notes.getState().mobileScreen;
    previous.current = initial;
    historyScreen.current = initial;
    // Normalise the entry the shell mounted on: stale overlays from a previous document and a
    // remembered screen from before a reload are dropped.
    window.history.replaceState({ noteScreen: initial }, '');

    const onPopState = (event: PopStateEvent) => {
      const state = (event.state ?? {}) as NoteHistoryState;
      const target = isMobileScreen(state.noteScreen) ? state.noteScreen : 'list';
      historyScreen.current = target;
      if (notes.getState().mobileScreen !== target) {
        notes.getState().setMobileScreen(target);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [notes]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (historyScreen.current === null) return;
    const from = previous.current;
    if (from === screen) return;
    previous.current = screen;
    // A popstate already moved the history position; the store change is just its echo.
    if (historyScreen.current === screen) return;
    if (from === null) return;

    const state = currentState();
    const sheetOpen = state.noteOverlayKind === 'sheet';
    if (isBackTransition(from, screen)) {
      if (sheetOpen) {
        // The overlay owns the current entry; replacing it keeps the stack consistent and the
        // overlay's deferred history.back() sees its token gone and skips.
        window.history.replaceState({ noteScreen: screen }, '');
      } else {
        window.history.back();
      }
    } else if (sheetOpen) {
      // Navigating from a sheet (e.g. row actions → Open) consumes the sheet entry.
      window.history.replaceState({ noteScreen: screen }, '');
    } else {
      window.history.pushState({ noteScreen: screen }, '');
    }
    historyScreen.current = screen;
  }, [screen]);
}

let overlayCounter = 0;

function nextOverlayToken(): string {
  overlayCounter += 1;
  return `note-overlay-${overlayCounter}`;
}

/**
 * Gives a transient overlay (sheet, inline search...) its own history entry so system Back
 * closes the overlay before it pops a screen. The entry carries a unique `noteOverlay` token:
 * a popstate that lands back on the token keeps the overlay open (for example, popping an
 * editor back onto a search sentinel), while landing anywhere else dismisses it.
 */
export function useHistoryDismiss(
  active: boolean,
  onDismiss: () => void,
  kind: 'sheet' | 'search' = 'sheet',
): void {
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const tokenRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = (event: PopStateEvent) => {
      const token = tokenRef.current;
      if (token === null) return;
      const state = (event.state ?? {}) as NoteHistoryState;
      if (state.noteOverlay === token) return;
      tokenRef.current = null;
      onDismissRef.current();
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (active && tokenRef.current === null) {
      const token = nextOverlayToken();
      tokenRef.current = token;
      window.history.pushState(
        { ...currentState(), noteOverlay: token, noteOverlayKind: kind },
        '',
      );
      return;
    }
    if (!active && tokenRef.current !== null) {
      const token = tokenRef.current;
      tokenRef.current = null;
      // Defer so a screen push triggered in the same commit can replace this entry first.
      window.setTimeout(() => {
        if (typeof window === 'undefined') return;
        if (currentState().noteOverlay === token) window.history.back();
      }, 0);
    }
  }, [active, kind]);
}
