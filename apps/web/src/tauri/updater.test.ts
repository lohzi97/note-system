import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createUpdaterStore,
  isUpdateBannerVisible,
  startUpdateChecker,
  type DownloadEvent,
  type UpdaterBackend,
  type UpdaterUpdate,
} from './updater';

interface FakeUpdate extends UpdaterUpdate {
  calls: number;
  closed: number;
}

function fakeUpdate(version: string, events: DownloadEvent[] = [], body = ''): FakeUpdate {
  const update: FakeUpdate = {
    version,
    body,
    calls: 0,
    closed: 0,
    async downloadAndInstall(onEvent?: (event: DownloadEvent) => void): Promise<void> {
      update.calls += 1;
      for (const event of events) onEvent?.(event);
    },
    async close(): Promise<void> {
      update.closed += 1;
    },
  };
  return update;
}

function fakeBackend(
  options: {
    desktop?: boolean;
    version?: string;
    update?: UpdaterUpdate | null;
  } = {},
): {
  backend: UpdaterBackend;
  check: ReturnType<typeof vi.fn>;
  relaunch: ReturnType<typeof vi.fn>;
} {
  const check = vi.fn(async () => options.update ?? null);
  const relaunch = vi.fn(async () => undefined);
  const backend: UpdaterBackend = {
    isDesktop: () => options.desktop ?? true,
    currentVersion: async () => options.version ?? '0.2.0',
    check,
    relaunch,
  };
  return { backend, check, relaunch };
}

describe('updater state machine', () => {
  it('does nothing outside the desktop shell', async () => {
    const { backend, check } = fakeBackend({ desktop: false });
    const store = createUpdaterStore(backend);
    await store.getState().checkForUpdates();
    expect(check).not.toHaveBeenCalled();
    expect(store.getState().phase).toBe('idle');
  });

  it('loads the current version without checking', async () => {
    const { backend, check } = fakeBackend();
    const store = createUpdaterStore(backend);
    await store.getState().loadVersion();
    expect(store.getState().currentVersion).toBe('0.2.0');
    expect(store.getState().phase).toBe('idle');
    expect(check).not.toHaveBeenCalled();
  });

  it('reports up to date when the endpoint has no update', async () => {
    const { backend } = fakeBackend({ update: null });
    const store = createUpdaterStore(backend);
    await store.getState().checkForUpdates();
    expect(store.getState()).toMatchObject({
      phase: 'current',
      currentVersion: '0.2.0',
      availableVersion: null,
      error: null,
    });
    expect(isUpdateBannerVisible(store.getState())).toBe(false);
  });

  it('treats an update with the installed version as up to date and closes it', async () => {
    const same = fakeUpdate('0.2.0');
    const { backend } = fakeBackend({ update: same });
    const store = createUpdaterStore(backend);
    await store.getState().checkForUpdates();
    expect(store.getState().phase).toBe('current');
    expect(store.getState().availableVersion).toBeNull();
    expect(same.closed).toBe(1);
  });

  it('offers a newer version and exposes its notes', async () => {
    const update = fakeUpdate('0.3.0', [], 'Fixes and polish');
    const { backend } = fakeBackend({ update });
    const store = createUpdaterStore(backend);
    await store.getState().checkForUpdates();
    expect(store.getState()).toMatchObject({
      phase: 'available',
      currentVersion: '0.2.0',
      availableVersion: '0.3.0',
      notes: 'Fixes and polish',
    });
    expect(isUpdateBannerVisible(store.getState())).toBe(true);
  });

  it('surfaces check errors while keeping the known current version', async () => {
    const { backend, check } = fakeBackend();
    check.mockRejectedValueOnce(new Error('network down'));
    const store = createUpdaterStore(backend);
    await store.getState().loadVersion();
    await store.getState().checkForUpdates();
    expect(store.getState()).toMatchObject({
      phase: 'error',
      error: 'network down',
      currentVersion: '0.2.0',
    });
    expect(isUpdateBannerVisible(store.getState())).toBe(false);
  });

  it('downloads with progress, installs and relaunches', async () => {
    const update = fakeUpdate('0.3.0', [
      { event: 'Started', data: { contentLength: 200 } },
      { event: 'Progress', data: { chunkLength: 50 } },
      { event: 'Progress', data: { chunkLength: 150 } },
      { event: 'Finished' },
    ]);
    const { backend, relaunch } = fakeBackend({ update });
    const store = createUpdaterStore(backend);
    await store.getState().checkForUpdates();

    const phases: string[] = [];
    const snapshots: Array<{ downloaded: number; total: number | null }> = [];
    const unsubscribe = store.subscribe((state) => {
      phases.push(state.phase);
      snapshots.push({ downloaded: state.downloadedBytes, total: state.totalBytes });
    });
    await store.getState().installUpdate();
    unsubscribe();

    expect(update.calls).toBe(1);
    expect(relaunch).toHaveBeenCalledTimes(1);
    expect(phases).toContain('downloading');
    expect(phases).toContain('installing');
    expect(phases.at(-1)).toBe('restarting');
    expect(snapshots).toContainEqual({ downloaded: 0, total: 200 });
    expect(snapshots).toContainEqual({ downloaded: 50, total: 200 });
    expect(snapshots).toContainEqual({ downloaded: 200, total: 200 });
    expect(store.getState()).toMatchObject({
      phase: 'restarting',
      downloadedBytes: 200,
      totalBytes: 200,
      error: null,
    });
  });

  it('reports download failures in Settings and allows a retry', async () => {
    let failures = 1;
    const update: UpdaterUpdate = {
      version: '0.3.0',
      async downloadAndInstall(): Promise<void> {
        if (failures > 0) {
          failures -= 1;
          throw new Error('disk full');
        }
      },
    };
    const { backend, relaunch } = fakeBackend({ update });
    const store = createUpdaterStore(backend);
    await store.getState().checkForUpdates();

    await store.getState().installUpdate();
    expect(store.getState()).toMatchObject({
      phase: 'error',
      error: 'disk full',
      availableVersion: '0.3.0',
    });
    expect(relaunch).not.toHaveBeenCalled();
    expect(isUpdateBannerVisible(store.getState())).toBe(false);

    await store.getState().installUpdate();
    expect(relaunch).toHaveBeenCalledTimes(1);
    expect(store.getState().phase).toBe('restarting');
  });

  it('ignores checks and installs while an install is in progress', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const update: UpdaterUpdate = {
      version: '0.3.0',
      async downloadAndInstall(): Promise<void> {
        await gate;
      },
    };
    const { backend, check } = fakeBackend({ update });
    const store = createUpdaterStore(backend);
    await store.getState().checkForUpdates();
    expect(check).toHaveBeenCalledTimes(1);

    const installing = store.getState().installUpdate();
    expect(store.getState().phase).toBe('downloading');
    await store.getState().checkForUpdates();
    expect(check).toHaveBeenCalledTimes(1);
    await store.getState().installUpdate();
    expect(store.getState().phase).toBe('downloading');

    release();
    await installing;
    expect(store.getState().phase).toBe('restarting');
  });

  it('hides the banner after Later until a newer version is offered', async () => {
    const first = fakeUpdate('0.3.0');
    const { backend, check } = fakeBackend({ update: first });
    const store = createUpdaterStore(backend);
    await store.getState().checkForUpdates();
    expect(isUpdateBannerVisible(store.getState())).toBe(true);

    store.getState().dismissUpdate();
    expect(store.getState().dismissedVersion).toBe('0.3.0');
    expect(isUpdateBannerVisible(store.getState())).toBe(false);

    await store.getState().checkForUpdates();
    expect(isUpdateBannerVisible(store.getState())).toBe(false);
    expect(first.closed).toBe(0);

    const second = fakeUpdate('0.4.0');
    check.mockResolvedValue(second);
    await store.getState().checkForUpdates();
    expect(store.getState().availableVersion).toBe('0.4.0');
    expect(isUpdateBannerVisible(store.getState())).toBe(true);
    expect(first.closed).toBe(1);
  });

  it('does nothing when installUpdate is called without a pending update', async () => {
    const { backend, relaunch } = fakeBackend({ update: null });
    const store = createUpdaterStore(backend);
    await store.getState().checkForUpdates();
    await store.getState().installUpdate();
    expect(store.getState().phase).toBe('current');
    expect(relaunch).not.toHaveBeenCalled();
  });
});

describe('startUpdateChecker', () => {
  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  });

  it('primes the version and checks once after the launch delay on desktop', () => {
    vi.useFakeTimers();
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: {},
      configurable: true,
      writable: true,
    });
    const loadVersion = vi.fn(async () => undefined);
    const check = vi.fn(async () => undefined);
    const store = { getState: () => ({ loadVersion, checkForUpdates: check }) };
    const cancel = startUpdateChecker(10_000, store);
    expect(loadVersion).toHaveBeenCalledTimes(1);
    expect(check).not.toHaveBeenCalled();
    vi.advanceTimersByTime(9_999);
    expect(check).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(check).toHaveBeenCalledTimes(1);
    cancel();
  });

  it('cancels the pending check and skips the timer outside desktop', () => {
    vi.useFakeTimers();
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: {},
      configurable: true,
      writable: true,
    });
    const check = vi.fn(async () => undefined);
    const store = {
      getState: () => ({ loadVersion: vi.fn(async () => undefined), checkForUpdates: check }),
    };
    startUpdateChecker(5_000, store)();
    vi.advanceTimersByTime(10_000);
    expect(check).not.toHaveBeenCalled();

    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
    startUpdateChecker(5_000, store);
    vi.advanceTimersByTime(10_000);
    expect(check).not.toHaveBeenCalled();
  });
});
