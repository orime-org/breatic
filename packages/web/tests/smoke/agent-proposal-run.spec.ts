// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A proposal card's two buttons and their canvas menu (inner#2193): Place puts
 * the nodes on the canvas the user picks, Run puts them there and then has the
 * server generate every step upstream first. The chat answer is served here,
 * so no Agent model is involved; the Run case generates for real, on the
 * cheapest image models at their lowest resolution.
 */

import { expect, type Locator, type Page } from 'playwright/test';
import { test } from '../helpers/slot';
import { startNewConversation } from '../helpers/conversation';
import { answerRuns } from '../helpers/fake-run';
import { CANVAS_SPACE, liveModuleUrl } from '../helpers/live-module';
import { openSmokeProject } from '../helpers/project';
import { pressProposal, type ProposalCanvas } from '../helpers/proposal';
import { createSpace, deleteSpace, openSpaceById, visibleSpace } from '../helpers/space';
import { activeId, projectIdOf } from '../helpers/tab-restore';

test.use({ viewport: { width: 1500, height: 900 } });

let page: Page;
const created: string[] = [];

test.beforeEach(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
  await openSmokeProject(page);
});

test.afterEach(async () => {
  for (const id of created.splice(0)) await deleteSpace(page, id);
  await page.close();
});

/** Two empty image nodes, nothing to generate. */
const PAIR = {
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

/** A picture made from words, then an edit of it: the second step waits on the first. */
const CHAIN = {
  placed: true,
  nodes: [
    {
      role: 'generate',
      type: 'image',
      name: 'Apple',
      mode: 't2i',
      model: 'seedream-v5.5-text-to-image',
      params: { aspect_ratio: '1:1', resolution: '1k' },
      takesPrompt: true,
      prompt: [{ text: 'A single red apple on a plain white table, studio light.' }],
    },
    {
      role: 'generate',
      type: 'image',
      name: 'Green apple',
      mode: 'i2i',
      model: 'seedream-v5.5-edit',
      params: { aspect_ratio: 'auto', resolution: '1k' },
      takesPrompt: true,
      prompt: [{ text: 'Make the apple in ' }, { ref: 0 }, { text: ' green.' }],
    },
  ],
  edges: [{ fromIndex: 0, toIndex: 1, into: 'pool' }],
  modelNote: '',
  rationale: '',
  groupName: 'Apple chain',
};

/** An edit with nothing to edit, then an edit of its result: the first is refused before any model runs. */
const REFUSED_CHAIN = {
  placed: true,
  nodes: [
    {
      role: 'generate',
      type: 'image',
      name: 'Blue',
      mode: 'i2i',
      model: 'seedream-v5.5-edit',
      params: { aspect_ratio: 'auto', resolution: '1k' },
      takesPrompt: true,
      prompt: [{ text: 'Make it blue.' }],
    },
    {
      role: 'generate',
      type: 'image',
      name: 'Bluer',
      mode: 'i2i',
      model: 'seedream-v5.5-edit',
      params: { aspect_ratio: 'auto', resolution: '1k' },
      takesPrompt: true,
      prompt: [{ text: 'Make ' }, { ref: 0 }, { text: ' darker.' }],
    },
  ],
  edges: [{ fromIndex: 0, toIndex: 1, into: 'pool' }],
  modelNote: '',
  rationale: '',
  groupName: 'Refused chain',
};

/**
 * Ask in chat and wait for the card a served turn proposes.
 * @param p - The page.
 * @param proposal - What the proposal tool answers with.
 * @returns The card.
 */
async function proposalCard(p: Page, proposal: object): Promise<Locator> {
  await answerRuns(p, () => [
    { type: 'data-conversation-titled', data: { title: 'proposal run' } },
    { type: 'start', messageId: 'm-reply' },
    { type: 'start-step' },
    { type: 'tool-input-available', toolCallId: 'call-1', toolName: 'propose_canvas_action', input: { action: 'add_nodes' } },
    { type: 'tool-output-available', toolCallId: 'call-1', output: proposal },
    { type: 'finish-step' },
    { type: 'finish' },
  ]);
  await startNewConversation(p);
  const composer = p.getByTestId('chat-composer-box');
  await composer.fill('Set this up for me.');
  await composer.press('Enter');
  const card = p.getByTestId('proposal-card').last();
  await expect(card).toBeVisible({ timeout: 20_000 });
  return card;
}

/**
 * The nodes of one canvas, read from its shared document.
 * @param p - The page.
 * @param spaceId - The canvas.
 * @returns Each node's id, type, name and content.
 */
async function nodesOf(p: Page, spaceId: string): Promise<{ id: string; type: string; name?: string; content?: string }[]> {
  const at = await liveModuleUrl(p, CANVAS_SPACE);
  return p.evaluate(
    async ([pid, sid, url]: [string, string, string]) => {
      const canvas = (await import(/* @vite-ignore */ url)) as {
        readCanvasGraph: (a: string, b: string) => { nodes: { id: string; type: string; data: { name?: string; content?: string } }[] };
      };
      return canvas.readCanvasGraph(pid, sid).nodes.map((n) => ({ id: n.id, type: n.type, name: n.data.name, content: n.data.content }));
    },
    [projectIdOf(p.url()), spaceId, at] as [string, string, string],
  );
}

/**
 * The node on screen with this name, found by its id in the canvas document.
 * @param p - The page.
 * @param spaceId - The canvas.
 * @param name - Its name.
 * @returns The node element.
 */
async function nodeNamed(p: Page, spaceId: string, name: string): Promise<Locator> {
  await expect.poll(async () => (await nodesOf(p, spaceId)).some((n) => n.name === name), { timeout: 20_000 }).toBe(true);
  const id = (await nodesOf(p, spaceId)).find((n) => n.name === name)?.id as string;
  return visibleSpace(p).locator(`.react-flow__node[data-id="${id}"]`);
}

/**
 * Press a button on the card and wait for the canvas it went to to be in front.
 * @param p - The page.
 * @param card - The card.
 * @param kind - Place or Run.
 * @param canvas - Which canvas to pick.
 * @returns The id of the canvas in front afterwards.
 */
async function pressAndLand(p: Page, card: Locator, kind: 'place' | 'run', canvas: ProposalCanvas): Promise<string> {
  await pressProposal(p, card, { kind, canvas });
  await expect(card.getByTestId(`proposal-${kind}`)).toBeEnabled({ timeout: 30_000 });
  const id = await activeId(p);
  expect(id, 'a canvas is in front').not.toBeNull();
  return id as string;
}

test('lists the open canvas first and the others after it, and places on the one picked', async () => {
  const first = await createSpace(page, 'canvas', `run-menu-a-${String(Date.now())}`);
  created.push(first);
  const second = await createSpace(page, 'canvas', `run-menu-b-${String(Date.now())}`);
  created.push(second);
  const card = await proposalCard(page, PAIR);

  await card.getByTestId('proposal-place').click();
  const rows = page.locator('[data-testid^="proposal-canvas-"]');
  await expect(rows.first()).toHaveAttribute('data-testid', `proposal-canvas-${second}`);
  await expect(page.getByTestId(`proposal-canvas-${first}`)).toBeVisible();
  await expect(rows.last()).toHaveAttribute('data-testid', 'proposal-canvas-new');
  await page.keyboard.press('Escape');

  // Picking the canvas behind brings it to the front and puts the nodes there.
  expect(await pressAndLand(page, card, 'place', { spaceId: first })).toBe(first);
  await expect.poll(async () => (await nodesOf(page, first)).filter((n) => n.type === 'image').length, { timeout: 20_000 }).toBe(2);
  expect((await nodesOf(page, second)).length).toBe(0);

  // The same card can be pressed again, for another canvas.
  expect(await pressAndLand(page, card, 'place', { spaceId: second })).toBe(second);
  await expect.poll(async () => (await nodesOf(page, second)).filter((n) => n.type === 'image').length, { timeout: 20_000 }).toBe(2);
});

test('makes a new canvas named Canvas and places on it', async () => {
  const card = await proposalCard(page, PAIR);
  const made = await pressAndLand(page, card, 'place', 'new');
  created.push(made);
  await expect(page.getByTestId(`space-tab-name-${made}`)).toHaveText('Canvas');
  await expect.poll(async () => (await nodesOf(page, made)).filter((n) => n.type === 'image').length, { timeout: 20_000 }).toBe(2);
});

test('counts a double click on a canvas row as one press, for Place and for Run', async () => {
  const placed = await createSpace(page, 'canvas', `run-double-place-${String(Date.now())}`);
  created.push(placed);
  const pair = await proposalCard(page, PAIR);
  await pair.getByTestId('proposal-place').click();
  await page.getByTestId(`proposal-canvas-${placed}`).dblclick();
  // Freed only once every press it took has landed, so what is on the canvas then is all of it.
  await expect(pair.getByTestId('proposal-place')).toBeEnabled({ timeout: 30_000 });
  expect((await nodesOf(page, placed)).filter((n) => n.type === 'image')).toHaveLength(2);

  const ran = await createSpace(page, 'canvas', `run-double-run-${String(Date.now())}`);
  created.push(ran);
  const posts: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/v1/canvas/runs') posts.push(r.url());
  });
  // Its first step is refused before any model runs, so nothing is spent.
  const chain = await proposalCard(page, REFUSED_CHAIN);
  await chain.getByTestId('proposal-run').click();
  await page.getByTestId(`proposal-canvas-${ran}`).dblclick();
  await expect(chain.getByTestId('proposal-run')).toBeEnabled({ timeout: 30_000 });
  expect((await nodesOf(page, ran)).filter((n) => n.type === 'image')).toHaveLength(2);
  expect(posts).toHaveLength(1);
});

test('keeps a long Run total and both buttons inside the card at the narrowest Agent column', async () => {
  // A four-digit total that also names the runs it leaves out is the longest the card writes (inner#2193).
  const card = await proposalCard(page, { ...CHAIN, prices: [{ index: 0, estimate: { credits: 1234, bound: 'at_most' } }, { index: 1 }] });
  await expect(card.getByTestId('proposal-total')).toBeVisible();
  expect(await page.getByTestId('agent-column').boundingBox().then((b) => b?.width)).toBeCloseTo(320, 0);
  const inside = await card.evaluate((el) => {
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    const left = box.left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth);
    const right = box.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth);
    return ['proposal-total', 'proposal-place', 'proposal-run'].map((id) => {
      const b = (el.querySelector(`[data-testid="${id}"]`) as HTMLElement).getBoundingClientRect();
      return { id, left: Math.round(b.left - left), right: Math.round(right - b.right) };
    });
  });
  for (const one of inside) {
    expect(one.left, `${one.id} starts inside the card`).toBeGreaterThanOrEqual(0);
    expect(one.right, `${one.id} ends inside the card`).toBeGreaterThanOrEqual(0);
  }
});

/**
 * Where the card's row, its buttons and an open canvas menu sit, in page pixels.
 * @param p - The page.
 * @param card - The card.
 * @returns The row's and each button's edges, and the menu's when one is open.
 */
async function rowGeometry(p: Page, card: Locator): Promise<{ row: { left: number; right: number }; run: { left: number; right: number; width: number }; place: { left: number; right: number; width: number }; menu: { left: number; right: number } | null }> {
  const edges = async (l: Locator): Promise<{ left: number; right: number; width: number }> => {
    const b = await l.boundingBox();
    if (b === null) throw new Error('not on screen');
    return { left: Math.round(b.x), right: Math.round(b.x + b.width), width: Math.round(b.width) };
  };
  const menu = p.getByTestId('proposal-canvas-new');
  const menuBox = (await menu.count()) === 0 ? null : await menu.locator('xpath=ancestor::*[@role="dialog"][1]').boundingBox();
  return {
    row: await edges(card.getByTestId('proposal-actions')),
    run: await edges(card.getByTestId('proposal-run')),
    place: await edges(card.getByTestId('proposal-place')),
    menu: menuBox === null ? null : { left: Math.round(menuBox.x), right: Math.round(menuBox.x + menuBox.width) },
  };
}

test('keeps the two buttons one size at the right of the row, and opens the canvas menu from the row, whichever button', async () => {
  const short = await proposalCard(page, { ...CHAIN, prices: [{ index: 0, estimate: { credits: 3.3, bound: 'exact' } }, { index: 1, estimate: { credits: 4, bound: 'exact' } }] });
  const beside = await rowGeometry(page, short);
  expect(beside.run.width, 'Run and Place are one width').toBe(beside.place.width);
  expect(Math.abs(beside.place.right - beside.row.right), 'the buttons sit at the right end of the row').toBeLessThanOrEqual(1);
  for (const kind of ['run', 'place'] as const) {
    await short.getByTestId(`proposal-${kind}`).click();
    await expect(page.getByTestId('proposal-canvas-new')).toBeVisible();
    // The menu grows in from 95%; it is measured once it has settled.
    await expect.poll(async () => {
      const at = await rowGeometry(page, short);
      return at.menu === null ? Infinity : Math.abs(at.menu.right - at.row.right);
    }, { message: `the menu from ${kind} ends where the row ends` }).toBeLessThanOrEqual(1);
    const open = await rowGeometry(page, short);
    expect((open.menu as { left: number }).left, `the menu from ${kind} stays inside the row's left edge`).toBeGreaterThanOrEqual(open.row.left - 1);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('proposal-canvas-new')).toHaveCount(0);
  }
  // A total long enough to take its own line leaves the buttons as they were.
  const long = await proposalCard(page, { ...CHAIN, prices: [{ index: 0, estimate: { credits: 1234, bound: 'at_most' } }, { index: 1 }] });
  const below = await rowGeometry(page, long);
  expect(below.run.width, 'the buttons keep their width when the total wraps').toBe(beside.run.width);
  expect(Math.abs(below.place.right - below.row.right)).toBeLessThanOrEqual(1);
});

test('Run with a first step refused ends it with its reason, and the step after it as not run', async () => {
  const canvas = await createSpace(page, 'canvas', `run-refused-${String(Date.now())}`);
  created.push(canvas);
  const card = await proposalCard(page, REFUSED_CHAIN);
  const posted = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/canvas/runs');
  await pressAndLand(page, card, 'run', 'current');
  expect((await posted).status()).toBe(201);

  for (const [name, sentence] of [
    ['Blue', 'This model needs a source to work from'],
    ['Bluer', 'The step before this one did not produce a result'],
  ] as const) {
    const failed = (await nodeNamed(page, canvas, name)).getByTestId('task-count-failed');
    await expect(failed).toBeVisible({ timeout: 90_000 });
    await failed.click();
    await expect(page.getByTestId('node-task-row')).toContainText(sentence);
    await page.keyboard.press('Escape');
  }
  const nodes = await nodesOf(page, canvas);
  expect(nodes.filter((n) => n.type === 'image').every((n) => (n.content ?? '') === '')).toBe(true);
});

test('Run generates a chain upstream first, and finishes with the page closed @needs-model @needs-storage @needs-ingest', async ({ browser }) => {
  test.setTimeout(15 * 60_000);
  const canvas = await createSpace(page, 'canvas', `run-chain-${String(Date.now())}`);
  created.push(canvas);
  const card = await proposalCard(page, CHAIN);
  const posted = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/canvas/runs');
  await pressAndLand(page, card, 'run', 'current');
  expect((await posted).status()).toBe(201);

  // The edit waits for the picture it edits.
  const waiting = (await nodeNamed(page, canvas, 'Green apple')).getByTestId('task-count-waiting');
  await expect(waiting).toBeVisible({ timeout: 30_000 });
  await waiting.hover();
  await expect(page.getByText('1 task waits for the step before it')).toBeVisible();

  // Nothing on the page drives the run: it goes on with the page closed.
  await page.close();
  page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
  await openSmokeProject(page);
  await openSpaceById(page, canvas);
  await expect.poll(
    async () => (await nodesOf(page, canvas)).filter((n) => n.type === 'image' && (n.content ?? '') !== '').map((n) => n.name).sort(),
    { timeout: 12 * 60_000, intervals: [10_000] },
  ).toEqual(['Apple', 'Green apple']);
});
