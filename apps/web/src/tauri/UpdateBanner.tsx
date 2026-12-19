import { isUpdateBannerVisible, useUpdaterStore } from './updater';

/**
 * Non-intrusive update banner: shows the available version with Install / Later, then download
 * progress and the restart notice in the same strip. Errors surface in Settings → Desktop.
 */
export function UpdateBanner() {
  const phase = useUpdaterStore((state) => state.phase);
  const availableVersion = useUpdaterStore((state) => state.availableVersion);
  const dismissedVersion = useUpdaterStore((state) => state.dismissedVersion);
  const downloadedBytes = useUpdaterStore((state) => state.downloadedBytes);
  const totalBytes = useUpdaterStore((state) => state.totalBytes);
  const installUpdate = useUpdaterStore((state) => state.installUpdate);
  const dismissUpdate = useUpdaterStore((state) => state.dismissUpdate);

  if (!isUpdateBannerVisible({ phase, availableVersion, dismissedVersion })) return null;
  if (availableVersion === null) return null;

  let progress = '';
  if (phase === 'downloading') {
    progress =
      totalBytes !== null && totalBytes > 0
        ? `Downloading v${availableVersion}… ${Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))}%`
        : `Downloading v${availableVersion}…`;
  } else if (phase === 'installing') {
    progress = `Installing v${availableVersion}…`;
  } else if (phase === 'restarting') {
    progress = `Restarting to finish v${availableVersion}…`;
  }

  return (
    <div
      data-testid="update-banner"
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-accent-soft px-4 py-1.5 text-xs text-accent-text"
    >
      {phase === 'available' ? (
        <>
          <span data-testid="update-available" className="min-w-0 flex-1 truncate">
            Update available — v{availableVersion}
          </span>
          <button
            type="button"
            data-testid="update-install"
            onClick={() => void installUpdate()}
            className="rounded border border-line-strong bg-raised px-2 py-0.5 font-medium text-fg hover:bg-hover"
          >
            Install
          </button>
          <button
            type="button"
            data-testid="update-later"
            onClick={dismissUpdate}
            className="rounded border border-line bg-raised px-2 py-0.5 text-fg-secondary hover:bg-hover"
          >
            Later
          </button>
        </>
      ) : (
        <span data-testid="update-progress" className="min-w-0 flex-1 truncate">
          {progress}
        </span>
      )}
    </div>
  );
}
