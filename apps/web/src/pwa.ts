import { registerSW } from 'virtual:pwa-register';

/** Registers the Workbox service worker for the production PWA build. */
export function registerPwa(): void {
  if (typeof window === 'undefined') return;
  if (!('serviceWorker' in navigator)) return;
  if (!import.meta.env.PROD) return;
  try {
    registerSW({ immediate: true });
  } catch {
    // Service worker registration is best-effort; the app works without it.
  }
}
