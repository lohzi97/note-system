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
import { isTauri } from '../tauri/is-tauri';
import { startMirror } from '../tauri/mirror';
import { getToken } from '../tauri/token-store';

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
  const desktop = isTauri();

  useEffect(() => {
    const applyStatus = (): void => {
      notes.getState().setSync({
        status: engine ? engine.status : 'idle',
        lastSyncedAt: engine ? engine.lastSyncedAt : undefined,
        retryDelayMs: engine ? engine.retryDelayMs : undefined,
        pendingCount: engine ? engine.pendingCount : 0,
      });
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
  }, [engine, notes, assets]);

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
    const onOnline = () => {
      engine.handleOnline();
    };
    const onOffline = () => {
      engine.handleOffline();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [engine]);

  useEffect(() => {
    if (!engine) return;
    const flush = () => {
      void engine.flush();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('beforeunload', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('beforeunload', flush);
    };
  }, [engine]);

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
