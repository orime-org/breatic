// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * #1394, inner#2250: the Agent rail marks the Agents whose turn is still
 * running, on the corner of their avatar, and the mark goes when the turn ends.
 *
 * The first case serves this page's own run and holds its stream open, so
 * the mark comes from the page alone. The second runs a real turn on one page
 * and reads the rail on another page of the same user, so the mark comes from
 * the server.
 */
import { expect, type Locator, type Page } from 'playwright/test';
import { test } from '../helpers/slot';
import { currentAgent, railItem, startNewConversation } from '../helpers/conversation';
import { answerRuns, holdRunStreams } from '../helpers/fake-run';
import { openSmokeProject } from '../helpers/project';

/** A finished run the way the server writes one, after its heartbeat. */
const FINISHED_RUN = [
  { type: 'start', messageId: 'm-running-mark' },
  { type: 'start-step' },
  { type: 'text-start', id: 't0' },
  { type: 'text-delta', id: 't0', delta: 'Done.' },
  { type: 'text-end', id: 't0' },
  { type: 'finish-step' },
  { type: 'finish' },
];


/**
 * The running mark on an Agent's avatar.
 * @param page - The page.
 * @param id - The Agent.
 * @returns The mark, present only while its turn runs.
 */
function runningMark(page: Page, id: string): Locator {
  return railItem(page, id).locator('[data-testid="status-mark"][data-mark="running"]');
}

test('a turn running on this page spins its Agent on the rail and stops when the turn ends', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  try {
    const release = await holdRunStreams(page);
    await openSmokeProject(page);
    await startNewConversation(page);
    await answerRuns(page, () => FINISHED_RUN);

    const composer = page.getByTestId('chat-composer-box');
    await composer.fill('hello');
    await composer.press('Enter');

    const id = await currentAgent(page);
    await expect(runningMark(page, id)).toBeVisible();

    await release();
    await expect(runningMark(page, id)).toHaveCount(0, { timeout: 10_000 });
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.close();
  }
});

test('a turn running on another page of the same user spins its Agent here and stops when it is stopped there @needs-model', async ({ browser }) => {
  test.setTimeout(180_000);
  const there = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const here = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  try {
    await openSmokeProject(there);
    await startNewConversation(there);
    const id = await currentAgent(there);

    const composer = there.getByTestId('chat-composer-box');
    await composer.fill('Write a 600-word short story about a lighthouse keeper. Reply in prose only, make nothing.');
    await composer.press('Enter');
    await expect(there.getByTestId('chat-composer-abort')).toBeVisible({ timeout: 20_000 });

    await openSmokeProject(here);
    await expect(runningMark(here, id)).toBeVisible({ timeout: 20_000 });

    await there.getByTestId('chat-composer-abort').click();
    await expect(there.getByTestId('chat-composer-abort')).toHaveCount(0, { timeout: 20_000 });
    // The other page learns of the end on its next poll.
    await expect(runningMark(here, id)).toHaveCount(0, { timeout: 15_000 });
  } finally {
    await here.close();
    await there.close();
  }
});
