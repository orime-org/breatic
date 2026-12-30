// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A reached plan limit is told at its entry, and the way to raise it opens over the page (inner#1040).
 *
 * The suite's accounts are on `self_hosted`, whose limits nobody reaches, so the read of the limits is answered here
 * as a full plan would answer it; what the server answers is covered by its integration tests. What only a browser
 * shows is walked: the system file picker staying shut and then opening, and the page under the prompt and the
 * membership panel being the one that was there.
 */
import { expect, type Page } from 'playwright/test';

import { seedNode } from '../helpers/mini-tool';
import { openSmokeProject, smokeProjectId } from '../helpers/project';
import { test } from '../helpers/slot';
import { createSpace, deleteSpace, visibleSpace } from '../helpers/space';

/**
 * Answer the page's reads of one limit as reached, with an upgrade to offer.
 * @param page - The page.
 * @param limit - The limit.
 * @returns Stops answering, so the server's own answer comes through again.
 */
async function reach(page: Page, limit: 'storage' | 'project_members'): Promise<() => Promise<void>> {
  const at = (url: URL): boolean => url.pathname.endsWith('/tier-limits') && url.searchParams.get('limit') === limit;
  await page.route(at, (route) => route.fulfill({
    json: { data: { full: [{ limit, max: limit === 'storage' ? 5 * 1024 ** 3 : 4, remedy: 'upgrade' }] } },
  }));
  return () => page.unroute(at);
}

test('a full storage is told before the file picker, and the membership opens over the same canvas', async ({ page }) => {
  await openSmokeProject(page);
  const spaceId = await createSpace(page, 'canvas', `limit ${Date.now()}`);
  try {
    await seedNode(page, { projectId: smokeProjectId(), spaceId }, 'limit-node', 'image', 0);
    const node = visibleSpace(page).locator('.react-flow__node[data-id="limit-node"]');
    const release = await reach(page, 'storage');
    let pickers = 0;
    page.on('filechooser', () => { pickers += 1; });

    await node.click({ button: 'right' });
    await page.getByTestId('node-menu-upload').click();
    const prompt = page.getByTestId('tier-limit-dialog');
    await expect(prompt).toContainText('Storage is full');
    await expect(prompt).toContainText('5 GiB');
    expect(pickers).toBe(0);

    const address = page.url();
    await page.getByTestId('tier-limit-upgrade').click();
    await expect(prompt).toBeHidden();
    const panel = page.getByRole('dialog', { name: 'Membership' });
    await expect(panel).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(node).toBeVisible();
    expect(page.url()).toBe(address);

    // With room again, the same press opens the picker: the browser still counts it as the user's.
    await release();
    const chooser = page.waitForEvent('filechooser');
    await node.click({ button: 'right' });
    await page.getByTestId('node-menu-upload').click();
    await chooser;
    await expect(prompt).toBeHidden();
  } finally {
    await deleteSpace(page, spaceId);
  }
});

test('a project with no seat left says so in the Share popover, which stays under the membership', async ({ page }) => {
  await openSmokeProject(page);
  await reach(page, 'project_members');
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  const popover = page.getByTestId('share-popover');
  await expect(popover.getByTestId('share-full')).toContainText('4');
  await expect(popover.getByTestId('share-invite-input')).toHaveCount(0);
  await popover.getByTestId('tier-limit-upgrade').click();
  const panel = page.getByRole('dialog', { name: 'Membership' });
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(popover.getByTestId('share-full')).toBeVisible();
});
