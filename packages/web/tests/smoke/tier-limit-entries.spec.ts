// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A reached plan limit is told at its entry, and the way to raise it opens over the page (inner#1040).
 *
 * The suite's accounts are on `self_hosted`, whose limits nobody reaches, so the read of the limits is answered here
 * as a full plan would answer it; what the server answers is covered by its integration tests. What only a browser
 * shows is walked: the system file picker staying shut and then opening, the page under the prompt and the
 * membership panel being the one that was there, and what a payment and a reload leave of it. Nothing is paid: the membership and
 * its payment site are answered here too.
 */
import type { AccountMembership, MembershipLimits, SubscriptionQuote } from '@breatic/shared';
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

/** The payment site's origin; `.test` resolves nowhere (RFC 6761). */
const CASHIER = 'https://cashier.test';

const LIMITS: MembershipLimits = {
  team_studios: 1,
  projects_per_studio: 100,
  concurrent_editors: 6,
  studio_members: 10,
  project_members: 12,
  storage_bytes: 5 * 1024 ** 3,
  running_tasks_per_user: 5,
};

/** How long a page that is still loading is waited for; a click by itself waits 15 seconds. */
const PAGE_LOAD = { timeout: 20_000 };

/** One picture of one pixel. */
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/**
 * A price in US cents.
 * @param priceCents - The amount.
 * @returns The price.
 */
const usd = (priceCents: number): { priceCents: number; currency: string } => ({ priceCents, currency: 'usd' });

/**
 * The membership panel's answer.
 * @param tier - The auto-renewing tier held; `base` holds none.
 * @returns The answer.
 */
function membership(tier: 'base' | 'pro' | 'team'): AccountMembership {
  const held = tier !== 'base';
  return {
    tier,
    limits: LIMITS,
    usage: { teamStudios: 0, storageBytes: LIMITS.storage_bytes },
    storageLimitBytes: LIMITS.storage_bytes,
    catalog: [
      { tier: 'base', limits: LIMITS, prices: { month: null, year: null } },
      { tier: 'pro', limits: LIMITS, prices: { month: usd(1999), year: usd(19999) } },
      { tier: 'team', limits: LIMITS, prices: { month: usd(7999), year: usd(79999) } },
    ],
    subscription: {
      state: held ? 'active' : 'none',
      tier,
      period: held ? 'month' : null,
      currentPeriodEnd: held ? new Date(Date.now() + 20 * 86_400_000).toISOString() : null,
      cancelAtPeriodEnd: false,
      payableInvoiceUrl: null,
    },
  };
}

/**
 * What a purchase or a change is said to cost.
 * @param change - Whether it changes the plan held.
 * @returns The quote.
 */
function quote(change: boolean): SubscriptionQuote {
  const texts = { start: 'Start now.', autorenew: 'Renews on its own.', refund: 'Cancel any time.' };
  const rest = { nextChargeAt: new Date(Date.now() + 20 * 86_400_000).toISOString(), texts, quotedAt: Math.floor(Date.now() / 1000) };
  return change
    ? { kind: 'change', from: { tier: 'pro', period: 'month' }, dueNow: { totalCents: 4181, taxCents: 310, dueCents: 4181, belowMinimum: false }, renewal: usd(7999), resumesRenewal: false, ...rest }
    : { kind: 'start', dueNow: { listCents: 1999, discountedCents: null }, renewal: usd(1999), ...rest };
}

/**
 * Refuse every upload for a full storage, and paste a picture into the chat box, which brings up the prompt wherever
 * the user is typing.
 * @param page - The page.
 */
async function pasteIntoFullStorage(page: Page): Promise<void> {
  await page.route('**/api/v1/assets/upload-ticket', (route) => route.fulfill({
    status: 507,
    json: { error: { code: 'STORAGE_FULL', message: 'Storage is full', reason: 'tier_limit_reached', limit: 'storage', max: LIMITS.storage_bytes, remedy: 'upgrade' } },
  }));
  await page.getByTestId('chat-composer-box').evaluate((box, data) => {
    const files = new DataTransfer();
    files.items.add(new File([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], 'shot.png', { type: 'image/png' }));
    box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: files, bubbles: true, cancelable: true }));
  }, PIXEL);
  await expect(page.getByTestId('tier-limit-dialog')).toBeVisible();
}

/**
 * Choose a tier in the open panel, agree and pay.
 * @param page - The page.
 * @param tier - The tier.
 */
async function pay(page: Page, tier: 'pro' | 'team'): Promise<void> {
  await page.getByTestId(`membership-choose-${tier}`).click();
  await page.getByTestId('membership-consent-start').click();
  await page.getByTestId('membership-consent-renew').click();
  await page.getByTestId('membership-pay').click();
}

/**
 * Answer as an account on the monthly Pro plan with a saved card, which a change to Team charges at once.
 * @param page - The page.
 */
async function onProWithSavedCard(page: Page): Promise<void> {
  let tier: 'pro' | 'team' = 'pro';
  await page.route('**/api/v1/account/membership', (route) => route.fulfill({ json: { data: membership(tier) } }));
  await page.route('**/api/v1/account/subscription/quote', (route) => route.fulfill({ json: { data: quote(true) } }));
  await page.route('**/api/v1/account/subscription/change', (route) => {
    tier = 'team';
    return route.fulfill({ json: { data: { status: 'applied', payableInvoiceUrl: null } } });
  });
}

test('a project with no seat left says so in the Share popover, which gives the form once the plan leaves room', async ({ page }) => {
  await openSmokeProject(page);
  await onProWithSavedCard(page);
  const release = await reach(page, 'project_members');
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

  await popover.getByTestId('tier-limit-upgrade').click();
  await release();
  await pay(page, 'team');
  await expect(page.getByTestId('current-tier-name')).toHaveText('Team · Monthly');
  await expect(page.getByTestId('membership-pay')).toHaveCount(0);
  const input = popover.getByTestId('share-invite-input');
  await expect(input).toBeAttached();
  await expect(input).not.toBeFocused();
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toBeHidden();
  await expect(input).toBeFocused();
  await expect(popover.getByTestId('share-full')).toHaveCount(0);
});

test('the limit notice and every Revoke button end on one line in the Share popover', async ({ page }) => {
  const invited = { avatarUrl: null, invitedByName: 'Lin', expiresAt: new Date(Date.now() + 86_400_000).toISOString() };
  await page.route(/\/projects\/[^/]+\/invitations$/, (route) => route.fulfill({ json: { data: [
    { ...invited, invitationId: 'long', invitedUserId: null, awaitingSignup: true, name: 'a.long.address.of.a.guest@example.com', email: 'a.long.address.of.a.guest@example.com', role: 'commenter' },
    { ...invited, invitationId: 'short', invitedUserId: 'u2', awaitingSignup: false, name: 'Mo', email: 'mo@example.com', role: 'editor' },
  ] } }));
  await openSmokeProject(page);
  await reach(page, 'project_members');
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  const popover = page.getByTestId('share-popover');
  await expect(popover.getByRole('button', { name: 'Revoke' })).toHaveCount(2);
  await expect.poll(() => popover.evaluate((box) => {
    const ends = [box.querySelector('[data-testid="share-full"]')!, ...box.querySelectorAll('li > button')].map((each) => each.getBoundingClientRect().right);
    return Math.max(...ends) - Math.min(...ends);
  })).toBeLessThan(0.5);
});

test('a message being typed goes on after the prompt, after the membership, after a payment and after a reload', async ({ page }) => {
  await openSmokeProject(page);
  const spaceId = await createSpace(page, 'canvas', `limit ${Date.now()}`);
  const asked: string[] = [];
  const box = page.getByTestId('chat-composer-box');
  try {
    await seedNode(page, { projectId: smokeProjectId(), spaceId }, 'limit-node', 'image', 0);
    await page.route('**/api/v1/account/membership', (route) => route.fulfill({ json: { data: membership('base') } }));
    await page.route('**/api/v1/account/subscription/quote', (route) => route.fulfill({ json: { data: quote(false) } }));
    await page.route('**/api/v1/account/subscription/checkout', (route) => route.fulfill({ json: { data: { url: `${CASHIER}/pay` } } }));
    await page.route(`${CASHIER}/**`, (route) => route.fulfill({ contentType: 'text/html', body: '<p>cashier</p>' }));
    const panel = page.getByRole('dialog', { name: 'Membership' });

    await expect(box).toHaveAttribute('contenteditable', 'true', PAGE_LOAD);
    await box.click();
    await page.keyboard.type('one');
    await pasteIntoFullStorage(page);
    await page.getByTestId('tier-limit-dialog').getByRole('button', { name: 'Close' }).first().click();
    await expect(box).toBeFocused();
    await page.keyboard.type(' two');
    await pasteIntoFullStorage(page);
    await page.getByTestId('tier-limit-upgrade').click();
    await expect(panel).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(box).toBeFocused();
    await page.keyboard.type(' three');
    await expect(box).toHaveText('one two three');

    // An upload that is still going has the browser ask before the page is left; staying, the panel can be used again.
    await page.unroute('**/api/v1/assets/upload-ticket');
    await page.route('**/api/v1/assets/upload-ticket', () => undefined);
    const chooser = page.waitForEvent('filechooser');
    await visibleSpace(page).locator('.react-flow__node[data-id="limit-node"]').click({ button: 'right' });
    await page.getByTestId('node-menu-upload').click();
    await (await chooser).setFiles({ name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from(PIXEL, 'base64') });
    await expect(visibleSpace(page).getByTestId('node-upload-skeleton')).toBeVisible();
    page.once('dialog', (dialog) => { asked.push(dialog.type()); void dialog.dismiss(); });
    const here = page.url();
    await page.evaluate(() => window.history.pushState({}, '', `${window.location.pathname}?panel=membership`));
    await page.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate')));
    await expect(panel).toBeVisible();
    await pay(page, 'pro');
    await expect.poll(() => asked).toEqual(['beforeunload']);
    page.once('dialog', (dialog) => { asked.push(dialog.type()); void dialog.accept(); });
    // The press that brings the button back pays; Playwright would wait for it to come back first.
    await page.getByTestId('membership-pay').click({ force: true });
    await page.waitForURL(`${CASHIER}/**`);
    expect(asked).toEqual(['beforeunload', 'beforeunload']);

    await page.goto(here);
    await expect(box).toHaveText('one two three', PAGE_LOAD);
    await page.reload();
    await expect(box).toHaveText('one two three', PAGE_LOAD);
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    if (!page.url().includes('/project/')) await openSmokeProject(page);
    await deleteSpace(page, spaceId);
  }
});

test('a change charged on the saved card shows the new tier over the page as it was', async ({ page }) => {
  await openSmokeProject(page);
  await onProWithSavedCard(page);
  let loads = 0;
  page.on('load', () => { loads += 1; });

  const box = page.getByTestId('chat-composer-box');
  await expect(box).toHaveAttribute('contenteditable', 'true', PAGE_LOAD);
  await box.click();
  await page.keyboard.type('draft');
  await pasteIntoFullStorage(page);
  await page.getByTestId('tier-limit-upgrade').click();
  await expect(page.getByTestId('current-tier-name')).toHaveText('PRO · Monthly');
  await pay(page, 'team');
  await expect(page.getByTestId('current-tier-name')).toHaveText('Team · Monthly');
  await expect(page.getByTestId('membership-pay')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(box).toBeFocused();
  await expect(box).toHaveText('draft');
  expect(loads).toBe(0);
});

test('Delete after leaving the purchase confirmation takes nothing from the canvas under the membership panel', async ({ page }) => {
  await openSmokeProject(page);
  const spaceId = await createSpace(page, 'canvas', `confirm ${Date.now()}`);
  try {
    await page.route('**/api/v1/account/membership', (route) => route.fulfill({ json: { data: membership('base') } }));
    await page.route('**/api/v1/account/subscription/quote', (route) => route.fulfill({ json: { data: quote(false) } }));
    await expect(page.getByTestId('chat-composer-box')).toHaveAttribute('contenteditable', 'true', PAGE_LOAD);
    await seedNode(page, { projectId: smokeProjectId(), spaceId }, 'confirm-node', 'image', 0, { content: `data:image/png;base64,${PIXEL}`, mimeType: 'image/png' });
    const node = visibleSpace(page).locator('.react-flow__node[data-id="confirm-node"]');
    await node.click();
    await expect(node).toHaveClass(/(^|\s)selected(\s|$)/);
    await pasteIntoFullStorage(page);
    await page.getByTestId('tier-limit-upgrade').click();
    await page.getByTestId('membership-choose-pro').click();
    await expect(page.getByTestId('membership-pay')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('membership-pay')).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'Membership' }).and(page.locator(':focus-within'))).toBeVisible();
    await page.keyboard.press('Delete');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('membership-choose-pro')).toHaveCount(0);
    await expect(node).toHaveCount(1);
  } finally {
    await deleteSpace(page, spaceId);
  }
});

test('a prompt that comes up while the user types in the canvas or a tab name leaves every box as it was', async ({ page }) => {
  await openSmokeProject(page);
  const spaceId = await createSpace(page, 'canvas', `typing ${Date.now()}`);
  const prompt = page.getByTestId('tier-limit-dialog');
  /** Brings the prompt up over what is being typed, and closes it. */
  const interrupt = async (): Promise<void> => {
    await pasteIntoFullStorage(page);
    await prompt.getByRole('button', { name: 'Close' }).first().click();
    await expect(prompt).toHaveCount(0);
  };
  try {
    await expect(page.getByTestId('chat-composer-box')).toHaveAttribute('contenteditable', 'true', PAGE_LOAD);
    await seedNode(page, { projectId: smokeProjectId(), spaceId }, 'typing-node', 'text', 0);
    const node = visibleSpace(page).locator('.react-flow__node[data-id="typing-node"]');

    // The words of a node: Backspace takes a letter, and the node stays.
    await node.dblclick();
    await expect(page.getByTestId('text-node-body')).toBeFocused();
    await page.keyboard.type('dawnx');
    await interrupt();
    await expect(page.getByTestId('text-node-body')).toBeFocused();
    await page.keyboard.press('Backspace');
    await page.keyboard.type(' light');
    await expect(node).toContainText('dawn light');
    await page.keyboard.press('Escape');

    // The name of a node.
    await node.getByTestId('node-header-name').dblclick();
    await page.keyboard.type('Scenex');
    await interrupt();
    await expect(page.getByTestId('node-header-input')).toBeFocused();
    await page.keyboard.press('Backspace');
    await page.keyboard.type(' one');
    await page.keyboard.press('Enter');
    await expect(node.getByTestId('node-header-name')).toHaveText('Scene one');

    // A note not placed yet.
    await page.getByTestId('tool-comment').click();
    const pane = (await visibleSpace(page).locator('.react-flow__pane').boundingBox())!;
    await page.mouse.click(pane.x + pane.width * 0.4, pane.y + pane.height * 0.75);
    const note = page.getByTestId('annotation-composer-input');
    await expect(note).toBeFocused();
    await page.keyboard.type('cooler');
    await interrupt();
    await expect(note).toBeFocused();
    await page.keyboard.type(' shot');
    await expect(note).toHaveText('cooler shot');
    await page.keyboard.press('Escape');

    // The name of a Space.
    await page.getByTestId(`space-tab-name-${spaceId}`).dblclick();
    const name = page.getByTestId(`space-tab-name-input-${spaceId}`);
    await expect(name).toBeFocused();
    await page.keyboard.type('Act');
    await interrupt();
    await expect(name).toBeFocused();
    await page.keyboard.type(' two');
    await expect(name).toHaveValue('Act two');
    await page.keyboard.press('Escape');
  } finally {
    await deleteSpace(page, spaceId);
  }
});

test('a prompt that comes up while the user fills in a clip saves nothing half typed', async ({ page }) => {
  await openSmokeProject(page);
  const spaceId = await createSpace(page, 'timeline', `clip ${Date.now()}`);
  const prompt = page.getByTestId('tier-limit-dialog');
  try {
    await expect(page.getByTestId('chat-composer-box')).toHaveAttribute('contenteditable', 'true', PAGE_LOAD);
    const space = visibleSpace(page);
    await space.getByTestId('timeline-add-text').click(PAGE_LOAD);
    const words = space.getByTestId('timeline-clip-text-body');
    await expect(words).toBeFocused();
    const size = space.getByTestId('timeline-clip-text-size');
    for (const [box, half, rest, whole] of [[words, 'Act', ' two', 'Act two'], [size, '1', '20', '120']] as const) {
      await box.fill(half);
      await pasteIntoFullStorage(page);
      await prompt.getByRole('button', { name: 'Close' }).first().click();
      await expect(prompt).toHaveCount(0);
      await expect(box).toBeFocused();
      await expect(box).toHaveValue(half);
      await page.keyboard.type(rest);
      await expect(box).toHaveValue(whole);
    }
  } finally {
    await deleteSpace(page, spaceId);
  }
});

test('a double press on Close of the prompt leaves the form under it open', async ({ page }) => {
  await openSmokeProject(page);
  const prompt = page.getByTestId('tier-limit-dialog');
  /** Presses Close twice in the same place, as a double click does. */
  const closeTwice = async (): Promise<void> => {
    const close = (await prompt.getByRole('button', { name: 'Close' }).first().boundingBox())!;
    await page.mouse.dblclick(close.x + close.width / 2, close.y + close.height / 2, { delay: 40 });
    await expect(prompt).toHaveCount(0);
  };
  await expect(page.getByTestId('chat-composer-box')).toHaveAttribute('contenteditable', 'true', PAGE_LOAD);
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  const invite = page.getByTestId('share-invite-input');
  await invite.fill('new@exam');
  await pasteIntoFullStorage(page);
  await closeTwice();
  await expect(invite).toHaveValue('new@exam');

  await page.route((url) => url.pathname === '/api/v1/projects', (route) => route.request().method() !== 'POST' ? route.fallback() : route.fulfill({
    status: 409,
    json: { error: { code: 'CONFLICT', message: 'Full', reason: 'tier_limit_reached', limit: 'projects', max: 3, remedy: 'upgrade' } },
  }));
  await page.goto('/studio');
  await page.getByTestId('rail-create-project').click(PAGE_LOAD);
  const dialog = page.getByTestId('new-project-dialog');
  await page.locator('#new-project-name').fill('My film');
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(prompt).toBeVisible();
  await closeTwice();
  await expect(page.locator('#new-project-name')).toHaveValue('My film');
});
