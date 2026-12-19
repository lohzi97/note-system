import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  computeKeyboardState,
  KEYBOARD_VIEWPORT_EVENT,
  onKeyboardViewportChange,
  useKeyboardViewport,
  type KeyboardViewportState,
} from './use-keyboard-viewport';

interface FakeVisualViewport {
  height: number;
  listeners: Set<() => void>;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
  dispatchResize(): void;
}

function installViewport(initial: { width: number; height: number }): FakeVisualViewport {
  const listeners = new Set<() => void>();
  const viewport: FakeVisualViewport = {
    height: initial.height,
    listeners,
    addEventListener(type, listener) {
      if (type === 'resize' || type === 'scroll') listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'resize' || type === 'scroll') listeners.delete(listener);
    },
    dispatchResize() {
      for (const listener of [...listeners]) listener();
    },
  };
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: initial.width,
  });
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    writable: true,
    value: initial.height,
  });
  return viewport;
}

function Harness(): null {
  useKeyboardViewport();
  return null;
}

describe('useKeyboardViewport', () => {
  let container: HTMLDivElement;
  let root: Root;
  let viewport: FakeVisualViewport;
  let states: KeyboardViewportState[] = [];
  let disposeListener: () => void = () => {};

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    viewport = installViewport({ width: 390, height: 844 });
    states = [];
    disposeListener = onKeyboardViewportChange((state) => states.push(state));
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    disposeListener();
    container.remove();
    Reflect.deleteProperty(window, 'visualViewport');
    delete document.documentElement.dataset.keyboard;
    document.documentElement.style.removeProperty('--vvh');
  });

  it('derives keyboard open/closed from the tallest height seen so far', () => {
    expect(computeKeyboardState({ baseline: 844, height: 844 })).toEqual({
      open: false,
      baseline: 844,
      height: 844,
    });
    expect(computeKeyboardState({ baseline: 844, height: 509 })).toEqual({
      open: true,
      baseline: 844,
      height: 509,
    });
    // A shorter URL-bar hidden/viewport height never lowers the baseline.
    expect(computeKeyboardState({ baseline: 844, height: 900 }).baseline).toBe(900);
    expect(computeKeyboardState({ baseline: 844, height: 800, threshold: 20 }).open).toBe(true);
  });

  it('mirrors the visual viewport into data-keyboard and --vvh on resize', async () => {
    await act(async () => {
      root.render(<Harness />);
    });
    expect(document.documentElement.dataset.keyboard).toBe('closed');
    expect(document.documentElement.style.getPropertyValue('--vvh')).toBe('844px');
    expect(states).toHaveLength(1);
    expect(states[0]).toEqual({ open: false, height: 844 });

    viewport.height = 509;
    await act(async () => {
      viewport.dispatchResize();
    });
    expect(document.documentElement.dataset.keyboard).toBe('open');
    expect(document.documentElement.style.getPropertyValue('--vvh')).toBe('509px');
    expect(states[states.length - 1]).toEqual({ open: true, height: 509 });

    viewport.height = 844;
    await act(async () => {
      viewport.dispatchResize();
    });
    expect(document.documentElement.dataset.keyboard).toBe('closed');
    expect(document.documentElement.style.getPropertyValue('--vvh')).toBe('844px');
    expect(states[states.length - 1]).toEqual({ open: false, height: 844 });
    // Repeated identical resizes do not spam the custom event.
    const count = states.length;
    await act(async () => {
      viewport.dispatchResize();
    });
    expect(states).toHaveLength(count);
  });

  it('detects the resizes-content model where the layout viewport shrinks too', async () => {
    await act(async () => {
      root.render(<Harness />);
    });
    viewport.height = 509;
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      writable: true,
      value: 509,
    });
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(document.documentElement.dataset.keyboard).toBe('open');
    expect(document.documentElement.style.getPropertyValue('--vvh')).toBe('509px');
  });

  it('resets the baseline on an orientation/width change', async () => {
    await act(async () => {
      root.render(<Harness />);
    });
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 844,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      writable: true,
      value: 390,
    });
    viewport.height = 390;
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(document.documentElement.dataset.keyboard).toBe('closed');
    expect(document.documentElement.style.getPropertyValue('--vvh')).toBe('390px');
  });

  it('broadcasts the keyboard state through the custom window event', async () => {
    const received: KeyboardViewportState[] = [];
    const onEvent = (event: Event) => {
      received.push((event as CustomEvent<KeyboardViewportState>).detail);
    };
    window.addEventListener(KEYBOARD_VIEWPORT_EVENT, onEvent);
    try {
      await act(async () => {
        root.render(<Harness />);
      });
      viewport.height = 509;
      await act(async () => {
        viewport.dispatchResize();
      });
      expect(received).toContainEqual({ open: true, height: 509 });
    } finally {
      window.removeEventListener(KEYBOARD_VIEWPORT_EVENT, onEvent);
    }
  });

  it('removes its listeners and cleans the root attributes on unmount', async () => {
    await act(async () => {
      root.render(<Harness />);
    });
    expect(viewport.listeners.size).toBeGreaterThan(0);
    await act(async () => {
      root.unmount();
    });
    expect(viewport.listeners.size).toBe(0);
    expect(document.documentElement.dataset.keyboard).toBeUndefined();
  });
});
