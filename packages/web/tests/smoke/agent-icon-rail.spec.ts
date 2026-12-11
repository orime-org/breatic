// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Agent icon rail (inner#2250): "+" makes an Agent with a name and a
 * role, an avatar switches to its Agent, a drag reorders the rail, the
 * avatar's menu edits, re-pictures and deletes, and each avatar's corner says
 * what its Agent is doing.
 *
 * Each case makes a Project of its own, so the rail starts from the one Agent
 * opening the chat makes and the order a case reads is the one it arranged;
 * the Project is archived when the case ends. Runs are faked with `answerRuns`
 * (no model is called); a run the page is no longer reading is the server's
 * to report, so the status case answers `GET /chat/agent-status` the way the
 * server would for that run.
 */
import { randomUUID } from 'node:crypto';

import { expect, type Page, type Route } from 'playwright/test';

import { dataOf } from '../helpers/api';
import { createAgent, currentAgent, openAgent, railItem } from '../helpers/conversation';
import { credentialsFor } from '../helpers/credentials';
import { answerRuns, holdRunStreams } from '../helpers/fake-run';
import { MADE_BY_SMOKE, archiveProjects } from '../helpers/project';
import { cleanMembership, inviteMember } from '../helpers/project-members';
import { stateFile, test } from '../helpers/slot';
import { anyColour, solidPng } from '../helpers/upload';

/** A finished run the way the server writes one, after its heartbeat. */
const FINISHED_RUN = [
  { type: 'start-step' },
  { type: 'text-start', id: 't0' },
  { type: 'text-delta', id: 't0', delta: 'Done.' },
  { type: 'text-end', id: 't0' },
  { type: 'finish-step' },
  { type: 'finish' },
];

interface Project {
  id: string;
  slug: string;
}

/**
 * Create a Project of this case's own in the account's personal Studio.
 * @param page - The owner's signed-in page.
 * @returns The Project.
 */
async function newProject(page: Page): Promise<Project> {
  const studios = await dataOf<{ id: string; type: string }[]>(await page.request.get('/api/v1/studios'), 'list studios');
  const studio = studios.find((one) => one.type === 'personal');
  if (studio === undefined) throw new Error('the smoke account has no personal Studio');
  const slug = `${MADE_BY_SMOKE}-agent-rail-${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  return dataOf<Project>(await page.request.post('/api/v1/projects', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { studioId: studio.id, slug, name: 'Smoke run Agent rail', spaceType: 'canvas' },
  }), 'create Project');
}

/**
 * Open a Project and wait until its rail shows the Agent opening the chat made.
 * @param page - The page.
 * @param project - The Project.
 */
async function openProject(page: Page, project: Project): Promise<void> {
  await page.goto(`/project/${project.slug}-${project.id}`);
  await expect(page.getByTestId('rail-item')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByTestId('chat-composer-box')).toHaveAttribute('contenteditable', 'true', { timeout: 20_000 });
}

/**
 * The Agents on the rail, top first.
 * @param page - The page.
 * @returns Their conversation ids.
 */
async function railOrder(page: Page): Promise<string[]> {
  return page.getByTestId('rail-item').evaluateAll((els) => els.map((el) => el.getAttribute('data-id') ?? ''));
}

/**
 * Open an Agent's menu from the "more" button its avatar shows on hover, and
 * choose one row of it.
 * @param page - The page.
 * @param id - The Agent.
 * @param row - The row's test id.
 */
async function chooseFromMenu(page: Page, id: string, row: 'rail-menu-edit' | 'rail-menu-avatar' | 'rail-menu-delete'): Promise<void> {
  const item = railItem(page, id);
  await item.getByTestId('rail-avatar').hover();
  await item.getByTestId('rail-more').click();
  await page.getByTestId(row).click();
}

/**
 * Run a case in a Project of its own, archived when the case ends.
 * @param page - The owner's signed-in page.
 * @param body - The case, given the Project.
 */
async function inOwnProject(page: Page, body: (project: Project) => Promise<void>): Promise<void> {
  const project = await newProject(page);
  try {
    await body(project);
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    expect(await archiveProjects(page.request, [project.id]), 'Project cleanup').toEqual([]);
  }
}

test('"+" makes a named Agent with a role on top, selected, and its turn marks it running until it ends', async ({ page }) => {
  const release = await holdRunStreams(page);
  await inOwnProject(page, async (project) => {
    await openProject(page, project);
    const first = await currentAgent(page);
    const name = `Rail ${String(Date.now())}`;
    const id = await createAgent(page, { name, role: 'director' });

    expect(await railOrder(page)).toEqual([id, first]);
    await expect(railItem(page, id)).toHaveAttribute('data-selected', 'true');
    await expect(railItem(page, first)).not.toHaveAttribute('data-selected', 'true');
    const header = page.getByTestId('agent-col-header');
    await expect(header.getByTestId('title-display')).toHaveText(name);
    await expect(header.getByTestId('role-tag')).toHaveText('Director');
    // The default avatar carries the name's first character.
    await expect(railItem(page, id).getByTestId('agent-avatar')).toHaveAttribute('data-kind', 'initial');

    await answerRuns(page, () => FINISHED_RUN);
    const composer = page.getByTestId('chat-composer-box');
    await composer.fill('hello');
    await composer.press('Enter');
    const mark = railItem(page, id).getByTestId('status-mark');
    await expect(mark).toHaveAttribute('data-mark', 'running', { timeout: 15_000 });

    await release();
    await expect(page.getByTestId('chat-composer-abort')).toHaveCount(0, { timeout: 15_000 });
    // On screen when it ends, so it is idle rather than holding a new result.
    await expect(mark).toHaveCount(0, { timeout: 15_000 });
  });
});

test('an Agent dragged to a new place keeps it after a reload', async ({ page }) => {
  await inOwnProject(page, async (project) => {
    await openProject(page, project);
    const bottom = await currentAgent(page);
    const middle = await createAgent(page, { name: `Middle ${String(Date.now())}` });
    const top = await createAgent(page, { name: `Top ${String(Date.now())}` });
    expect(await railOrder(page)).toEqual([top, middle, bottom]);

    const from = await railItem(page, bottom).getByTestId('rail-avatar').boundingBox();
    const to = await railItem(page, top).getByTestId('rail-avatar').boundingBox();
    if (from === null || to === null) throw new Error('an avatar has no box');
    const moved = page.waitForResponse(
      (r) => r.request().method() === 'POST' && /\/chat\/conversations\/[^/]+\/move$/.test(new URL(r.url()).pathname),
    );
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    // Past the four pixels that make a press a drag, then onto the top avatar.
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 - 8, { steps: 4 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
    await page.mouse.up();
    expect((await moved).ok(), 'the move was saved').toBe(true);
    await expect.poll(() => railOrder(page)).toEqual([bottom, top, middle]);

    await page.reload();
    await expect(page.getByTestId('rail-item')).toHaveCount(3, { timeout: 30_000 });
    expect(await railOrder(page)).toEqual([bottom, top, middle]);
  });
});

test('an emoji chosen from the avatar menu shows and stays, and reset puts the default back', async ({ page }) => {
  await inOwnProject(page, async (project) => {
    await openProject(page, project);
    const id = await currentAgent(page);
    const avatar = railItem(page, id).getByTestId('agent-avatar');
    await expect(avatar).toHaveAttribute('data-kind', 'generic');

    await chooseFromMenu(page, id, 'rail-menu-avatar');
    const picker = page.getByTestId('avatar-picker');
    await expect(picker).toBeVisible();
    const choice = picker.getByTestId('avatar-emoji').nth(3);
    const emoji = (await choice.getAttribute('data-emoji')) ?? '';
    await choice.click();
    await expect(avatar).toHaveAttribute('data-kind', 'emoji', { timeout: 10_000 });
    await expect(avatar).toHaveText(emoji);
    await expect(page.getByTestId('agent-col-header').getByTestId('agent-avatar')).toHaveText(emoji);

    await page.reload();
    await expect(railItem(page, id).getByTestId('agent-avatar')).toHaveText(emoji, { timeout: 30_000 });

    await chooseFromMenu(page, id, 'rail-menu-avatar');
    await page.getByTestId('avatar-picker').getByTestId('avatar-reset').click();
    await expect(railItem(page, id).getByTestId('agent-avatar')).toHaveAttribute('data-kind', 'generic', { timeout: 10_000 });
    await page.reload();
    await expect(railItem(page, id).getByTestId('agent-avatar')).toHaveAttribute('data-kind', 'generic', { timeout: 30_000 });
  });
});

test('a picture cropped from the avatar menu becomes the avatar once its upload lands @needs-storage', async ({ page }) => {
  await inOwnProject(page, async (project) => {
    await openProject(page, project);
    const id = await currentAgent(page);
    await chooseFromMenu(page, id, 'rail-menu-avatar');
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('avatar-picker').getByTestId('avatar-upload').click();
    // A colour of this run's own keeps the upload from being an earlier run's dedup.
    await (await chooser).setFiles({ name: 'agent.png', mimeType: 'image/png', buffer: solidPng(64, 64, anyColour()) });
    await expect(page.getByTestId('image-crop-dialog')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('image-crop-confirm').click();

    const avatar = railItem(page, id).getByTestId('agent-avatar');
    await expect(avatar).toHaveAttribute('data-kind', 'image', { timeout: 90_000 });
    await expect(avatar.getByTestId('avatar-uploading')).toHaveCount(0);
    const src = await avatar.locator('img').getAttribute('src');
    expect(src).toMatch(/^https?:\/\//);
    expect((await page.request.get(src ?? '')).ok(), 'the avatar picture is fetchable').toBe(true);
    await page.reload();
    await expect(railItem(page, id).getByTestId('agent-avatar')).toHaveAttribute('data-kind', 'image', { timeout: 30_000 });
  });
});

test('collapsing the Agent column hides the rail, and expanding brings it back', async ({ page }) => {
  await inOwnProject(page, async (project) => {
    await openProject(page, project);
    const rail = page.getByTestId('agent-rail');
    await expect(rail).toBeVisible();
    await page.getByTestId('agent-toggle').click();
    await expect(rail).not.toBeVisible();
    await page.getByTestId('agent-toggle').click();
    await expect(rail).toBeVisible();
    await expect(page.getByTestId('rail-item')).toHaveCount(1);
  });
});

test('another member of the Project does not see this member\'s Agents', async ({ page, browser, baseURL }) => {
  const member = await browser.newContext({ baseURL, storageState: stateFile('B') });
  let memberId: string | undefined;
  try {
    memberId = (await dataOf<{ id: string }>(await member.request.get('/api/v1/auth/me'), 'member identity')).id;
    const id = memberId;
    await inOwnProject(page, async (project) => {
      try {
        await openProject(page, project);
        const name = `Private ${String(Date.now())}`;
        await createAgent(page, { name });
        const mine = await railOrder(page);
        expect(mine).toHaveLength(2);

        const memberPage = await inviteMember(page, member, project.id, credentialsFor('B').email, 'editor');
        await openProject(memberPage, project);
        const theirs = await railOrder(memberPage);
        expect(theirs.filter((one) => mine.includes(one))).toEqual([]);
        await expect(memberPage.getByTestId('agent-col-header').getByTestId('title-display')).not.toHaveText(name);
      } finally {
        await cleanMembership(page, project.id, id);
      }
    });
  } finally {
    await member.close();
  }
});

test('deleting the Agent on screen keeps the dialog open while it waits, then lands on the next one', async ({ page }) => {
  await inOwnProject(page, async (project) => {
    await openProject(page, project);
    const below = await currentAgent(page);
    const doomed = await createAgent(page, { name: `Doomed ${String(Date.now())}` });
    const above = await createAgent(page, { name: `Above ${String(Date.now())}` });
    await openAgent(page, doomed);
    expect(await railOrder(page)).toEqual([above, doomed, below]);

    let letGo: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (letGo = resolve));
    await page.route(`**/api/v1/chat/conversations/${doomed}`, async (route: Route) => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      await held;
      return route.fallback();
    });
    await chooseFromMenu(page, doomed, 'rail-menu-delete');
    const dialog = page.getByTestId('delete-dialog');
    await expect(dialog).toBeVisible();
    const confirm = dialog.getByTestId('delete-confirm');
    const deleted = page.waitForResponse(
      (r) => r.request().method() === 'DELETE' && new URL(r.url()).pathname === `/api/v1/chat/conversations/${doomed}`,
    );
    await confirm.click();
    await expect(confirm).toHaveAttribute('aria-busy', 'true');
    await page.waitForTimeout(1000);
    await expect(dialog).toBeVisible();
    await expect(railItem(page, doomed)).toHaveCount(1);

    letGo();
    expect((await deleted).ok(), 'the delete went through').toBe(true);
    await expect(dialog).toHaveCount(0, { timeout: 10_000 });
    await expect(railItem(page, doomed)).toHaveCount(0);
    await expect(railItem(page, below)).toHaveAttribute('data-selected', 'true', { timeout: 10_000 });
    expect(await railOrder(page)).toEqual([above, below]);
  });
});

test('an Agent left mid-run shows it running, then a new result, which goes once it is looked at', async ({ page }) => {
  const release = await holdRunStreams(page);
  await inOwnProject(page, async (project) => {
    // What the server would say about the faked run once this page stops
    // reading it: running, then answered and not yet seen until a sync of it.
    let server: 'real' | 'running' | 'ended' = 'real';
    let runIn = '';
    await page.route(/\/api\/v1\/chat\/agent-status(\?|$)/, async (route: Route) => {
      if (server === 'real') return route.fallback();
      const data = { running_ids: server === 'running' ? [runIn] : [], awaiting_ids: [], unread_ids: server === 'ended' ? [runIn] : [] };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data }) });
    });
    await page.route('**/api/v1/chat/conversations/*/sync', async (route: Route) => {
      if (server === 'ended' && route.request().url().includes(`/conversations/${runIn}/sync`)) server = 'real';
      return route.fallback();
    });

    await openProject(page, project);
    const a = await currentAgent(page);
    runIn = a;
    await answerRuns(page, () => FINISHED_RUN);
    const composer = page.getByTestId('chat-composer-box');
    await composer.fill('a long piece of work');
    await composer.press('Enter');
    const mark = railItem(page, a).getByTestId('status-mark');
    await expect(mark).toHaveAttribute('data-mark', 'running', { timeout: 15_000 });

    server = 'running';
    const b = await createAgent(page, { name: `Second ${String(Date.now())}` });
    await expect(railItem(page, b)).toHaveAttribute('data-selected', 'true');
    await expect(mark).toHaveAttribute('data-mark', 'running');
    await railItem(page, a).getByTestId('rail-avatar').hover();
    await expect(page.getByTestId('tip-status')).toHaveText('Working');
    await expect(railItem(page, b).getByTestId('status-mark')).toHaveCount(0);

    // The run ends while A is off screen; the next poll says so.
    server = 'ended';
    await expect(mark).toHaveAttribute('data-mark', 'unread', { timeout: 15_000 });

    await openAgent(page, a);
    await expect(mark).toHaveCount(0);
    // Still gone once the server has been asked again.
    await page.waitForTimeout(6000);
    await expect(mark).toHaveCount(0);
    await release();
  });
});
