import { useEffect, useMemo, useRef } from 'react';

/**
 * "Back closes overlays first" support for the mobile editor.
 *
 * Opening a bottom sheet or the preview pushes one marker entry on top of the shell's
 * history state (`{ ...history.state, [key]: id }`), preserving the shell's own route keys
 * (`noteScreen`). A `popstate` while the overlay is open closes it and is swallowed so the
 * shell router does not also pop a screen. Closing the overlay from the UI removes the marker
 * entry with `history.back()`, and the resulting `popstate` is swallowed too.
 *
 * Overlays are strictly last-in-first-out (only one sheet is ever open at a time, and a sheet
 * can sit on top of the preview entry).
 */
export interface HistorySentinel {
  /** Removes the marker history entry; resolves after the resulting popstate has been swallowed. */
  close(): Promise<void>;
}

interface SentinelEntry {
  key: string;
  id: string;
  onClose: () => void;
  popped: boolean;
  pushed: boolean;
}

const stack: SentinelEntry[] = [];
let nextId = 0;
/** Number of `history.back()` calls whose `popstate` we still expect and must swallow. */
let pendingBacks = 0;
const backWaiters: (() => void)[] = [];
let listening = false;

function settleBacks(): void {
  while (backWaiters.length > 0 && pendingBacks === 0) backWaiters.shift()?.();
}

function handlePopState(event: PopStateEvent): void {
  if (pendingBacks > 0) {
    pendingBacks -= 1;
    event.stopImmediatePropagation();
    settleBacks();
    return;
  }
  const entry = stack[stack.length - 1];
  if (!entry) return;
  event.stopImmediatePropagation();
  stack.pop();
  entry.popped = true;
  entry.onClose();
}

function ensureListener(): void {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  // Capture phase: the overlay closes before the shell router sees the same popstate.
  window.addEventListener('popstate', handlePopState, true);
}

function whenBacksSettled(): Promise<void> {
  if (pendingBacks === 0) return Promise.resolve();
  return new Promise((resolve) => {
    backWaiters.push(resolve);
  });
}

/** Pushes a marker history entry; `onClose` runs when the user backs out of the overlay. */
export function pushHistorySentinel(key: string, onClose: () => void): HistorySentinel {
  ensureListener();
  const id = `${key}-${(nextId += 1)}`;
  const entry: SentinelEntry = { key, id, onClose, popped: false, pushed: false };
  const state: unknown = window.history.state;
  const base: Record<string, unknown> =
    state !== null && typeof state === 'object' ? { ...(state as Record<string, unknown>) } : {};
  try {
    window.history.pushState({ ...base, [key]: id }, '');
    entry.pushed = true;
  } catch {
    // Sandboxed/opaque history: the overlay still opens, it just cannot be closed with Back.
  }
  stack.push(entry);
  return {
    close(): Promise<void> {
      const index = stack.indexOf(entry);
      if (index !== -1) stack.splice(index, 1);
      if (entry.popped) return Promise.resolve();
      entry.popped = true;
      if (!entry.pushed) return Promise.resolve();
      pendingBacks += 1;
      window.history.back();
      return whenBacksSettled();
    },
  };
}

export interface OverlayHistory {
  /** Call right before opening the overlay; pushes the marker entry once. */
  opened(): void;
  /** Call when the overlay is closed from the UI; releases the marker entry. */
  closed(): Promise<void>;
}

/**
 * Per-overlay history controller. The open state stays in the calling component so opening
 * and closing are driven by event handlers (not effects), which keeps StrictMode's double
 * effect invocation from pushing two history entries.
 */
export function useOverlayHistory(key: string, onBack: () => void): OverlayHistory {
  const sentinelRef = useRef<HistorySentinel | null>(null);
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(
    () => () => {
      const sentinel = sentinelRef.current;
      sentinelRef.current = null;
      void sentinel?.close();
    },
    [],
  );

  return useMemo(
    () => ({
      opened(): void {
        if (sentinelRef.current) return;
        sentinelRef.current = pushHistorySentinel(key, () => {
          sentinelRef.current = null;
          onBackRef.current();
        });
      },
      closed(): Promise<void> {
        const sentinel = sentinelRef.current;
        sentinelRef.current = null;
        return sentinel ? sentinel.close() : Promise.resolve();
      },
    }),
    [key],
  );
}
