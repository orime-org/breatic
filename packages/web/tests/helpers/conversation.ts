// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Talking to the Agent the way a user does: starting a new conversation and
 * waiting until it is open, sending a message from the composer and waiting
 * for its turn to end, answering in the chat when the turn asks first, and
 * reading the conversation back once the reply is stored.
 *
 * Creating an Agent from the rail's "+" and its dialog posts the new
 * conversation (inner#2250) and makes the composer read-only until the answer lands
 * (`conversationRuntime.startNew`). A paste made in that time is lost: the
 * read-only box keeps a plain-text paste out (`use-composer-editor.tsx`), and
 * pasted canvas content goes to the tray of the conversation being left
 * (inner#1477). Under load the post is slow enough for a case to paste then:
 * Playwright's `fill` waits for the box to be editable, while a dispatched
 * paste or an editor transaction does not.
 */
import { basename, extname } from 'node:path';

import { expect, type Locator, type Page } from 'playwright/test';

import { projectIdOf } from './tab-restore';

/** What the "+" dialog is filled with; every field is left as it opens when not given. */
export interface NewAgent {
  /** The name typed into the dialog. */
  name?: string;
  /** The role card picked: a preset key, such as `director`. */
  role?: string;
}

/**
 * Create an Agent from the rail's "+" and its dialog, and wait until its
 * conversation is open and the composer takes input.
 * @param page - A page with the Agent column showing.
 * @param agent - The name and role to fill in.
 * @returns The new Agent's conversation id.
 */
export async function createAgent(page: Page, agent: NewAgent = {}): Promise<string> {
  const created = page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/chat/conversations',
  );
  await page.getByTestId('rail-new').click();
  const dialog = page.getByTestId('agent-dialog');
  if (agent.name !== undefined) await dialog.getByTestId('dialog-name').fill(agent.name);
  if (agent.role !== undefined) await dialog.getByTestId(`role-${agent.role}`).click();
  await dialog.getByTestId('dialog-submit').click();
  const answer = await created;
  expect(answer.ok(), 'the new Agent was created').toBe(true);
  const id = ((await answer.json()) as { data: { id: string } }).data.id;
  await expect(page.getByTestId('chat-composer-box')).toHaveAttribute('contenteditable', 'true', {
    timeout: 20_000,
  });
  return id;
}

/**
 * Create a General Agent from the rail's "+" and wait until its conversation
 * is open and the composer takes input.
 * @param page - A page with the Agent column showing.
 */
export async function startNewConversation(page: Page): Promise<void> {
  await createAgent(page);
}

/**
 * One Agent's place on the rail.
 * @param page - A page with the Agent column showing.
 * @param id - The Agent's conversation id.
 * @returns Its rail item.
 */
export function railItem(page: Page, id: string): Locator {
  return page.locator(`[data-testid="rail-item"][data-id="${id}"]`);
}

/**
 * The Agent on screen, read off the rail's selected avatar.
 * @param page - A page with the Agent column showing.
 * @returns Its conversation id.
 */
export async function currentAgent(page: Page): Promise<string> {
  const selected = page.locator('[data-testid="rail-item"][data-selected="true"]');
  await expect(selected).toHaveCount(1, { timeout: 15_000 });
  return (await selected.getAttribute('data-id')) ?? '';
}

/**
 * Switch to an Agent by clicking its avatar on the rail, and wait until it is
 * the one selected.
 * @param page - A page with the Agent column showing.
 * @param id - The Agent's conversation id.
 */
export async function openAgent(page: Page, id: string): Promise<void> {
  const item = railItem(page, id);
  await item.getByTestId('rail-avatar').click();
  await expect(item).toHaveAttribute('data-selected', 'true', { timeout: 15_000 });
}

/**
 * Delete an Agent a case made, through the endpoint the rail's delete calls;
 * an Agent already gone counts as deleted.
 * @param page - Any page signed in as its owner.
 * @param id - The Agent's conversation id.
 */
export async function deleteAgent(page: Page, id: string): Promise<void> {
  const res = await page.request.delete(`/api/v1/chat/conversations/${id}`);
  expect([200, 404], `delete Agent ${id}`).toContain(res.status());
}

/** How long the send button may take to light up while attachments upload. */
const SEND_WAIT_MS = 60_000;
/** How long the reply may take to begin. */
const REPLY_BEGIN_WAIT_MS = 200_000;
/** How long the reply may take to end once begun. */
const REPLY_END_WAIT_MS = 600_000;
/** The longest one turn sent through the composer may take. */
export const TURN_BUDGET_MS = SEND_WAIT_MS + REPLY_BEGIN_WAIT_MS + REPLY_END_WAIT_MS;

/**
 * Send a message from the composer and wait until the turn it starts has
 * ended on screen.
 * @param page - A page with the Agent column showing.
 * @param text - What the user writes.
 */
async function say(page: Page, text: string): Promise<void> {
  const bubbles = page.getByTestId('message-bubble');
  // The message and the reply each add a bubble once the reply has begun.
  const shown = (await bubbles.count()) + 2;
  await page.getByTestId('chat-composer-box').fill(text);
  // Attachments still uploading hold the send back; a press before then is
  // ignored, so wait for the button the user would see light up.
  const send = page.getByTestId('chat-composer-send');
  await expect(send).toBeEnabled({ timeout: SEND_WAIT_MS });
  await send.click();
  await expect(bubbles).toHaveCount(shown, { timeout: REPLY_BEGIN_WAIT_MS });
  await waitForTurnEnd(page, REPLY_END_WAIT_MS);
}

/** How long a turn must read as over, at one read a second, before it counts as over. */
const TURN_OVER_READS = 3;

/**
 * Wait until the turn of the Agent on screen is over: its stop button is gone
 * and the server lists it neither as running nor as paused at a read of
 * Spaces. A turn that reads a Space stops once on screen, the page answers the
 * read, and the turn goes on in a second part (inner#2258), so the stop button
 * going away alone does not end it. A few reads in a row bridge the moment
 * between the answer and the second part starting.
 * @param page - A page with the Agent column showing.
 * @param timeout - How long the whole turn may take.
 */
export async function waitForTurnEnd(page: Page, timeout: number): Promise<void> {
  let over = 0;
  await expect
    .poll(
      async () => {
        const busy =
          (await page.getByTestId('chat-composer-abort').count()) > 0 ||
          (await page.evaluate(async (projectId) => {
            const id = document.querySelector('[data-testid="rail-item"][data-selected="true"]')?.getAttribute('data-id') ?? '';
            const res = await fetch(`/api/v1/chat/agent-status?project_id=${projectId}`, { credentials: 'include' });
            const data = ((await res.json()) as { data?: { running_ids?: string[]; awaiting_read_ids?: string[] } }).data;
            return (data?.running_ids ?? []).includes(id) || (data?.awaiting_read_ids ?? []).includes(id);
          }, projectIdOf(page.url())));
        over = busy ? 0 : over + 1;
        return over;
      },
      { timeout, intervals: [1_000] },
    )
    .toBeGreaterThanOrEqual(TURN_OVER_READS);
}

/** A part of a stored message, as the conversation endpoint returns it. */
export interface StoredPart {
  type: string;
  text?: string;
  output?: unknown;
  input?: Record<string, unknown>;
}

/** A message of the conversation, as the conversation endpoint returns it. */
export interface StoredMessage {
  role?: string;
  parts?: StoredPart[];
}

/**
 * The messages of the Agent on screen once the reply to its newest message is
 * stored: the turn's end on screen can come before the server writes the
 * reply, which it writes whole, while the user's message is stored as the
 * turn starts.
 * @param page - The signed-in page.
 * @returns The messages, oldest first.
 */
export async function storedMessages(page: Page): Promise<StoredMessage[]> {
  let messages: StoredMessage[] = [];
  await expect
    .poll(async () => {
      messages = await page.evaluate(async () => {
        // The Agent on screen, the one the rail marks selected (inner#2250).
        const id = document.querySelector('[data-testid="rail-item"][data-selected="true"]')?.getAttribute('data-id') as string;
        const read = await (await fetch(`/api/v1/chat/conversations/${id}`, { credentials: 'include' })).json();
        return (read?.data?.messages ?? []) as StoredMessage[];
      });
      return messages.at(-1)?.role;
    }, { timeout: 30_000 })
    .toBe('assistant');
  return messages;
}

/**
 * Open a new conversation, attach the files when any are given, send the message
 * and wait for the turn; when a reply is given and the agent asks first,
 * answer it the way a user does.
 * @param page - A page with the Agent column showing.
 * @param message - What the user writes.
 * @param options - The files to attach, by path, and the answer to give if asked.
 */
export async function askInNewConversation(page: Page, message: string, options: { file?: string | string[]; reply?: string } = {}): Promise<void> {
  await expect(page.getByTestId('chat-composer-box')).toBeVisible({ timeout: 20_000 });
  await startNewConversation(page);
  await expect(page.getByTestId('message-bubble')).toHaveCount(0, { timeout: 20_000 });
  if (options.file !== undefined) {
    // Files chosen before the composer can take them are dropped without a word.
    await expect(page.getByTestId('chat-composer-attach')).toBeEnabled({ timeout: 20_000 });
    const files = typeof options.file === 'string' ? [options.file] : options.file;
    await page.getByTestId('chat-composer-file-input').setInputFiles(files);
    for (const file of files) await expect(page.getByTestId('chat-composer-chips')).toContainText(basename(file, extname(file)), { timeout: 30_000 });
  }
  await say(page, message);
  // Answering in the chat closes a waiting questionnaire as replied to; a turn
  // that proposed or failed stays as it ended, for the case to judge.
  if (options.reply !== undefined && (await page.getByTestId('questionnaire-submit').count()) > 0) {
    await say(page, options.reply);
  }
}
