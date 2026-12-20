import { save } from '@tauri-apps/plugin-dialog';
import { writeFile } from '@tauri-apps/plugin-fs';

export type SaveVaultResult =
  | { ok: true; filename: string }
  | { ok: false; cancelled: true }
  | { ok: false; cancelled: false; error: string };

function pathBasename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/**
 * Desktop only: asks for a destination with the native save dialog and writes the zip bytes.
 * The caller checks `isDesktopTauri()`; mobile webviews fall back to a browser download.
 */
export async function saveVaultFile(
  bytes: Uint8Array,
  defaultName: string,
): Promise<SaveVaultResult> {
  try {
    const path = await save({
      defaultPath: defaultName,
      filters: [{ name: 'Zip archive', extensions: ['zip'] }],
    });
    if (path === null) return { ok: false, cancelled: true };
    await writeFile(path, bytes);
    return { ok: true, filename: pathBasename(path) || defaultName };
  } catch (error) {
    return {
      ok: false,
      cancelled: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
