import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Note } from '@notes/protocol';
import type { SyncEvent, SyncStatus } from '@notes/sync-engine';
import { createClient } from '../api/client';
import {
  createAssetService,
  useAssetsStore,
  type AssetEntryRef,
  type AssetService,
} from '../assets';
import { createNotesStore, NotesStoreContext, type NotesStoreApi } from '../notes/notes-store';
import type { NotesBackend } from '../notes/notes-store';
import { defaultMirrorDir, resolveBaseUrl, useSettingsStore } from '../settings/settings-store';
import { getDefaultStore } from '../storage';
import { createWebEngine } from '../sync';
import { applyCloseToTray, setTrayStatus, syncTrayLabel } from '../tauri/desktop';
import { isTauri } from '../tauri/is-tauri';
import { startMirror } from '../tauri/mirror';
import { getToken } from '../tauri/token-store';
import { useKeyboardViewport } from './use-keyboard-viewport';

/** Structural interface of the sync engine used by the UI (the fake in tests matches it). */
export interface AppEngine {
  readonly status: SyncStatus;
  readonly pendingCount: number;
  readonly lastSyncedAt: number | undefined;
  readonly retryDelayMs: number | undefined;
  start(): void;
  stop(): void;
  subscribe(listener: (event: SyncEvent) => void): () => void;
  edit(id: string, content: string, meta?: { title?: string }): Promise<void>;
  create(path: string, content: string, meta?: { title?: string; id?: string }): Promise<Note>;
  move(id: string, newPath: string, options?: { content?: string; title?: string }): Promise<void>;
  delete(id: string): Promise<void>;
  restore(id: string): Promise<void>;
  flush(): Promise<void>;
  handleOnline(): void;
  handleOffline(): void;
}

export interface AppAssetService {
  init(): Promise<void>;
  refresh(): Promise<void>;
  ensureAssets(entries: AssetEntryRef[]): Promise<void>;
  uploadAsset(file: File, notePath: string): Promise<string | null>;
  resolveAsset(vaultPath: string): string | undefined;
  lookupAsset(vaultPath: string): { path: string; hash: string } | undefined;
}

export interface AppServices {
  store: NotesBackend;
  engine: AppEngine | null;
  assets: AppAssetService;
  configured?: boolean;
}

export interface AppContextValue {
  store: NotesBackend;
  engine: AppEngine | null;
  assets: AppAssetService;
  configured: boolean;
  notes: NotesStoreApi;
}

const AppContext = createContext<AppContextValue | null>(null);

export function useAppContext(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error('App components must be rendered inside <SyncProvider>');
  return value;
}

export function useAppEngine(): AppEngine | null {
  return useAppContext().engine;
}

export function useAppAssets(): AppAssetService {
  return useAppContext().assets;
}

/**
 * Wires browser lifecycle events to the engine. `online`/`offline` drive the engine's reconnect
 * state machine. Returning to the foreground also requests an immediate reconnect, because a
 * mobile WebView can freeze or drop the socket while the app is in the background and resume
 * without ever firing `online`. `visibilitychange` is the standard signal; `pageshow` and
 * `focus` cover the Android WebView resume path (and bfcache restores) where the webview becomes
 * visible again without a visibility change. Hiding the app flushes pending edits while the
 * process is still guaranteed to be alive.
 */
export function wireEngineLifecycle(
  engine: Pick<AppEngine, 'flush' | 'handleOnline' | 'handleOffline'>,
): () => void {
  const flush = (): void => {
    void engine.flush();
  };
  const resume = (): void => {
    if (document.visibilityState === 'hidden') return;
    engine.handleOnline();
    flush();
  };
  const onOnline = (): void => engine.handleOnline();
  const onOffline = (): void => engine.handleOffline();
  const onVisibility = (): void => {
    if (document.visibilityState === 'hidden') flush();
    else resume();
  };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  window.addEventListener('pageshow', resume);
  window.addEventListener('focus', resume);
  window.addEventListener('beforeunload', flush);
  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
    window.removeEventListener('pageshow', resume);
    window.removeEventListener('focus', resume);
    window.removeEventListener('beforeunload', flush);
  };
}

function ProviderEffects({
  engine,
  notes,
  assets,
}: {
  engine: AppEngine | null;
  notes: NotesStoreApi;
  assets: AppAssetService;
}): null {
  const mirrorEnabled = useSettingsStore((state) => state.mirrorEnabled);
  const mirrorDir = useSettingsStore((state) => state.mirrorDir);
  const closeToTray = useSettingsStore((state) => state.closeToTray === true);
  const desktop = isTauri();
  useKeyboardViewport();

  useEffect(() => {
    const applyStatus = (): void => {
      const status = engine ? engine.status : 'idle';
      const previousStatus = notes.getState().sync.status;
      notes.getState().setSync({
        status,
        lastSyncedAt: engine ? engine.lastSyncedAt : undefined,
        retryDelayMs: engine ? engine.retryDelayMs : undefined,
        pendingCount: engine ? engine.pendingCount : 0,
      });
      // A reconnect makes the "Last error: ..." from the outage stale; clear it on the
      // transition to live so the status bar stops showing it forever.
      if (status === 'live' && previousStatus !== 'live') notes.getState().setLastError(null);
      if (desktop) void setTrayStatus(syncTrayLabel(notes.getState().sync));
    };

    if (!engine) {
      applyStatus();
      return;
    }

    const unsubscribe = engine.subscribe((event) => {
      switch (event.type) {
        case 'status':
          applyStatus();
          break;
        case 'notesChanged':
          applyStatus();
          void notes.getState().refresh();
          break;
        case 'remoteChange':
          notes.getState().receiveRemoteChange(event.note);
          break;
        case 'conflict':
          notes.getState().pushConflict({
            key: event.conflictId,
            noteId: event.id,
            conflictId: event.conflictId,
            path: event.path,
          });
          break;
        case 'error':
          notes.getState().setLastError(event.message);
          break;
        case 'assetsChanged':
          void assets.refresh();
          break;
      }
    });
    applyStatus();
    engine.start();
    return () => {
      unsubscribe();
      engine.stop();
    };
  }, [engine, notes, assets, desktop]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await assets.init();
      if (cancelled) return;
      await notes.getState().init();
    })();
    return () => {
      cancelled = true;
    };
  }, [assets, notes]);

  useEffect(() => {
    if (!engine) return;
    return wireEngineLifecycle(engine);
  }, [engine]);

  useEffect(() => {
    if (!desktop) return;
    void applyCloseToTray(closeToTray);
  }, [desktop, closeToTray]);

  useEffect(() => {
    if (!desktop || !mirrorEnabled || mirrorDir === '') return;
    const mirror = startMirror({
      enabled: true,
      dir: mirrorDir,
      subscribe: (onChange) => {
        const unsubscribeNotes = notes.subscribe(() => onChange());
        const unsubscribeAssets = useAssetsStore.subscribe(() => onChange());
        return () => {
          unsubscribeNotes();
          unsubscribeAssets();
        };
      },
      onError: (message) => notes.getState().setLastError(`Mirror: ${message}`),
    });
    return () => {
      mirror.stop();
    };
  }, [desktop, mirrorEnabled, mirrorDir, notes]);

  return null;
}

export interface SyncProviderProps {
  children: ReactNode;
  /** Test hook: inject a fake engine/store/assets instead of the browser services. */
  services?: AppServices;
}

export function SyncProvider({ children, services }: SyncProviderProps): ReactNode {
  if (services) return <InjectedProvider services={services}>{children}</InjectedProvider>;
  return <LiveProvider>{children}</LiveProvider>;
}

function ProviderFrame({
  value,
  children,
}: {
  value: AppContextValue;
  children: ReactNode;
}): ReactNode {
  return (
    <AppContext.Provider value={value}>
      <NotesStoreContext.Provider value={value.notes}>
        <ProviderEffects engine={value.engine} notes={value.notes} assets={value.assets} />
        {children}
      </NotesStoreContext.Provider>
    </AppContext.Provider>
  );
}

function InjectedProvider({
  services,
  children,
}: {
  services: AppServices;
  children: ReactNode;
}): ReactNode {
  const { store, engine, assets } = services;
  const notes = useMemo(() => createNotesStore({ store }), [store]);
  const value = useMemo<AppContextValue>(
    () => ({
      store,
      engine,
      assets,
      notes,
      configured: services.configured ?? engine !== null,
    }),
    [store, engine, assets, notes, services.configured],
  );
  return <ProviderFrame value={value}>{children}</ProviderFrame>;
}

function LiveProvider({ children }: { children: ReactNode }): ReactNode {
  const store = useMemo(() => getDefaultStore(), []);
  const desktop = isTauri();
  // Outside Tauri there is nothing to hydrate; inside it the engine must wait for the
  // keychain token so the first connection uses the saved token.
  const [hydrated, setHydrated] = useState(() => !desktop);
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const token = useSettingsStore((state) => state.token);
  const baseUrl = useMemo(() => resolveBaseUrl(serverUrl), [serverUrl]);
  const trimmedToken = token.trim();
  const configured = hydrated && baseUrl !== '' && trimmedToken !== '';

  useEffect(() => {
    if (!desktop) return;
    let cancelled = false;
    void (async () => {
      try {
        const settings = useSettingsStore.getState();
        if (settings.mirrorDir === '') {
          const dir = await defaultMirrorDir();
          if (!cancelled && dir !== '') useSettingsStore.getState().setMirror({ dir });
        }
        const loaded = await getToken();
        if (cancelled) return;
        useSettingsStore
          .getState()
          .hydrateToken(loaded.token, loaded.backend, loaded.reason ?? null);
      } finally {
        if (!cancelled) setHydrated(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [desktop]);
  const client = useMemo(
    () => (configured ? createClient({ baseUrl, token: trimmedToken }) : null),
    [configured, baseUrl, trimmedToken],
  );
  const assets = useMemo<AssetService>(
    () => createAssetService({ store, getClient: () => client }),
    [store, client],
  );
  const engine = useMemo(
    () => (configured && client ? createWebEngine({ baseUrl, token: trimmedToken, store }) : null),
    [configured, client, baseUrl, trimmedToken, store],
  );
  const notes = useMemo(() => createNotesStore({ store }), [store]);
  const value = useMemo<AppContextValue>(
    () => ({ store, engine, assets, notes, configured }),
    [store, engine, assets, notes, configured],
  );
  return <ProviderFrame value={value}>{children}</ProviderFrame>;
}
