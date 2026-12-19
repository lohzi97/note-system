import type { ReactNode } from 'react';
import { useThemeStore, type ThemePreference } from './theme-store';

interface ThemeOption {
  value: ThemePreference;
  label: string;
  icon: ReactNode;
}

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-3.5 w-3.5"
    >
      {children}
    </svg>
  );
}

const OPTIONS: readonly ThemeOption[] = [
  {
    value: 'system',
    label: 'System theme',
    icon: (
      <Icon>
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="M8 20h8M12 16v4" />
      </Icon>
    ),
  },
  {
    value: 'light',
    label: 'Light theme',
    icon: (
      <Icon>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
      </Icon>
    ),
  },
  {
    value: 'dark',
    label: 'Dark theme',
    icon: (
      <Icon>
        <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
      </Icon>
    ),
  },
];

const BUTTON_CLASS =
  'inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent';

/** Three-way System / Light / Dark switch for the sidebar footer. */
export function ThemeToggle() {
  const preference = useThemeStore((state) => state.preference);
  const setTheme = useThemeStore((state) => state.setTheme);
  return (
    <div
      role="group"
      aria-label="Theme"
      className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-line bg-raised p-0.5"
    >
      {OPTIONS.map((option) => {
        const active = preference === option.value;
        return (
          <button
            key={option.value}
            type="button"
            data-testid={`theme-${option.value}`}
            aria-label={option.label}
            aria-pressed={active}
            title={option.label}
            onClick={() => setTheme(option.value)}
            className={`${BUTTON_CLASS} ${
              active
                ? 'bg-accent-soft text-accent-text'
                : 'text-fg-muted hover:bg-hover hover:text-fg'
            }`}
          >
            {option.icon}
          </button>
        );
      })}
    </div>
  );
}
