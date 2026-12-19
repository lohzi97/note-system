import { useEffect } from 'react';

/** Fired on `window` whenever the soft keyboard opens/closes or the visual viewport resizes. */
export const KEYBOARD_VIEWPORT_EVENT = 'notes:keyboard-viewport';

/** A soft keyboard counts as open when the visual viewport shrank by more than this. */
export const KEYBOARD_OPEN_THRESHOLD = 120;

export interface KeyboardViewportState {
  /** True while a soft keyboard is covering part of the layout viewport. */
  open: boolean;
  /** Height of the visual viewport in CSS px (also mirrored to the `--vvh` custom property). */
  height: number;
}

/**
 * Best-effort soft-keyboard detection that works for both viewport models:
 * - `interactive-widget=resizes-content` (Android WebView): the layout and visual viewport
 *   shrink together, so the shrink is measured against the tallest height seen so far;
 * - iOS / PWA: only the visual viewport shrinks, `window.innerHeight` stays put.
 * Rotation or a window width change resets the baseline so landscape is not mistaken for a
 * keyboard.
 */
export function computeKeyboardState(input: {
  baseline: number;
  height: number;
  threshold?: number;
}): { open: boolean; baseline: number; height: number } {
  const threshold = input.threshold ?? KEYBOARD_OPEN_THRESHOLD;
  const height = Math.max(0, Math.round(input.height));
  const baseline = Math.max(input.baseline, height);
  return { open: baseline - height > threshold, baseline, height };
}

/** Notifies `listener` on every keyboard/viewport change; returns an unsubscribe function. */
export function onKeyboardViewportChange(
  listener: (state: KeyboardViewportState) => void,
): () => void {
  const handler = (event: Event): void => {
    listener((event as CustomEvent<KeyboardViewportState>).detail);
  };
  window.addEventListener(KEYBOARD_VIEWPORT_EVENT, handler);
  return () => {
    window.removeEventListener(KEYBOARD_VIEWPORT_EVENT, handler);
  };
}

/**
 * Tracks `visualViewport` resizes: keeps `document.documentElement.dataset.keyboard` at
 * `'open' | 'closed'`, mirrors the visual viewport height into `--vvh`, and broadcasts the
 * state through {@link KEYBOARD_VIEWPORT_EVENT} so the editor can scroll the caret into view.
 * Call once from the app provider.
 */
export function useKeyboardViewport(): void {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const root = document.documentElement;
    const viewport = window.visualViewport;
    const viewportHeight = (): number => (viewport ? viewport.height : window.innerHeight);
    let baseline = Math.max(window.innerHeight, Math.round(viewportHeight()));
    let width = window.innerWidth;
    let last: KeyboardViewportState | null = null;

    const update = (): void => {
      const currentWidth = window.innerWidth;
      if (currentWidth !== width) {
        width = currentWidth;
        baseline = Math.max(window.innerHeight, Math.round(viewportHeight()));
      }
      const next = computeKeyboardState({ baseline, height: viewportHeight() });
      baseline = next.baseline;
      root.style.setProperty('--vvh', `${next.height}px`);
      if (last && last.open === next.open && last.height === next.height) return;
      last = { open: next.open, height: next.height };
      const value = next.open ? 'open' : 'closed';
      if (root.dataset.keyboard !== value) root.dataset.keyboard = value;
      window.dispatchEvent(
        new CustomEvent<KeyboardViewportState>(KEYBOARD_VIEWPORT_EVENT, {
          detail: last,
        }),
      );
    };

    update();
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
      delete root.dataset.keyboard;
    };
  }, []);
}
