import { useEffect, useState } from 'react';
import {
  exportVault,
  formatExportSize,
  isAndroidTauri,
  type ExportOutcome,
} from '../export/exportVault';
import { getAutostartEnabled, setAutostartEnabled } from '../tauri/desktop';
import { isDesktopTauri } from '../tauri/is-tauri';
import { SegmentedThemeToggle } from '../theme';
import { useUpdaterStore } from '../tauri/updater';
import {
  isTauriRuntime,
  testConnection,
  useSettingsStore,
  type ConnectionResult,
} from './settings-store';

export interface SettingsViewProps {
  onClose?: () => void;
  /** Renders the phone layout: cards, 44 px controls, no "Back to notes", desktop-only bits hidden. */
  mobile?: boolean;
}

export function SettingsView({ onClose, mobile = false }: SettingsViewProps) {
  const storedServerUrl = useSettingsStore((state) => state.serverUrl);
  const storedToken = useSettingsStore((state) => state.token);
  const setSettings = useSettingsStore((state) => state.setSettings);
  const mirrorEnabled = useSettingsStore((state) => state.mirrorEnabled);
  const mirrorDir = useSettingsStore((state) => state.mirrorDir);
  const setMirror = useSettingsStore((state) => state.setMirror);
  const closeToTray = useSettingsStore((state) => state.closeToTray === true);
  const setCloseToTray = useSettingsStore((state) => state.setCloseToTray);
  const tokenBackend = useSettingsStore((state) => state.tokenBackend);
  const keychainReason = useSettingsStore((state) => state.keychainReason);
  const updatePhase = useUpdaterStore((state) => state.phase);
  const currentVersion = useUpdaterStore((state) => state.currentVersion);
  const availableVersion = useUpdaterStore((state) => state.availableVersion);
  const updateError = useUpdaterStore((state) => state.error);
  const checkForUpdates = useUpdaterStore((state) => state.checkForUpdates);
  const installUpdate = useUpdaterStore((state) => state.installUpdate);
  const desktop = isTauriRuntime();
  const desktopUpdater = isDesktopTauri();
  const desktopOnly = isDesktopTauri();
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [autostartError, setAutostartError] = useState<string | null>(null);
  const [serverUrl, setServerUrl] = useState(storedServerUrl);
  const [token, setToken] = useState(storedToken);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<ConnectionResult | null>(null);
  const [saved, setSaved] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState<ExportOutcome | null>(null);
  const androidTauri = isAndroidTauri();

  useEffect(() => {
    setServerUrl(storedServerUrl);
    setToken(storedToken);
  }, [storedServerUrl, storedToken]);

  useEffect(() => {
    if (!desktopUpdater) return;
    let cancelled = false;
    void getAutostartEnabled().then((enabled) => {
      if (!cancelled) setAutostart(enabled);
    });
    return () => {
      cancelled = true;
    };
  }, [desktopUpdater]);

  const handleAutostart = async (checked: boolean): Promise<void> => {
    setAutostartError(null);
    const outcome = await setAutostartEnabled(checked);
    if (!outcome.ok) {
      setAutostartError(outcome.error ?? 'could not change autostart');
      return;
    }
    const enabled = await getAutostartEnabled();
    setAutostart(enabled ?? checked);
  };

  const updateBusy =
    updatePhase === 'checking' ||
    updatePhase === 'downloading' ||
    updatePhase === 'installing' ||
    updatePhase === 'restarting';
  let updateStatus: string;
  if (updatePhase === 'checking') {
    updateStatus =
      currentVersion !== null ? `You're on v${currentVersion} · Checking…` : 'Checking…';
  } else if (updatePhase === 'error') {
    updateStatus =
      currentVersion !== null
        ? `You're on v${currentVersion} · Update failed: ${updateError ?? 'unknown error'}`
        : `Update failed: ${updateError ?? 'unknown error'}`;
  } else if (updatePhase === 'downloading') {
    updateStatus = `You're on v${currentVersion ?? '?'} · Downloading v${availableVersion ?? '?'}…`;
  } else if (updatePhase === 'installing' || updatePhase === 'restarting') {
    updateStatus = `Installing v${availableVersion ?? '?'}…`;
  } else if (availableVersion !== null) {
    updateStatus = `You're on v${currentVersion ?? '?'} · v${availableVersion} available`;
  } else if (updatePhase === 'current') {
    updateStatus = `You're on v${currentVersion ?? '?'} · Up to date`;
  } else {
    updateStatus = currentVersion !== null ? `You're on v${currentVersion}` : '';
  }

  const dirty = serverUrl !== storedServerUrl || token.trim() !== storedToken;

  const handleSave = () => {
    setSettings({ serverUrl, token });
    setSaved(true);
    setResult(null);
  };

  const handleTest = async () => {
    setTesting(true);
    setSaved(false);
    setResult(null);
    const outcome = await testConnection({ serverUrl, token });
    setResult(outcome);
    setTesting(false);
  };

  const handleExport = async () => {
    setExporting(true);
    setExportStatus(null);
    const outcome = await exportVault();
    setExporting(false);
    if (outcome.status !== 'cancelled') setExportStatus(outcome);
  };

  const dataSection = (
    <section
      data-testid="settings-data"
      aria-label="Data"
      className={
        mobile
          ? 'mx-4 mt-6 rounded-xl border border-line bg-pane p-4'
          : 'mt-8 rounded-xl border border-line p-4'
      }
    >
      <h3 className="text-base font-semibold text-fg">Data</h3>
      <p
        className={
          mobile
            ? 'mt-2 text-[13px] leading-[18px] text-fg-muted'
            : 'mt-2 text-sm text-fg-secondary'
        }
      >
        Markdown files and attachments exactly as stored on the server.
      </p>
      <button
        type="button"
        data-testid="export-vault"
        onClick={() => void handleExport()}
        disabled={exporting}
        className={
          mobile
            ? 'mt-3 inline-flex h-11 items-center rounded-xl border border-line-strong bg-raised px-4 text-[15px] leading-5 font-medium text-fg-secondary transition-colors duration-150 active:bg-hover disabled:bg-control disabled:text-fg-muted'
            : 'mt-3 rounded-md border border-line-strong px-3 py-1.5 text-sm font-medium text-fg-secondary hover:bg-hover disabled:opacity-50'
        }
      >
        {exporting ? 'Preparing…' : 'Export vault (.zip)'}
      </button>
      {androidTauri && (
        <p
          data-testid="export-vault-android-hint"
          className={
            mobile ? 'mt-2 text-[13px] leading-[18px] text-fg-faint' : 'mt-2 text-xs text-fg-faint'
          }
        >
          Use the web app at notes.lohzi.com to export.
        </p>
      )}
      {exportStatus?.status === 'saved' && (
        <p
          data-testid="export-status"
          role="status"
          className={
            mobile ? 'mt-2 text-[13px] leading-[18px] text-fg-muted' : 'mt-2 text-sm text-fg-muted'
          }
        >
          {exportStatus.method === 'file' ? 'Saved' : 'Downloaded'} {exportStatus.filename} (
          {formatExportSize(exportStatus.bytes)}).
        </p>
      )}
      {exportStatus?.status === 'error' && (
        <p
          data-testid="export-error"
          role="alert"
          className={
            mobile ? 'mt-2 text-[13px] leading-[18px] text-danger' : 'mt-2 text-sm text-danger'
          }
        >
          Export failed: {exportStatus.error}
        </p>
      )}
    </section>
  );

  const desktopSection = (
    <section
      data-testid="settings-desktop"
      aria-label="Desktop"
      className={
        mobile
          ? 'mx-4 mt-6 rounded-xl border border-line bg-pane p-4'
          : 'mt-8 border-t border-line pt-6'
      }
    >
      <h3 className="text-base font-semibold text-fg">Desktop</h3>
      <p className="mt-2 text-sm text-fg-secondary" data-testid="settings-token-storage">
        {tokenBackend === 'keychain'
          ? 'Stored in system keychain'
          : `Stored in browser storage (keychain unavailable: ${keychainReason ?? 'unknown reason'})`}
      </p>
      <label className="mt-4 flex items-start gap-2">
        <input
          type="checkbox"
          data-testid="settings-mirror-enabled"
          checked={mirrorEnabled}
          onChange={(event) => setMirror({ enabled: event.target.checked })}
          className="mt-0.5 h-4 w-4 rounded border-line-strong"
        />
        <span>
          <span className="text-sm font-medium text-fg-secondary">Mirror notes to a folder</span>
          <span
            data-testid="settings-mirror-dir"
            className="mt-1 block break-all font-mono text-xs text-fg-muted"
          >
            {mirrorDir !== '' ? mirrorDir : 'Resolving default folder…'}
          </span>
          <span className="mt-1 block text-xs text-fg-faint">
            Files appear as plain markdown; edits there are not synced back.
          </span>
        </span>
      </label>
      {desktopUpdater && (
        <>
          <label className="mt-4 flex items-start gap-2">
            <input
              type="checkbox"
              data-testid="settings-close-to-tray"
              checked={closeToTray}
              onChange={(event) => setCloseToTray(event.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-line-strong"
            />
            <span>
              <span className="text-sm font-medium text-fg-secondary">Close to tray</span>
              <span className="mt-1 block text-xs text-fg-faint">
                Closing the window hides it to the tray; use the tray menu to quit.
              </span>
            </span>
          </label>
          <label className="mt-4 flex items-start gap-2">
            <input
              type="checkbox"
              data-testid="settings-autostart"
              checked={autostart === true}
              disabled={autostart === null}
              onChange={(event) => void handleAutostart(event.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-line-strong"
            />
            <span>
              <span className="text-sm font-medium text-fg-secondary">Start NoteSy at login</span>
              {autostart === null && (
                <span
                  data-testid="settings-autostart-hint"
                  className="mt-1 block text-xs text-fg-faint"
                >
                  Autostart is unavailable on this system.
                </span>
              )}
              {autostartError !== null && (
                <span
                  data-testid="settings-autostart-error"
                  role="status"
                  className="mt-1 block text-xs text-danger"
                >
                  Could not change autostart: {autostartError}
                </span>
              )}
            </span>
          </label>
          <div className="mt-6" data-testid="settings-updates">
            <h4 className="text-sm font-medium text-fg-secondary">Updates</h4>
            <p
              data-testid="settings-update-status"
              role="status"
              className="mt-1 text-sm text-fg-secondary"
            >
              {updateStatus}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="settings-check-updates"
                onClick={() => void checkForUpdates()}
                disabled={updateBusy}
                className="rounded-md border border-line-strong px-3 py-1.5 text-sm font-medium text-fg-secondary hover:bg-hover disabled:opacity-50"
              >
                {updatePhase === 'checking' ? 'Checking…' : 'Check for updates'}
              </button>
              {availableVersion !== null && !updateBusy && (
                <button
                  type="button"
                  data-testid="settings-install-update"
                  onClick={() => void installUpdate()}
                  className="rounded-md bg-accent-solid px-3 py-1.5 text-sm font-medium text-accent-fg hover:bg-accent-solid-hover disabled:opacity-50"
                >
                  Install v{availableVersion}
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );

  if (mobile) {
    return (
      <section
        data-testid="settings-view"
        data-mobile="true"
        aria-label="Settings"
        className="mobile-scroll flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-app"
      >
        <div className="pb-[calc(2rem+env(safe-area-inset-bottom))]">
          <p className="px-4 pt-4 text-[13px] leading-[18px] text-fg-muted">
            Notes live on your own server. The token is the <code>NOTES_TOKEN</code> value
            configured on the server; everything under <code>/api</code> and the sync socket uses
            it.
          </p>

          <h3 className="px-4 pt-6 pb-2 text-[13px] leading-[18px] font-medium tracking-wide text-fg-muted uppercase">
            Appearance
          </h3>
          <div className="mx-4 rounded-xl border border-line bg-pane p-2">
            <SegmentedThemeToggle />
          </div>

          <h3 className="px-4 pt-6 pb-2 text-[13px] leading-[18px] font-medium tracking-wide text-fg-muted uppercase">
            Connection
          </h3>
          <div className="mx-4 space-y-4 rounded-xl border border-line bg-pane p-4">
            <label className="block">
              <span className="text-[13px] leading-[18px] font-medium text-fg-muted">
                Server URL
              </span>
              <input
                type="url"
                data-testid="settings-server-url"
                value={serverUrl}
                onChange={(event) => setServerUrl(event.target.value)}
                placeholder="https://notes.example.com"
                spellCheck={false}
                autoComplete="off"
                className="mt-1 h-11 w-full rounded-xl border border-line-strong bg-raised px-3 text-base text-fg focus:border-accent focus:outline-none"
              />
              <span className="mt-1 block text-[13px] leading-[18px] text-fg-muted">
                With or without <code className="font-sans">https://</code>; a trailing slash is
                fine.
              </span>
            </label>

            <label className="block">
              <span className="text-[13px] leading-[18px] font-medium text-fg-muted">Token</span>
              <input
                type="password"
                data-testid="settings-token"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder="NOTES_TOKEN"
                spellCheck={false}
                autoComplete="off"
                className="mt-1 h-11 w-full rounded-xl border border-line-strong bg-raised px-3 font-mono text-base text-fg focus:border-accent focus:outline-none"
              />
            </label>
          </div>

          <div className="mx-4 mt-4 flex items-center gap-2">
            <button
              type="button"
              data-testid="settings-test"
              onClick={() => void handleTest()}
              disabled={testing}
              className="inline-flex h-11 flex-1 items-center justify-center rounded-xl border border-line-strong bg-raised px-4 text-[15px] leading-5 font-medium text-fg-secondary transition-colors duration-150 active:bg-hover disabled:bg-control disabled:text-fg-muted"
            >
              {testing ? 'Testing…' : 'Test connection'}
            </button>
            <button
              type="button"
              data-testid="settings-save"
              onClick={handleSave}
              disabled={!dirty}
              className="inline-flex h-11 flex-1 items-center justify-center rounded-xl bg-accent-solid px-4 text-[15px] leading-5 font-medium text-accent-fg transition-colors duration-150 active:bg-accent-solid-hover disabled:bg-control disabled:text-fg-muted"
            >
              Save
            </button>
          </div>
          <p
            className="mx-4 mt-3 min-h-[18px] text-[13px] leading-[18px] text-fg-muted"
            data-testid="settings-status"
            role="status"
          >
            {saved && !result ? 'Saved.' : ''}
            {result?.ok
              ? `Connected · server v${result.version}`
              : result
                ? `Connection failed: ${result.error}`
                : ''}
          </p>

          {dataSection}
          {desktopOnly && desktopSection}
        </div>
      </section>
    );
  }

  return (
    <section
      data-testid="settings-view"
      aria-label="Settings"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-pane"
    >
      <div className="mx-auto w-full max-w-xl px-6 py-8">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-xl font-semibold text-fg">Settings</h2>
          {onClose && (
            <button
              type="button"
              data-testid="settings-close"
              onClick={() => {
                if (dirty) handleSave();
                onClose();
              }}
              className="rounded-md border border-line px-3 py-1.5 text-sm text-fg-secondary hover:bg-hover"
            >
              Back to notes
            </button>
          )}
        </div>

        <p className="mt-2 text-sm text-fg-muted">
          Notes live on your own server. The token is the <code>NOTES_TOKEN</code> value configured
          on the server; everything under <code>/api</code> and the sync socket uses it.
        </p>

        <div className="mt-6 space-y-4">
          <label className="block">
            <span className="text-sm font-medium text-fg-secondary">Server URL</span>
            <input
              type="url"
              data-testid="settings-server-url"
              value={serverUrl}
              onChange={(event) => setServerUrl(event.target.value)}
              placeholder="https://notes.example.com"
              spellCheck={false}
              autoComplete="off"
              className="mt-1 w-full rounded-md border border-line-strong px-3 py-2 text-sm text-fg focus:border-accent focus:outline-none"
            />
            <span className="mt-1 block text-xs text-fg-faint">
              With or without <code className="font-sans">https://</code>; a trailing slash is fine.
            </span>
          </label>

          <label className="block">
            <span className="text-sm font-medium text-fg-secondary">Token</span>
            <input
              type="password"
              data-testid="settings-token"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder="NOTES_TOKEN"
              spellCheck={false}
              autoComplete="off"
              className="mt-1 w-full rounded-md border border-line-strong px-3 py-2 font-mono text-sm text-fg focus:border-accent focus:outline-none"
            />
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="settings-test"
              onClick={() => void handleTest()}
              disabled={testing}
              className="rounded-md border border-line-strong px-3 py-1.5 text-sm font-medium text-fg-secondary hover:bg-hover disabled:opacity-50"
            >
              {testing ? 'Testing…' : 'Test connection'}
            </button>
            <button
              type="button"
              data-testid="settings-save"
              onClick={handleSave}
              disabled={!dirty}
              className="rounded-md bg-accent-solid px-3 py-1.5 text-sm font-medium text-accent-fg hover:bg-accent-solid-hover disabled:opacity-50"
            >
              Save
            </button>
            <span className="text-sm text-fg-muted" data-testid="settings-status" role="status">
              {saved && !result ? 'Saved.' : ''}
              {result?.ok
                ? `Connected · server v${result.version}`
                : result
                  ? `Connection failed: ${result.error}`
                  : ''}
            </span>
          </div>
        </div>

        {dataSection}
        {desktop && desktopSection}
      </div>
    </section>
  );
}
