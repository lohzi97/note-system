import type { Asset } from '@notes/protocol';
import type { NotesClient } from '../api/client';
import { relativeAssetLink } from './links';
import { useAssetsStore } from './asset-store';

export interface AssetBlobStore {
  listAssets(): Promise<Asset[]>;
  getAssetBlob(
    path: string,
  ): Promise<{ hash: string; blob: Blob | null; mime: string } | undefined>;
  saveAssetBlob(asset: Asset, blob: Blob): Promise<void>;
}

export interface AssetEntryRef {
  path: string;
  hash: string;
}

export interface AssetService {
  /** Loads cached metadata and creates object URLs for blobs already in IndexedDB. */
  init(): Promise<void>;
  /** Re-reads asset metadata/blobs from the local store (after asset messages or bootstrap). */
  refresh(): Promise<void>;
  /** Fetches missing or changed blobs (authenticated) and caches them. */
  ensureAssets(entries: AssetEntryRef[]): Promise<void>;
  /** Uploads a file and returns the markdown link target relative to `notePath`, or null. */
  uploadAsset(file: File, notePath: string): Promise<string | null>;
  resolveAsset(vaultPath: string): string | undefined;
  lookupAsset(vaultPath: string): Asset | undefined;
  dispose(): void;
}

export interface AssetServiceOptions {
  store: AssetBlobStore;
  getClient: () => NotesClient | null;
}

function variantPaths(path: string): string[] {
  const nfc = path.normalize('NFC');
  return nfc === path ? [path] : [path, nfc];
}

export function createAssetService(options: AssetServiceOptions): AssetService {
  const { store, getClient } = options;
  const urlByPath = new Map<string, { hash: string; url: string }>();
  const inFlight = new Map<string, Promise<void>>();
  let unloadRegistered = false;

  const revoke = (path: string): void => {
    const existing = urlByPath.get(path);
    if (!existing) return;
    urlByPath.delete(path);
    try {
      URL.revokeObjectURL(existing.url);
    } catch {
      // Already revoked.
    }
  };

  const publish = (): void => {
    const urls: Record<string, string> = {};
    for (const [path, entry] of urlByPath) urls[path] = entry.url;
    const current = useAssetsStore.getState();
    useAssetsStore.setState({ urls, version: current.version + 1 });
  };

  const setAssetUrl = (asset: Asset, blob: Blob): string => {
    const existing = urlByPath.get(asset.path);
    if (existing && existing.hash === asset.hash && existing.url !== '') {
      publish();
      return existing.url;
    }
    revoke(asset.path);
    const url = URL.createObjectURL(blob);
    urlByPath.set(asset.path, { hash: asset.hash, url });
    publish();
    return url;
  };

  const refresh = async (): Promise<void> => {
    const assets = await store.listAssets();
    const nextAssets: Record<string, Asset> = {};
    for (const asset of assets) nextAssets[asset.path] = asset;
    // Drop URLs for assets that vanished or changed hash.
    for (const path of [...urlByPath.keys()]) {
      const entry = urlByPath.get(path);
      const asset = nextAssets[path];
      if (!asset || !entry || entry.hash !== asset.hash) revoke(path);
    }
    for (const asset of assets) {
      const existing = urlByPath.get(asset.path);
      if (existing && existing.hash === asset.hash) continue;
      const cached = await store.getAssetBlob(asset.path);
      if (cached?.blob && cached.hash === asset.hash) setAssetUrl(asset, cached.blob);
    }
    useAssetsStore.setState({ assets: nextAssets, version: useAssetsStore.getState().version + 1 });
  };

  const ensureAssets = async (entries: AssetEntryRef[]): Promise<void> => {
    if (entries.length === 0) return;
    const client = getClient();
    if (!client) return;
    const metadata = await store.listAssets();
    for (const entry of entries) {
      const asset = metadata.find((item) => item.path === entry.path);
      if (!asset) continue;
      if (urlByPath.get(asset.path)?.hash === asset.hash) continue;
      const pending = inFlight.get(asset.path);
      if (pending) {
        await pending;
        continue;
      }
      const task = (async () => {
        const cached = await store.getAssetBlob(asset.path);
        if (cached?.blob && cached.hash === asset.hash) {
          setAssetUrl(asset, cached.blob);
          return;
        }
        const blob = await client.fetchAsset(asset.path, asset.hash);
        await store.saveAssetBlob(asset, blob);
        setAssetUrl(asset, blob);
      })().catch(() => {
        // Unresolvable asset (for example a link to a skipped CSV): leave it unresolved.
      });
      inFlight.set(asset.path, task);
      try {
        await task;
      } finally {
        inFlight.delete(asset.path);
      }
    }
  };

  const service: AssetService = {
    async init(): Promise<void> {
      if (typeof window !== 'undefined' && !unloadRegistered) {
        unloadRegistered = true;
        window.addEventListener('beforeunload', () => service.dispose());
      }
      await refresh();
    },

    refresh,

    ensureAssets,

    async uploadAsset(file: File, notePath: string): Promise<string | null> {
      const client = getClient();
      if (!client) return null;
      try {
        const asset = await client.uploadAsset(file);
        await store.saveAssetBlob(asset, file);
        const current = useAssetsStore.getState();
        useAssetsStore.setState({ assets: { ...current.assets, [asset.path]: asset } });
        setAssetUrl(asset, file);
        return relativeAssetLink(notePath, asset.path);
      } catch {
        return null;
      }
    },

    resolveAsset(vaultPath: string): string | undefined {
      const urls = useAssetsStore.getState().urls;
      for (const path of variantPaths(vaultPath)) {
        const url = urls[path];
        if (url !== undefined) return url;
      }
      return undefined;
    },

    lookupAsset(vaultPath: string): Asset | undefined {
      const assets = useAssetsStore.getState().assets;
      for (const path of variantPaths(vaultPath)) {
        const asset = assets[path];
        if (asset !== undefined) return asset;
      }
      return undefined;
    },

    dispose(): void {
      for (const path of [...urlByPath.keys()]) revoke(path);
      publish();
    },
  };

  return service;
}
