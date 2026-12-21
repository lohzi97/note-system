import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Locator } from '@playwright/test';
import { E2E_TOKEN } from './constants';
import { FIXTURE_PATHS } from './fixture-vault';
import {
  closeDevices,
  connect,
  contentOf,
  editorContent,
  noteItem,
  noteItemById,
  openDevice,
  previewBody,
  recordLatency,
  restBootstrap,
  restNoteHistory,
  restNoteRevision,
  selectNote,
  waitForServer,
} from './helpers';

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = join(webRoot, 'dist');

test.afterEach(async () => {
  await closeDevices();
});

test('1. first run shows the setup card and bootstraps the fixture vault', async ({ browser }) => {
  const { page } = await openDevice(browser);
  await page.goto('/');
  await expect(page.getByTestId('app')).toHaveAttribute('data-view', 'setup');
  await expect(page.getByTestId('setup-card')).toBeVisible();

  // An empty token is rejected client-side before anything is saved.
  await page.getByTestId('setup-connect').click();
  await expect(page.getByTestId('setup-error')).toContainText('Enter the server token');

  await page.getByTestId('setup-token').fill(E2E_TOKEN);
  await page.getByTestId('setup-connect').click();
  await expect(page.getByTestId('app')).toHaveAttribute('data-view', 'notes');
  await expect(page.getByTestId('status-bar')).toHaveAttribute('data-status', 'live', {
    timeout: 20_000,
  });
  await expect(page.getByTestId('setup-card')).toHaveCount(0);
  await expect(page.getByTestId('status-text')).toContainText('Live');

  await expect(page.getByTestId('note-item')).toHaveCount(3);
  for (const notePath of [FIXTURE_PATHS.welcome, FIXTURE_PATHS.second, FIXTURE_PATHS.third]) {
    await expect(noteItem(page, notePath)).toBeVisible();
  }
  // The local media file was indexed as an asset alongside the notes.
  const snapshot = await restBootstrap();
  expect(snapshot.assets.map((asset) => asset.path)).toContain(FIXTURE_PATHS.image);
});

test('2. live sync: a note created on A reaches B within 3 s', async ({ browser }) => {
  const a = await openDevice(browser);
  const b = await openDevice(browser);
  await connect(a.page);
  await connect(b.page);

  await a.page.getByTestId('new-note-button').click();
  const workspaceA = a.page.getByTestId('note-workspace');
  await expect(workspaceA).toBeVisible();
  const noteId = await workspaceA.getAttribute('data-note-id');
  expect(noteId).toBeTruthy();

  const editor = editorContent(a.page);
  await editor.click();
  await a.page.keyboard.type('# Hello from A');
  await a.page.keyboard.press('Enter');
  await a.page.keyboard.type('Synced line from device A.');
  const stoppedTypingAt = Date.now();
  await expect(editor).toContainText('# Hello from A');

  // B shows the new note in its list without any manual refresh.
  const bItem = noteItemById(b.page, noteId ?? '');
  await expect(bItem).toBeVisible({ timeout: 3_000 });
  recordLatency(
    'A→B new note visible in B list (from last keystroke, includes 800 ms debounce)',
    Date.now() - stoppedTypingAt,
  );

  const openedAt = Date.now();
  await bItem.getByTestId('note-item-select').click();
  await expect(previewBody(b.page).locator('h1')).toContainText('Hello from A', {
    timeout: 3_000,
  });
  recordLatency('A→B note content rendered on B (from opening the note)', Date.now() - openedAt);
  await b.page.screenshot({ path: '/tmp/c3-live-sync.png' });
});

test('3. rename propagates to B and to the server', async ({ browser }) => {
  const a = await openDevice(browser);
  const b = await openDevice(browser);
  await connect(a.page);
  await connect(b.page);

  await selectNote(a.page, FIXTURE_PATHS.third);
  const titleInput = a.page.getByTestId('note-title-input');
  await expect(titleInput).toHaveValue('Third');

  const renamedAt = Date.now();
  await titleInput.fill('Third Renamed');
  await titleInput.press('Enter');

  const newPath = 'Projects/Third Renamed.md';
  await expect(noteItem(b.page, newPath).getByTestId('note-item-title')).toHaveText(
    'Third Renamed',
    { timeout: 3_000 },
  );
  recordLatency(
    'A→B rename visible in B list (from committing the new title)',
    Date.now() - renamedAt,
  );

  const renamedOnServerAt = Date.now();
  await waitForServer(
    (snapshot) =>
      snapshot.notes.some((note) => note.path === newPath && note.title === 'Third Renamed') &&
      !snapshot.notes.some((note) => note.path === FIXTURE_PATHS.third),
    3_000,
    'renamed note on the server',
  );
  recordLatency('rename visible via bootstrap REST (from commit)', Date.now() - renamedOnServerAt);
});

test('4. delete → trash → restore propagates to both devices', async ({ browser }) => {
  const a = await openDevice(browser);
  const b = await openDevice(browser);
  await connect(a.page);
  await connect(b.page);

  const itemA = noteItem(a.page, FIXTURE_PATHS.welcome);
  await expect(itemA).toBeVisible();
  const noteId = await itemA.getAttribute('data-note-id');
  expect(noteId).toBeTruthy();
  await itemA.getByTestId('note-item-select').click();
  await expect(a.page.getByTestId('note-title-input')).toHaveValue('Welcome');

  const bItem = noteItemById(b.page, noteId ?? '');
  await expect(bItem).toBeVisible();

  a.page.once('dialog', (dialog) => void dialog.accept());
  const deletedAt = Date.now();
  await a.page.getByTestId('delete-note').click();
  await expect(bItem).toHaveCount(0, { timeout: 3_000 });
  recordLatency(
    'A→B delete removes the note from B list (from clicking Delete)',
    Date.now() - deletedAt,
  );

  await a.page.getByTestId('nav-trash').click();
  await expect(a.page.getByTestId('app')).toHaveAttribute('data-view', 'trash');
  const trashItem = noteItemById(a.page, noteId ?? '');
  await expect(trashItem).toBeVisible();
  await expect(trashItem.getByTestId('note-item-title')).toHaveText('Welcome');

  const restoredAt = Date.now();
  await trashItem.getByTestId('note-item-restore').click();
  await expect(a.page.getByTestId('app')).toHaveAttribute('data-view', 'notes');
  await expect(noteItemById(a.page, noteId ?? '')).toBeVisible({ timeout: 3_000 });
  await expect(bItem).toBeVisible({ timeout: 3_000 });
  recordLatency(
    'A→B restore visible again in both lists (from clicking Restore)',
    Date.now() - restoredAt,
  );

  const snapshot = await restBootstrap();
  const restored = snapshot.notes.find((note) => note.id === noteId);
  expect(restored?.path).toBe(FIXTURE_PATHS.welcome);
  expect(restored?.deletedAt).toBeNull();
});

test('5. offline edit survives reconnect and reaches the server', async ({ browser }) => {
  const a = await openDevice(browser);
  await connect(a.page);
  await selectNote(a.page, FIXTURE_PATHS.welcome);
  const editor = editorContent(a.page);
  await expect(editor).toContainText('Welcome to Notes');

  await a.context.setOffline(true);
  await expect(a.page.getByTestId('status-bar')).toHaveAttribute('data-status', 'offline', {
    timeout: 5_000,
  });
  await expect(a.page.getByTestId('offline-banner')).toBeVisible();

  const marker = 'OFFLINE-EDIT-MARKER-5';
  await editor.click();
  await a.page.keyboard.press('Control+End');
  await a.page.keyboard.type(` ${marker}`);
  await expect(a.page.getByTestId('status-text')).toContainText('Offline · 1 pending', {
    timeout: 5_000,
  });

  const offlineSnapshot = await restBootstrap();
  expect(contentOf(offlineSnapshot, FIXTURE_PATHS.welcome) ?? '').not.toContain(marker);

  const reconnectAt = Date.now();
  await a.context.setOffline(false);
  await expect(a.page.getByTestId('status-bar')).toHaveAttribute('data-status', 'live', {
    timeout: 10_000,
  });
  await expect(a.page.getByTestId('offline-banner')).toHaveCount(0);
  recordLatency('offline → reconnect → Live status', Date.now() - reconnectAt, 10_000);

  const { snapshot, elapsedMs } = await waitForServer(
    (state) => (contentOf(state, FIXTURE_PATHS.welcome) ?? '').includes(marker),
    3_000,
    'offline edit on the server',
  );
  recordLatency('offline edit readable via bootstrap REST (from status Live)', elapsedMs);
  expect(contentOf(snapshot, FIXTURE_PATHS.welcome) ?? '').toContain(marker);
});

test('6. concurrent edits produce a conflict copy and never lose data', async ({ browser }) => {
  const a = await openDevice(browser);
  const b = await openDevice(browser);
  const consoleErrors: string[] = [];
  a.page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));
  a.page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`console.error: ${message.text()}`);
  });

  await connect(a.page);
  await connect(b.page);

  const originalPath = FIXTURE_PATHS.second;
  await selectNote(a.page, originalPath);
  await selectNote(b.page, originalPath);
  const aEditor = editorContent(a.page);
  const bEditor = editorContent(b.page);
  await expect(aEditor).toContainText('Second note');
  await expect(bEditor).toContainText('Second note');
  await expect(a.page.getByTestId('note-workspace')).toHaveAttribute('data-note-id', /.+/);
  expect(await a.page.getByTestId('note-workspace').getAttribute('data-note-id')).toBe(
    await b.page.getByTestId('note-workspace').getAttribute('data-note-id'),
  );

  await a.context.setOffline(true);
  await b.context.setOffline(true);
  await expect(a.page.getByTestId('status-bar')).toHaveAttribute('data-status', 'offline', {
    timeout: 5_000,
  });
  await expect(b.page.getByTestId('status-bar')).toHaveAttribute('data-status', 'offline', {
    timeout: 5_000,
  });

  await aEditor.click();
  await a.page.keyboard.press('Control+End');
  await a.page.keyboard.type(' VERSION-A');
  await expect(a.page.getByTestId('status-text')).toContainText('Offline · 1 pending', {
    timeout: 5_000,
  });

  await bEditor.click();
  await b.page.keyboard.press('Control+End');
  await b.page.keyboard.type(' VERSION-B');
  await expect(b.page.getByTestId('status-text')).toContainText('Offline · 1 pending', {
    timeout: 5_000,
  });

  // B syncs first: its version becomes the server's copy.
  await b.context.setOffline(false);
  await expect(b.page.getByTestId('status-bar')).toHaveAttribute('data-status', 'live', {
    timeout: 10_000,
  });
  await waitForServer(
    (snapshot) => (contentOf(snapshot, originalPath) ?? '').includes('VERSION-B'),
    3_000,
    'B version accepted by the server',
  );

  // A comes back online and its put loses the race: the server keeps B's text and writes A's
  // text to a conflict copy, which A surfaces in the conflict banner.
  const aOnlineAt = Date.now();
  await a.context.setOffline(false);
  const banner = a.page.getByTestId('conflict-banner');
  await expect(banner).toBeVisible({ timeout: 10_000 });
  const conflictPath = await banner.getAttribute('data-conflict-path');
  expect(conflictPath).toBeTruthy();
  recordLatency('offline conflict → conflict banner visible on A', Date.now() - aOnlineAt, 10_000);
  await expect(a.page.getByTestId('status-bar')).toHaveAttribute('data-status', 'live', {
    timeout: 10_000,
  });

  const { snapshot, elapsedMs } = await waitForServer(
    (state) =>
      (contentOf(state, originalPath) ?? '').includes('VERSION-B') &&
      (contentOf(state, conflictPath ?? '') ?? '').includes('VERSION-A'),
    3_000,
    'conflict copy on the server',
  );
  recordLatency('conflict copy readable via bootstrap REST (from banner)', elapsedMs);
  expect(conflictPath).toMatch(/^Notes\/Second \(conflict \d{4}-\d{2}-\d{2} \d{2}-\d{2}\)\.md$/);
  const original = snapshot.notes.find((note) => note.path === originalPath);
  const copy = snapshot.notes.find((note) => note.path === conflictPath);
  expect(original?.content).toContain('VERSION-B');
  expect(original?.content).not.toContain('VERSION-A');
  expect(copy?.content).toContain('VERSION-A');
  expect(copy?.content).not.toContain('VERSION-B');
  expect(copy?.id).not.toBe(original?.id);

  expect(consoleErrors, `A console errors:\n${consoleErrors.join('\n')}`).toEqual([]);
});

test('7. preview renders the cached relative image, KaTeX and highlighted code', async ({
  browser,
}) => {
  const a = await openDevice(browser);
  await connect(a.page);
  await selectNote(a.page, FIXTURE_PATHS.welcome);
  await expect(editorContent(a.page)).toContainText('Welcome to Notes');
  await a.page.locator('[data-mode="split"]').click();

  const body = previewBody(a.page);
  await expect(body.locator('h1')).toContainText('Welcome to Notes');
  await expect(body.locator('table')).toBeVisible();
  await expect(body.locator('input[type="checkbox"]').first()).toBeAttached();
  await expect(body.locator('.katex').first()).toBeVisible({ timeout: 15_000 });
  await expect(body.locator('pre.shiki').first()).toBeVisible({ timeout: 15_000 });

  const image = body.locator('img[alt="pic"]');
  await expect(image).toHaveAttribute('src', /^blob:/, { timeout: 15_000 });
  await expect
    .poll(async () => image.evaluate((node) => (node as HTMLImageElement).naturalWidth), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  const imageFacts = await image.evaluate((node) => {
    const img = node as HTMLImageElement;
    return { src: img.src, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight };
  });
  expect(imageFacts.src.startsWith('blob:')).toBe(true);
  expect(imageFacts.naturalWidth).toBe(64);
  expect(imageFacts.naturalHeight).toBe(64);

  // The mermaid fence hydrates asynchronously after the markdown render.
  await expect(body.locator('.mermaid[data-processed="true"] svg').first()).toBeVisible({
    timeout: 30_000,
  });
  await a.page.screenshot({ path: '/tmp/c3-preview.png' });
});

test('8. search filters the note list and clearing restores it', async ({ browser }) => {
  const a = await openDevice(browser);
  await connect(a.page);
  const items = a.page.getByTestId('note-item');
  await expect(items.first()).toBeVisible();
  const allCount = await items.count();
  expect(allCount).toBeGreaterThanOrEqual(3);

  const search = a.page.getByTestId('search-input');
  await search.fill('quokka');
  await expect(items).toHaveCount(1, { timeout: 5_000 });
  await expect(noteItem(a.page, FIXTURE_PATHS.welcome)).toBeVisible();

  await search.fill('');
  await expect(items).toHaveCount(allCount, { timeout: 5_000 });
});

test('9. reload keeps settings, notes and the selected note', async ({ browser }) => {
  const a = await openDevice(browser);
  await connect(a.page);
  await selectNote(a.page, FIXTURE_PATHS.welcome);
  const workspace = a.page.getByTestId('note-workspace');
  await expect(workspace).toBeVisible();
  const noteId = await workspace.getAttribute('data-note-id');
  expect(noteId).toBeTruthy();
  await expect(a.page.getByTestId('note-title-input')).toHaveValue('Welcome');

  await a.page.reload();
  await expect(a.page.getByTestId('status-bar')).toHaveAttribute('data-status', 'live', {
    timeout: 20_000,
  });
  await expect(a.page.getByTestId('setup-card')).toHaveCount(0);
  await expect(a.page.getByTestId('app')).toHaveAttribute('data-view', 'notes');
  await expect(a.page.getByTestId('note-item').first()).toBeVisible();
  expect(await a.page.getByTestId('note-item').count()).toBeGreaterThanOrEqual(3);
  await expect(a.page.getByTestId('note-workspace')).toHaveAttribute('data-note-id', noteId ?? '');
  await expect(a.page.getByTestId('note-title-input')).toHaveValue('Welcome');
});

test('10. PWA manifest and icons are served', async ({ request }) => {
  // Icons from the Vite dev server (apps/web/public).
  for (const icon of ['pwa-192x192.png', 'pwa-256x256.png', 'pwa-512x512.png']) {
    const response = await request.get(`/${icon}`);
    expect(response.status(), `${icon} status`).toBe(200);
    expect(response.headers()['content-type'], `${icon} content-type`).toContain('image/png');
  }

  // The manifest comes from the production build (vite-plugin-pwa is disabled in dev and the
  // service worker must stay off in dev), served here by a throwaway static file server.
  const builtManifest = JSON.parse(readFileSync(join(distDir, 'manifest.webmanifest'), 'utf8')) as {
    name: string;
  };
  expect(builtManifest.name).toBe('NoteSy');
  const contentTypes: Record<string, string> = {
    '.webmanifest': 'application/manifest+json',
    '.png': 'image/png',
  };
  const staticServer = createServer((req, res) => {
    const pathname = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
    const filePath = join(distDir, pathname);
    if (!filePath.startsWith(distDir) || extname(filePath) === '') {
      res.statusCode = 404;
      res.end('not found');
      return;
    }
    try {
      const data = readFileSync(filePath);
      res.statusCode = 200;
      res.setHeader('Content-Type', contentTypes[extname(filePath)] ?? 'application/octet-stream');
      res.end(data);
    } catch {
      res.statusCode = 404;
      res.end('not found');
    }
  });
  await new Promise<void>((resolveListen) => staticServer.listen(0, '127.0.0.1', resolveListen));
  try {
    const { port } = staticServer.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;
    const manifestResponse = await fetch(`${base}/manifest.webmanifest`);
    expect(manifestResponse.status).toBe(200);
    expect(manifestResponse.headers.get('content-type')).toContain('application/manifest+json');
    const manifest = (await manifestResponse.json()) as {
      name: string;
      display: string;
      icons: { src: string; sizes: string; type: string }[];
    };
    expect(manifest.name).toBe('NoteSy');
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons.map((icon) => icon.src)).toEqual([
      'pwa-192x192.png',
      'pwa-256x256.png',
      'pwa-512x512.png',
    ]);
    for (const icon of manifest.icons) {
      const iconResponse = await fetch(`${base}/${icon.src}`);
      expect(iconResponse.status, `${icon.src} in build status`).toBe(200);
      expect(iconResponse.headers.get('content-type')).toContain('image/png');
    }
  } finally {
    await new Promise<void>((resolveClose, rejectClose) =>
      staticServer.close((error) => (error ? rejectClose(error) : resolveClose())),
    );
  }
});

test('11. history lists the revisions, diffs the oldest and restores it at a new rev', async ({
  browser,
}) => {
  const a = await openDevice(browser);
  await connect(a.page);

  await a.page.getByTestId('new-note-button').click();
  const workspace = a.page.getByTestId('note-workspace');
  await expect(workspace).toBeVisible();
  const noteId = await workspace.getAttribute('data-note-id');
  expect(noteId).toBeTruthy();
  const id = noteId ?? '';

  // Wait for the creation put before typing so the edits become separate revisions.
  const created = await waitForServer(
    (snapshot) => snapshot.notes.some((note) => note.id === id),
    10_000,
    'new note on the server',
  );
  const creationRev = created.snapshot.notes.find((note) => note.id === id)?.rev ?? 0;
  expect(creationRev).toBeGreaterThan(0);

  const editor = editorContent(a.page);
  await editor.click();
  await a.page.keyboard.type('# History test');
  await a.page.keyboard.press('Enter');
  await a.page.keyboard.type('first line');
  const firstEdit = await waitForServer(
    (snapshot) =>
      (snapshot.notes.find((note) => note.id === id)?.content ?? '').includes('first line'),
    5_000,
    'first edit on the server',
  );
  const firstRev = firstEdit.snapshot.notes.find((note) => note.id === id)?.rev ?? 0;
  expect(firstRev).toBeGreaterThan(creationRev);

  await a.page.keyboard.press('Control+End');
  await a.page.keyboard.press('Enter');
  await a.page.keyboard.type('second line');
  const secondEdit = await waitForServer(
    (snapshot) =>
      (snapshot.notes.find((note) => note.id === id)?.content ?? '').includes('second line'),
    5_000,
    'second edit on the server',
  );
  const latestRev = secondEdit.snapshot.notes.find((note) => note.id === id)?.rev ?? 0;
  expect(latestRev).toBeGreaterThan(firstRev);

  // The API lists all three revisions newest first, including the current one.
  const history = await restNoteHistory(id);
  expect(history.revisions.map((revision) => revision.rev)).toEqual([
    latestRev,
    firstRev,
    creationRev,
  ]);
  expect(history.note.rev).toBe(latestRev);
  const oldest = await restNoteRevision(id, creationRev);

  await a.page.getByTestId('history-open').click();
  const dialog = a.page.getByTestId('history-dialog');
  await expect(dialog).toBeVisible();
  const revisionRows = dialog.locator('[data-testid^="history-rev-"]');
  await expect(revisionRows).toHaveCount(3);
  await expect(
    dialog.getByTestId(`history-rev-${latestRev}`).getByTestId('history-current'),
  ).toBeVisible();

  await dialog.getByTestId(`history-rev-${creationRev}`).click();
  const diff = a.page.getByTestId('history-diff');
  await expect(diff).toBeVisible();
  await expect(diff.locator('[data-diff="added"]', { hasText: 'second line' })).toBeVisible();
  await expect(diff.locator('[data-diff="added"]', { hasText: 'first line' })).toBeVisible();
  await expect(diff.locator('[data-diff="removed"]').first()).toBeVisible();

  // Preview toggle renders the revision body without its frontmatter.
  await dialog.getByTestId(`history-rev-${firstRev}`).click();
  await expect(diff.locator('[data-diff="added"]', { hasText: 'second line' })).toBeVisible();
  await dialog.getByTestId('history-mode-preview').click();
  await expect(a.page.getByTestId('history-preview')).toContainText('first line');
  await expect(a.page.getByTestId('history-preview')).not.toContainText('second line');
  await dialog.getByTestId('history-mode-diff').click();
  await dialog.getByTestId(`history-rev-${creationRev}`).click();
  await expect(diff).toBeVisible();
  await expect(diff.locator('[data-diff="added"]', { hasText: 'second line' })).toBeVisible();

  await dialog.getByTestId('history-restore').click();
  await dialog.getByTestId('history-restore-confirm').click();
  await expect(dialog.getByTestId('history-restored')).toHaveText('Restored');

  // The restored content lands as a new revision; the old content is unchanged.
  const restored = await waitForServer(
    (snapshot) => {
      const note = snapshot.notes.find((item) => item.id === id);
      return note !== undefined && note.rev > latestRev && note.content === oldest.content;
    },
    5_000,
    'restored revision on the server',
  );
  const restoredNote = restored.snapshot.notes.find((item) => item.id === id);
  expect(restoredNote?.content).toBe(oldest.content);
  expect(restoredNote?.content ?? '').not.toContain('second line');
  expect(restoredNote?.rev ?? 0).toBeGreaterThan(latestRev);
  expect((await restNoteRevision(id, latestRev)).content).toContain('second line');

  await dialog.getByTestId('history-close').click();
  await expect(dialog).toHaveCount(0);
});

test('12. the left sidebar collapses, remembers the state and gives its width to the editor', async ({
  browser,
}) => {
  const { page } = await openDevice(browser);
  await connect(page);
  await selectNote(page, FIXTURE_PATHS.welcome);

  const sidebar = page.getByTestId('sidebar');
  const noteList = page.getByTestId('note-list');
  const workspace = page.getByTestId('note-workspace');
  await expect(sidebar).toBeVisible();
  await expect(noteList).toBeVisible();
  await expect(workspace).toBeVisible();
  const noteId = await workspace.getAttribute('data-note-id');
  expect(noteId).toBeTruthy();

  const sidebarBox = await sidebar.boundingBox();
  const listBox = await noteList.boundingBox();
  const workspaceBox = await workspace.boundingBox();
  if (!sidebarBox || !listBox || !workspaceBox) throw new Error('missing pane bounding boxes');

  const toggle = page.getByTestId('left-sidebar-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle).toHaveAttribute('aria-label', 'Hide left sidebar');
  const editorNode = await editorContent(page).elementHandle();
  if (!editorNode) throw new Error('missing editor content element');
  await toggle.click();

  await expect(sidebar).toBeHidden();
  await expect(noteList).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toHaveAttribute('aria-label', 'Show left sidebar');
  await expect.poll(() => editorNode.evaluate((element) => element.isConnected)).toBe(true);
  const collapsedWorkspaceBox = await workspace.boundingBox();
  if (!collapsedWorkspaceBox) throw new Error('missing collapsed workspace box');
  expect(
    Math.abs(collapsedWorkspaceBox.width - (workspaceBox.width + sidebarBox.width + listBox.width)),
  ).toBeLessThanOrEqual(1);
  await expect(workspace).toHaveAttribute('data-note-id', noteId ?? '');
  await expect(page.getByTestId('editor-pane')).toBeVisible();
  expect(
    await page.evaluate(() => window.localStorage.getItem('note-system.left-sidebar-collapsed')),
  ).toBe('true');

  // Re-expanding with the shortcut reuses the same editor DOM node (no remount).
  await page.keyboard.press('Control+Backslash');
  await expect(sidebar).toBeVisible();
  await expect(noteList).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(() => editorNode.evaluate((element) => element.isConnected)).toBe(true);

  await page.keyboard.press('Control+Backslash');
  await expect(sidebar).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');

  await page.reload();
  await expect(page.getByTestId('status-bar')).toHaveAttribute('data-status', 'live', {
    timeout: 20_000,
  });
  await expect(sidebar).toBeHidden();
  await expect(noteList).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');

  await page.keyboard.press('Control+Backslash');
  await expect(sidebar).toBeVisible();
  await expect(noteList).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
});

test('13. templates fill new notes and empty notes offer them', async ({ browser }) => {
  const { page } = await openDevice(browser);
  await connect(page);

  const folderRow = (folder: string): Locator =>
    page.locator(`[data-testid="folder-row"][data-folder="${folder}"]`);
  const workspace = page.getByTestId('note-workspace');
  const waitForWorkspaceSwitch = async (previousId: string): Promise<string> => {
    let observed: string | null = null;
    await expect
      .poll(async () => {
        if ((await workspace.count()) === 0) return previousId;
        observed = await workspace.getAttribute('data-note-id');
        return observed ?? previousId;
      })
      .not.toBe(previousId);
    expect(observed).toBeTruthy();
    return observed ?? '';
  };
  const waitForNewNote = async (): Promise<string> => {
    const previousId =
      (await workspace.count()) === 0 ? '' : ((await workspace.getAttribute('data-note-id')) ?? '');
    await page.getByTestId('new-note-button').click();
    const id = await waitForWorkspaceSwitch(previousId);
    await expect(page.getByTestId('note-title-input')).toHaveValue(/^Untitled/);
    return id;
  };

  await folderRow('Projects').click();
  await expect(folderRow('Projects')).toHaveAttribute('aria-pressed', 'true');

  const firstId = await waitForNewNote();
  // A previous run may already have a Projects default that filled the new note; empty it so
  // the template picker offers "+ New template".
  const editor = editorContent(page);
  await editor.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  const picker = page.getByTestId('template-picker');
  await expect(picker).toBeVisible();
  await expect(picker.getByTestId('template-new')).toBeVisible();

  await picker.getByTestId('template-new').click();
  await expect(page.getByTestId('template-badge')).toBeVisible();
  const templateId = await waitForWorkspaceSwitch(firstId);
  await expect(page.getByTestId('note-title-input')).toHaveValue(/^Untitled/);
  await expect(folderRow('Projects/_templates')).toBeVisible();
  const templateItem = noteItemById(page, templateId);
  await expect(templateItem).toBeVisible();

  const templateEditor = editorContent(page);
  await templateEditor.click();
  await page.keyboard.type('TEMPLATE-BODY-13');
  await expect(templateEditor).toContainText('TEMPLATE-BODY-13');

  const defaultToggle = page.getByTestId('template-default-toggle');
  await expect(defaultToggle).toHaveAttribute('aria-pressed', 'false');
  await defaultToggle.click();
  await expect(defaultToggle).toHaveAttribute('aria-pressed', 'true');

  await folderRow('Projects').click();
  await expect(folderRow('Projects')).toHaveAttribute('aria-pressed', 'true');
  await waitForNewNote();
  await expect(page.getByTestId('template-picker')).toHaveCount(0);
  await expect(editorContent(page)).toContainText('TEMPLATE-BODY-13');
  await expect(noteItemById(page, templateId)).toHaveCount(0);

  await folderRow('Projects/_templates').click();
  await expect(templateItem).toBeVisible();
  await templateItem.getByTestId('note-item-select').click();
  await expect(workspace).toHaveAttribute('data-note-id', templateId);
  await expect(page.getByTestId('note-title-input')).toHaveValue(/^Untitled/);
  const templateToggle = page.getByTestId('template-default-toggle');
  await expect(templateToggle).toHaveAttribute('aria-pressed', 'true');
  await templateToggle.click();
  await expect(templateToggle).toHaveAttribute('aria-pressed', 'false');

  await folderRow('Projects').click();
  await expect(folderRow('Projects')).toHaveAttribute('aria-pressed', 'true');
  await waitForNewNote();
  await expect(editorContent(page)).not.toContainText('TEMPLATE-BODY-13');
  const emptyPicker = page.getByTestId('template-picker');
  await expect(emptyPicker).toBeVisible();
  const option = emptyPicker.locator(
    `[data-testid="template-option"][data-template-id="${templateId}"]`,
  );
  await expect(option).toHaveCount(1);
  await expect(option).toContainText('Untitled');
  await option.click();
  await expect(editorContent(page)).toContainText('TEMPLATE-BODY-13');
  await expect(page.getByTestId('template-picker')).toHaveCount(0);
});

// Scenario 11 (WebSocket reconnect after a server restart) is intentionally skipped: Playwright's
// webServer plugin owns the server process and exposes no handle to stop/restart it mid-run.
// Reconnect after the browser going offline is covered by scenarios 5 and 6.
