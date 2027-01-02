// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The arrows in the chat box, in a real browser (inner#1568): up on the first
 * row as drawn brings back what was sent, with its attachment and reference;
 * down on the last row goes back to the draft; what was brought back goes out
 * again, the draft returns, and all of it is still there after a reload.
 */
import { expect, type Locator, type Page } from 'playwright/test';
import { test } from '../helpers/slot';
import { createAgent } from '../helpers/conversation';
import { openSmokeProject } from '../helpers/project';

test.use({ viewport: { width: 1500, height: 900 } });

/** One picture as the canvas writes it to the clipboard. */
const PICTURE = `__breatic_canvas_nodes__:${JSON.stringify({
  version: 2,
  picked: ['picture'],
  nodes: [
    {
      id: 'picture',
      type: 'image',
      position: { x: 0, y: 0 },
      data: { name: 'Neon street', content: 'https://img.example.com/neon-street.jpg' },
      external: true,
    },
  ],
  edges: [],
})}`;

/**
 * Send what is in the box and wait until the box is let go.
 * @param page - The page.
 * @param box - The chat box.
 * @returns What the request said.
 */
async function sendBox(page: Page, box: Locator): Promise<{ message: string; attached_chips: { id: string }[] }> {
  const sent = page.waitForResponse((r) => r.url().includes('/chat/message') && r.request().method() === 'POST');
  await box.press('Enter');
  const answer = await sent;
  expect(answer.ok(), 'the server took the message').toBe(true);
  await expect(page.getByTestId('chat-composer-sending')).toHaveCount(0);
  return answer.request().postDataJSON() as { message: string; attached_chips: { id: string }[] };
}

/**
 * Press up from the end of a draft until it leaves the box: once for each row
 * it is drawn on, the caret still in the draft for all but the last.
 * @param box - The chat box, holding the draft.
 * @param draft - The draft.
 */
async function leaveUpwards(box: Locator, draft: string): Promise<void> {
  const rows = await box.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el.querySelector('p') ?? el);
    return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
  });
  expect(rows, 'the draft is drawn on more than one row').toBeGreaterThan(1);
  for (let row = 1; row < rows; row += 1) {
    await box.press('ArrowUp');
    await expect(box).toHaveText(draft);
  }
  await box.press('ArrowUp');
}

test('the arrows bring back what was sent and give the draft back, a reload included', async ({ page }) => {
  await openSmokeProject(page);
  await createAgent(page);
  const box = page.getByTestId('chat-composer-box');

  // Nothing was sent here: the arrow is the caret's.
  await box.pressSequentially('Reply with the word one.');
  await box.press('ArrowUp');
  await expect(box).toHaveText('Reply with the word one.');
  await box.press('End');
  await sendBox(page, box);
  await expect(box).toHaveText('');

  await box.evaluate((el, text) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, PICTURE);
  await expect(page.getByTestId('chat-composer-chips')).toContainText('Neon street');
  await box.pressSequentially('Say only the name of @');
  await page.locator('[data-testid^="reference-mention-option-"]').first().click();
  const first = await sendBox(page, box);
  await expect(page.getByTestId('chat-composer-chips')).toHaveCount(0);

  // One paragraph drawn over several rows: up moves the caret until the first
  // row, and only there leaves the box.
  const draft = 'a draft long enough to wrap over more than one row of this narrow box, word after word after word after word';
  await box.pressSequentially(draft);
  await leaveUpwards(box, draft);
  await expect(box.getByTestId('chat-reference')).toHaveText('Neon street');
  await expect(page.getByTestId('chat-composer-chips')).toContainText('Neon street');
  await box.press('ArrowUp');
  await expect(box).toHaveText('Reply with the word one.');
  await expect(page.getByTestId('chat-composer-chips')).toHaveCount(0);
  await box.press('ArrowUp');
  await expect(box).toHaveText('Reply with the word one.');

  await box.press('End');
  await box.press('ArrowDown');
  await expect(box.getByTestId('chat-reference')).toHaveText('Neon street');
  // Going newer leaves the caret at the end, so the next press goes on.
  await box.press('ArrowDown');
  await expect(box).toHaveText(draft);
  await expect(page.getByTestId('chat-composer-chips')).toHaveCount(0);

  // The message brought back goes out whole, and the draft returns.
  await leaveUpwards(box, draft);
  await expect(box.getByTestId('chat-reference')).toHaveText('Neon street');
  const again = await sendBox(page, box);
  expect(again.message).toBe(first.message);
  expect(again.attached_chips).toEqual(first.attached_chips);
  await expect(box).toHaveText(draft);

  await page.reload();
  await expect(box).toHaveAttribute('contenteditable', 'true', { timeout: 20_000 });
  // The unsent draft is there after a reload as well (inner#1040).
  await expect(box).toHaveText(draft);
  // A reply still running brings the messages it read back with its stream,
  // just after the history.
  await expect(page.getByTestId('message-bubble').filter({ hasText: 'Say only the name of' })).toHaveCount(2);
  await box.press('ControlOrMeta+a');
  await box.press('ArrowRight');
  await leaveUpwards(box, draft);
  await expect(box.getByTestId('chat-reference')).toHaveText('Neon street');
  // Sent twice in a row, it comes back once.
  await box.press('ArrowUp');
  await expect(box).toHaveText('Reply with the word one.');
});
