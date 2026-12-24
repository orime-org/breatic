// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A turn that failed, said nothing, or had a step fail leaves a line that stays (#324).
 *
 * A real model cannot be made to end any of these ways on demand, so the turn
 * send is answered here with a run whose stream opens the way the server's
 * does: the heartbeat, `start` with an id, then the conversation's title
 * (`helpers/fake-run.ts`). What each case checks is that the line
 * is on screen once the turn has settled and is still there after the toast
 * has gone. That the same lines come back when the
 * conversation is reopened is checked against a real store in the server's
 * `turn-message-shape.integration.test.ts`.
 */
import { expect, type Page } from 'playwright/test';
import { test } from '../helpers/slot';
import { startNewConversation } from '../helpers/conversation';

import { answerRuns } from '../helpers/fake-run';
import { openSmokeProject } from '../helpers/project';

test.use({ viewport: { width: 1500, height: 900 } });

/** How the server opens every run, after the heartbeat. */
const OPENING = [
  { type: 'start', messageId: 'm-reply' },
  { type: 'data-conversation-titled', data: { title: 'outcome' } },
];

/** How long a toast stays up (the Toaster's `duration` in `App.tsx`), plus room to settle. */
const PAST_THE_TOAST_MS = 3_500;

/**
 * Answer the next turn with these chunks, after the server's opening.
 * @param page - The signed-in page.
 * @param chunks - What the turn streams.
 */
async function answerWith(page: Page, chunks: object[]): Promise<void> {
  await answerRuns(page, () => [...OPENING, ...chunks]);
}

/**
 * Open a fresh conversation, send one message and wait for the turn to settle.
 * @param page - The signed-in page.
 */
async function sendOne(page: Page): Promise<void> {
  await openSmokeProject(page);
  await startNewConversation(page);
  await expect(page.getByTestId('message-bubble')).toHaveCount(0, { timeout: 20_000 });
  const composer = page.getByTestId('chat-composer-box');
  await composer.fill('outcome probe');
  await composer.press('Enter');
  await expect(page.getByTestId('message-bubble')).toHaveCount(2, { timeout: 20_000 });
  await expect(page.getByTestId('chat-composer-abort')).toHaveCount(0, { timeout: 20_000 });
}

test('a turn that fails before its first word keeps its failure line', async ({ page }) => {
  // The server marks the failed turn on the stream ahead of the error frame (`main-agent.ts`).
  await answerWith(page, [{ type: 'data-failed', data: {} }, { type: 'error', errorText: 'The turn could not be run.' }]);
  await sendOne(page);

  await page.waitForTimeout(PAST_THE_TOAST_MS);
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
  await expect(page.getByTestId('message-bubble-error')).toHaveText(
    'This reply could not be finished. Send a message to continue.',
  );
});

test('a turn the content filter ended keeps its words and says why, after a reload too (inner#2472)', async ({ page }) => {
  await answerWith(page, [
    { type: 'start-step' },
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: 'Half an answer' },
    { type: 'text-end', id: 't' },
    { type: 'finish-step' },
    { type: 'data-failed', data: { reason: 'content_blocked' } },
    { type: 'error', errorText: 'The turn could not be run.' },
  ]);
  await sendOne(page);

  const line = 'This content did not pass the model\'s review, so this turn stopped and the Agent will not read it again. Rephrase it or switch to another model and try again.';
  await expect(page.getByTestId('message-bubble-error')).toHaveText(line);
  await expect(page.getByTestId('markdown-body').last()).toHaveText('Half an answer');

  await page.reload();
  await expect(page.getByTestId('message-bubble-error')).toHaveText(line, { timeout: 20_000 });
  await expect(page.getByTestId('markdown-body').last()).toHaveText('Half an answer');
});

test('a turn that produced nothing says so', async ({ page }) => {
  await answerWith(page, [{ type: 'start-step' }, { type: 'finish-step' }, { type: 'finish' }]);
  await sendOne(page);

  await page.waitForTimeout(PAST_THE_TOAST_MS);
  await expect(page.getByTestId('message-bubble-empty')).toHaveText('No reply this turn');
});

test('each tool step that did not finish says which and why, where it happened (inner#1620)', async ({
  page,
}) => {
  await answerWith(page, [
    { type: 'start-step' },
    { type: 'tool-input-available', toolCallId: 'c1', toolName: 'web_search', input: { query: 'cats' } },
    { type: 'tool-output-error', toolCallId: 'c1', errorText: 'chat.tool.failure.busy' },
    { type: 'tool-input-available', toolCallId: 'c2', toolName: 'web_search', input: { query: 'dogs' } },
    { type: 'tool-output-error', toolCallId: 'c2', errorText: 'chat.tool.failure.noConnection' },
    { type: 'finish-step' },
    { type: 'start-step' },
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: 'Carrying on without it.' },
    { type: 'text-end', id: 't' },
    { type: 'finish-step' },
    { type: 'finish' },
  ]);
  await sendOne(page);

  await page.waitForTimeout(PAST_THE_TOAST_MS);
  const lines = page.getByTestId('message-bubble-tool-failed');
  await expect(lines).toHaveText([
    'Search for “cats” didn\'t finish: the service ran into an error, try again later',
    'Search for “dogs” didn\'t finish: couldn\'t reach the service, try again later',
  ]);
  const prose = page.getByTestId('markdown-body').last().locator('p');
  await expect(prose).toHaveText('Carrying on without it.');
  // In place: the lines sit inside the reply, above the prose the turn went on with.
  const lastLine = await lines.last().boundingBox();
  const proseBox = await prose.boundingBox();
  expect(lastLine!.y).toBeLessThan(proseBox!.y);
  await expect(page.getByTestId('message-bubble-error')).toHaveCount(0);
});

test('calls turned away to steer the model draw no line, and only one questionnaire is drawn', async ({
  page,
}) => {
  // In the order the server sends them (inner#1542): the first card left
  // waiting and named as such at the end of the segment, a second card in the
  // same step turned away (no result, no mark), input the SDK refused -- first
  // as an input error, then as the output error that follows it -- and a
  // second media call turned away while one was running.
  const card = (header: string): object => ({
    questions: [{ header, question: `${header}?`, multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] }],
  });
  await answerWith(page, [
    { type: 'start-step' },
    { type: 'tool-input-available', toolCallId: 'q1', toolName: 'ask_user', input: card('Style') },
    { type: 'tool-input-available', toolCallId: 'q2', toolName: 'ask_user', input: card('Length') },
    {
      type: 'tool-input-error',
      toolCallId: 'bad',
      toolName: 'web_search',
      input: { query: 5 },
      errorText: 'turned_away',
    },
    { type: 'tool-output-error', toolCallId: 'bad', errorText: 'turned_away' },
    { type: 'tool-input-available', toolCallId: 'm2', toolName: 'understand_media', input: { url: 'https://example.com/b.mp4' } },
    { type: 'tool-output-error', toolCallId: 'm2', errorText: 'turned_away' },
    { type: 'finish-step' },
    { type: 'data-ask-awaiting', data: { toolCallId: 'q1' } },
    { type: 'finish' },
  ]);
  await sendOne(page);

  await page.waitForTimeout(PAST_THE_TOAST_MS);
  await expect(page.getByTestId('message-bubble-tool-failed')).toHaveCount(0);
  await expect(page.getByTestId('questionnaire-card')).toHaveCount(1);
  await expect(page.getByTestId('questionnaire-question-label')).toHaveText(['1. Style']);
});
