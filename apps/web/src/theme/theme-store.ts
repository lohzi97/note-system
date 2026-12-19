import { create } from 'zustand';
import { invoke } from '../tauri/invoke';
import { isTauri } from '../tauri/is-tauri';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'notes.theme';
export const SYSTEM_THEME_QUERY = '(prefers-color-scheme: dark)';
/** Browser chrome colours per resolved theme; keep in sync with the metas in index.html. */
export const THEME_COLORS: Record<ResolvedTheme, string> = {
  light: '#f8fafc',
  dark: '#09090b',
};

export interface ThemeState {
  /** What the user picked; persisted in localStorage. */
  preference: ThemePreference;
  /** What is actually applied to <html> right now. */
  resolvedTheme: ResolvedTheme;
  setTheme(preference: ThemePreference): void;
}

function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

export function readStoredTheme(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(stored) ? stored : 'system';
  } catch {
    return 'system';
  }
}

function writeStoredTheme(preference: ThemePreference): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Private browsing: the choice just does not persist.
  }
}

function systemPrefersDark(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(SYSTEM_THEME_QUERY).matches
  );
}

function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference === 'system') return systemPrefersDark() ? 'dark' : 'light';
  return preference;
}

/**
 * Tells the native shell (Android) which theme is resolved so the window background behind the
 * system bars and the status/navigation bar icons match the in-app choice; the activity theme
 * only follows the OS DayNight mode. A no-op in the browser/PWA and on desktop, and a shell
 * whose plugin is unavailable simply ignores the rejected command.
 */
function syncNativeTheme(resolvedTheme: ResolvedTheme): void {
  if (!isTauri()) return;
  void invoke('plugin:theme|set_dark', { dark: resolvedTheme === 'dark' }).catch(() => undefined);
}

function applyTheme(resolvedTheme: ResolvedTheme): void {
  syncNativeTheme(resolvedTheme);
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = resolvedTheme;
  root.style.colorScheme = resolvedTheme;
  // The media-scoped metas in index.html cover the OS preference; this dynamic one follows an
  // explicit System/Light/Dark choice in Settings.
  const meta = document.querySelector<HTMLMetaElement>(
    'meta[name="theme-color"][data-theme-color]',
  );
  if (meta) meta.content = THEME_COLORS[resolvedTheme];
}

export const useThemeStore = create<ThemeState>((set) => ({
  preference: 'system',
  resolvedTheme: 'light',
  setTheme(preference): void {
    writeStoredTheme(preference);
    const resolvedTheme = resolveTheme(preference);
    applyTheme(resolvedTheme);
    set({ preference, resolvedTheme });
  },
}));

let initialized = false;

function handleSystemThemeChange(): void {
  const state = useThemeStore.getState();
  if (state.preference !== 'system') return;
  const resolvedTheme: ResolvedTheme = systemPrefersDark() ? 'dark' : 'light';
  if (resolvedTheme === state.resolvedTheme) return;
  applyTheme(resolvedTheme);
  useThemeStore.setState({ resolvedTheme });
}

/**
 * Syncs the store with the preference the inline script in index.html already applied
 * before first paint, and follows OS theme changes while the preference is `system`.
 * Called once from main.tsx before React renders.
 */
export function initTheme(): void {
  const preference = readStoredTheme();
  const resolvedTheme = resolveTheme(preference);
  applyTheme(resolvedTheme);
  const current = useThemeStore.getState();
  if (current.preference !== preference || current.resolvedTheme !== resolvedTheme) {
    useThemeStore.setState({ preference, resolvedTheme });
  }
  if (initialized) return;
  initialized = true;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    window.matchMedia(SYSTEM_THEME_QUERY).addEventListener('change', handleSystemThemeChange);
  }
}
