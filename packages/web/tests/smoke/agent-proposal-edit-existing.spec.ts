// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A proposal that changes nodes already on a canvas (inner#2039): its card
 * names the canvas, Apply writes onto those nodes with no canvas menu, a node
 * locked since the Agent read it stops the press with a warning naming it, a
 * node it deletes goes, and Locate selects the node on its canvas.
 *
 * The chat answer is served here, so no model is involved: what is under test
 * is the card and the canvas it lands on.
 */

import { expect, type Page } from 'playwright/test';
import { test } from '../helpers/slot';
import { startNewConversation } from '../helpers/conversation';
import { answerRuns } from '../helpers/fake-run';
import { CANVAS_SPACE, liveModuleUrl } from '../helpers/live-module';
import { openSmokeProject } from '../helpers/project';
import { createSpace, deleteSpace, visibleSpace } from '../helpers/space';
import { projectIdOf } from '../helpers/tab-restore';

test.use({ viewport: { width: 1500, height: 900 } });

let page: Page;
let spaceId = '';
const SPACE_NAME = `edit-existing-${String(Date.now())}`;

test.beforeEach(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
  await openSmokeProject(page);
  spaceId = await createSpace(page, 'canvas', SPACE_NAME);
  await expect(visibleSpace(page).locator('.react-flow__pane')).toBeVisible({ timeout: 20_000 });
});

test.afterEach(async () => {
  if (spaceId !== '') await deleteSpace(page, spaceId);
  await page.close();
});

/** The live canvas module's calls this spec uses. */
interface CanvasModule {
  addNode: (p: string, s: string, n: unknown) => void;
  setNodeLocked: (p: string, s: string, id: string, locked: boolean) => void;
  readCanvasGraph: (p: string, s: string) => { nodes: Array<{ id: string; data: { name?: string } }> };
}

/**
 * Add a node through the live canvas module.
 * @param type - Its type.
 * @param id - Its id.
 * @param name - Its name.
 * @param x - Where it sits across.
 * @param onScreen - Whether it sits where the user is looking.
 */
async function addNode(type: 'text' | 'image', id: string, name: string, x: number, onScreen = true): Promise<void> {
  const url = await liveModuleUrl(page, CANVAS_SPACE);
  await page.evaluate(
    async ([pid, sid, at, kind, nodeId, nodeName, left]: [string, string, string, string, string, string, number]) => {
      const canvas = (await import(/* @vite-ignore */ at)) as CanvasModule;
      canvas.addNode(pid, sid, {
        id: nodeId,
        type: kind,
        position: { x: left, y: 0 },
        data: { name: nodeName, content: 'Notes for the shoot', createdAt: Date.now(), createdBy: 'edit-existing', locked: false, attachments: [] },
      });
    },
    [projectIdOf(page.url()), spaceId, url, type, id, name, x] as [string, string, string, string, string, string, number],
  );
  if (onScreen) await expect(visibleSpace(page).locator(`.react-flow__node[data-id="${id}"]`)).toBeVisible({ timeout: 20_000 });
}

/**
 * Lock a node through the live canvas module.
 * @param id - The node.
 */
async function lock(id: string): Promise<void> {
  const url = await liveModuleUrl(page, CANVAS_SPACE);
  await page.evaluate(
    async ([pid, sid, at, nodeId]: [string, string, string, string]) => {
      ((await import(/* @vite-ignore */ at)) as CanvasModule).setNodeLocked(pid, sid, nodeId, true);
    },
    [projectIdOf(page.url()), spaceId, url, id] as [string, string, string, string],
  );
}

/**
 * The canvas's nodes, as its document holds them.
 * @returns Each node's id and name.
 */
async function nodesNow(): Promise<Array<{ id: string; name: string }>> {
  const url = await liveModuleUrl(page, CANVAS_SPACE);
  return page.evaluate(
    async ([pid, sid, at]: [string, string, string]) => {
      const canvas = (await import(/* @vite-ignore */ at)) as CanvasModule;
      return canvas.readCanvasGraph(pid, sid).nodes.map((n) => ({ id: n.id, name: n.data.name ?? '' }));
    },
    [projectIdOf(page.url()), spaceId, url] as [string, string, string],
  );
}

/**
 * Answer the next message with a turn proposing `nodes` on this canvas, and wait for its card.
 * @param nodes - The proposal's nodes.
 * @returns The card.
 */
async function cardFor(nodes: object[]): Promise<ReturnType<Page['getByTestId']>> {
  await answerRuns(page, () => [
    { type: 'data-conversation-titled', data: { title: 'edit existing' } },
    { type: 'start', messageId: 'm-reply' },
    { type: 'start-step' },
    { type: 'tool-input-available', toolCallId: 'call-1', toolName: 'propose_canvas_action', input: { action: 'add_nodes' } },
    {
      type: 'tool-output-available',
      toolCallId: 'call-1',
      output: { placed: true, nodes, edges: [], modelNote: '', rationale: 'Tidy the board', spaceId, spaceName: SPACE_NAME },
    },
    { type: 'finish-step' },
    { type: 'finish' },
  ]);
  await startNewConversation(page);
  const composer = page.getByTestId('chat-composer-box');
  await composer.fill('Tidy the board.');
  await composer.press('Enter');
  const card = page.getByTestId('proposal-card').last();
  await expect(card).toBeVisible({ timeout: 20_000 });
  return card;
}

test('Apply renames the node in place, with no canvas menu and nothing new placed', async () => {
  await addNode('text', 'n-notes', 'Notes', 0);
  const card = await cardFor([{ existing: 'n-notes', role: 'written', type: 'text', name: 'Shot notes', before: { name: 'Notes', text: 'Notes for the shoot' } }]);

  await expect(card.getByTestId('proposal-where')).toContainText(SPACE_NAME);
  await expect(card.getByTestId('proposal-change-old')).toHaveText('Notes');
  await expect(card.getByTestId('proposal-change-new')).toHaveText('Shot notes');
  await expect(card.getByTestId('proposal-place')).toHaveCount(0);
  await card.getByTestId('proposal-apply').click();

  await expect(page.locator('[data-testid^="proposal-canvas-"]')).toHaveCount(0);
  await expect.poll(nodesNow, { timeout: 10_000 }).toEqual([{ id: 'n-notes', name: 'Shot notes' }]);
  await expect(card.getByTestId('proposal-apply')).not.toHaveAttribute('aria-busy', 'true');
});

test('a card pressed again after a reload knows what it landed, and says nothing was edited since', async () => {
  const nodes = [{ existing: 'n-notes', role: 'written', type: 'text', name: 'Shot notes', before: { name: 'Notes', text: 'Notes for the shoot' } }];
  await addNode('text', 'n-notes', 'Notes', 0);
  await (await cardFor(nodes)).getByTestId('proposal-apply').click();
  await expect.poll(nodesNow, { timeout: 10_000 }).toEqual([{ id: 'n-notes', name: 'Shot notes' }]);

  await page.reload();
  await expect(visibleSpace(page).locator('.react-flow__node[data-id="n-notes"]')).toBeVisible({ timeout: 30_000 });
  const again = await cardFor(nodes);
  await again.getByTestId('proposal-apply').click();

  await expect(again.getByTestId('proposal-apply')).not.toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'was edited' })).toHaveCount(0);
  expect(await nodesNow()).toEqual([{ id: 'n-notes', name: 'Shot notes' }]);
});

test('a node locked since the Agent read it stops Apply with a warning naming it, and nothing is written', async () => {
  await addNode('text', 'n-notes', 'Notes', 0);
  const card = await cardFor([{ existing: 'n-notes', role: 'written', type: 'text', name: 'Shot notes', before: { name: 'Notes', text: 'Notes for the shoot' } }]);
  await lock('n-notes');

  await card.getByTestId('proposal-apply').click();

  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '“Notes” is locked' })).toBeVisible({ timeout: 10_000 });
  expect(await nodesNow()).toEqual([{ id: 'n-notes', name: 'Notes' }]);
  await expect(card.getByTestId('proposal-apply')).toBeEnabled();
});

test('Apply deletes the node it lists under Delete', async () => {
  await addNode('text', 'n-keep', 'Keep', 0);
  await addNode('text', 'n-drop', 'Old draft', 400);
  const card = await cardFor([{ existing: 'n-drop', role: 'written', type: 'text', name: 'Old draft', remove: true, before: { name: 'Old draft', text: 'Notes for the shoot' } }]);

  await expect(card.getByTestId('proposal-delete-node')).toHaveText('Node: Old draft');
  await card.getByTestId('proposal-apply').click();

  await expect.poll(nodesNow, { timeout: 10_000 }).toEqual([{ id: 'n-keep', name: 'Keep' }]);
});

test('a new node placed beside one out of sight is brought into view with its panel open', async () => {
  await addNode('text', 'n-here', 'Here', 0);
  await addNode('image', 'n-far', 'Photo', 9000, false);
  const card = await cardFor([
    // A picture only drawn on is answered as a generation, as every picture node on a canvas is one.
    { existing: 'n-far', role: 'generate', type: 'image', name: 'Photo' },
    { role: 'generate', type: 'image', name: 'Poster', mode: 't2i', model: 'nano-banana-2', takesPrompt: true, prompt: [{ text: 'A poster.' }] },
  ]);

  await card.getByTestId('proposal-apply').click();

  await expect.poll(nodesNow, { timeout: 10_000 }).toHaveLength(3);
  const added = (await nodesNow()).find((node) => node.name === 'Poster')?.id ?? '';
  await expect(visibleSpace(page).locator(`.react-flow__node[data-id="${added}"]`)).toBeInViewport({ timeout: 10_000 });
  await expect(visibleSpace(page).locator('[data-canvas-panel]')).toBeInViewport();
});

test('Locate selects the node on its canvas and writes nothing', async () => {
  await addNode('text', 'n-notes', 'Notes', 0);
  const card = await cardFor([{ existing: 'n-notes', role: 'written', type: 'text', name: 'Shot notes', before: { name: 'Notes', text: 'Notes for the shoot' } }]);

  await card.getByTestId('proposal-locate').click();

  await expect(visibleSpace(page).locator('.react-flow__node[data-id="n-notes"]')).toHaveClass(/selected/, { timeout: 10_000 });
  expect(await nodesNow()).toEqual([{ id: 'n-notes', name: 'Notes' }]);
});
