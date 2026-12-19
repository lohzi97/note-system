import { invoke as tauriInvoke, type InvokeArgs } from '@tauri-apps/api/core';
import { isTauri } from './is-tauri';

/** Commands registered in `src-tauri/src/lib.rs` with their argument and result types. */
export interface TauriCommands {
  keychain_available: { args: undefined; result: boolean };
  keychain_load: { args: undefined; result: string | null };
  keychain_save: { args: { token: string }; result: null };
  keychain_clear: { args: undefined; result: null };
  set_tray_status: { args: { text: string }; result: null };
  set_close_to_tray: { args: { enabled: boolean }; result: null };
  /** Plugin command (src-tauri/src/lib.rs `theme`): Android window/system-bar colours; desktop no-op. */
  'plugin:theme|set_dark': { args: { dark: boolean }; result: null };
}

export type CommandName = keyof TauriCommands;

function isMissingTauriError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('__TAURI_INTERNALS__') || /not.*tauri/i.test(message);
}

/**
 * Typed wrapper around Tauri's `invoke`. Outside the Tauri webview it resolves to `null`
 * instead of throwing, so callers can share one code path between the PWA and the shell.
 */
export async function invoke<C extends CommandName>(
  command: C,
  args?: TauriCommands[C]['args'],
): Promise<TauriCommands[C]['result'] | null> {
  if (!isTauri()) return null;
  try {
    return await tauriInvoke<TauriCommands[C]['result']>(command, args as InvokeArgs | undefined);
  } catch (error) {
    if (isMissingTauriError(error)) return null;
    throw error;
  }
}
