// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2413: assigning an annotation to one of the user's own Agents. Picking
 * the Agent opens its column and sends it the annotation as the user's own
 * message; the annotation then carries the user's reply that it was assigned
 * and, once the turn ends normally, the reply that the Agent has finished.
 *
 * The Agent's run is written here (`answerRuns`), so no model is called; the
 * annotation, both replies and the record that keeps each of them single go
 * through the running collab server.
 */
import { randomUUID } from 'node:crypto';

import { expect, type Locator, type Page } from 'playwright/test';

import { createAgent, deleteAgent, openAgent, railItem, startNewConversation } from '../helpers/conversation';
import { answerRuns, type FakeRuns, type RunFrames } from '../helpers/fake-run';
import { seedNode } from '../helpers/mini-tool';
import { openSmokeProject, smokeProjectId } from '../helpers/project';
import { test } from '../helpers/slot';
import { createSpace, deleteSpace, DOCUMENT_EDITOR, visibleSpace } from '../helpers/space';

test.use({ viewport: { width: 1680, height: 950 } });

const RED = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAAAoCAIAAADBrGu+AAAAWklEQVR4nO3PQQ0AIBDAsFPGA/8SEIMIHg3Jkgno5qz9dcMFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjx2AQW+mMTDiIKiAAAAAElFTkSuQmCC';

/** How long a reply may take to reach the annotation: a sync of the conversation, then collab. */
const REPLY_MS = 30_000;

/**
 * A turn that ends normally, as the server writes one.
 * @returns Its frames.
 */
function finishedTurn(): RunFrames {
  return [
    { type: 'start', messageId: randomUUID() },
    { type: 'start-step' },
    { type: 'text-start', id: 't0' },
    { type: 'text-delta', id: 't0', delta: 'Done.' },
    { type: 'text-end', id: 't0' },
    { type: 'finish-step' },
    { type: 'finish' },
  ];
}

/**
 * A turn that fails, as the server marks one.
 * @returns Its frames.
 */
function failedTurn(): RunFrames {
  return [{ type: 'start', messageId: randomUUID() }, { type: 'data-failed', data: {} }, { type: 'error', errorText: 'The turn could not be run.' }];
}

/** The two replies, as they read on the annotation. */
const assigned = (agent: string): string => `I've assigned this to my Agent "${agent}"`;
const finished = (agent: string): string => `My Agent "${agent}" has finished`;

/** What one case made, taken away when it ends. */
interface Made {
  agent: string;
  agentId: string;
  spaceId: string;
  runs: FakeRuns;
}

/**
 * Open the smoke Project with an Agent of the case's own, another Agent on
 * screen, and a fresh Space.
 * @param page - The page.
 * @param kind - The Space's kind.
 * @param turn - What the Agent's turn streams.
 * @returns What was made.
 */
async function setUp(page: Page, kind: 'canvas' | 'document', turn: () => RunFrames): Promise<Made> {
  await openSmokeProject(page);
  const agent = `Scout ${randomUUID().slice(0, 6)}`;
  const agentId = await createAgent(page, { name: agent });
  await startNewConversation(page);
  const runs = await answerRuns(page, turn);
  const spaceId = await createSpace(page, kind, `Assign ${kind} ${randomUUID().slice(0, 6)}`);
  return { agent, agentId, spaceId, runs };
}

/**
 * Take away what a case made.
 * @param page - The page.
 * @param made - What it made.
 */
async function cleanUp(page: Page, made: Made | null): Promise<void> {
  if (made === null) return;
  await made.runs.stop();
  await deleteSpace(page, made.spaceId);
  await deleteAgent(page, made.agentId);
}

/**
 * Pick an Agent in the list an annotation's entry opens.
 * @param page - The page.
 * @param entry - The entry.
 * @param agent - The Agent's name.
 */
async function assignTo(page: Page, entry: Locator, agent: string): Promise<void> {
  await entry.click();
  await page.getByTestId('annotation-assign-agent').filter({ hasText: agent }).click();
}

test('a document comment goes to the picked Agent, and says so when it is assigned and when the Agent finishes', async ({ page }) => {
  let made: Made | null = null;
  let elsewhere = '';
  const words = `make the opening shorter ${randomUUID().slice(0, 8)}`;
  try {
    made = await setUp(page, 'document', finishedTurn);
    await page.locator(DOCUMENT_EDITOR).click();
    await page.keyboard.type('The opening line of the script');
    await page.locator(`${DOCUMENT_EDITOR} p`).first().click({ clickCount: 3 });
    await page.getByTestId('doc-bubble-tool-comment').click();
    await page.getByTestId('doc-comment-draft-input').fill(words);
    await page.getByTestId('doc-comment-draft-save').click();
    const card = visibleSpace(page).getByTestId('doc-comment-card').filter({ hasText: words });
    await expect(card).toBeVisible();
    await card.click();

    // The column is put away: assigning brings it back, on the picked Agent.
    await page.getByTestId('agent-toggle').click();
    await expect(page.getByTestId('agent-rail')).not.toBeVisible();
    await assignTo(page, card.getByTestId('annotation-assign'), made.agent);
    await expect(railItem(page, made.agentId)).toHaveAttribute('data-selected', 'true', { timeout: 15_000 });

    await expect(card).toContainText(assigned(made.agent), { timeout: REPLY_MS });
    await expect(card).toContainText(finished(made.agent), { timeout: REPLY_MS });

    // The message is the user's own, with the comment and what it is on.
    expect(made.runs.bodies).toHaveLength(1);
    const body = made.runs.bodies[0] as { message: string; attached_chips: Array<{ type: string; data_snapshot: Record<string, unknown> }> };
    expect(body.message).toBe('Please handle this annotation.');
    expect(body.attached_chips).toHaveLength(1);
    expect(body.attached_chips[0]).toMatchObject({
      type: 'annotation',
      data_snapshot: { spaceId: made.spaceId, assigned: true, resolved: false, quote: 'The opening line of the script', comments: [{ text: words }] },
    });

    // Back on the Agent in a page opened afresh, the turn is found finished again; collab keeps each reply single.
    await page.reload();
    const read = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname.endsWith(`/chat/conversations/${made!.agentId}`));
    await openAgent(page, made.agentId);
    await read;
    // From another Space, the annotation in the sent message opens the document at its comment.
    elsewhere = await createSpace(page, 'canvas', `Elsewhere ${randomUUID().slice(0, 6)}`);
    await page.getByTestId('message-attachments').getByText(words).click();
    await expect(page.locator(`[data-space-tab="${made.spaceId}"]`)).toHaveAttribute('aria-selected', 'true', { timeout: 15_000 });
    const again = visibleSpace(page).getByTestId('doc-comment-card').filter({ hasText: words });
    await expect(again).toHaveAttribute('data-selected', 'true', { timeout: REPLY_MS });
    await page.waitForTimeout(8_000);
    await expect(again.getByText(finished(made.agent))).toHaveCount(1);
    await expect(again.getByText(assigned(made.agent))).toHaveCount(1);
  } finally {
    if (elsewhere !== '') await deleteSpace(page, elsewhere);
    await cleanUp(page, made);
  }
});

test('a sticky whose turn fails says it was assigned and never that the Agent finished', async ({ page }) => {
  let made: Made | null = null;
  const words = `warmer light ${randomUUID().slice(0, 8)}`;
  try {
    made = await setUp(page, 'canvas', failedTurn);
    await page.getByTestId('tool-comment').click();
    const pane = (await visibleSpace(page).locator('.react-flow__pane').boundingBox())!;
    await page.mouse.click(pane.x + pane.width * 0.4, pane.y + pane.height * 0.4);
    await expect(page.getByTestId('annotation-composer-input')).toBeFocused();
    await page.keyboard.type(words);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('annotation-composer-input')).toHaveCount(0);
    await visibleSpace(page).getByTestId('annotation-pin').first().click();
    const sticky = visibleSpace(page).getByTestId('annotation-sticky');
    await expect(sticky).toContainText(words);

    // Words being typed to the picked Agent stay in its box.
    await railItem(page, made.agentId).getByTestId('rail-avatar').click();
    await expect(railItem(page, made.agentId)).toHaveAttribute('data-selected', 'true', { timeout: 15_000 });
    await page.getByTestId('chat-composer-box').fill('half a thought');
    if (!(await sticky.isVisible())) await visibleSpace(page).getByTestId('annotation-pin').first().click();
    await assignTo(page, sticky.getByTestId('annotation-assign'), made.agent);

    await expect(sticky).toContainText(assigned(made.agent), { timeout: REPLY_MS });
    await expect(page.getByTestId('message-bubble-error')).toBeVisible({ timeout: REPLY_MS });
    await expect(page.getByTestId('chat-composer-box')).toHaveText('half a thought');
    // Past several syncs of the conversation, which is when a finished turn is written.
    await page.waitForTimeout(10_000);
    await expect(sticky).not.toContainText(finished(made.agent));
  } finally {
    await cleanUp(page, made);
  }
});

test('a note on a picture goes to the picked Agent, and its two replies land on the thread', async ({ page }) => {
  let made: Made | null = null;
  const words = `crop tighter ${randomUUID().slice(0, 8)}`;
  try {
    made = await setUp(page, 'canvas', finishedTurn);
    const nodeId = randomUUID();
    await seedNode(page, { projectId: smokeProjectId(), spaceId: made.spaceId }, nodeId, 'image', 0, { content: RED, mimeType: 'image/png', mediaWidth: 64, mediaHeight: 40 });
    await visibleSpace(page).locator(`.react-flow__node[data-id="${nodeId}"]`).click({ button: 'right' });
    await page.getByTestId('node-menu-annotate').click();
    await page.getByTestId('doc-comment-media-annotation-input').click();
    await page.keyboard.type(words);
    await page.getByTestId('doc-comment-media-annotation-save').click();
    const card = page.getByTestId('media-annotation-card');
    await expect(page.getByTestId('media-annotation-list').getByTestId('annotation-send-entry')).toHaveCount(0);
    const listed = page.getByTestId('media-annotation-list').locator('[data-testid^=media-annotation-item-]').first();
    await expect(listed).toBeVisible();
    if (!(await card.isVisible())) await listed.click();
    await expect(card).toContainText(words);

    await assignTo(page, card.getByTestId('annotation-assign'), made.agent);
    await expect(card).toContainText(assigned(made.agent), { timeout: REPLY_MS });
    await expect(card).toContainText(finished(made.agent), { timeout: REPLY_MS });
    expect(made.runs.bodies[0]).toMatchObject({ attached_chips: [{ type: 'annotation', data_snapshot: { target: { surface: 'canvas-media', nodeId } } }] });
  } finally {
    await cleanUp(page, made);
  }
});
