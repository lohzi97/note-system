import { useAssetsStore } from './asset-store';

/** Blob URL for a cached asset at a vault path, or undefined while it is not cached yet. */
export function useAssetUrl(vaultPath: string): string | undefined {
  const nfc = vaultPath.normalize('NFC');
  return useAssetsStore((state) => state.urls[vaultPath] ?? state.urls[nfc]);
}
