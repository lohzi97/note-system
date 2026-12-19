import { useEffect, useState } from 'react';
import {
  isTauriRuntime,
  testConnection,
  useSettingsStore,
  type ConnectionResult,
} from './settings-store';

export interface SettingsViewProps {
  onClose?: () => void;
}

export function SettingsView({ onClose }: SettingsViewProps) {
  const storedServerUrl = useSettingsStore((state) => state.serverUrl);
  const storedToken = useSettingsStore((state) => state.token);
  const setSettings = useSettingsStore((state) => state.setSettings);
  const mirrorEnabled = useSettingsStore((state) => state.mirrorEnabled);
  const mirrorDir = useSettingsStore((state) => state.mirrorDir);
  const setMirror = useSettingsStore((state) => state.setMirror);
  const tokenBackend = useSettingsStore((state) => state.tokenBackend);
  const keychainReason = useSettingsStore((state) => state.keychainReason);
  const desktop = isTauriRuntime();
  const [serverUrl, setServerUrl] = useState(storedServerUrl);
  const [token, setToken] = useState(storedToken);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<ConnectionResult | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setServerUrl(storedServerUrl);
    setToken(storedToken);
  }, [storedServerUrl, storedToken]);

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
              With or without <code>https://</code>; a trailing slash is fine.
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

        {desktop && (
          <section
            data-testid="settings-desktop"
            aria-label="Desktop"
            className="mt-8 border-t border-line pt-6"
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
                <span className="text-sm font-medium text-fg-secondary">
                  Mirror notes to a folder
                </span>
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
          </section>
        )}
      </div>
    </section>
  );
}
