import { create } from 'zustand';
import type { Asset } from '@notes/protocol';

export interface AssetsState {
  /** Asset metadata by vault path (from the server via the engine). */
  assets: Record<string, Asset>;
  /** Object URLs for cached blobs, keyed by vault path. */
  urls: Record<string, string>;
  version: number;
}

export const useAssetsStore = create<AssetsState>(() => ({
  assets: {},
  urls: {},
  version: 0,
}));
