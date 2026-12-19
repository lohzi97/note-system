import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent, ReactNode } from 'react';
import type { ViewMode } from '../notes';

const RATIO_STORAGE_KEY = 'note-system.split-ratio';
const NARROW_QUERY = '(max-width: 767px)';
const MIN_RATIO = 0.2;
const MAX_RATIO = 0.8;
const DEFAULT_RATIO = 0.5;
const KEYBOARD_STEP = 0.02;

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Private browsing: the ratio just does not persist.
  }
}

function readRatio(): number {
  const stored = Number(readStorage(RATIO_STORAGE_KEY));
  return Number.isFinite(stored) && stored >= MIN_RATIO && stored <= MAX_RATIO
    ? stored
    : DEFAULT_RATIO;
}

function clampRatio(value: number): number {
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, value));
}

/** Matches the Tailwind `md` breakpoint: below 768px the split stacks vertically. */
function useIsNarrow(): boolean {
  const [narrow, setNarrow] = useState(
    () => typeof window.matchMedia === 'function' && window.matchMedia(NARROW_QUERY).matches,
  );

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mediaQuery = window.matchMedia(NARROW_QUERY);
    const update = () => setNarrow(mediaQuery.matches);
    update();
    mediaQuery.addEventListener('change', update);
    return () => mediaQuery.removeEventListener('change', update);
  }, []);

  return narrow;
}

export interface SplitPaneProps {
  mode: ViewMode;
  editor: ReactNode;
  preview: ReactNode;
}

/**
 * Edit / split / preview layout with a draggable divider (20–80 %, double-click reset, keyboard
 * resizable, stacked below 768 px). Behaviour ported from the Phase 0 editor spike.
 */
export function SplitPane({ mode, editor, preview }: SplitPaneProps) {
  const [ratio, setRatio] = useState(readRatio);
  const [dragging, setDragging] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const ratioRef = useRef(ratio);
  const draggingRef = useRef(false);
  const isNarrow = useIsNarrow();

  const commitRatio = useCallback((next: number) => {
    const clamped = clampRatio(next);
    ratioRef.current = clamped;
    setRatio(clamped);
  }, []);

  const persistRatio = useCallback(() => {
    writeStorage(RATIO_STORAGE_KEY, String(ratioRef.current));
  }, []);

  const handleDividerPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    draggingRef.current = true;
    setDragging(true);
  };

  const handleDividerPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const bounds = mainRef.current?.getBoundingClientRect();
    if (!bounds) return;
    if (isNarrow) {
      if (bounds.height > 0) commitRatio((event.clientY - bounds.top) / bounds.height);
    } else if (bounds.width > 0) {
      commitRatio((event.clientX - bounds.left) / bounds.width);
    }
  };

  const handleDividerPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    persistRatio();
  };

  const resetRatio = () => {
    commitRatio(DEFAULT_RATIO);
    persistRatio();
  };

  const handleDividerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    let next: number | null = null;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      next = ratioRef.current - KEYBOARD_STEP;
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      next = ratioRef.current + KEYBOARD_STEP;
    } else if (event.key === 'Home') {
      next = MIN_RATIO;
    } else if (event.key === 'End') {
      next = MAX_RATIO;
    }
    if (next === null) return;
    event.preventDefault();
    commitRatio(next);
    persistRatio();
  };

  const split = mode === 'split';
  const showEditor = mode !== 'preview';
  const showPreview = mode !== 'edit';
  const paneStyle = (share: number): CSSProperties | undefined =>
    split ? { flexGrow: share, flexShrink: 1, flexBasis: 0 } : undefined;

  return (
    <main
      ref={mainRef}
      className={`flex min-h-0 flex-1 ${isNarrow ? 'flex-col' : 'flex-row'} ${
        dragging ? 'select-none' : ''
      }`}
    >
      {showEditor && (
        <div
          className={`flex min-h-0 min-w-0 flex-col ${split ? '' : 'flex-1'}`}
          style={paneStyle(ratio)}
        >
          {editor}
        </div>
      )}
      {split && (
        <div
          role="separator"
          aria-label="Resize editor and preview"
          aria-orientation={isNarrow ? 'horizontal' : 'vertical'}
          aria-valuemin={MIN_RATIO * 100}
          aria-valuemax={MAX_RATIO * 100}
          aria-valuenow={Math.round(ratio * 100)}
          tabIndex={0}
          onPointerDown={handleDividerPointerDown}
          onPointerMove={handleDividerPointerMove}
          onPointerUp={handleDividerPointerEnd}
          onPointerCancel={handleDividerPointerEnd}
          onDoubleClick={resetRatio}
          onKeyDown={handleDividerKeyDown}
          className={`relative shrink-0 touch-none outline-none transition-colors focus-visible:bg-indigo-500 ${
            isNarrow ? 'h-2 w-full cursor-row-resize' : 'h-full w-2 cursor-col-resize'
          } ${dragging ? 'bg-indigo-500' : 'bg-slate-200 hover:bg-indigo-300'}`}
        />
      )}
      {showPreview && (
        <div
          className={`flex min-h-0 min-w-0 flex-col ${split ? '' : 'flex-1'}`}
          style={paneStyle(1 - ratio)}
        >
          {preview}
        </div>
      )}
    </main>
  );
}
