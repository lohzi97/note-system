import { useThemeStore, type ThemePreference } from './theme-store';

interface SegmentOption {
  value: ThemePreference;
  label: string;
}

const OPTIONS: readonly SegmentOption[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

/**
 * Mobile Settings control: one 44 px-tall row with a 44 px target per segment.
 * Track is `bg-control`; the active segment is `bg-raised` in light mode and `bg-line-strong`
 * in dark mode so it always reads lighter than its track.
 */
export function SegmentedThemeToggle() {
  const preference = useThemeStore((state) => state.preference);
  const setTheme = useThemeStore((state) => state.setTheme);
  return (
    <div
      role="group"
      aria-label="Theme"
      data-testid="theme-segment"
      className="grid auto-cols-fr grid-flow-col gap-1 rounded-xl bg-control p-1"
    >
      {OPTIONS.map((option) => {
        const active = preference === option.value;
        return (
          <button
            key={option.value}
            type="button"
            data-testid={`theme-segment-${option.value}`}
            aria-pressed={active}
            onClick={() => setTheme(option.value)}
            className={`inline-flex h-11 items-center justify-center rounded-lg text-[15px] leading-5 font-medium transition-colors duration-150 active:bg-hover ${
              active
                ? 'bg-raised text-fg shadow-sm dark:bg-line-strong'
                : 'text-fg-muted active:text-fg'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
