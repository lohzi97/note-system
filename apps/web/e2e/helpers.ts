import {
  devices,
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import type { BootstrapResponse } from '@notes/protocol';
import { E2E_TOKEN, SERVER_URL, WEB_URL } from './constants';

export interface Device {
  context: BrowserContext;
  page: Page;
}

const openContexts: BrowserContext[] = [];

/** Opens an isolated browser context (a separate device: own localStorage, IndexedDB and cookies). */
export async function openDevice(
  browser: Browser,
  viewport: { width: number; height: number } = { width: 1280, height: 900 },
): Promise<Device> {
  const context = await browser.newContext({
    baseURL: WEB_URL,
    serviceWorkers: 'block',
    viewport,
  });
  openContexts.push(context);
  const page = await context.newPage();
  return { context, page };
}

export async function closeDevices(): Promise<void> {
  for (const context of openContexts.splice(0)) await context.close();
}

const MOBILE_DEVICE_OPTIONS = {
  mobile: {
    ...devices['Pixel 7'],
    baseURL: WEB_URL,
    serviceWorkers: 'block' as const,
  },
  'mobile-small': {
    viewport: { width: 360, height: 800 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    baseURL: WEB_URL,
    serviceWorkers: 'block' as const,
  },
};

/**
 * Opens an isolated touch context matching the current mobile Playwright project (`mobile` is a
 * Pixel 7, `mobile-small` is 360×800). Other projects fall back to the Pixel 7 profile so the
 * tests still exercise the phone layout when run outside those projects.
 */
export async function openMobileDevice(browser: Browser): Promise<Device> {
  const small = test.info().project.name === 'mobile-small';
  const context = await browser.newContext(
    small ? MOBILE_DEVICE_OPTIONS['mobile-small'] : MOBILE_DEVICE_OPTIONS.mobile,
  );
  openContexts.push(context);
  const page = await context.newPage();
  return { context, page };
}

/** Fills the first-run setup card with the token and waits until the sync engine reports Live. */
export async function connect(page: Page, token: string = E2E_TOKEN): Promise<void> {
  await page.goto('/');
  await expect(page.getByTestId('setup-card')).toBeVisible();
  await page.getByTestId('setup-token').fill(token);
  await page.getByTestId('setup-connect').click();
  await expect(page.getByTestId('status-bar')).toHaveAttribute('data-status', 'live', {
    timeout: 20_000,
  });
}

/** Mobile first-run: fills the phone setup card with the token and waits until sync reports live. */
export async function connectMobile(page: Page, token: string = E2E_TOKEN): Promise<void> {
  await page.goto('/');
  await expect(page.getByTestId('setup-card')).toBeVisible();
  await page.getByTestId('setup-token').fill(token);
  await page.getByTestId('setup-connect').click();
  await expect(page.getByTestId('mobile-list')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-testid="mobile-sync-dot"]').first()).toHaveAttribute(
    'data-status',
    'live',
    { timeout: 20_000 },
  );
}

export function noteItem(page: Page, notePath: string): Locator {
  return page.locator(`[data-testid="note-item"][data-note-path="${notePath}"]`);
}

export function noteItemById(page: Page, id: string): Locator {
  return page.locator(`[data-testid="note-item"][data-note-id="${id}"]`);
}

export async function selectNote(page: Page, notePath: string): Promise<void> {
  await noteItem(page, notePath).getByTestId('note-item-select').click();
}

export function editorContent(page: Page): Locator {
  return page.locator('[data-testid="editor-pane"] .cm-content');
}

export function previewBody(page: Page): Locator {
  return page.locator('[data-testid="preview-pane"] .markdown-body');
}

/** Calls the server's bootstrap REST endpoint directly (bypassing the browser). */
export async function restBootstrap(token: string = E2E_TOKEN): Promise<BootstrapResponse> {
  const response = await fetch(`${SERVER_URL}/api/v1/bootstrap`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    throw new Error(`bootstrap failed: HTTP ${response.status}`);
  }
  return (await response.json()) as BootstrapResponse;
}

export interface ServerWaitResult {
  snapshot: BootstrapResponse;
  elapsedMs: number;
}

/** Polls bootstrap until `predicate` holds; bounded by `timeoutMs`. */
export async function waitForServer(
  predicate: (snapshot: BootstrapResponse) => boolean,
  timeoutMs: number,
  label: string,
): Promise<ServerWaitResult> {
  const startedAt = Date.now();
  let lastSnapshot: BootstrapResponse | undefined;
  let lastError: unknown;
  while (Date.now() - startedAt <= timeoutMs) {
    try {
      lastSnapshot = await restBootstrap();
      lastError = undefined;
      if (predicate(lastSnapshot)) {
        return { snapshot: lastSnapshot, elapsedMs: Date.now() - startedAt };
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const reason = lastError instanceof Error ? ` Last error: ${lastError.message}` : '';
  throw new Error(
    `Server state did not satisfy "${label}" within ${timeoutMs} ms.` +
      ` Notes: ${lastSnapshot?.notes.map((note) => note.path).join(', ') ?? 'none'}.${reason}`,
  );
}

/** Records a measured latency both as a Playwright annotation and in the test stdout. */
export function recordLatency(label: string, elapsedMs: number, budgetMs = 3_000): void {
  const budget =
    elapsedMs <= budgetMs ? `within ${budgetMs} ms budget` : `OVER ${budgetMs} ms budget`;
  const description = `${label}: ${elapsedMs} ms (${budget})`;
  test.info().annotations.push({ type: 'sync-latency-ms', description });
  console.log(`[latency] ${description}`);
}

export function contentOf(snapshot: BootstrapResponse, notePath: string): string | undefined {
  return snapshot.notes.find((note) => note.path === notePath)?.content;
}

export interface NoteHistoryPayload {
  note: {
    id: string;
    path: string;
    title: string;
    rev: number;
    hash: string;
    size: number;
    deletedAt: string | null;
  };
  revisions: Array<{ rev: number; hash: string; size: number; changedAt: string }>;
}

export interface NoteRevisionPayload {
  rev: number;
  hash: string;
  size: number;
  changedAt: string;
  content: string;
}

async function restGet<T>(path: string, token: string = E2E_TOKEN): Promise<T> {
  const response = await fetch(`${SERVER_URL}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    throw new Error(`GET ${path} failed: HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

/** Calls the server's note-history REST endpoint directly (bypassing the browser). */
export function restNoteHistory(
  noteId: string,
  token: string = E2E_TOKEN,
): Promise<NoteHistoryPayload> {
  return restGet<NoteHistoryPayload>(`/api/v1/notes/${encodeURIComponent(noteId)}/history`, token);
}

/** Calls the server's revision REST endpoint directly (bypassing the browser). */
export function restNoteRevision(
  noteId: string,
  rev: number,
  token: string = E2E_TOKEN,
): Promise<NoteRevisionPayload> {
  return restGet<NoteRevisionPayload>(
    `/api/v1/notes/${encodeURIComponent(noteId)}/revisions/${rev}`,
    token,
  );
}
