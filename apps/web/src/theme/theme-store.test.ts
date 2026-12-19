import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SYSTEM_THEME_QUERY,
  THEME_STORAGE_KEY,
  initTheme,
  readStoredTheme,
  useThemeStore,
} from './theme-store';

let prefersDark = false;
const listeners = new Set<(event: MediaQueryListEvent) => void>();

function dispatchSystemThemeChange(): void {
  for (const listener of listeners) listener({ matches: prefersDark } as MediaQueryListEvent);
}

Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  writable: true,
  value: (query: string) => ({
    matches: query === SYSTEM_THEME_QUERY ? prefersDark : false,
    media: query,
    onchange: null,
    addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.delete(listener);
    },
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }),
});

describe('theme store', () => {
  beforeEach(() => {
    prefersDark = false;
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.style.colorScheme = '';
    useThemeStore.setState({ preference: 'system', resolvedTheme: 'light' });
    initTheme();
  });

  afterEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.style.colorScheme = '';
    useThemeStore.setState({ preference: 'system', resolvedTheme: 'light' });
  });

  it('defaults to system and resolves from prefers-color-scheme', () => {
    prefersDark = true;
    initTheme();
    expect(useThemeStore.getState().preference).toBe('system');
    expect(useThemeStore.getState().resolvedTheme).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');

    prefersDark = false;
    initTheme();
    expect(useThemeStore.getState().resolvedTheme).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
  });

  it('persists the preference and applies the resolved theme', () => {
    useThemeStore.getState().setTheme('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(useThemeStore.getState().preference).toBe('dark');
    expect(useThemeStore.getState().resolvedTheme).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');

    useThemeStore.getState().setTheme('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(useThemeStore.getState().resolvedTheme).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');

    useThemeStore.getState().setTheme('system');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('system');
    expect(useThemeStore.getState().preference).toBe('system');

    window.localStorage.setItem(THEME_STORAGE_KEY, 'sepia');
    expect(readStoredTheme()).toBe('system');
  });

  it('follows media changes while the preference is system and ignores them otherwise', () => {
    prefersDark = true;
    initTheme();
    expect(useThemeStore.getState().resolvedTheme).toBe('dark');

    prefersDark = false;
    dispatchSystemThemeChange();
    expect(useThemeStore.getState().resolvedTheme).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');

    useThemeStore.getState().setTheme('dark');
    prefersDark = false;
    dispatchSystemThemeChange();
    expect(useThemeStore.getState().resolvedTheme).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');

    useThemeStore.getState().setTheme('light');
    prefersDark = true;
    dispatchSystemThemeChange();
    expect(useThemeStore.getState().resolvedTheme).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('restores a persisted preference on startup instead of the OS preference', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    prefersDark = false;
    initTheme();
    expect(useThemeStore.getState().preference).toBe('dark');
    expect(useThemeStore.getState().resolvedTheme).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');

    window.localStorage.setItem(THEME_STORAGE_KEY, 'light');
    prefersDark = true;
    initTheme();
    expect(useThemeStore.getState().preference).toBe('light');
    expect(useThemeStore.getState().resolvedTheme).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
  });
});
