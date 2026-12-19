import { useState, type FormEvent } from 'react';
import { defaultServerUrl, useSettingsStore } from './settings-store';

export interface SetupCardProps {
  onOpenSettings?: () => void;
}

export function SetupCard({ onOpenSettings }: SetupCardProps) {
  const storedServerUrl = useSettingsStore((state) => state.serverUrl);
  const setSettings = useSettingsStore((state) => state.setSettings);
  const [serverUrl, setServerUrl] = useState(storedServerUrl || defaultServerUrl());
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedToken = token.trim();
    if (trimmedToken === '') {
      setError('Enter the server token to connect.');
      return;
    }
    setError(null);
    setSettings({ serverUrl, token: trimmedToken });
  };

  return (
    <div className="flex h-full items-center justify-center bg-slate-50 p-6">
      <form
        data-testid="setup-card"
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
      >
        <h1 className="text-lg font-semibold text-slate-900">Connect to your server</h1>
        <p className="mt-1 text-sm text-slate-500">
          Enter the server address and the <code>NOTES_TOKEN</code> from your notes server. Notes
          you create stay on this device until the server is reachable.
        </p>

        <label className="mt-5 block">
          <span className="text-sm font-medium text-slate-700">Server URL</span>
          <input
            type="url"
            data-testid="setup-server-url"
            value={serverUrl}
            onChange={(event) => setServerUrl(event.target.value)}
            spellCheck={false}
            autoComplete="off"
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
          />
        </label>

        <label className="mt-4 block">
          <span className="text-sm font-medium text-slate-700">Token</span>
          <input
            type="password"
            data-testid="setup-token"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder="NOTES_TOKEN"
            spellCheck={false}
            autoComplete="off"
            autoFocus
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
          />
        </label>

        {error && (
          <p role="alert" data-testid="setup-error" className="mt-3 text-sm text-red-600">
            {error}
          </p>
        )}

        <div className="mt-5 flex items-center gap-3">
          <button
            type="submit"
            data-testid="setup-connect"
            className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500"
          >
            Connect
          </button>
          {onOpenSettings && (
            <button
              type="button"
              data-testid="setup-advanced"
              onClick={onOpenSettings}
              className="text-sm text-slate-500 underline-offset-2 hover:underline"
            >
              Advanced settings
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
