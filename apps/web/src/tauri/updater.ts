import { getVersion } from '@tauri-apps/api/app';
import { relaunch } from '@tauri-apps/plugin-process';
import { check as checkPlugin, type DownloadEvent } from '@tauri-apps/plugin-updater';
import { create } from 'zustand';
import { isDesktopTauri } from './is-tauri';

export type { DownloadEvent };

/** The subset of a plugin `Update` the state machine needs; tests pass a fake. */
export interface UpdaterUpdate {
  version: string;
  body?: string | null;
  downloadAndInstall(onEvent?: (event: DownloadEvent) => void): Promise<void>;
  close?(): Promise<void>;
}

export interface UpdaterBackend {
  isDesktop(): boolean;
  currentVersion(): Promise<string>;
  check(): Promise<UpdaterUpdate | null>;
  relaunch(): Promise<void>;
}

export type UpdaterPhase =
  | 'idle'
  | 'checking'
  | 'current'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'restarting'
  | 'error';

export interface UpdaterState {
  phase: UpdaterPhase;
  currentVersion: string | null;
  /** Version offered by the update endpoint, when one is available. */
  availableVersion: string | null;
  notes: string | null;
  downloadedBytes: number;
  totalBytes: number | null;
  error: string | null;
  /** Version hidden with "Later"; the banner stays hidden until a newer one appears. */
  dismissedVersion: string | null;
  loadVersion(): Promise<void>;
  checkForUpdates(): Promise<void>;
  installUpdate(): Promise<void>;
  dismissUpdate(): void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const BUSY_PHASES: readonly UpdaterPhase[] = [
  'checking',
  'downloading',
  'installing',
  'restarting',
];

export function isUpdateBannerVisible(
  state: Pick<UpdaterState, 'phase' | 'availableVersion' | 'dismissedVersion'>,
): boolean {
  if (state.availableVersion === null) return false;
  if (state.dismissedVersion === state.availableVersion) return false;
  return (
    state.phase === 'available' ||
    state.phase === 'downloading' ||
    state.phase === 'installing' ||
    state.phase === 'restarting'
  );
}

export function createUpdaterStore(backend: UpdaterBackend) {
  let pending: UpdaterUpdate | null = null;

  return create<UpdaterState>((set, get) => ({
    phase: 'idle',
    currentVersion: null,
    availableVersion: null,
    notes: null,
    downloadedBytes: 0,
    totalBytes: null,
    error: null,
    dismissedVersion: null,

    async loadVersion(): Promise<void> {
      if (!backend.isDesktop() || get().currentVersion !== null) return;
      try {
        set({ currentVersion: await backend.currentVersion() });
      } catch {
        // Best-effort: checkForUpdates retries the lookup and surfaces the error.
      }
    },

    async checkForUpdates(): Promise<void> {
      if (!backend.isDesktop()) return;
      if (BUSY_PHASES.includes(get().phase)) return;
      set({ phase: 'checking', error: null });
      try {
        const currentVersion = await backend.currentVersion();
        set({ currentVersion });
        const found = await backend.check();
        const next: UpdaterUpdate | null =
          found !== null && found.version === currentVersion ? null : found;
        if (next === null && found !== null) {
          void Promise.resolve(found.close?.()).catch(() => undefined);
        }
        if (pending !== null && pending !== next) {
          void Promise.resolve(pending.close?.()).catch(() => undefined);
        }
        pending = next;
        if (next === null) {
          set({
            phase: 'current',
            availableVersion: null,
            notes: null,
            downloadedBytes: 0,
            totalBytes: null,
          });
        } else {
          set({
            phase: 'available',
            availableVersion: next.version,
            notes: next.body ?? null,
            downloadedBytes: 0,
            totalBytes: null,
          });
        }
      } catch (error) {
        set({ phase: 'error', error: errorMessage(error) });
      }
    },

    async installUpdate(): Promise<void> {
      if (!backend.isDesktop() || pending === null) return;
      const phase = get().phase;
      if (phase === 'downloading' || phase === 'installing' || phase === 'restarting') return;
      const update = pending;
      set({ phase: 'downloading', downloadedBytes: 0, totalBytes: null, error: null });
      try {
        await update.downloadAndInstall((event) => {
          if (event.event === 'Started') {
            set({ totalBytes: event.data.contentLength ?? null });
          } else if (event.event === 'Progress') {
            set({ downloadedBytes: get().downloadedBytes + event.data.chunkLength });
          } else {
            set({ phase: 'installing' });
          }
        });
        set({ phase: 'restarting' });
        await backend.relaunch();
      } catch (error) {
        set({ phase: 'error', error: errorMessage(error) });
      }
    },

    dismissUpdate(): void {
      const { availableVersion } = get();
      if (availableVersion === null) return;
      set({ dismissedVersion: availableVersion });
    },
  }));
}

export const useUpdaterStore = createUpdaterStore({
  isDesktop: isDesktopTauri,
  currentVersion: () => getVersion(),
  check: async () => (await checkPlugin()) ?? null,
  relaunch: () => relaunch(),
});

export interface UpdateCheckerStore {
  getState(): Pick<UpdaterState, 'loadVersion' | 'checkForUpdates'>;
}

/**
 * Primes the current version and checks the configured endpoint once, ~10 s after launch so the
 * startup request never competes with the first sync. Returns a cancel function for unmount.
 */
export function startUpdateChecker(
  delayMs = 10_000,
  store: UpdateCheckerStore = useUpdaterStore,
): () => void {
  if (!isDesktopTauri()) return () => undefined;
  void store.getState().loadVersion();
  const timer = setTimeout(() => {
    void store.getState().checkForUpdates();
  }, delayMs);
  return () => clearTimeout(timer);
}
