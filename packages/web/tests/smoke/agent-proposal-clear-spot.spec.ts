// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A proposal put on the canvas lands clear of what is already there, and the
 * camera follows it there (inner#1443).
 *
 * The chat answer is served here, so no model is involved: what is under test
 * is the canvas side -- where the nodes land, and where the view ends up.
 * The node in the way is a text of wide letters placed just above the centre:
 * its words draw it far taller than an empty node and the task counts beside
 * one, and only that height reaches the spot the proposal is aimed at.
 */

import { expect, type Locator, type Page } from 'playwright/test';
import { test } from '../helpers/slot';
import { startNewConversation } from '../helpers/conversation';
import { answerRuns } from '../helpers/fake-run';
import { CANVAS_SPACE, liveModuleUrl } from '../helpers/live-module';
import { openSmokeProject } from '../helpers/project';
import { createSpace, deleteSpace, visibleSpace } from '../helpers/space';
import { projectIdOf } from '../helpers/tab-restore';
import { placeProposal } from '../helpers/proposal';

/**
 * The numbers the blocker is placed against. The modules are pure, so a copy
 * of their own is as good as the one the canvas loaded.
 */
const GROUP_GEOMETRY = '/spaces/canvas/group-geometry.ts';
const OVERLAY_SCALE = '/spaces/canvas/overlay-scale.ts';
const PLACE_FLOW = '/spaces/canvas/lib/place-flow.ts';

/** Words that draw the text node far taller than an empty one. */
const WIDE_WORDS = 'WWWW '.repeat(80);

/** How far past the proposal's top edge the blocker's words reach. */
const OVERLAP = 40;

/**
 * How far off the pane's middle a framed centre may land, in flow units: room
 * for rounding.
 */
const CENTRE_TOLERANCE = 1.5;

test.use({ viewport: { width: 1500, height: 900 } });

let page: Page;
let spaceId = '';

test.beforeEach(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
  await openSmokeProject(page);
  spaceId = await createSpace(page, 'canvas', `clear-spot-${String(Date.now())}`);
});

test.afterEach(async () => {
  if (spaceId !== '') await deleteSpace(page, spaceId);
  await page.close();
});

/** One empty image node, the smallest proposal there is. */
const ONE = {
  placed: true,
  nodes: [{ role: 'source', type: 'image', name: 'Your photo' }],
  edges: [],
  modelNote: '',
  rationale: '',
};

/** Two empty image nodes, which land as a group. */
const TWO = {
  placed: true,
  nodes: [
    { role: 'source', type: 'image', name: 'Front' },
    { role: 'source', type: 'image', name: 'Back' },
  ],
  edges: [],
  modelNote: '',
  rationale: '',
  groupName: 'Both sides',
};

/**
 * Answer the next message with a turn that proposes `proposal`.
 * @param p - The page.
 * @param proposal - What the proposal tool answers with.
 */
async function answerWithProposal(p: Page, proposal: object): Promise<void> {
  await answerRuns(p, () => [
    { type: 'data-conversation-titled', data: { title: 'clear spot' } },
    { type: 'start', messageId: 'm-reply' },
    { type: 'start-step' },
    {
      type: 'tool-input-available',
      toolCallId: 'call-1',
      toolName: 'propose_canvas_action',
      input: { action: 'add_nodes' },
    },
    { type: 'tool-output-available', toolCallId: 'call-1', output: proposal },
    { type: 'finish-step' },
    { type: 'finish' },
  ]);
}

/**
 * Ask in chat and press Place on the card that comes back, putting it on the open canvas.
 * @param p - The page.
 */
async function useTheProposal(p: Page): Promise<void> {
  await startNewConversation(p);
  const composer = p.getByTestId('chat-composer-box');
  await composer.fill('Set up nodes for my photos.');
  await composer.press('Enter');
  const card = p.getByTestId('proposal-card').last();
  await expect(card).toBeVisible({ timeout: 20_000 });
  await placeProposal(p, card);
}

/**
 * The view's pan and zoom, read off the transform the canvas draws with.
 * @param p - The page.
 * @returns The transform string.
 */
async function viewTransform(p: Page): Promise<string> {
  return visibleSpace(p)
    .locator('.react-flow__viewport')
    .evaluate((el) => (el as HTMLElement).style.transform);
}

/**
 * Wait until the view stops moving, then read it.
 * @param p - The page.
 * @returns The pan and zoom it came to rest at.
 */
async function settledView(p: Page): Promise<{ x: number; y: number; zoom: number }> {
  await expect
    .poll(async () => {
      const before = await viewTransform(p);
      await p.waitForTimeout(400);
      return before === (await viewTransform(p));
    }, { message: 'the view comes to rest', timeout: 10_000 })
    .toBe(true);
  return visibleSpace(p)
    .locator('.react-flow__viewport')
    .evaluate((el) => {
      const m = new DOMMatrixReadOnly(getComputedStyle(el).transform);
      return { x: m.e, y: m.f, zoom: m.a };
    });
}

/**
 * Add a text node at the origin through the live canvas module.
 * @param p - The page.
 * @param id - The node's id.
 * @param words - What it holds.
 */
async function addText(p: Page, id: string, words: string): Promise<void> {
  const canvasAt = await liveModuleUrl(p, CANVAS_SPACE);
  await p.evaluate(
    async ([pid, sid, url, nodeId, content]: [string, string, string, string, string]) => {
      const canvas = (await import(/* @vite-ignore */ url)) as {
        addNode: (p: string, s: string, n: unknown) => void;
      };
      canvas.addNode(pid, sid, {
        id: nodeId,
        type: 'text',
        position: { x: 0, y: 0 },
        data: {
          name: 'Notes',
          content,
          createdAt: Date.now(),
          createdBy: 'clear-spot',
          locked: false,
          attachments: [],
        },
      });
    },
    [projectIdOf(p.url()), spaceId, canvasAt, id, words] as [string, string, string, string, string],
  );
  await expect(visibleSpace(p).locator(`.react-flow__node[data-id="${id}"]`)).toBeVisible({ timeout: 20_000 });
}

/**
 * Check that the camera ended on `target`: centred in the pane, all of it in
 * view and above the toolbar.
 * @param pane - The canvas pane.
 * @param target - What landed.
 * @param zoom - The zoom the view came to rest at.
 * @param fills - Whether it fills the view from top to bottom, where the
 *   toolbar keeps it above the middle.
 */
async function expectFramed(pane: Locator, target: Locator, zoom: number, fills = false): Promise<void> {
  const paneBox = (await pane.boundingBox())!;
  const toolbar = (await page.getByTestId('viewport-toolbar').boundingBox())!;
  const box = (await target.boundingBox())!;
  expect(
    Math.abs(box.x + box.width / 2 - (paneBox.x + paneBox.width / 2)),
    'centred across',
  ).toBeLessThanOrEqual(CENTRE_TOLERANCE * zoom);
  if (!fills) {
    expect(
      Math.abs(box.y + box.height / 2 - (paneBox.y + paneBox.height / 2)),
      'centred down',
    ).toBeLessThanOrEqual(CENTRE_TOLERANCE * zoom);
  }
  expect(box.x, 'left edge in view').toBeGreaterThanOrEqual(paneBox.x);
  expect(box.y, 'top edge in view').toBeGreaterThanOrEqual(paneBox.y);
  expect(box.x + box.width, 'right edge in view').toBeLessThanOrEqual(paneBox.x + paneBox.width);
  expect(box.y + box.height, 'bottom edge above the toolbar').toBeLessThanOrEqual(toolbar.y);
}

test('lands to the right of a node drawn over its spot, and the camera follows at the same zoom', async () => {
  const pane = visibleSpace(page).locator('.react-flow__pane');
  await expect(pane).toBeVisible({ timeout: 20_000 });

  // The text node goes in first: the first node on an empty canvas makes it frame
  // that node, so the middle of the view is only known once that is done.
  await addText(page, 'blocker', WIDE_WORDS);
  const blocker = visibleSpace(page).locator('.react-flow__node[data-id="blocker"]');
  const before = await settledView(page);
  const viewBefore = await viewTransform(page);

  const paneBox = (await pane.boundingBox())!;
  const centre = {
    x: (paneBox.width / 2 - before.x) / before.zoom,
    y: (paneBox.height / 2 - before.y) / before.zoom,
  };
  const node = await page.evaluate(
    async ([geometryUrl, scaleUrl, flowUrl]: [string, string, string]) => {
      const { EMPTY_NODE_SIZE } = (await import(/* @vite-ignore */ geometryUrl)) as { EMPTY_NODE_SIZE: { width: number; height: number } };
      const { COUNTS_COLUMN_FLOW_DEPTH } = (await import(/* @vite-ignore */ scaleUrl)) as { COUNTS_COLUMN_FLOW_DEPTH: number };
      const { ROW_GAP_PX } = (await import(/* @vite-ignore */ flowUrl)) as { ROW_GAP_PX: number };
      return { ...EMPTY_NODE_SIZE, taken: COUNTS_COLUMN_FLOW_DEPTH + ROW_GAP_PX };
    },
    [GROUP_GEOMETRY, OVERLAY_SCALE, PLACE_FLOW] as [string, string, string],
  );
  const drawn = (await blocker.boundingBox())!.height / before.zoom;
  // Its last lines reach into the proposal's spot, which an empty node there, with the room kept for its counts and the gap, would stand clear of.
  expect(drawn).toBeGreaterThan(node.taken + OVERLAP);
  const blockerAt = {
    x: centre.x - node.width / 2,
    y: centre.y - node.height / 2 + OVERLAP - drawn,
  };
  const canvasAt = await liveModuleUrl(page, CANVAS_SPACE);
  await page.evaluate(
    async ([pid, sid, url, x, y]: [string, string, string, number, number]) => {
      const canvas = (await import(/* @vite-ignore */ url)) as {
        setNodePosition: (p: string, s: string, id: string, at: { x: number; y: number }, parent: null) => void;
      };
      canvas.setNodePosition(pid, sid, 'blocker', { x, y }, null);
    },
    [projectIdOf(page.url()), spaceId, canvasAt, blockerAt.x, blockerAt.y] as [string, string, string, number, number],
  );
  const blockerTop = paneBox.y + paneBox.height / 2 + (blockerAt.y - centre.y) * before.zoom;
  await expect.poll(async () => Math.round((await blocker.boundingBox())!.y)).toBe(Math.round(blockerTop));
  expect(await viewTransform(page), 'moving the text node leaves the view where it is').toBe(viewBefore);
  await answerWithProposal(page, ONE);
  await useTheProposal(page);
  // The camera has to travel past the text node, so 400ms in it is still moving.
  await page.waitForTimeout(400);
  const midway = await viewTransform(page);
  const placed = visibleSpace(page).locator('.react-flow__node:not([data-id="blocker"])');
  await expect(placed).toHaveCount(1, { timeout: 20_000 });
  const after = await settledView(page);
  expect(midway, 'still on its way 400ms in').not.toBe(await viewTransform(page));
  expect(midway, 'already on its way 400ms in').not.toBe(viewBefore);

  const placedBox = (await placed.boundingBox())!;
  const blockerBox = (await blocker.boundingBox())!;
  const clear =
    placedBox.x >= blockerBox.x + blockerBox.width ||
    blockerBox.x >= placedBox.x + placedBox.width ||
    placedBox.y >= blockerBox.y + blockerBox.height ||
    blockerBox.y >= placedBox.y + placedBox.height;
  expect(clear, `placed ${JSON.stringify(placedBox)} clear of ${JSON.stringify(blockerBox)}`).toBe(true);
  expect(placedBox.x, 'moved to the right of the text node').toBeGreaterThanOrEqual(blockerBox.x + blockerBox.width);
  expect(after.zoom, 'one node fits, so the zoom stays the user’s').toBe(before.zoom);
  await expectFramed(pane, placed, after.zoom);
});

test('zooms out to show a group that does not fit at the user’s zoom', async () => {
  const pane = visibleSpace(page).locator('.react-flow__pane');
  await expect(pane).toBeVisible({ timeout: 20_000 });
  // A node first, so the canvas has framed its first content before the
  // user zooms in.
  await addText(page, 'anchor', 'x');
  await settledView(page);
  await page.getByTestId('zoom-readout-trigger').click();
  await page.getByTestId('zoom-preset-200').click();
  await expect.poll(async () => (await settledView(page)).zoom).toBe(2);

  await answerWithProposal(page, TWO);
  await useTheProposal(page);
  const group = visibleSpace(page).locator('.react-flow__node-group');
  await expect(group).toHaveCount(1, { timeout: 20_000 });
  const after = await settledView(page);

  expect(after.zoom, 'zoomed out to fit').toBeLessThan(2);
  await expectFramed(pane, group, after.zoom, true);
});

test('shows a proposal kept in an older shape as expired, with nothing to press', async () => {
  const pane = visibleSpace(page).locator('.react-flow__pane');
  await expect(pane).toBeVisible({ timeout: 20_000 });
  // The shape stored before 2026-10-07, when the `ref` mark was taken out.
  await answerWithProposal(page, {
    ...ONE,
    nodes: [
      {
        role: 'generate',
        type: 'image',
        name: 'Turnaround',
        prompt: [{ slot: { kind: 'ref', label: 'Your photo', note: 'step one' } }],
      },
    ],
  });
  await startNewConversation(page);
  const composer = page.getByTestId('chat-composer-box');
  await composer.fill('Set up a node for my photo.');
  await composer.press('Enter');

  await expect(page.getByTestId('proposal-expired')).toHaveCount(1, { timeout: 20_000 });
  await expect(page.getByTestId('proposal-card')).toHaveCount(0);
  await expect(page.getByTestId('proposal-place')).toHaveCount(0);
});

test('on a Space opened empty, keeps the user\u2019s zoom and centres on what landed', async () => {
  const pane = visibleSpace(page).locator('.react-flow__pane');
  await expect(pane).toBeVisible({ timeout: 20_000 });
  // Nothing on the canvas yet, so its opening fit is still waiting for the
  // first nodes; the user zooms in before any arrive.
  await page.getByTestId('zoom-readout-trigger').click();
  await page.getByTestId('zoom-preset-200').click();
  await expect.poll(async () => (await settledView(page)).zoom).toBe(2);

  await answerWithProposal(page, ONE);
  await useTheProposal(page);
  const placed = visibleSpace(page).locator('.react-flow__node');
  await expect(placed).toHaveCount(1, { timeout: 20_000 });
  const after = await settledView(page);

  expect(after.zoom, 'one node fits, so the zoom stays the user\u2019s').toBe(2);
  await expectFramed(pane, placed, after.zoom);
});

test('lands a second press of the same card in the same row, to the right', async () => {
  const pane = visibleSpace(page).locator('.react-flow__pane');
  await expect(pane).toBeVisible({ timeout: 20_000 });
  await answerWithProposal(page, ONE);
  await useTheProposal(page);
  const nodes = visibleSpace(page).locator('.react-flow__node');
  await expect(nodes).toHaveCount(1, { timeout: 20_000 });
  await settledView(page);
  await placeProposal(page, page.getByTestId('proposal-card').last());
  await expect(nodes).toHaveCount(2, { timeout: 20_000 });
  await settledView(page);

  const [first, second] = await nodes.evaluateAll((els) =>
    els.map((el) => {
      const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec((el as HTMLElement).style.transform);
      return { x: Number(m?.[1]), y: Number(m?.[2]) };
    }),
  );
  expect(second!.y, 'same row').toBe(first!.y);
  expect(second!.x, 'to the right').toBeGreaterThan(first!.x);
});

