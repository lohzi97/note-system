import { useState, type FormEvent } from 'react';
import { defaultServerUrl, useSettingsStore } from './settings-store';

export interface SetupCardProps {
  onOpenSettings?: () => void;
  /** Phone layout: 44 px controls, 16 px inputs, tighter padding. */
  mobile?: boolean;
}

export function SetupCard({ onOpenSettings, mobile = false }: SetupCardProps) {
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
    <div className={`flex h-full items-center justify-center bg-app ${mobile ? 'p-4' : 'p-6'}`}>
      <form
        data-testid="setup-card"
        onSubmit={handleSubmit}
        className={`w-full max-w-md rounded-xl border border-line bg-pane shadow-sm ${
          mobile ? 'p-5' : 'p-6'
        }`}
      >
        <h1 className={`${mobile ? 'text-xl leading-7' : 'text-lg'} font-semibold text-fg`}>
          Connect to your server
        </h1>
        <p className={`mt-1 ${mobile ? 'text-[13px] leading-[18px]' : 'text-sm'} text-fg-muted`}>
          Enter the server address and the <code>NOTES_TOKEN</code> from your notes server. Notes
          you create stay on this device until the server is reachable.
        </p>

        <label className="mt-5 block">
          <span
            className={
              mobile
                ? 'text-[13px] leading-[18px] font-medium text-fg-muted'
                : 'text-sm font-medium text-fg-secondary'
            }
          >
            Server URL
          </span>
          <input
            type="url"
            data-testid="setup-server-url"
            value={serverUrl}
            onChange={(event) => setServerUrl(event.target.value)}
            spellCheck={false}
            autoComplete="off"
            className={
              mobile
                ? 'mt-1 h-11 w-full rounded-xl border border-line-strong bg-raised px-3 text-base text-fg focus:border-accent focus:outline-none'
                : 'mt-1 w-full rounded-md border border-line-strong px-3 py-2 text-sm text-fg focus:border-accent focus:outline-none'
            }
          />
        </label>

        <label className="mt-4 block">
          <span
            className={
              mobile
                ? 'text-[13px] leading-[18px] font-medium text-fg-muted'
                : 'text-sm font-medium text-fg-secondary'
            }
          >
            Token
          </span>
          <input
            type="password"
            data-testid="setup-token"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder="NOTES_TOKEN"
            spellCheck={false}
            autoComplete="off"
            autoFocus={!mobile}
            className={
              mobile
                ? 'mt-1 h-11 w-full rounded-xl border border-line-strong bg-raised px-3 font-mono text-base text-fg focus:border-accent focus:outline-none'
                : 'mt-1 w-full rounded-md border border-line-strong px-3 py-2 font-mono text-sm text-fg focus:border-accent focus:outline-none'
            }
          />
        </label>

        {error && (
          <p
            role="alert"
            data-testid="setup-error"
            className={`mt-3 ${mobile ? 'text-[13px] leading-[18px]' : 'text-sm'} text-danger`}
          >
            {error}
          </p>
        )}

        <div className="mt-5 flex items-center gap-3">
          <button
            type="submit"
            data-testid="setup-connect"
            className={
              mobile
                ? 'inline-flex h-11 items-center rounded-xl bg-accent-solid px-4 text-[15px] leading-5 font-medium text-accent-fg transition-colors duration-150 active:bg-accent-solid-hover'
                : 'rounded-md bg-accent-solid px-4 py-2 text-sm font-medium text-accent-fg hover:bg-accent-solid-hover'
            }
          >
            Connect
          </button>
          {onOpenSettings && (
            <button
              type="button"
              data-testid="setup-advanced"
              onClick={onOpenSettings}
              className={
                mobile
                  ? 'inline-flex h-11 items-center px-2 text-[15px] leading-5 text-fg-muted'
                  : 'text-sm text-fg-muted underline-offset-2 hover:underline'
              }
            >
              Advanced settings
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
