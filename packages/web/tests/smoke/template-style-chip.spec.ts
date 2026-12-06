// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The picked template style in a prompt (inner#2196): the style paragraph is
 * tinted and headed by the style's thumbnail; pressing it lists the set's
 * styles under a remove item, a pick rewrites the node's style and a removal
 * takes it out, each one canvas step that one
 * Cmd/Ctrl+Z takes back, in the panel and in full screen. The style paragraph
 * stays one paragraph as the user edits it: Enter in its middle does nothing,
 * pasted lines join it, and its thumbnail shows it edited while its words
 * differ from the ones it was written with. A proposal the agent
 * makes with the style written as plain words lands with the same thumbnail;
 * its fake run replays the answer domain gives for that proposal, written by
 * `packages/domain/src/agent/tools/__tests__/template-style-segment.test.ts`.
 *
 * Needs a running dev stack (`pnpm dev`) and a smoke account:
 *
 *   pnpm --filter @breatic/web test:smoke tests/smoke/template-style-chip.spec.ts
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, type Locator, type Page } from 'playwright/test';
import { GENERATION_TEMPLATES } from '@breatic/shared';
import { test } from '../helpers/slot';
import { startNewConversation } from '../helpers/conversation';
import { answerRuns } from '../helpers/fake-run';

import { openSmokeProject } from '../helpers/project';
import { CANVAS_SPACE, liveModuleUrl } from '../helpers/live-module';
import { createSpace, deleteSpace, visibleSpace } from '../helpers/space';
import { placeProposal } from '../helpers/proposal';

test.use({ viewport: { width: 1440, height: 1080 } });

const STYLES = JSON.parse(readFileSync(join(__dirname, '../../../../locales/template-styles/en.json'), 'utf8')) as {
  canvas: { template: { styleSet: { 'film-styles': { style: Record<string, Record<string, string>> } } } };
};
const ANSWER = JSON.parse(readFileSync(join(__dirname, '../fixtures/template-style-proposal-answer.json'), 'utf8')) as Record<string, unknown>;

/** The style each case starts from, and the one it changes to. */
const FIRST = 'impasto-oil';
const SECOND = 'expressionist-woodcut';

/**
 * One part of one film style, as the English catalog holds it.
 * @param style - The style.
 * @param part - The part (`name`, `still`).
 * @returns The words.
 */
function film(style: string, part: string): string {
  const words = STYLES.canvas.template.styleSet['film-styles'].style[style]?.[part];
  if (words === undefined) throw new Error(`no ${part} for ${style}`);
  return words;
}

let page: Page;
let projectId = '';
let spaceId = '';

test.beforeEach(async ({ browser }) => {
  page = await browser.newPage();
  await openSmokeProject(page);
  projectId = (/([0-9a-f-]{36})$/.exec(page.url()) ?? [])[1] ?? '';
  if (!projectId) throw new Error(`no project id in ${page.url()}`);
  spaceId = await createSpace(page, 'canvas', `style-chip-${Date.now()}`);
});

test.afterEach(async () => {
  await deleteSpace(page, spaceId);
  await page.close();
});

/**
 * Write one empty node into the open Space's document.
 * @param kind - Its type.
 * @returns Its id.
 */
async function seedEmpty(kind: 'image'): Promise<string> {
  const nodeId = crypto.randomUUID();
  await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
  const at = await liveModuleUrl(page, CANVAS_SPACE);
  await page.evaluate(
    async ([pid, sid, id, type, url]: [string, string, string, string, string]) => {
      const canvas = (await import(/* @vite-ignore */ url)) as { addNode: (p: string, s: string, n: unknown) => void };
      canvas.addNode(pid, sid, {
        id,
        type,
        position: { x: 0, y: 0 },
        data: { name: `${type}-style`, createdAt: Date.now(), createdBy: 'style-chip-e2e', locked: false, state: 'idle', attachments: [] },
      });
    },
    [projectId, spaceId, nodeId, kind, at] as [string, string, string, string, string],
  );
  return nodeId;
}

/**
 * Open a node's generate panel from its context menu.
 * @param nodeId - The node.
 */
async function openPanel(nodeId: string): Promise<void> {
  const node = visibleSpace(page).locator(`.react-flow__node[data-id="${nodeId}"]`);
  await expect(node).toBeVisible({ timeout: 15_000 });
  await node.click({ button: 'right' });
  await page.getByTestId('node-menu-generate').click();
  await expect(page.getByTestId('generate-prompt-editor')).toBeVisible({ timeout: 15_000 });
}

/**
 * Pick the film style still with one of its styles from the open image panel's template menu: the film styles goal
 * holds only that template, so pointing at the goal opens the styles straight away (inner#2274).
 * @param style - The style.
 */
async function pickStyled(style: string): Promise<void> {
  const goal = GENERATION_TEMPLATES.find((template) => template.id === 'film-style-still')?.goal;
  if (goal === undefined) throw new Error('no film style still');
  await page.getByTestId('generate-template-trigger').click();
  const goalRow = page.getByTestId(`generate-template-goal-${goal}`);
  await goalRow.scrollIntoViewIfNeeded();
  const box = await goalRow.boundingBox();
  if (!box) throw new Error(`no ${goal} goal row`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
  await expect(page.getByTestId('generate-template-film-style-still')).toHaveCount(0);
  const cell = page.getByTestId(`generate-template-style-${style}`);
  await expect(cell).toBeVisible({ timeout: 30_000 });
  const target = await cell.boundingBox();
  if (!target) throw new Error(`no ${style} cell`);
  // Across on the goal row's line first: a slant down crosses the goal rows below and closes the submenu.
  await page.mouse.move(target.x + target.width / 2, box.y + box.height / 2, { steps: 8 });
  // A style lower in the list sits below its scroll.
  await cell.scrollIntoViewIfNeeded();
  await cell.click();
}

/**
 * Each stored paragraph of every mode's prompt of a node, with the template its style record names.
 * @param nodeId - The node.
 * @returns One entry per paragraph.
 */
async function stored(nodeId: string): Promise<{ text: string; style: string | null }[]> {
  const at = await liveModuleUrl(page, CANVAS_SPACE);
  return page.evaluate(
    async ([pid, sid, id, url]: [string, string, string, string]) => {
      const canvas = (await import(/* @vite-ignore */ url)) as {
        getPromptFragments: (p: string, s: string, n: string) => { toArray: () => { toString: () => string; getAttribute?: (k: string) => unknown }[] }[];
      };
      return canvas.getPromptFragments(pid, sid, id).flatMap((fragment) =>
        fragment.toArray().map((block) => {
          const record = block.getAttribute?.('templateStyle') as { style?: string } | undefined;
          return { text: block.toString().replace(/<[^>]*>/g, ''), style: record?.style ?? null };
        }),
      );
    },
    [projectId, spaceId, nodeId, at] as [string, string, string, string],
  );
}

/**
 * The node ids of the open Space by name.
 * @returns Each name's id.
 */
async function idsByName(): Promise<Record<string, string>> {
  const at = await liveModuleUrl(page, CANVAS_SPACE);
  return page.evaluate(
    async ([pid, sid, u]: [string, string, string]) => {
      const canvas = (await import(/* @vite-ignore */ u)) as {
        readCanvasGraph: (p: string, s: string) => { nodes: { id: string; data: { name?: string; templateNode?: { key?: string } } }[] };
      };
      return Object.fromEntries(canvas.readCanvasGraph(pid, sid).nodes.map((n) => [n.data.templateNode?.key ?? n.data.name ?? n.id, n.id]));
    },
    [projectId, spaceId, at] as [string, string, string],
  );
}

/**
 * Wait until a node's stored style paragraph holds one style's words under that style's record, or holds none.
 * @param nodeId - The node.
 * @param style - The style, or null for no style paragraph.
 * @param part - The part of the style the node takes.
 */
async function expectStored(nodeId: string, style: string | null, part: string): Promise<void> {
  await expect(async () => {
    const paragraphs = await stored(nodeId);
    const styled = paragraphs.filter((one) => one.style !== null);
    if (style === null) {
      expect(styled).toEqual([]);
      expect(paragraphs.map((one) => one.text).join('\n')).not.toContain(film(FIRST, part).slice(0, 40));
      return;
    }
    expect(styled.map((one) => one.style)).toEqual([style]);
    expect(styled[0]?.text).toBe(film(style, part));
  }).toPass({ timeout: 10_000 });
}

/**
 * The one thumbnail inside a place.
 * @param where - The editor or the full-screen dialog.
 * @returns It.
 */
function thumbIn(where: Locator): Locator {
  return where.locator('[data-style-thumb]');
}

/**
 * Pick a style from a thumbnail's list.
 * @param thumb - The thumbnail.
 * @param style - The style.
 */
async function pickFromThumb(thumb: Locator, style: string): Promise<void> {
  await thumb.click();
  const item = page.getByRole('menu').getByTestId(`generate-template-style-${style}`);
  await expect(item).toBeVisible({ timeout: 15_000 });
  await item.click();
  await expect(page.getByRole('menu')).toHaveCount(0);
}

/**
 * Take the style out from a thumbnail's list.
 * @param thumb - The thumbnail.
 */
async function removeFromThumb(thumb: Locator): Promise<void> {
  await thumb.click();
  await page.getByTestId('generate-template-style-remove').click();
  await expect(page.getByRole('menu')).toHaveCount(0);
}

/**
 * Whether focus sits on an element matching a selector.
 * @param selector - The selector.
 * @returns The check, retried.
 */
async function expectFocusOn(selector: string): Promise<void> {
  await expect.poll(() => page.evaluate((s) => document.activeElement?.matches(s) === true, selector)).toBe(true);
}

test('a film style still picked from its goal row shows its style; a pick rewrites it, a removal takes it out, and each comes back with one undo', async () => {
  const still = await seedEmpty('image');
  await openPanel(still);
  await pickStyled(FIRST);
  const editor = page.getByTestId('generate-prompt-editor');
  const thumb = thumbIn(editor);
  await expect(thumb).toHaveCount(1, { timeout: 15_000 });
  // The thumbnail heads the tinted style paragraph, which holds the style's words.
  const paragraph = editor.locator('p', { has: page.locator('[data-style-thumb]') });
  await expect(paragraph).toHaveClass(/bg-status-info-bg/);
  await expect(paragraph).toContainText(film(FIRST, 'still').slice(0, 60));
  await thumb.hover();
  await expect(page.getByRole('tooltip')).toContainText(film(FIRST, 'name'));
  await expect(page.getByTestId('generate-template-trigger').locator('img')).toHaveCount(0);
  // The still is made from words: no node is placed for a picture of the user's.
  await expect(visibleSpace(page).locator('.react-flow__node')).toHaveCount(1);
  await expectStored(still, FIRST, 'still');

  await pickFromThumb(thumb, SECOND);
  await expectStored(still, SECOND, 'still');
  await expect(editor).toContainText(film(SECOND, 'still').slice(0, 60));
  await expectFocusOn('[data-style-thumb]');
  await page.keyboard.press('ControlOrMeta+z');
  await expectStored(still, FIRST, 'still');

  await thumb.click();
  await expect(page.getByTestId('generate-template-style-remove')).toHaveText('Remove style');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await removeFromThumb(thumb);
  await expectStored(still, null, 'still');
  await expect(thumbIn(editor)).toHaveCount(0);
  await expectFocusOn('[data-template-trigger]');
  await page.keyboard.press('ControlOrMeta+z');
  await expectStored(still, FIRST, 'still');
  await expect(thumbIn(editor)).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath('style-chip-panel.png') });
});

test('in full screen a pick from the thumbnail rewrites the style and a removal takes it out, full screen stays open, and each comes back with one undo', async () => {
  const still = await seedEmpty('image');
  await openPanel(still);
  await pickStyled(FIRST);
  await expect(thumbIn(page.getByTestId('generate-prompt-editor'))).toHaveCount(1, { timeout: 15_000 });
  await page.getByTestId('prompt-fullscreen-button').click();
  const dialog = page.getByTestId('prompt-fullscreen');
  await expect(dialog).toBeVisible();
  const thumb = thumbIn(dialog);
  await expect(thumb).toHaveCount(1, { timeout: 15_000 });

  await pickFromThumb(thumb, SECOND);
  await expectStored(still, SECOND, 'still');
  await expectFocusOn('[data-style-thumb]');
  // Focus handed to the new thumbnail does not open its name by itself.
  await page.waitForTimeout(400);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+z');
  await expectStored(still, FIRST, 'still');
  await expect(dialog).toBeVisible();

  await removeFromThumb(thumbIn(dialog));
  await expectStored(still, null, 'still');
  await expectFocusOn('[data-testid="prompt-fullscreen"]');
  await page.keyboard.press('ControlOrMeta+z');
  await expectStored(still, FIRST, 'still');
  await expect(dialog).toBeVisible();
  await expect(thumbIn(dialog)).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath('style-chip-fullscreen.png') });
});

test('a proposal whose style the agent wrote as plain words lands with its thumbnail, and a pick from it changes the style', async () => {
  await answerRuns(page, () => [
    { type: 'data-conversation-titled', data: { title: 'style smoke' } },
    { type: 'start', messageId: 'm-reply' },
    { type: 'start-step' },
    { type: 'tool-input-available', toolCallId: 'call-1', toolName: 'propose_canvas_action', input: { action: 'add_nodes' } },
    { type: 'tool-output-available', toolCallId: 'call-1', output: ANSWER },
    { type: 'finish-step' },
    { type: 'finish' },
  ]);
  await startNewConversation(page);
  const composer = page.getByTestId('chat-composer-box');
  await composer.fill('Paint a lighthouse at dawn in an impasto oil style.');
  await composer.press('Enter');
  const card = page.getByTestId('proposal-card').last();
  await expect(card).toBeVisible({ timeout: 20_000 });
  await placeProposal(page, card);

  await expect.poll(async () => (await idsByName()).Still ?? (await idsByName()).result, { timeout: 20_000 }).toBeTruthy();
  const ids = await idsByName();
  const landed = ids.Still ?? ids.result;
  if (landed === undefined) throw new Error('the proposal placed no node');
  await expectStored(landed, FIRST, 'still');
  // Use opens the landed node's panel.
  const editor = page.getByTestId('generate-prompt-editor');
  await expect(editor).toBeVisible({ timeout: 15_000 });
  const thumb = thumbIn(editor);
  await expect(thumb).toHaveCount(1, { timeout: 15_000 });
  await thumb.hover();
  await expect(page.getByRole('tooltip')).toContainText(film(FIRST, 'name'));
  await pickFromThumb(thumb, SECOND);
  await expectStored(landed, SECOND, 'still');
});

/**
 * Put the caret in the open prompt's style paragraph, as a click there does.
 * @param offset - How many characters into its words.
 */
async function caretInStyle(offset: number): Promise<void> {
  await page.evaluate((into) => {
    const root = document.querySelector('[data-testid="generate-prompt-editor"] .ProseMirror') as (HTMLElement & {
      editor?: { state: { doc: { forEach: (f: (node: { attrs: Record<string, unknown> }, pos: number) => void) => void } }; commands: { focus: () => boolean; setTextSelection: (at: number) => boolean } };
    }) | null;
    const editor = root?.editor;
    if (editor === undefined) throw new Error('no prompt editor');
    let start = -1;
    editor.state.doc.forEach((node, pos) => {
      if (start < 0 && node.attrs.templateStyle) start = pos + 1;
    });
    if (start < 0) throw new Error('no style paragraph');
    editor.commands.focus();
    editor.commands.setTextSelection(start + into);
  }, offset);
}

/**
 * Move the pointer into an element from outside in steps, as a hand on the mouse does.
 * @param target - The element.
 */
async function hoverInto(target: Locator): Promise<void> {
  const box = await target.boundingBox();
  if (!box) throw new Error('nothing to hover');
  await page.mouse.move(0, 0);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 10 });
}

/**
 * Paste plain text at the caret, as the system clipboard hands it over.
 * @param text - The text.
 */
async function pasteText(text: string): Promise<void> {
  await page.evaluate((words) => {
    const data = new DataTransfer();
    data.setData('text/plain', words);
    document.activeElement?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

test('the style paragraph stays one paragraph: Enter in its middle does nothing, typing marks it edited until the words are back, pasted lines join it and a pick replaces it all', async () => {
  const still = await seedEmpty('image');
  await openPanel(still);
  await pickStyled(FIRST);
  const editor = page.getByTestId('generate-prompt-editor');
  const thumb = thumbIn(editor);
  await expect(thumb).toHaveCount(1, { timeout: 15_000 });
  await expectStored(still, FIRST, 'still');
  const words = film(FIRST, 'still');
  const middle = words.indexOf(' ', 20);

  await caretInStyle(middle);
  await page.keyboard.press('Enter');
  await expectStored(still, FIRST, 'still');
  await expect(editor.locator('[data-style-edited]')).toHaveCount(0);

  await caretInStyle(words.length);
  await page.keyboard.type(' Gold.');
  await expect(editor.locator('[data-style-edited]')).toHaveCount(1);
  await hoverInto(thumb);
  await expect(page.getByRole('tooltip')).toContainText(`${film(FIRST, 'name')} · Edited`);
  for (let i = 0; i < ' Gold.'.length; i += 1) await page.keyboard.press('Backspace');
  await expect(editor.locator('[data-style-edited]')).toHaveCount(0);
  await expectStored(still, FIRST, 'still');

  await caretInStyle(middle);
  await pasteText('Gold\nleaf');
  await expect(async () => {
    const styled = (await stored(still)).filter((one) => one.style !== null);
    expect(styled.map((one) => one.text)).toEqual([`${words.slice(0, middle)}Gold leaf${words.slice(middle)}`]);
  }).toPass({ timeout: 10_000 });
  await expect(editor.locator('[data-style-edited]')).toHaveCount(1);

  await pickFromThumb(thumb, SECOND);
  await expectStored(still, SECOND, 'still');
  await expect(editor).not.toContainText('Gold leaf');
  await expect(editor.locator('[data-style-edited]')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('style-chip-one-paragraph.png') });
});
