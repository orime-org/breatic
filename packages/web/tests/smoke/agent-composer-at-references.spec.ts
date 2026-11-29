// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * `@` in the chat box, in a real browser: canvas text pasted in becomes an
 * attachment, `@` opens a list of the attachments just above the `@`, picking
 * one puts a block in the words, the message goes out with the reference, the
 * sent message shows the block, and removing the attachment removes its block.
 */
import { expect, type Page } from 'playwright/test';
import { test } from '../helpers/slot';
import { startNewConversation } from '../helpers/conversation';

import { openSmokeProject } from '../helpers/project';

test.use({ viewport: { width: 1500, height: 900 } });

const MARKER = '__breatic_canvas_nodes__:';

/** A picture as the copy button in a reply writes it. */
const PICTURE = {
  id: 'picture',
  type: 'image',
  position: { x: 0, y: 0 },
  data: { name: 'Neon street', content: 'https://img.example.com/neon-street.jpg' },
  external: true,
};

/** Two nodes from some other canvas, a group and its member. */
const ELSEWHERE = [
  { type: 'group', position: { x: 0, y: 0 }, data: { name: 'Shot list' }, id: 'g-elsewhere' },
  { type: 'text', position: { x: 10, y: 10 }, data: { content: 'Opening shot' }, id: 't-elsewhere', parentId: 'g-elsewhere' },
];

/**
 * The canvas's clipboard text (version 2) for these nodes; the picked ones
 * are those whose group is not among them.
 * @param nodes - The nodes.
 * @returns The clipboard text.
 */
function canvasText(nodes: ReadonlyArray<{ id: string; parentId?: string }>): string {
  const ids = new Set(nodes.map((n) => n.id));
  const picked = nodes.filter((n) => n.parentId === undefined || !ids.has(n.parentId)).map((n) => n.id);
  return MARKER + JSON.stringify({ version: 2, picked, nodes, edges: [] });
}

/**
 * Paste text into the box the way the browser does: one paste event.
 * @param page - The page.
 * @param text - What the clipboard carries.
 */
async function pasteText(page: Page, text: string): Promise<void> {
  await page.getByTestId('chat-composer-box').focus();
  await page.evaluate((t) => {
    const data = new DataTransfer();
    data.setData('text/plain', t);
    document
      .querySelector('[data-testid="chat-composer-box"]')
      ?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

test.beforeEach(async ({ page }) => {
  await openSmokeProject(page);
  await startNewConversation(page);
  await expect(page.getByTestId('message-bubble')).toHaveCount(0, { timeout: 20_000 });
});

test('a pasted picture is attached rather than pasted as text', async ({ page }) => {
  await pasteText(page, canvasText([PICTURE]));

  await expect(page.getByTestId('chat-composer-chips')).toContainText('Neon street');
  await expect(page.getByTestId('chat-composer-box')).toHaveText('');
});

test('nodes from another canvas are attached as one piece named after the group', async ({ page }) => {
  await pasteText(page, canvasText(ELSEWHERE));

  await expect(page.getByTestId('chat-composer-chips')).toContainText('Shot list');
});

test('@ lists the attachment just above the @, and the pick goes out as a reference', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await pasteText(page, canvasText([PICTURE]));
  await expect(page.getByTestId('chat-composer-chips')).toContainText('Neon street');

  const box = page.getByTestId('chat-composer-box');
  await box.pressSequentially('what is in @');
  const option = page.locator('[data-testid^="reference-mention-option-"]').first();
  await expect(option).toBeVisible();
  await expect(option).toContainText('Neon street');

  // Above the `@`, its left edge on the `@`'s, with a gap between.
  const at = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="chat-composer-box"]');
    const walker = document.createTreeWalker(root as Node, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const i = node.data.lastIndexOf('@');
      if (i >= 0) {
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const r = range.getBoundingClientRect();
        return { left: r.left, top: r.top };
      }
    }
    return null;
  });
  const list = await option.evaluate((el) => {
    const pop = el.closest('[style*="position: absolute"]') as HTMLElement | null;
    const r = (pop ?? el).getBoundingClientRect();
    return { left: r.left, bottom: r.bottom };
  });
  expect(at).not.toBeNull();
  expect(Math.abs(list.left - (at?.left ?? 0))).toBeLessThanOrEqual(1);
  expect((at?.top ?? 0) - list.bottom).toBeGreaterThanOrEqual(4);

  await box.press('Enter');
  await expect(page.getByTestId('chat-reference')).toHaveText('Neon street');
  await expect(option).toBeHidden();

  const sent = page.waitForRequest((req) => req.url().includes('/chat/message') && req.method() === 'POST');
  await box.press('End');
  await box.pressSequentially('?');
  await box.press('Enter');
  const body = (await sent).postDataJSON() as { message: string; attached_chips: { id: string }[] };
  const id = body.attached_chips[0]?.id ?? '';
  expect(body.message).toContain(`@[attachment:${id}]`);

  await expect(page.getByTestId('message-reference')).toHaveText('Neon street', { timeout: 20_000 });
  // The send's answer takes the words and the attachment together.
  await expect(page.getByTestId('chat-composer-chips')).toHaveCount(0);
  await expect(box).toHaveText('');

  // Selecting the sent words and copying them gives the attachment's name.
  await page.getByTestId('message-reference').evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el.closest('.whitespace-pre-wrap') ?? el);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await page.keyboard.press('ControlOrMeta+C');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('what is in Neon street ?');
});

test('a long name in a sent message ends in an ellipsis inside its block', async ({ page }) => {
  const long = { ...PICTURE, data: { ...PICTURE.data, name: 'A much longer attachment name for truncation checks' } };
  await pasteText(page, canvasText([long]));
  await expect(page.getByTestId('chat-composer-chips')).toContainText('A much longer');
  const box = page.getByTestId('chat-composer-box');
  await box.pressSequentially('see @');
  await expect(page.locator('[data-testid^="reference-mention-option-"]').first()).toBeVisible();
  await box.press('Enter');
  await box.press('Enter');

  const block = page.getByTestId('message-reference');
  await expect(block).toHaveText(long.data.name, { timeout: 20_000 });
  const look = await block.evaluate((el) => ({
    overflow: getComputedStyle(el).textOverflow,
    cut: el.scrollWidth > el.clientWidth,
  }));
  expect(look).toEqual({ overflow: 'ellipsis', cut: true });
});

for (const theme of ['light', 'dark'] as const) {
  test(`a block in the box and in the sent message has the colour of the attachment chip (${theme})`, async ({ page }) => {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    await pasteText(page, canvasText([PICTURE]));
    await expect(page.getByTestId('chat-composer-chips')).toContainText('Neon street');
    const box = page.getByTestId('chat-composer-box');
    await box.pressSequentially('see @');
    await expect(page.locator('[data-testid^="reference-mention-option-"]').first()).toBeVisible();
    await box.press('Enter');

    const fill = (testId: string): Promise<string> =>
      page.getByTestId(testId).first().evaluate((el) => getComputedStyle(el).backgroundColor);
    const chip = await page
      .locator('[data-testid^="chat-chip-"]')
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(await fill('chat-reference')).toBe(chip);

    await box.press('Enter');
    await expect(page.getByTestId('message-reference')).toBeVisible({ timeout: 20_000 });
    expect(await fill('message-reference')).toBe(chip);
  });
}

test('text pasted after an @ that names no attachment opens no list', async ({ page }) => {
  await pasteText(page, canvasText([PICTURE]));
  await expect(page.getByTestId('chat-composer-chips')).toContainText('Neon street');
  await pasteText(page, '第三方的@撒发的多少是收到');
  await page.getByTestId('chat-composer-box').pressSequentially('多少');

  await expect(page.getByTestId('chat-composer-box')).toHaveText('第三方的@撒发的多少是收到多少');
  await expect(page.getByTestId('reference-mention-empty')).toBeHidden();
  await expect(page.locator('[data-testid^="reference-mention-option-"]')).toHaveCount(0);
});

test('the full-width at sign a CJK input method types opens the list too', async ({ page }) => {
  await pasteText(page, canvasText([PICTURE]));
  const box = page.getByTestId('chat-composer-box');
  await box.pressSequentially('写真の＠');
  await expect(page.locator('[data-testid^="reference-mention-option-"]').first()).toContainText('Neon street');
  await box.press('Enter');

  await expect(page.getByTestId('chat-reference')).toHaveText('Neon street');
  await expect(box).toHaveText(/^写真の/);
});

test('Shift+Tab out of an open @ list hides it and leaves the focused control uncovered', async ({ page }) => {
  await pasteText(page, canvasText([PICTURE]));
  const box = page.getByTestId('chat-composer-box');
  await box.pressSequentially('look at @');
  const option = page.locator('[data-testid^="reference-mention-option-"]').first();
  await expect(option).toBeVisible();

  await box.press('Shift+Tab');

  await expect(option).toBeHidden();
  const uncovered = await page.evaluate(() => {
    const focused = document.activeElement as HTMLElement | null;
    if (focused === null || focused === document.body) return null;
    const r = focused.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return top !== null && (top === focused || focused.contains(top));
  });
  expect(uncovered).toBe(true);
});

test('keys typed while a new conversation opens land in the box', async ({ page }) => {
  const box = page.getByTestId('chat-composer-box');
  // eslint-disable-next-line no-restricted-syntax -- this case focuses the box while the new conversation is still opening, the window startNewConversation waits out.
  await page.getByTestId('rail-new').click();
  await page.getByTestId('dialog-submit').click();
  // The dialog covers the box until the server has made the Agent; the
  // earliest the user can reach the box is as it closes.
  await expect(page.getByTestId('agent-dialog')).toHaveCount(0, { timeout: 20_000 });
  await box.focus();
  await expect(box).toHaveAttribute('contenteditable', 'true', { timeout: 20_000 });

  await page.keyboard.type('still here');

  await expect(box).toHaveText('still here');
});

test('a new conversation opens on its own empty draft, not the words left in the last one', async ({ page }) => {
  await pasteText(page, canvasText([PICTURE]));
  const box = page.getByTestId('chat-composer-box');
  await box.pressSequentially('look at @');
  await expect(page.locator('[data-testid^="reference-mention-option-"]').first()).toBeVisible();
  await box.press('Enter');
  await box.pressSequentially(' here');
  await expect(page.getByTestId('chat-reference')).toBeVisible();

  await startNewConversation(page);

  await expect(box).toHaveAttribute('contenteditable', 'true', { timeout: 20_000 });
  await expect(box).toHaveText('');
  await expect(page.getByTestId('chat-composer-chips')).toHaveCount(0);
});

test('removing the attachment takes its block out of the words', async ({ page }) => {
  await pasteText(page, canvasText([PICTURE]));
  const box = page.getByTestId('chat-composer-box');
  await box.pressSequentially('look at @');
  await expect(page.locator('[data-testid^="reference-mention-option-"]').first()).toBeVisible();
  await box.press('Enter');
  await expect(page.getByTestId('chat-reference')).toBeVisible();

  await page.getByTestId('chat-composer-chips').getByRole('button').click();

  await expect(page.getByTestId('chat-reference')).toHaveCount(0);
  await expect(box).toHaveText(/^look at/);
});

test('dragging plain words hands the browser the shared drag image, at full strength (inner#1515)', async ({ page }) => {
  const box = page.getByTestId('chat-composer-box');
  await box.click();
  await page.keyboard.type('alpha beta gamma');
  await expect(box).toHaveText('alpha beta gamma');
  // Each element handed to setDragImage, read as it is handed over.
  await page.evaluate(() => {
    const seen: Array<{ classes: string; position: string; text: string; opacity: string[]; root: Element }> = [];
    (window as unknown as { __dragImages: typeof seen }).__dragImages = seen;
    const original = DataTransfer.prototype.setDragImage;
    DataTransfer.prototype.setDragImage = function (el: Element, x: number, y: number) {
      seen.push({
        classes: el.className,
        position: getComputedStyle(el).position,
        text: el.textContent ?? '',
        opacity: [el, ...el.querySelectorAll('*')].map((node) => getComputedStyle(node).opacity).filter((o) => o !== '1'),
        root: el,
      });
      original.call(this, el, x, y);
    };
  });
  const word = await box.evaluate((element) => {
    const text = element.querySelector('p')!.firstChild!;
    const range = document.createRange();
    range.setStart(text, 6);
    range.setEnd(text, 10);
    const rect = range.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, end: element.getBoundingClientRect().right - 8 };
  });
  await page.mouse.dblclick(word.x, word.y);
  // A press within 500 ms of the double click would count as its third click
  // (prosemirror-view `handlers.mousedown`) and select the whole line.
  await page.waitForTimeout(600);
  await page.mouse.move(word.x, word.y);
  await page.mouse.down();
  // Chromium on macOS starts a drag of selected words only after a 150 ms hold
  // (`kTextDragDelay`); a quicker move extends the selection instead.
  await page.waitForTimeout(300);
  await page.mouse.move(word.end, word.y, { steps: 8 });
  await page.mouse.up();

  const images = await page.evaluate(() =>
    (window as unknown as { __dragImages: Array<{ classes: string; position: string; text: string; opacity: string[]; root: Element }> })
      .__dragImages.map(({ root, ...seen }) => ({ ...seen, onPage: root.isConnected })),
  );
  expect(images).toEqual([{ classes: 'drag-image', position: 'fixed', text: 'beta', opacity: [], onPage: false }]);
});
