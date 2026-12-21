import { expect, test, type Locator, type Page } from '@playwright/test';
import { FIXTURE_PATHS } from './fixture-vault';
import {
  closeDevices,
  connect,
  connectMobile,
  editorContent,
  openDevice,
  openMobileDevice,
  restBootstrap,
  waitForServer,
} from './helpers';

test.afterEach(async () => {
  await closeDevices();
});

function mobileRows(page: Page): Locator {
  return page.locator('li[data-testid^="mobile-row-"]');
}

function rowForPath(page: Page, notePath: string): Locator {
  return page.locator(`li[data-testid^="mobile-row-"][data-note-path="${notePath}"]`);
}

function rowForId(page: Page, noteId: string): Locator {
  return page.locator(`li[data-testid^="mobile-row-"][data-note-id="${noteId}"]`);
}

async function waitForList(page: Page): Promise<void> {
  await expect(page.getByTestId('mobile-editor')).toHaveCount(0);
  await expect(page.getByTestId('mobile-browse')).toHaveCount(0);
  await expect(page.getByTestId('mobile-settings')).toHaveCount(0);
  await expect(page.getByTestId('mobile-list')).toBeVisible();
  await expect(page.getByTestId('mobile-list')).not.toHaveAttribute('inert', /.*/);
}

/** Waits until the desktop workspace switches to a note other than `previousId`. */
async function waitForWorkspaceNote(page: Page, previousId: string): Promise<string> {
  const workspace = page.getByTestId('note-workspace');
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
}

/** Creates a note from the list FAB, then returns to the list. Returns the new note id. */
async function createNoteViaFab(page: Page): Promise<string> {
  await page.getByTestId('fab-new-note').tap();
  const editor = page.getByTestId('mobile-editor');
  await expect(editor).toBeVisible();
  await expect(page.getByTestId('mobile-title-input')).toBeVisible();
  const noteId = await editor.getAttribute('data-note-id');
  expect(noteId).toBeTruthy();
  await page.getByTestId('mobile-back').tap();
  await waitForList(page);
  await expect(rowForId(page, noteId ?? '')).toBeVisible();
  return noteId ?? '';
}

/** Makes sure the list has at least `minimum` rows, creating notes through the FAB. */
async function ensureRows(page: Page, minimum: number): Promise<void> {
  let count = await mobileRows(page).count();
  while (count < minimum) {
    await createNoteViaFab(page);
    count = await mobileRows(page).count();
  }
}

async function touchHold(page: Page, x: number, y: number, holdMs: number): Promise<void> {
  const client = await page.context().newCDPSession(page);
  try {
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x, y, id: 1 }],
    });
    await page.waitForTimeout(holdMs);
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await client.detach().catch(() => undefined);
  }
}

async function touchDrag(
  page: Page,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  steps = 5,
): Promise<void> {
  const client = await page.context().newCDPSession(page);
  try {
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: fromX, y: fromY, id: 1 }],
    });
    for (let step = 1; step <= steps; step += 1) {
      const x = fromX + ((toX - fromX) * step) / steps;
      const y = fromY + ((toY - fromY) * step) / steps;
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x, y, id: 1 }],
      });
      await page.waitForTimeout(16);
    }
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await client.detach().catch(() => undefined);
  }
}

/** Waits for CSS enter animations (screen pushes, sheets) to finish before measuring geometry. */
async function settleAnimations(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const animations = document.getAnimations?.() ?? [];
    await Promise.all(animations.map((animation) => animation.finished.catch(() => undefined)));
  });
}

interface TouchTargetOffender {
  tag: string;
  testId: string;
  text: string;
  width: number;
  height: number;
}

/** Lists visible controls smaller than 44×44 CSS px (spec §3.1 / §6.6). */
async function touchTargetOffenders(page: Page, exclude: string): Promise<TouchTargetOffender[]> {
  return page.evaluate((excludeSelector: string) => {
    const selector =
      'button, a[href], input, [role="button"], [role="menuitem"], [role="separator"]';
    const offenders: TouchTargetOffender[] = [];
    for (const element of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
      if (excludeSelector !== '' && element.closest(excludeSelector) !== null) continue;
      const style = window.getComputedStyle(element);
      if (
        style.display === 'none' ||
        style.display === 'contents' ||
        style.visibility === 'hidden'
      ) {
        continue;
      }
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      // Layout rounding at non-integer device scale factors can report 43.999996 for 44 px.
      if (rect.width >= 43.9 && rect.height >= 43.9) continue;
      offenders.push({
        tag: element.tagName.toLowerCase(),
        testId: element.getAttribute('data-testid') ?? '',
        text: (element.getAttribute('aria-label') ?? element.textContent ?? '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 40),
        width: Math.round(rect.width * 10) / 10,
        height: Math.round(rect.height * 10) / 10,
      });
    }
    return offenders;
  }, exclude);
}

async function assertTouchTargets(page: Page, label: string, exclude = ''): Promise<void> {
  const offenders = await touchTargetOffenders(page, exclude);
  expect(
    offenders,
    `${label}: controls smaller than 44×44 CSS px:\n${JSON.stringify(offenders, null, 2)}`,
  ).toEqual([]);
}

test('1. the list fills the viewport with 64 px rows and no desktop chrome', async ({
  browser,
}) => {
  const { page } = await openMobileDevice(browser);
  await connectMobile(page);
  await ensureRows(page, 11);

  await page
    .getByTestId('mobile-list-scroll')
    .evaluate((element) => ((element as HTMLElement).scrollTop = 0));

  const metrics = await page.evaluate(() => {
    const scroll = document.querySelector<HTMLElement>('[data-testid="mobile-list-scroll"]');
    const appBar = document.querySelector<HTMLElement>(
      '[data-testid="mobile-list"] [data-testid="mobile-app-bar"]',
    );
    const scopeRow = document.querySelector<HTMLElement>('[data-testid="mobile-scope-row"]');
    if (!scroll || !appBar || !scopeRow) throw new Error('mobile list chrome missing');
    const scrollRect = scroll.getBoundingClientRect();
    const rows = Array.from(
      document.querySelectorAll<HTMLElement>('li[data-testid^="mobile-row-"]'),
    );
    const completeRows = rows.filter((row) => {
      const rect = row.getBoundingClientRect();
      return (
        rect.top >= scrollRect.top - 0.5 &&
        rect.bottom <= scrollRect.bottom + 0.5 &&
        rect.height >= 63.5 &&
        rect.left >= -0.5 &&
        rect.right <= window.innerWidth + 0.5
      );
    });
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      topChrome: scrollRect.top,
      appBarHeight: appBar.getBoundingClientRect().height,
      scopeRowHeight: scopeRow.getBoundingClientRect().height,
      completeRows: completeRows.length,
      rowHeights: rows.map((row) => row.getBoundingClientRect().height),
      documentScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      listScrollWidth: scroll.scrollWidth,
      listClientWidth: scroll.clientWidth,
    };
  });

  expect(metrics.topChrome).toBeLessThanOrEqual(160);
  expect(metrics.appBarHeight).toBe(56);
  expect(metrics.scopeRowHeight).toBe(44);
  expect(metrics.completeRows).toBeGreaterThanOrEqual(9);
  expect(Math.min(...metrics.rowHeights)).toBeGreaterThanOrEqual(64);
  expect(metrics.documentScrollWidth).toBeLessThanOrEqual(metrics.innerWidth);
  expect(metrics.bodyScrollWidth).toBeLessThanOrEqual(metrics.innerWidth);
  expect(metrics.listScrollWidth).toBeLessThanOrEqual(metrics.listClientWidth + 1);

  // Desktop-only chrome and the Settings-only theme toggle never render on the List screen.
  for (const testId of [
    'sidebar',
    'left-sidebar-toggle',
    'status-bar',
    'theme-segment',
    'settings-view',
    'note-workspace',
    'note-list',
    'browse-settings',
  ]) {
    await expect(page.getByTestId(testId)).toHaveCount(0);
  }
  await expect(page.locator('[data-mode]')).toHaveCount(0);

  // The FAB never covers the last row, even when the list is scrolled to the end.
  await page
    .getByTestId('mobile-list-scroll')
    .evaluate((element) => ((element as HTMLElement).scrollTop = element.scrollHeight));
  const overlap = await page.evaluate(() => {
    const rows = Array.from(
      document.querySelectorAll<HTMLElement>('li[data-testid^="mobile-row-"]'),
    );
    const last = rows[rows.length - 1];
    const fab = document.querySelector<HTMLElement>('[data-testid="fab-new-note"]');
    if (!last || !fab) throw new Error('last row or FAB missing');
    const rowRect = last.getBoundingClientRect();
    const fabRect = fab.getBoundingClientRect();
    return !(
      rowRect.bottom <= fabRect.top ||
      rowRect.top >= fabRect.bottom ||
      rowRect.right <= fabRect.left ||
      rowRect.left >= fabRect.right
    );
  });
  expect(overlap).toBe(false);

  // 320 px is the narrowest supported phone: still no horizontal scroll.
  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForTimeout(100);
  const narrow = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    documentScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    listRight: document
      .querySelector<HTMLElement>('[data-testid="mobile-list"]')
      ?.getBoundingClientRect().right,
  }));
  expect(narrow.documentScrollWidth).toBeLessThanOrEqual(narrow.innerWidth);
  expect(narrow.bodyScrollWidth).toBeLessThanOrEqual(narrow.innerWidth);
  expect(narrow.listRight).toBeLessThanOrEqual(narrow.innerWidth + 0.5);
});

test('2. every visible control is at least 44×44 on each mobile screen', async ({ browser }) => {
  const { page } = await openMobileDevice(browser);
  await connectMobile(page);
  await expect(mobileRows(page).first()).toBeVisible();
  await assertTouchTargets(page, 'list');

  await page.getByTestId('mobile-search-toggle').tap();
  await expect(page.getByTestId('mobile-search-input')).toBeVisible();
  await assertTouchTargets(page, 'list with inline search');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('mobile-search-input')).toHaveCount(0);

  await page.getByTestId('mobile-row-menu').first().tap();
  await expect(page.getByTestId('sheet-row-actions')).toBeVisible();
  await assertTouchTargets(page, 'row action sheet');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sheet-row-actions')).toHaveCount(0);

  await mobileRows(page).first().getByTestId('mobile-row-select').tap();
  await expect(page.getByTestId('mobile-editor')).toBeVisible();
  await expect(page.locator('.cm-content')).toBeVisible();
  await assertTouchTargets(page, 'editor');

  await page.getByTestId('mobile-overflow').tap();
  await expect(page.getByTestId('sheet-overflow')).toBeVisible();
  await assertTouchTargets(page, 'overflow sheet');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sheet-overflow')).toHaveCount(0);

  // Rendered preview prose (inline links, disabled task checkboxes) is document content,
  // not app chrome, so the chrome control sweep excludes `.markdown-body`.
  await page.getByTestId('mobile-preview-toggle').tap();
  await expect(page.locator('[data-testid="mobile-editor"] .markdown-body')).toBeVisible();
  await assertTouchTargets(page, 'editor preview chrome', '.markdown-body');
  await page.getByTestId('mobile-back').tap();
  await expect(page.getByTestId('mobile-dock')).toBeVisible();
  await page.getByTestId('mobile-back').tap();
  await waitForList(page);

  await page.getByTestId('mobile-scope-row').tap();
  await expect(page.getByTestId('mobile-browse')).toBeVisible();
  await assertTouchTargets(page, 'browse');
  await page.getByTestId('browse-settings').tap();
  await expect(page.getByTestId('mobile-settings')).toBeVisible();
  await assertTouchTargets(page, 'settings');
});

test('3. tapping a row opens a full-screen editor without autofocus', async ({ browser }) => {
  const { page } = await openMobileDevice(browser);
  await connectMobile(page);
  await expect(mobileRows(page).first()).toBeVisible();
  await mobileRows(page).first().getByTestId('mobile-row-select').tap();

  const editor = page.getByTestId('mobile-editor');
  await expect(editor).toBeVisible();
  await expect(page.locator('.cm-content')).toBeVisible();
  await settleAnimations(page);

  const geometry = await editor.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
    };
  });
  expect(geometry.top).toBe(0);
  expect(geometry.left).toBe(0);
  expect(geometry.width).toBe(geometry.innerWidth);
  expect(geometry.height).toBe(geometry.innerHeight);

  const listState = await page.getByTestId('mobile-list').evaluate((element) => ({
    inert: (element as HTMLElement).inert,
    ariaHidden: element.getAttribute('aria-hidden'),
  }));
  expect(listState.inert).toBe(true);
  expect(listState.ariaHidden).toBe('true');

  const active = await page.evaluate(() => {
    const element = document.activeElement;
    return {
      testId: element?.getAttribute('data-testid') ?? null,
      insideEditorContent: element?.closest('.cm-content') !== null && element !== null,
    };
  });
  expect(active.insideEditorContent).toBe(false);
  expect(active.testId).not.toBe('mobile-title-input');

  // Exactly two chrome bands: a 56 px app bar and (at most) a 56 px dock.
  const appBar = await editor.getByTestId('mobile-app-bar').boundingBox();
  const dock = await page.getByTestId('mobile-dock').boundingBox();
  expect(appBar?.height).toBe(56);
  expect(dock?.height).toBeLessThanOrEqual(56);

  await expect(page.locator('[data-mode]')).toHaveCount(0);
  await expect(page.getByTestId('breadcrumb')).toHaveCount(0);
  await expect(page.getByTestId('delete-note')).toHaveCount(0);
  await expect(page.getByTestId('status-bar')).toHaveCount(0);
});

test('4. Back and browser Back return to the list with the same scroll offset', async ({
  browser,
}) => {
  const { page } = await openMobileDevice(browser);
  await connectMobile(page);
  await ensureRows(page, 10);
  const scroll = page.getByTestId('mobile-list-scroll');
  await scroll.evaluate((element) => ((element as HTMLElement).scrollTop = 220));
  await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  const before = await scroll.evaluate((element) => element.scrollTop);

  const tapVisibleRow = async (): Promise<void> => {
    const noteId = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('[data-testid="mobile-list-scroll"]');
      if (!scroller) throw new Error('list scroller missing');
      const rect = scroller.getBoundingClientRect();
      const element = document.elementFromPoint(
        Math.round(window.innerWidth / 2),
        Math.round(rect.top + rect.height / 2),
      );
      return element?.closest('li[data-testid^="mobile-row-"]')?.getAttribute('data-note-id') ?? '';
    });
    expect(noteId).not.toBe('');
    await rowForId(page, noteId).getByTestId('mobile-row-select').tap();
    await expect(page.getByTestId('mobile-editor')).toBeVisible();
  };

  await tapVisibleRow();
  await page.getByTestId('mobile-back').tap();
  await waitForList(page);
  expect(await scroll.evaluate((element) => element.scrollTop)).toBe(before);

  await tapVisibleRow();
  await page.goBack();
  await waitForList(page);
  expect(await scroll.evaluate((element) => element.scrollTop)).toBe(before);
  // Browser Back stayed inside the app: the list is interactive again.
  await expect(mobileRows(page).first()).toBeVisible();
  await expect(page.getByTestId('app')).toBeVisible();
});

test('5. the FAB creates a note in the current scope and focuses the title', async ({
  browser,
}) => {
  const { page } = await openMobileDevice(browser);
  await connectMobile(page);
  const beforeIds = await mobileRows(page).evaluateAll((rows) =>
    rows.map((row) => row.getAttribute('data-note-id') ?? ''),
  );

  await page.getByTestId('fab-new-note').tap();
  const editor = page.getByTestId('mobile-editor');
  await expect(editor).toBeVisible();
  await expect(page.getByTestId('mobile-title-input')).toBeVisible();
  const noteId = await editor.getAttribute('data-note-id');
  expect(noteId).toBeTruthy();
  expect(beforeIds).not.toContain(noteId);
  await expect(page.getByTestId('mobile-title-input')).toBeFocused();
  expect(await page.evaluate(() => document.activeElement?.closest('.cm-content') !== null)).toBe(
    false,
  );

  const created = await waitForServer(
    (snapshot) => snapshot.notes.some((note) => note.id === noteId && note.deletedAt === null),
    10_000,
    'FAB-created note on the server',
  );
  const rootNote = created.snapshot.notes.find((note) => note.id === noteId);
  expect(rootNote?.path.startsWith('Untitled')).toBe(true);
  expect(rootNote?.path).not.toContain('/');

  // Back, pick the Notes folder, and the FAB creates inside that scope.
  await page.getByTestId('mobile-back').tap();
  await waitForList(page);
  await page.getByTestId('mobile-scope-row').tap();
  await expect(page.getByTestId('mobile-browse')).toBeVisible();
  await page.locator('[data-testid="folder-row"][data-folder="Notes"]').tap();
  await waitForList(page);
  await expect(page.getByTestId('mobile-scope-title')).toHaveText('Notes');
  await page.getByTestId('fab-new-note').tap();
  await expect(editor).toBeVisible();
  await expect(page.getByTestId('mobile-title-input')).toBeFocused();
  const scopedId = await editor.getAttribute('data-note-id');
  expect(scopedId).toBeTruthy();
  const scoped = await waitForServer(
    (snapshot) => snapshot.notes.some((note) => note.id === scopedId),
    10_000,
    'folder-scoped note on the server',
  );
  expect(
    scoped.snapshot.notes.find((note) => note.id === scopedId)?.path.startsWith('Notes/'),
  ).toBe(true);
});

test('6. the dock formats with touch and ignores scroll gestures', async ({ browser }) => {
  const { page } = await openMobileDevice(browser);
  await connectMobile(page);
  const row = rowForPath(page, FIXTURE_PATHS.welcome);
  await expect(row).toBeVisible();
  await row.getByTestId('mobile-row-select').tap();
  await expect(page.getByTestId('mobile-editor')).toBeVisible();
  await expect(page.locator('.cm-content')).toBeVisible();
  await expect(page.getByTestId('mobile-dock')).toBeVisible();

  const dock = await page.evaluate(() => {
    const element = document.querySelector<HTMLElement>('[data-testid="mobile-dock"]');
    if (!element) throw new Error('dock missing');
    const rect = element.getBoundingClientRect();
    const controls = Array.from(element.querySelectorAll<HTMLElement>('button'));
    const rects = controls.map((control) => control.getBoundingClientRect());
    return {
      height: rect.height,
      count: controls.length,
      minWidth: Math.min(...rects.map((item) => item.width)),
      minHeight: Math.min(...rects.map((item) => item.height)),
      sameRow: rects.every(
        (item) =>
          Math.abs(item.top - (rects[0]?.top ?? 0)) < 1 &&
          Math.abs(item.bottom - (rects[0]?.bottom ?? 0)) < 1,
      ),
    };
  });
  expect(dock.height).toBeLessThanOrEqual(56);
  expect(dock.count).toBe(8);
  expect(dock.minWidth).toBeGreaterThanOrEqual(43.9);
  expect(dock.minHeight).toBeGreaterThanOrEqual(43.9);
  expect(dock.sameRow).toBe(true);

  const content = page.locator('.cm-content');
  await content.tap();
  await page.keyboard.press('Control+A');
  const before = await content.evaluate((element) => element.textContent ?? '');
  await page.getByTestId('mobile-dock-bold').tap();
  await expect.poll(() => content.evaluate((element) => element.textContent ?? '')).toContain('**');
  const after = await content.evaluate((element) => element.textContent ?? '');
  expect(after).not.toBe(before);
  expect(
    await page.evaluate(() => {
      const active = document.activeElement;
      return active?.closest('.cm-content') !== null && active !== null;
    }),
  ).toBe(true);

  // A scroll gesture starting on the dock must not run the formatting command.
  const boldBox = await page.getByTestId('mobile-dock-bold').boundingBox();
  if (!boldBox) throw new Error('Bold button missing');
  await touchDrag(
    page,
    Math.round(boldBox.x + boldBox.width / 2),
    Math.round(boldBox.y + boldBox.height / 2),
    Math.round(boldBox.x + boldBox.width / 2),
    Math.round(boldBox.y - 60),
  );
  await page.waitForTimeout(150);
  expect(await content.evaluate((element) => element.textContent ?? '')).toBe(after);
});

test('7. preview swaps the body; Back closes overlays one at a time', async ({ browser }) => {
  const { page } = await openMobileDevice(browser);
  await connectMobile(page);
  const row = rowForPath(page, FIXTURE_PATHS.welcome);
  await expect(row).toBeVisible();
  await row.getByTestId('mobile-row-select').tap();
  await expect(page.getByTestId('mobile-editor')).toBeVisible();
  await expect(page.locator('.cm-content')).toBeVisible();

  await page.getByTestId('mobile-preview-toggle').tap();
  await expect(page.locator('[data-testid="mobile-editor"] .markdown-body')).toBeVisible();
  await expect(page.getByTestId('mobile-dock')).toHaveCount(0);
  await expect(page.locator('.cm-content')).toHaveCount(0);

  // Back from preview returns to editing, not to the list.
  await page.getByTestId('mobile-back').tap();
  await expect(page.getByTestId('mobile-editor')).toBeVisible();
  await expect(page.getByTestId('mobile-dock')).toBeVisible();
  await expect(page.locator('.markdown-body')).toHaveCount(0);

  await page.getByTestId('mobile-preview-toggle').tap();
  await expect(page.locator('[data-testid="mobile-editor"] .markdown-body')).toBeVisible();
  // The overflow sheet sits on top of the preview history entry: browser Back closes the sheet
  // only, then the preview, then the editor screen.
  await page.getByTestId('mobile-overflow').tap();
  await expect(page.getByTestId('sheet-overflow')).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('sheet-overflow')).toHaveCount(0);
  await expect(page.locator('[data-testid="mobile-editor"] .markdown-body')).toBeVisible();

  await page.goBack();
  await expect(page.getByTestId('mobile-editor')).toBeVisible();
  await expect(page.getByTestId('mobile-dock')).toBeVisible();
  await expect(page.locator('.markdown-body')).toHaveCount(0);

  await page.goBack();
  await waitForList(page);
});

test('8. the overflow sheet confirms delete in-app and keeps the note on cancel', async ({
  browser,
}) => {
  const a = await openMobileDevice(browser);
  const page = a.page;
  await connectMobile(page);
  await page.getByTestId('fab-new-note').tap();
  const editor = page.getByTestId('mobile-editor');
  await expect(editor).toBeVisible();
  await expect(page.locator('.cm-content')).toBeVisible();
  const noteId = await editor.getAttribute('data-note-id');
  expect(noteId).toBeTruthy();

  // A second device sees the new note, which makes the delete propagation observable.
  await waitForServer(
    (snapshot) => snapshot.notes.some((note) => note.id === noteId),
    10_000,
    'note visible on the server before the second device connects',
  );
  const b = await openMobileDevice(browser);
  await connectMobile(b.page);
  await expect(rowForId(b.page, noteId ?? '')).toBeVisible();

  await page.getByTestId('mobile-overflow').tap();
  await expect(page.getByTestId('sheet-overflow')).toBeVisible();
  for (const testId of [
    'sheet-overflow-rename',
    'sheet-overflow-move',
    'sheet-overflow-properties',
    'sheet-overflow-delete',
  ]) {
    await expect(page.getByTestId(testId)).toBeVisible();
  }

  await page.getByTestId('sheet-overflow-delete').tap();
  await expect(page.getByTestId('sheet-delete')).toBeVisible();
  await expect(page.getByTestId('sheet-delete-confirm')).toBeVisible();
  await page.getByTestId('sheet-delete-cancel').tap();
  await expect(page.getByTestId('sheet-delete')).toHaveCount(0);
  await expect(page.getByTestId('mobile-editor')).toBeVisible();
  await expect(rowForId(b.page, noteId ?? '')).toBeVisible();
  expect((await restBootstrap()).notes.some((note) => note.id === noteId)).toBe(true);

  await page.getByTestId('mobile-overflow').tap();
  await expect(page.getByTestId('sheet-overflow')).toBeVisible();
  await page.getByTestId('sheet-overflow-delete').tap();
  await expect(page.getByTestId('sheet-delete')).toBeVisible();
  await page.getByTestId('sheet-delete-confirm').tap();
  await waitForList(page);
  await expect(rowForId(page, noteId ?? '')).toHaveCount(0);
  await expect(rowForId(b.page, noteId ?? '')).toHaveCount(0, { timeout: 5_000 });

  const { snapshot } = await waitForServer(
    (state) => {
      const tombstone = state.tombstones.find((item) => item.id === noteId);
      return tombstone !== undefined && tombstone.deletedAt !== null;
    },
    10_000,
    'deleted note on the server',
  );
  expect(snapshot.notes.some((note) => note.id === noteId)).toBe(false);
  expect(snapshot.tombstones.find((note) => note.id === noteId)?.deletedAt).toBeTruthy();
});

test('9. row ⋯ and long-press open the action sheet; Back closes it first', async ({ browser }) => {
  const { page } = await openMobileDevice(browser);
  await connectMobile(page);
  await expect(mobileRows(page).first()).toBeVisible();

  await mobileRows(page).first().getByTestId('mobile-row-menu').tap();
  const sheet = page.getByTestId('sheet-row-actions');
  await expect(sheet).toBeVisible();
  for (const testId of ['sheet-row-rename', 'sheet-row-move', 'sheet-row-delete']) {
    await expect(page.getByTestId(testId)).toBeVisible();
  }
  const sheetRowHeights = await sheet
    .locator('[data-testid^="sheet-row-"]')
    .evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
  expect(Math.min(...sheetRowHeights)).toBeGreaterThanOrEqual(56);

  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId('mobile-list')).toBeVisible();
  await expect(page.getByTestId('mobile-editor')).toHaveCount(0);

  const target = mobileRows(page).first().getByTestId('mobile-row-select');
  const box = await target.boundingBox();
  if (!box) throw new Error('row missing');
  await touchHold(page, Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2), 600);
  await expect(sheet).toBeVisible();
  await expect(page.getByTestId('mobile-editor')).toHaveCount(0);
  for (const testId of ['sheet-row-rename', 'sheet-row-move', 'sheet-row-delete']) {
    await expect(page.getByTestId(testId)).toBeVisible();
  }
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId('mobile-list')).toBeVisible();
});

test('10. inline search filters while typing and Back closes it without leaving the list', async ({
  browser,
}) => {
  const { page } = await openMobileDevice(browser);
  await connectMobile(page);
  const initialCount = await mobileRows(page).count();
  expect(initialCount).toBeGreaterThanOrEqual(3);

  await page.getByTestId('mobile-search-toggle').tap();
  const search = page.getByTestId('mobile-search-input');
  await expect(search).toBeVisible();
  await expect(search).toBeFocused();
  await search.pressSequentially('quok');
  await expect(mobileRows(page)).toHaveCount(1);
  await expect(rowForPath(page, FIXTURE_PATHS.welcome)).toBeVisible();
  await search.pressSequentially('ka');
  await expect(mobileRows(page)).toHaveCount(1);

  // The result row stays inside the viewport right under the search field.
  const layout = await page.evaluate(() => {
    const input = document.querySelector<HTMLElement>('[data-testid="mobile-search-input"]');
    const row = document.querySelector<HTMLElement>('li[data-testid^="mobile-row-"]');
    if (!input || !row) throw new Error('search field or result row missing');
    const inputRect = input.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    return {
      rowBelowField: rowRect.top >= inputRect.bottom - 0.5,
      rowInViewport: rowRect.top >= 0 && rowRect.bottom <= window.innerHeight,
    };
  });
  expect(layout.rowBelowField).toBe(true);
  expect(layout.rowInViewport).toBe(true);

  await page.goBack();
  await expect(search).toHaveCount(0);
  await expect(page.getByTestId('mobile-list')).toBeVisible();
  await expect(page.getByTestId('mobile-editor')).toHaveCount(0);
  await expect(mobileRows(page)).toHaveCount(initialCount);
});

test('11. Browse scopes the list, Trash restores, Settings lives only under Browse', async ({
  browser,
}) => {
  const { page } = await openMobileDevice(browser);
  await connectMobile(page);
  await expect(page.getByTestId('browse-settings')).toHaveCount(0);
  await expect(page.getByTestId('mobile-settings')).toHaveCount(0);
  await expect(page.getByTestId('theme-segment')).toHaveCount(0);

  await page.getByTestId('mobile-scope-row').tap();
  const browse = page.getByTestId('mobile-browse');
  await expect(browse).toBeVisible();
  await settleAnimations(page);
  const browseGeometry = await browse.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
    };
  });
  expect(browseGeometry.top).toBe(0);
  expect(browseGeometry.left).toBe(0);
  expect(browseGeometry.width).toBe(browseGeometry.innerWidth);
  expect(browseGeometry.height).toBe(browseGeometry.innerHeight);

  await page.locator('[data-testid="folder-row"][data-folder="Notes"]').tap();
  await waitForList(page);
  await expect(page.getByTestId('mobile-scope-title')).toHaveText('Notes');
  const scopedPaths = await mobileRows(page).evaluateAll((rows) =>
    rows.map((row) => row.getAttribute('data-note-path') ?? ''),
  );
  expect(scopedPaths.length).toBeGreaterThan(0);
  expect(scopedPaths.every((path) => path.startsWith('Notes/'))).toBe(true);

  await page.getByTestId('mobile-scope-row').tap();
  await page.getByTestId('browse-all-notes').tap();
  await waitForList(page);
  await expect(page.getByTestId('mobile-scope-title')).toHaveText('All notes');

  // Trash a dedicated note through the row action sheet, then restore it from Trash.
  const trashId = await createNoteViaFab(page);
  await rowForId(page, trashId).getByTestId('mobile-row-menu').tap();
  await page.getByTestId('sheet-row-delete').tap();
  await expect(page.getByTestId('sheet-delete-confirm')).toBeVisible();
  await page.getByTestId('sheet-delete-confirm').tap();
  await expect(rowForId(page, trashId)).toHaveCount(0);

  await page.getByTestId('mobile-scope-row').tap();
  await page.getByTestId('browse-trash').tap();
  await waitForList(page);
  await expect(page.getByTestId('mobile-scope-title')).toHaveText('Trash');
  const trashRow = rowForId(page, trashId);
  await expect(trashRow).toBeVisible();
  await expect(trashRow.getByTestId('mobile-row-restore')).toBeVisible();
  await trashRow.getByTestId('mobile-row-restore').tap();
  await expect(trashRow).toHaveCount(0);

  await expect(page.getByTestId('browse-settings')).toHaveCount(0);
  await page.getByTestId('mobile-scope-row').tap();
  await expect(page.getByTestId('mobile-browse')).toBeVisible();
  await expect(page.getByTestId('browse-settings')).toBeVisible();
  await page.getByTestId('browse-settings').tap();
  const settings = page.getByTestId('mobile-settings');
  await expect(settings).toBeVisible();
  await expect(page.getByTestId('theme-segment')).toBeVisible();

  await page.getByTestId('theme-segment-dark').tap();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByTestId('theme-segment-light').tap();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  // Browser/Android Back from Settings goes to Browse, then to the List, never out of the app.
  await page.goBack();
  await expect(page.getByTestId('mobile-settings')).toHaveCount(0);
  await expect(page.getByTestId('mobile-browse')).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('mobile-browse')).toHaveCount(0);
  await expect(page.getByTestId('mobile-list')).toBeVisible();
  await expect(page.getByTestId('mobile-editor')).toHaveCount(0);
  await expect(page.getByTestId('app')).toBeVisible();
});

test('12. dark mode meta text keeps 4.5:1 contrast and theme-color metas exist', async ({
  browser,
}) => {
  const { page } = await openMobileDevice(browser);
  await connectMobile(page);
  await page.getByTestId('mobile-scope-row').tap();
  await page.getByTestId('browse-settings').tap();
  await expect(page.getByTestId('mobile-settings')).toBeVisible();
  await page.getByTestId('theme-segment-dark').tap();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByTestId('mobile-back').tap();
  await expect(page.getByTestId('mobile-browse')).toBeVisible();
  await page.getByTestId('mobile-back').tap();
  await waitForList(page);
  await expect(mobileRows(page).first()).toBeVisible();

  const contrast = await page.evaluate(() => {
    const parse = (value: string): [number, number, number, number] => {
      const match = value.match(/rgba?\(([^)]+)\)/);
      if (!match?.[1]) return [0, 0, 0, 0];
      const parts = match[1].split(/[\s,/]+/).map((part) => Number.parseFloat(part));
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
    };
    const composite = (
      foreground: [number, number, number, number],
      background: [number, number, number],
    ): [number, number, number] => {
      const alpha = foreground[3];
      return [
        foreground[0] * alpha + background[0] * (1 - alpha),
        foreground[1] * alpha + background[1] * (1 - alpha),
        foreground[2] * alpha + background[2] * (1 - alpha),
      ];
    };
    const luminance = (color: [number, number, number]): number => {
      const linear = color.map((channel) => {
        const value = channel / 255;
        return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * (linear[0] ?? 0) + 0.7152 * (linear[1] ?? 0) + 0.0722 * (linear[2] ?? 0);
    };
    const backgroundOf = (element: Element): [number, number, number] => {
      const layers: [number, number, number, number][] = [];
      let node: Element | null = element;
      while (node) {
        const layer = parse(window.getComputedStyle(node).backgroundColor);
        if (layer[3] > 0) {
          layers.push(layer);
          if (layer[3] >= 1) break;
        }
        node = node.parentElement;
      }
      let result: [number, number, number] = [255, 255, 255];
      for (let index = layers.length - 1; index >= 0; index -= 1) {
        const layer = layers[index];
        if (layer) result = composite(layer, result);
      }
      return result;
    };
    const ratio = (element: Element | null): number => {
      if (!element) return 0;
      const foreground = parse(window.getComputedStyle(element).color);
      const background = backgroundOf(element);
      const textColor = composite(foreground, background);
      const lighter = Math.max(luminance(textColor), luminance(background));
      const darker = Math.min(luminance(textColor), luminance(background));
      return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
    };
    const row = document.querySelector<HTMLElement>('li[data-testid^="mobile-row-"]');
    if (!row) throw new Error('row missing');
    const meta = row.querySelector<HTMLElement>('span.tabular-nums');
    const title = row.querySelector<HTMLElement>('span.font-semibold');
    return {
      theme: document.documentElement.dataset.theme,
      metaContrast: ratio(meta),
      titleContrast: ratio(title),
      metas: Array.from(document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')).map(
        (metaTag) => ({
          content: metaTag.getAttribute('content'),
          media: metaTag.getAttribute('media'),
          dynamic: metaTag.hasAttribute('data-theme-color'),
        }),
      ),
    };
  });

  expect(contrast.theme).toBe('dark');
  expect(contrast.metaContrast).toBeGreaterThanOrEqual(4.5);
  expect(contrast.titleContrast).toBeGreaterThanOrEqual(4.5);
  expect(
    contrast.metas.some(
      (meta) => meta.media?.includes('light') === true && meta.content === '#f8fafc',
    ),
  ).toBe(true);
  expect(
    contrast.metas.some(
      (meta) => meta.media?.includes('dark') === true && meta.content === '#09090b',
    ),
  ).toBe(true);
});

test('13. at 1400×900 the desktop tree renders and mobile markup is absent', async ({
  browser,
}) => {
  const { page } = await openDevice(browser, { width: 1400, height: 900 });
  await connect(page);
  await expect(page.getByTestId('sidebar')).toBeVisible();
  await expect(page.getByTestId('note-list')).toBeVisible();
  await expect(page.getByTestId('note-item').first()).toBeVisible();
  await page.getByTestId('note-item-select').first().click();
  await expect(page.getByTestId('note-workspace')).toBeVisible();
  await expect(page.getByTestId('status-bar')).toBeVisible();
  await expect(page.getByTestId('mobile-list')).toHaveCount(0);
  await expect(page.getByTestId('mobile-editor')).toHaveCount(0);
  await expect(page.locator('[data-mobile]')).toHaveCount(0);
  await expect(page.locator('[data-testid^="mobile-"]')).toHaveCount(0);
});

test('14. overflow → History opens the history sheet and Back closes it', async ({ browser }) => {
  const { page } = await openMobileDevice(browser);
  await connectMobile(page);
  const row = rowForPath(page, FIXTURE_PATHS.welcome);
  await expect(row).toBeVisible();
  await row.getByTestId('mobile-row-select').tap();
  await expect(page.getByTestId('mobile-editor')).toBeVisible();
  await expect(page.locator('.cm-content')).toBeVisible();

  await page.getByTestId('mobile-overflow').tap();
  await expect(page.getByTestId('sheet-overflow')).toBeVisible();
  await expect(page.getByTestId('sheet-overflow-history')).toBeVisible();
  await page.getByTestId('sheet-overflow-history').tap();

  const dialog = page.getByTestId('history-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('role', 'dialog');
  const revisionRows = dialog.locator('[data-testid^="history-rev-"]');
  await expect(revisionRows.first()).toBeVisible();
  expect(await revisionRows.count()).toBeGreaterThanOrEqual(1);

  // The oldest revision is diffed against the current note.
  await revisionRows.last().tap();
  await expect(page.getByTestId('history-diff')).toBeVisible();
  await expect(dialog.getByTestId('history-restore')).toBeVisible();
  await expect(dialog.getByTestId('history-close')).toBeVisible();

  // Back closes the sheet and stays in the editor.
  await page.goBack();
  await expect(page.getByTestId('history-dialog')).toHaveCount(0);
  await expect(page.getByTestId('mobile-editor')).toBeVisible();
  await expect(page.locator('.cm-content')).toBeVisible();
});

test('15. templates: the FAB fills a new note with the folder default and an empty note can apply a template', async ({
  browser,
}) => {
  const TEMPLATE_BODY = 'TEMPLATE-BODY-15';

  // Seed a default template for Projects through the desktop UI.
  const desktop = await openDevice(browser);
  const desktopPage = desktop.page;
  await connect(desktopPage);
  const desktopWorkspace = desktopPage.getByTestId('note-workspace');
  const previousNoteId =
    (await desktopWorkspace.count()) === 0
      ? ''
      : ((await desktopWorkspace.getAttribute('data-note-id')) ?? '');
  await desktopPage.locator('[data-testid="folder-row"][data-folder="Projects"]').click();
  await desktopPage.getByTestId('new-note-button').click();
  const desktopEditor = editorContent(desktopPage);
  await expect(desktopEditor).toBeVisible();
  const createdNoteId = await waitForWorkspaceNote(desktopPage, previousNoteId);
  await expect(desktopPage.getByTestId('note-title-input')).toHaveValue(/^Untitled/);
  // A previous run (or project) may already have a Projects default that filled the new note;
  // empty it so the template picker offers "+ New template".
  await desktopEditor.click();
  await desktopPage.keyboard.press('Control+A');
  await desktopPage.keyboard.press('Delete');
  const picker = desktopPage.getByTestId('template-picker');
  await expect(picker).toBeVisible();

  await picker.getByTestId('template-new').click();
  await expect(desktopPage.getByTestId('template-badge')).toBeVisible();
  const templateId = await waitForWorkspaceNote(desktopPage, createdNoteId);
  await expect(desktopPage.getByTestId('note-title-input')).toHaveValue(/^Untitled/);
  expect(templateId).not.toBe(createdNoteId);
  await desktopEditor.click();
  await desktopPage.keyboard.type(TEMPLATE_BODY);
  await expect(desktopEditor).toContainText(TEMPLATE_BODY);
  const defaultToggle = desktopPage.getByTestId('template-default-toggle');
  await expect(defaultToggle).toHaveAttribute('aria-pressed', 'false');
  await defaultToggle.click();
  await expect(defaultToggle).toHaveAttribute('aria-pressed', 'true');
  await waitForServer(
    (state) =>
      state.notes.some(
        (note) =>
          note.id === templateId &&
          note.path.startsWith('Projects/_templates/') &&
          note.content.includes(TEMPLATE_BODY) &&
          note.content.includes('default: true'),
      ) &&
      state.notes.every(
        (note) =>
          note.id === templateId ||
          !note.path.startsWith('Projects/_templates/') ||
          !note.content.includes('default: true'),
      ),
    20_000,
    'the seeded Projects default template on the server',
  );

  // Phone: the FAB in Projects starts the new note with the default template body.
  const mobile = await openMobileDevice(browser);
  const page = mobile.page;
  await connectMobile(page);
  // The desktop-created note being listed proves the template arrived in the same bootstrap.
  await expect(rowForId(page, createdNoteId ?? '')).toBeVisible();
  await page.getByTestId('mobile-scope-row').tap();
  await expect(page.getByTestId('mobile-browse')).toBeVisible();
  await page.locator('[data-testid="folder-row"][data-folder="Projects"]').tap();
  await waitForList(page);
  await expect(page.getByTestId('mobile-scope-title')).toHaveText('Projects');

  await page.getByTestId('fab-new-note').tap();
  const editor = page.getByTestId('mobile-editor');
  await expect(editor).toBeVisible();
  await expect(page.getByTestId('mobile-title-input')).toBeVisible();
  const content = page.locator('[data-testid="mobile-editor"] .cm-content');
  await expect(content).toContainText(TEMPLATE_BODY);

  // Emptying the note offers Apply template… in the overflow sheet.
  await content.tap();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await expect(content).not.toContainText(TEMPLATE_BODY);
  await page.getByTestId('mobile-overflow').tap();
  await expect(page.getByTestId('sheet-overflow')).toBeVisible();
  await page.getByTestId('sheet-overflow-template').tap();
  await expect(page.getByTestId('sheet-templates')).toBeVisible();
  const templateRow = page.locator(
    `[data-testid="sheet-template"][data-template-id="${templateId ?? ''}"]`,
  );
  await expect(templateRow).toBeVisible();
  await expect(templateRow).toContainText('Default');
  await expect(page.getByTestId('sheet-templates-new')).toBeVisible();

  await templateRow.tap();
  await expect(page.getByTestId('sheet-templates')).toHaveCount(0);
  await expect(page.getByTestId('sheet-overflow')).toHaveCount(0);
  await expect(editor).toBeVisible();
  await expect(content).toContainText(TEMPLATE_BODY);
});
