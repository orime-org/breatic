// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#956: where the keyboard lands when an inline rename box on the project
 * page is ended with Enter or Escape.
 *
 * Every box unmounts while it holds the focus, so without a hand-back the
 * focus falls to the page and the next key reaches nothing. Each case ends the
 * box from the keyboard and reads `document.activeElement`. The Enter key is
 * the one that matters most for an Agent's name: the history row's box used
 * to hand the keystroke on to the row button, which switched the conversation
 * on screen. The rail renames an Agent in its edit dialog (inner#2250), where
 * the cases check that the Agent on screen stays and no menu opens, not where
 * the focus lands.
 */
import { expect, type Page } from 'playwright/test';
import { test } from '../helpers/slot';
import { createAgent, currentAgent, deleteAgent, railItem } from '../helpers/conversation';

import { openSmokeProject } from '../helpers/project';
import { createSpace, deleteSpace, visibleSpace } from '../helpers/space';

let page: Page;
const spaces: string[] = [];
const agents: string[] = [];

/**
 * Describes the focused element in a few fields a case can compare.
 * @returns The test id, the Space outlet it is in, whether it carries the
 *   content-container mark, and the node id when it is a canvas node wrapper.
 */
async function focused(): Promise<{
  testId: string | null;
  outlet: string | null;
  focusRoot: boolean;
  nodeId: string | null;
}> {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement) || el === document.body) {
      return { testId: null, outlet: null, focusRoot: false, nodeId: null };
    }
    return {
      testId: el.getAttribute('data-testid'),
      outlet: el.closest('[data-space-outlet]')?.getAttribute('data-space-outlet') ?? null,
      focusRoot: el.hasAttribute('data-space-focus-root'),
      nodeId: el.classList.contains('react-flow__node') ? el.getAttribute('data-id') : null,
    };
  });
}

test.beforeEach(async ({ browser }) => {
  page = await browser.newPage({
    viewport: { width: 1600, height: 950 },
  });
  await openSmokeProject(page);
});

test.afterEach(async () => {
  await page.keyboard.press('Escape');
  for (const id of spaces.splice(0)) await deleteSpace(page, id);
  for (const id of agents.splice(0)) await deleteAgent(page, id);
  await page.close();
});

for (const kind of ['canvas', 'document'] as const) {
  test(`a ${kind} Space tab rename gives the Space content the keyboard`, async () => {
    const id = await createSpace(page, kind, `rename-${kind}-${String(Date.now())}`);
    spaces.push(id);
    await page.getByTestId(`space-tab-name-${id}`).click();
    if (kind === 'canvas') {
      await expect(visibleSpace(page).getByTestId('canvas-space')).toBeVisible({ timeout: 20_000 });
    } else {
      await expect(visibleSpace(page).locator('.ProseMirror')).toBeVisible({ timeout: 20_000 });
    }

    for (const key of ['Enter', 'Escape']) {
      await page.getByTestId(`space-tab-name-${id}`).dblclick();
      const field = page.getByTestId(`space-tab-name-input-${id}`);
      await expect(field).toBeFocused();
      await page.keyboard.press(key);
      await expect(field).toHaveCount(0);
      expect(await focused()).toMatchObject({ outlet: id, focusRoot: true });
    }
  });
}

test('a node name and a group name rename give the node the keyboard', async () => {
  const id = await createSpace(page, 'canvas', `rename-node-${String(Date.now())}`);
  spaces.push(id);
  await page.getByTestId(`space-tab-name-${id}`).click();
  const pane = visibleSpace(page).locator('.react-flow__pane');
  await expect(pane).toBeVisible({ timeout: 20_000 });
  const box = await pane.boundingBox();
  if (box === null) throw new Error('the canvas pane has no box');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
  await page.getByTestId('create-node-image').click();
  const node = visibleSpace(page).locator('.react-flow__node-image').first();
  await expect(node).toBeVisible({ timeout: 20_000 });
  const nodeId = await node.getAttribute('data-id');

  for (const key of ['Enter', 'Escape']) {
    await node.getByTestId('node-header-name').dblclick();
    const field = node.getByTestId('node-header-input');
    await expect(field).toBeFocused();
    await page.keyboard.press(key);
    await expect(field).toHaveCount(0);
    expect(await focused()).toMatchObject({ nodeId });
  }

  // A Group takes at least two loose nodes.
  await page.mouse.click(box.x + box.width / 2 + 360, box.y + box.height / 2, { button: 'right' });
  await page.getByTestId('create-node-image').click();
  const second = visibleSpace(page).locator('.react-flow__node-image').nth(1);
  await expect(second).toBeVisible({ timeout: 20_000 });
  // A drag on the empty canvas selects every node it encloses.
  const a = await node.boundingBox();
  const b = await second.boundingBox();
  if (a === null || b === null) throw new Error('a node has no box');
  await page.mouse.move(a.x - 60, a.y - 60);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width + 60, b.y + b.height + 60, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.press('ControlOrMeta+g');
  const group = visibleSpace(page).locator('.react-flow__node-group').first();
  await expect(group).toBeVisible({ timeout: 10_000 });
  const groupId = await group.getAttribute('data-id');
  for (const key of ['Enter', 'Escape']) {
    await group.getByTestId('group-name').dblclick();
    const field = group.getByTestId('group-name-input');
    await expect(field).toBeFocused();
    await page.keyboard.press(key);
    await expect(field).toHaveCount(0);
    expect(await focused()).toMatchObject({ nodeId: groupId });
  }
});

for (const region of ['top-bar', 'agent-column'] as const) {
  test(`the ${region} title rename gives the title the keyboard`, async () => {
    const title = page.getByTestId(region).getByTestId('title-display');
    await expect(title).toBeVisible({ timeout: 20_000 });
    for (const key of ['Enter', 'Escape']) {
      await title.focus();
      await page.keyboard.press('Enter');
      const field = page.getByTestId(region).getByTestId('title-input');
      await expect(field).toBeFocused();
      await page.keyboard.press(key);
      await expect(field).toHaveCount(0);
      await expect(title).toBeFocused();
    }
  });
}

/**
 * Makes two Agents and leaves the second on screen, so the first is an Agent
 * whose avatar a stray key could switch to.
 * @returns The Agent to edit and the Agent on screen.
 */
async function anotherAgent(): Promise<{ editedId: string; shownId: string }> {
  const editedId = await createAgent(page, { name: `focus-a-${String(Date.now())}` });
  agents.push(editedId);
  const shownId = await createAgent(page, { name: `focus-b-${String(Date.now())}` });
  agents.push(shownId);
  return { editedId, shownId };
}

/**
 * Opens an Agent's edit dialog from the "more" button on its avatar and puts
 * the caret in the name field, holding a new name.
 * @param id - The Agent.
 * @param name - The name to type.
 */
async function editAgentName(id: string, name: string): Promise<void> {
  const item = railItem(page, id);
  await item.getByTestId('rail-avatar').hover();
  await item.getByTestId('rail-more').click();
  await page.getByTestId('rail-menu-edit').click();
  const field = page.getByTestId('agent-dialog').getByTestId('dialog-name');
  await field.click();
  await field.fill(name);
  await expect(field).toBeFocused();
}

test('an Agent renamed in its edit dialog keeps the Agent on screen, ended by Enter or Escape', async () => {
  const { editedId, shownId } = await anotherAgent();

  for (const key of ['Enter', 'Escape']) {
    await editAgentName(editedId, `renamed-${key}-${String(Date.now())}`);
    await page.keyboard.press(key);
    await expect(page.getByTestId('agent-dialog')).toHaveCount(0, { timeout: 10_000 });
    await expect(page.getByRole('menu')).toHaveCount(0);
    expect(await currentAgent(page)).toBe(shownId);
  }
});

test('a Space drawer row rename gives the row menu the keyboard and keeps the drawer', async () => {
  const id = await createSpace(page, 'canvas', `drawer-focus-${String(Date.now())}`);
  spaces.push(id);
  await page.getByTestId('space-drawer-trigger').click();
  const active = await page.locator('[data-testid^="space-tab-"][aria-selected="true"]').getAttribute('data-testid');

  for (const key of ['Enter', 'Escape']) {
    await page.getByTestId(`space-drawer-menu-${id}`).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId(`space-drawer-rename-${id}`)).toBeVisible();
    // View is the first item; Rename is the next.
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId(`space-drawer-rename-${id}`)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId(`space-drawer-rename-input-${id}`)).toBeFocused();
    await page.keyboard.press(key);
    await expect(page.getByTestId(`space-drawer-rename-input-${id}`)).toHaveCount(0);
    await expect(page.getByTestId(`space-drawer-menu-${id}`)).toBeFocused();
    await expect(page.getByTestId('space-drawer')).toBeVisible();
    expect(
      await page.locator('[data-testid^="space-tab-"][aria-selected="true"]').getAttribute('data-testid'),
    ).toBe(active);
  }
});

/**
 * Holds Enter down: the press, the auto-repeats the system sends while the key
 * is held, then its release.
 * @param repeats - How many repeats to send.
 */
async function holdEnter(repeats: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...enter });
  for (let i = 0; i < repeats; i += 1) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', autoRepeat: true, text: '\r', ...enter });
  }
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
  await cdp.detach();
}

test('holding the Enter that ends a rename does not act on where the keyboard went', async () => {
  // The title opens for editing on Enter.
  const title = page.getByTestId('top-bar').getByTestId('title-display');
  await title.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('top-bar').getByTestId('title-input')).toBeFocused();
  await holdEnter(3);
  await expect(page.getByTestId('top-bar').getByTestId('title-input')).toHaveCount(0);
  await expect(title).toBeFocused();

  // The rail's "more" button opens its menu on Enter, and an avatar switches.
  const { editedId, shownId } = await anotherAgent();
  await editAgentName(editedId, `held-${String(Date.now())}`);
  await holdEnter(3);
  await expect(page.getByTestId('agent-dialog')).toHaveCount(0, { timeout: 10_000 });
  await expect(page.getByRole('menu')).toHaveCount(0);
  expect(await currentAgent(page)).toBe(shownId);

  // A text node opens its body on Enter.
  const id = await createSpace(page, 'canvas', `rename-held-${String(Date.now())}`);
  spaces.push(id);
  await page.getByTestId(`space-tab-name-${id}`).click();
  const pane = visibleSpace(page).locator('.react-flow__pane');
  await expect(pane).toBeVisible({ timeout: 20_000 });
  const box = await pane.boundingBox();
  if (box === null) throw new Error('the canvas pane has no box');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
  await page.getByTestId('create-node-text').click();
  const node = visibleSpace(page).locator('.react-flow__node-text').first();
  await expect(node).toBeVisible({ timeout: 20_000 });
  await node.getByTestId('node-header-name').dblclick();
  await expect(node.getByTestId('node-header-input')).toBeFocused();
  await holdEnter(3);
  await expect(node.locator('[contenteditable="true"]')).toHaveCount(0);
  expect(await focused()).toMatchObject({ nodeId: await node.getAttribute('data-id') });
});
