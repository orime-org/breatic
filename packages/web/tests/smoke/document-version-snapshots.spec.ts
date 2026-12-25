// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Document snapshots end to end (inner#1129): save one from the menu, rename
 * it, preview and compare it in the panel, restore it into the body, see a
 * second page of the document receive the restore through collab and keep it
 * across a real reload, take it back with a real Cmd/Ctrl+Z, and delete the
 * snapshot. The banner over the preview is measured in three languages at two
 * widths (inner#2466). What each control shows for a viewer is pinned in
 * `document-version-panel.test.tsx`; the role reaching the body is walked by
 * `document-viewer-no-strip.spec.ts`.
 */

import { expect, type Page } from 'playwright/test';
import { test } from '../helpers/slot';

import { inLanguage } from '../helpers/language';
import { openSmokeProject } from '../helpers/project';
import { createSpace, deleteSpace, DOCUMENT_EDITOR as EDITOR, VISIBLE_SPACE } from '../helpers/space';

const created: string[] = [];

test.afterEach(async ({ page }) => {
  while (created.length > 0) await deleteSpace(page, created.pop() as string);
});

/**
 * Opens the snapshot panel from the rail.
 * @param page - The page.
 */
async function openPanel(page: Page): Promise<void> {
  await page.getByTestId('doc-rail-snapshots').click();
  await expect(page.getByTestId('doc-version-panel')).toBeVisible({ timeout: 15_000 });
}

/**
 * The body's words, without the caret labels collaborators draw inside it.
 * @param page - The page.
 * @returns The first paragraph's text.
 */
function firstLine(page: Page) {
  return page.locator(`${EDITOR} p`).first();
}

test('saves, renames, previews, compares, restores, undoes and deletes a snapshot', async ({ page }) => {
  await page.setViewportSize({ width: 1680, height: 950 });
  await openSmokeProject(page);
  created.push(await createSpace(page, 'document', `snapshots-${Date.now()}`));
  const home = (await page.locator('[role="tab"][aria-selected="true"]').getAttribute('data-testid'))!;
  await page.locator(EDITOR).click();
  await page.keyboard.type('version one');

  // Save, named.
  await page.getByTestId('doc-rail-snapshots').click();
  await page.getByTestId('doc-version-save').click();
  await page.getByTestId('doc-snapshot-name-input').fill('First');
  await page.getByTestId('doc-snapshot-name-submit').click();
  await expect(page.getByTestId('doc-snapshot-name-dialog')).toHaveCount(0, { timeout: 15_000 });
  await page.getByTestId('doc-version-close').click();

  await firstLine(page).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' and more');
  await expect(firstLine(page)).toHaveText('version one and more');

  // Rename from the row's menu.
  await openPanel(page);
  const row = page.locator('[data-testid^="doc-version-row-"]:not([data-testid="doc-version-row-current"])').first();
  await expect(row).toContainText('First', { timeout: 15_000 });
  await row.hover();
  await page.locator('[data-testid^="doc-version-row-menu-"]').first().click();
  await page.getByTestId('doc-version-rename').click();
  await page.getByTestId('doc-snapshot-name-input').fill('Renamed');
  await page.getByTestId('doc-snapshot-name-submit').click();
  await expect(row).toContainText('Renamed', { timeout: 15_000 });

  // Preview, then compare with the current content.
  await row.click();
  const preview = page.getByTestId('doc-version-preview-body');
  await expect(preview).toHaveText('version one', { timeout: 15_000 });
  await expect(page.locator(`${VISIBLE_SPACE} [data-testid="document-body-column"]`)).toHaveClass(/invisible/);
  await page.getByTestId('doc-version-compare-current').click();
  await expect(preview.locator('.doc-version-insert')).toContainText('and more', { timeout: 15_000 });
  // Leaving a comparison shows the later of the two, the current content here.
  await page.getByTestId('doc-version-exit-compare').click();
  await expect(preview).toHaveText('version one and more');
  await expect(page.getByTestId('doc-version-banner')).toHaveCount(0);
  await row.click();
  await expect(preview).toHaveText('version one', { timeout: 15_000 });

  // Restore, as one step everyone sees.
  await page.getByTestId('doc-version-restore').click();
  await page.getByTestId('doc-version-restore-confirm').click();
  await expect(page.getByTestId('doc-version-panel')).toHaveCount(0, { timeout: 15_000 });
  await expect(firstLine(page)).toHaveText('version one');

  const peer = await page.context().newPage();
  try {
    await peer.setViewportSize({ width: 1680, height: 950 });
    await peer.goto(page.url());
    await peer.getByTestId(home).click();
    await expect(firstLine(peer)).toContainText('version one', { timeout: 20_000 });
    await expect(firstLine(peer)).not.toContainText('and more');
    // What the server keeps, read again from scratch.
    await peer.reload();
    await peer.getByTestId(home).click();
    await expect(firstLine(peer)).toContainText('version one', { timeout: 20_000 });
    await expect(firstLine(peer)).not.toContainText('and more');

    // One real undo takes the whole restore back, for everyone.
    await page.keyboard.press('ControlOrMeta+z');
    await expect(firstLine(page)).toHaveText('version one and more');
    await expect(firstLine(peer)).toContainText('version one and more', { timeout: 20_000 });
    await peer.reload();
    await peer.getByTestId(home).click();
    await expect(firstLine(peer)).toContainText('version one and more', { timeout: 20_000 });
  } finally {
    await peer.close();
  }

  // Delete it.
  await openPanel(page);
  await expect(row).toContainText('Renamed', { timeout: 15_000 });
  await row.hover();
  await page.locator('[data-testid^="doc-version-row-menu-"]').first().click();
  await page.getByTestId('doc-version-delete').click();
  await page.getByTestId('doc-version-delete-confirm').click();
  await expect(page.getByTestId('doc-version-empty')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('doc-version-close').click();
  await expect(firstLine(page)).toHaveText('version one and more');
});

const SHORT_NAME = 'First draft';
/** As long as a name may be (`DOCUMENT_VERSION_NAME_MAX_CHARS`). */
const LONG_NAME = 'The chapter as it read before the second round of notes from everyone '.repeat(2).slice(0, 100);

/**
 * What is wrong with the preview's banner as it is laid out, with the pixels.
 * Only what is painted counts: words cut by their own box end where it does.
 * @param page - The page.
 * @param wholeName - The name that has to be whole.
 * @returns One line per fault, none when the banner reads well.
 */
async function bannerFaults(page: Page, wholeName: string): Promise<string[]> {
  return page.getByTestId('doc-version-banner').evaluate((banner, name) => {
    const faults: string[] = [];
    const span = (box: { left: number; right: number }): string => `${box.left.toFixed(1)}..${box.right.toFixed(1)}`;
    const row = banner.getBoundingClientRect();
    const buttons = [...banner.querySelectorAll('button')].map((button) => ({ label: button.textContent, box: button.getBoundingClientRect() }));
    let nameSeen = false;

    const walker = document.createTreeWalker(banner, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const words = node.textContent ?? '';
      const parent = node.parentElement;
      if (parent === null || words.trim() === '' || parent.closest('button') !== null) continue;
      if (words === name) {
        nameSeen = true;
        if (parent.clientWidth === 0 || parent.scrollWidth > parent.clientWidth) {
          faults.push(`"${words}" is cut: ${parent.scrollWidth}px of words in ${parent.clientWidth}px`);
        }
      }
      const range = document.createRange();
      range.selectNodeContents(node);
      const { left, right, top, bottom } = range.getBoundingClientRect();
      const painted = { left, right, top, bottom };
      for (let around: Element | null = parent; around !== null && around !== banner; around = around.parentElement) {
        if (getComputedStyle(around).overflowX === 'visible') continue;
        const clip = around.getBoundingClientRect();
        painted.left = Math.max(painted.left, clip.left);
        painted.right = Math.min(painted.right, clip.right);
      }
      if (painted.left < row.left - 0.5 || painted.right > row.right + 0.5) {
        faults.push(`"${words}" at ${span(painted)} leaves its row at ${span(row)}`);
      }
      for (const { label, box } of buttons) {
        const across = Math.min(painted.right, box.right) - Math.max(painted.left, box.left);
        const down = Math.min(painted.bottom, box.bottom) - Math.max(painted.top, box.top);
        if (across > 0.5 && down > 0.5) {
          faults.push(`"${words}" at ${span(painted)} is ${across.toFixed(1)}px under the button "${label}" at ${span(box)}`);
        }
      }
    }
    if (!nameSeen) faults.push(`no "${name}" in "${banner.textContent}"`);
    return faults;
  }, wholeName);
}

test('the preview\'s banner keeps its words clear of its buttons and a short name whole (inner#2466)', async ({ page }) => {
  await openSmokeProject(page);
  const spaceId = await createSpace(page, 'document', `snapshot-banner-${Date.now()}`);
  created.push(spaceId);
  await page.locator(EDITOR).click();
  for (const name of [LONG_NAME, SHORT_NAME]) {
    await page.keyboard.type(`${name}. `);
    await page.getByTestId('doc-rail-snapshots').click();
    await page.getByTestId('doc-version-save').click();
    await page.getByTestId('doc-snapshot-name-input').fill(name);
    await page.getByTestId('doc-snapshot-name-submit').click();
    await expect(page.getByTestId('doc-snapshot-name-dialog')).toHaveCount(0, { timeout: 15_000 });
    await page.getByTestId('doc-version-close').click();
    await firstLine(page).click();
    await page.keyboard.press('End');
  }

  for (const [language, direction] of [['en', 'ltr'], ['de', 'ltr'], ['ar', 'rtl']] as const) {
    // A page of its own: the one that made the Space stays in English for the removal.
    const shown = await page.context().newPage();
    try {
      await inLanguage(shown, language);
      await openSmokeProject(shown);
      await shown.getByTestId(`space-tab-name-${spaceId}`).click();
      await expect(shown.locator('html')).toHaveAttribute('dir', direction);
      await openPanel(shown);
      const row = (name: string) => shown.locator('button[data-testid^="doc-version-row-"]').filter({ hasText: name });

      const banner = shown.getByTestId('doc-version-banner');
      const atEachWidth = async (what: string): Promise<void> => {
        for (const width of [1280, 1440]) {
          await shown.setViewportSize({ width, height: 900 });
          await expect.configure({ soft: true })
            .poll(() => bannerFaults(shown, SHORT_NAME), { message: `${what} in ${language} at ${width}px`, timeout: 2_000 })
            .toEqual([]);
        }
      };
      await row(SHORT_NAME).click();
      await expect(banner).toContainText(SHORT_NAME, { timeout: 15_000 });
      await atEachWidth('one snapshot');

      await row(LONG_NAME).hover();
      await row(LONG_NAME).locator('xpath=following-sibling::div//button').click();
      await shown.getByTestId('doc-version-compare-shown').click();
      await expect(banner).toContainText(LONG_NAME, { timeout: 15_000 });
      await atEachWidth('two snapshots compared');
    } finally {
      await shown.close();
    }
  }
});
