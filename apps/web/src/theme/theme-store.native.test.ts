import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '../tauri/invoke';
import { initTheme, useThemeStore } from './theme-store';

vi.mock('../tauri/invoke', () => ({ invoke: vi.fn(async () => null) }));

const invokeMock = invoke as unknown as ReturnType<typeof vi.fn>;

function enterTauri(): void {
  Object.defineProperty(window, '__TAURI_INTERNALS__', {
    value: {},
    configurable: true,
    writable: true,
  });
}

function leaveTauri(): void {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
}

describe('native theme sync', () => {
  beforeEach(() => {
    leaveTauri();
    window.localStorage.clear();
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(null);
    useThemeStore.setState({ preference: 'system', resolvedTheme: 'light' });
    document.documentElement.removeAttribute('data-theme');
  });

  afterEach(() => {
    leaveTauri();
    window.localStorage.clear();
    useThemeStore.setState({ preference: 'system', resolvedTheme: 'light' });
    document.documentElement.removeAttribute('data-theme');
  });

  it('tells the native shell the resolved theme on change and at init', () => {
    enterTauri();
    useThemeStore.getState().setTheme('dark');
    expect(invokeMock).toHaveBeenLastCalledWith('plugin:theme|set_dark', { dark: true });
    useThemeStore.getState().setTheme('light');
    expect(invokeMock).toHaveBeenLastCalledWith('plugin:theme|set_dark', { dark: false });

    invokeMock.mockClear();
    window.localStorage.setItem('notes.theme', 'dark');
    initTheme();
    expect(invokeMock).toHaveBeenCalledWith('plugin:theme|set_dark', { dark: true });
  });

  it('does not invoke native commands outside Tauri and swallows plugin errors', async () => {
    useThemeStore.getState().setTheme('dark');
    expect(invokeMock).not.toHaveBeenCalled();

    enterTauri();
    invokeMock.mockRejectedValueOnce(new Error('plugin theme not found'));
    useThemeStore.getState().setTheme('light');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(invokeMock).toHaveBeenCalledWith('plugin:theme|set_dark', { dark: false });
  });
});
