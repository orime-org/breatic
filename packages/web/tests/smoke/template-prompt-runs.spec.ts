// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Real runs of the generation templates, for judging a prompt by the pictures it gets (inner#1846, inner#1816).
 * Each run applies the template from the panel, fills the braces, checks that the editor shows the
 * prompt the locale file holds, presses Generate and saves the picture with its prompt. It spends
 * credits, so it carries @needs-model and the default smoke run leaves it out; each generate node runs at
 * its model's lowest resolution and quality, keeping the template's duration and ratio.
 *
 * Environment: TEMPLATE_RUN_ONLY picks one template, TEMPLATE_RUN_REPEAT runs each that many times,
 * TEMPLATE_RUN_STYLE picks the style of a styled template (inner#1817): one id, several comma-separated, or `all`,
 * each its own run named after it; the first style of the set when unset. TEMPLATE_RUN_LABEL tags the files of one round, TEMPLATE_RUN_OUT is where they go (default
 * test-results/template-runs), TEMPLATE_RUN_IMAGE is the character picture (default the fixture),
 * TEMPLATE_RUN_LOCALE switches the interface language for the run (a run's `localeFills` give that language's words),
 * TEMPLATE_RUN_DEFAULT_TIER runs at the tier the template leaves in effect, for templates whose text in the picture is judged; the sound templates' words are Chinese, written for
 * TEMPLATE_RUN_LOCALE=zh-CN (their braces come in the same order in every locale). TEMPLATE_RUN_ASK instead sends that request to the
 * Agent with the picture attached (TEMPLATE_RUN_ASK_IMAGE names other fixtures, comma-separated, empty for none) and generates the node
 * its proposal places; TEMPLATE_RUN_ASK_REPLY is the user's answer when the agent asks first, and
 * TEMPLATE_RUN_ASK_ONLY stops once the turn is recorded. TEMPLATE_RUN_LEAVE_EMPTY names optional inputs (comma-separated) a run
 * leaves empty (inner#1811): every generation request is recorded, and the paragraph of an optional input must be in each
 * request of a node it feeds exactly when that input holds a picture.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { expect, type Locator, type Page } from 'playwright/test';
import { GENERATION_TEMPLATES, markedSegments, templateAnchor, templateGoalsFor, templateNodeWords, templateStyleKey, templateStylesOf, type GenerationNodeType } from '@breatic/shared';
import { test } from '../helpers/slot';
import { switchLanguage } from '../helpers/language';

import { openSmokeProject } from '../helpers/project';
import { CANVAS_SPACE, liveModuleUrl } from '../helpers/live-module';
import { createSpace, deleteSpace, visibleSpace } from '../helpers/space';
import { dropFile } from '../helpers/upload';
import { TURN_BUDGET_MS, askInNewConversation, storedMessages } from '../helpers/conversation';
import { seedNode, wire } from '../helpers/mini-tool';
import { placeProposal } from '../helpers/proposal';

const OUT = process.env.TEMPLATE_RUN_OUT ?? join(__dirname, '../../test-results/template-runs');
const FIXTURES = join(__dirname, '../fixtures');
const CHARACTER = process.env.TEMPLATE_RUN_IMAGE ?? join(FIXTURES, 'character.jpg');
const LABEL = process.env.TEMPLATE_RUN_LABEL ?? 'run';
const REPEAT = Number(process.env.TEMPLATE_RUN_REPEAT ?? '1');
const LOCALE = process.env.TEMPLATE_RUN_LOCALE;
const DEFAULT_TIER = process.env.TEMPLATE_RUN_DEFAULT_TIER !== undefined;
const LOCALE_FILE = join(__dirname, `../../../../locales/${LOCALE ?? 'en'}.json`);
const LEAVE_EMPTY = new Set((process.env.TEMPLATE_RUN_LEAVE_EMPTY ?? '').split(',').filter((key) => key !== ''));
const STYLES_FILE = join(__dirname, `../../../../locales/template-styles/${LOCALE ?? 'en'}.json`);
mkdirSync(OUT, { recursive: true });

/**
 * A string as the locale file on disk holds it. A dev server started before a locale edit serves the old one.
 * @param key - The message key, e.g. `canvas.template.character-bible.prompt`.
 * @returns The string.
 */
function fromLocale(key: string): string {
  let at: unknown = JSON.parse(readFileSync(LOCALE_FILE, 'utf8'));
  for (const part of key.split('.')) at = at !== null && typeof at === 'object' ? (at as Record<string, unknown>)[part] : undefined;
  if (typeof at !== 'string') throw new Error(`no string at ${key} in the locale file`);
  return at;
}

/**
 * A prompt cut at every chip, brace and line break into the literal pieces the editor must show in order.
 * @param key - The prompt's key.
 * @returns The pieces.
 */
function draftPieces(key: string): string[] {
  // A line break starts a new paragraph in the editor, so the pieces are cut at it too.
  return markedSegments(fromLocale(key)).flatMap((segment) => (segment.text ?? '').split('\n').map((piece) => piece.trim()).filter((piece) => piece !== ''));
}

/**
 * A style's words as the style catalog on disk holds them (inner#1817).
 * @param key - The absolute key, `canvas.template.styleSet.<set>.style.<style>.<part>`.
 * @returns The words.
 */
function fromStyles(key: string): string {
  let at: unknown = JSON.parse(readFileSync(STYLES_FILE, 'utf8'));
  for (const part of key.split('.')) at = at !== null && typeof at === 'object' ? (at as Record<string, unknown>)[part] : undefined;
  if (typeof at !== 'string') throw new Error(`no string at ${key} in the style catalog`);
  return at;
}

/**
 * Fail unless the picked style's words follow the node's own in the editor's text.
 * @param id - The template.
 * @param key - The node.
 * @param style - The picked style.
 * @param shown - The editor's text.
 */
function assertStyleSent(id: string, key: string, style: string | undefined, shown: string): void {
  const template = GENERATION_TEMPLATES.find((one) => one.id === id);
  const words = template === undefined || style === undefined ? undefined : templateNodeWords(template, key, style);
  if (words === undefined || !('prompt' in words) || words.style === undefined) return;
  const pieces = fromStyles(templateStyleKey(words.style.set, words.style.style, words.style.part)).split('\n').map((piece) => piece.trim()).filter((piece) => piece !== '');
  for (const piece of pieces) if (!shown.includes(piece)) throw new Error(`the editor does not show the style words: ${piece.slice(0, 120)}`);
}

/**
 * Fail unless every literal piece of the on-disk draft appears in order in the editor's text.
 * @param key - The prompt's key.
 * @param shown - The editor's text.
 */
function assertDraftSent(key: string, shown: string): void {
  let from = 0;
  for (const piece of draftPieces(key)) {
    const at = shown.indexOf(piece, from);
    if (at < 0) throw new Error(`the editor does not show the draft piece: ${piece.slice(0, 120)}`);
    from = at + piece.length;
  }
}

test.use({ viewport: { width: 1600, height: 1000 } });

/** A generate node's type. */
type Kind = 'image' | 'video' | 'audio';

let page: Page;
/** The clip cut from a run's score for each node key, as the user does with Cut (inner#1822). */
const cutClips = new Map<string, string>();
/** A fill that @s the clip cut for the node key that follows it. */
const CUT_MENTION = '@cut:';
let projectId = '';
let spaceId = '';

interface NodeView {
  id: string;
  type: string;
  data: { name?: string; content?: string; templateNode?: { template: string; key: string; input?: true }; taskCounts?: { running: number; done: number; failed: number } };
}

/** The open Space's nodes and edges. */
async function graph(): Promise<{ nodes: NodeView[]; edges: { source: string; target: string }[] }> {
  const at = await liveModuleUrl(page, CANVAS_SPACE);
  return page.evaluate(
    async ([pid, sid, url]: [string, string, string]) => {
      const canvas = (await import(/* @vite-ignore */ url)) as { readCanvasGraph: (p: string, s: string) => unknown };
      return JSON.parse(JSON.stringify(canvas.readCanvasGraph(pid, sid)));
    },
    [projectId, spaceId, at] as [string, string, string],
  );
}

/** Fit every node into view. */
async function fit(): Promise<void> {
  await page.keyboard.press('Escape');
  await page.getByTestId('viewport-toolbar').getByRole('button', { name: fromLocale('viewportToolbar.fitAria'), exact: true }).click();
  await page.waitForTimeout(600);
}

/** Open the generate panel of a node. */
async function openPanel(nodeId: string): Promise<void> {
  await fit();
  const node = visibleSpace(page).locator(`.react-flow__node[data-id="${nodeId}"]`);
  await expect(node).toBeVisible({ timeout: 15_000 });
  // A result taller than the empty card grows its node over the one below, so the menu is opened on
  // the node itself rather than by a click at its point on screen.
  const box = await node.boundingBox();
  if (!box) throw new Error(`node ${nodeId} has no box`);
  await node.dispatchEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: box.x + box.width / 2, clientY: box.y + 8 });
  await page.getByTestId('node-menu-generate').click();
  // A node on Multi-shot shows its shots in place of the prompt, and a model that reads no prompt a notice.
  await expect(
    page.getByTestId('generate-prompt-editor').or(page.getByTestId('generate-storyboard-shot-1-editor')).or(page.getByTestId('generate-prompt-not-used')),
  ).toBeVisible({ timeout: 15_000 });
}

/**
 * Pick a template from the open panel, under its own goal, and for a styled one the style from its list.
 * @param id - The template.
 * @param style - The style to pick, for a styled template.
 */
async function applyTemplate(id: string, style?: string): Promise<void> {
  const goal = GENERATION_TEMPLATES.find((template) => template.id === id)?.goal;
  if (goal === undefined) throw new Error(`no template ${id}`);
  await page.getByTestId('generate-template-trigger').click();
  // The goal list scrolls when the panel opens low on the screen; a row out of view cannot be pointed at.
  await page.getByTestId(`generate-template-goal-${goal}`).scrollIntoViewIfNeeded();
  const box = await page.getByTestId(`generate-template-goal-${goal}`).boundingBox();
  if (!box) throw new Error(`no ${goal} goal row`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
  // A goal holding one template in this panel stands for it (inner#2274): it applies on a click, or lists the styles.
  const template = GENERATION_TEMPLATES.find((one) => one.id === id);
  const anchor = template?.nodes.find((node) => node.key === template.anchor);
  const alone = anchor !== undefined && templateGoalsFor(anchor.type as GenerationNodeType).find((one) => one.goal === goal)?.templates.length === 1;
  if (alone && style === undefined) {
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(1500);
    return;
  }
  if (!alone) {
    const row = await page.getByTestId(`generate-template-${id}`).boundingBox();
    if (!row) throw new Error(`no ${id} row`);
    // Across into the submenu on the goal row's line first: a slant down to a lower row crosses the goal rows below and closes it.
    await page.mouse.move(row.x + row.width / 2, box.y + box.height / 2, { steps: 8 });
    await page.mouse.move(row.x + row.width / 2, row.y + row.height / 2, { steps: 8 });
    if (style === undefined) {
      await page.mouse.click(row.x + row.width / 2, row.y + row.height / 2);
      await page.waitForTimeout(1500);
      return;
    }
  }
  const cell = page.getByTestId(`generate-template-style-${style}`);
  await expect(cell).toBeVisible({ timeout: 30_000 });
  if (alone) {
    const list = await cell.boundingBox();
    if (!list) throw new Error(`no ${style} style`);
    // Into the style list on the goal row's line first, for the same reason.
    await page.mouse.move(list.x + list.width / 2, box.y + box.height / 2, { steps: 8 });
  }
  // A style lower in the list sits below its scroll.
  await cell.scrollIntoViewIfNeeded();
  await cell.click();
  await page.waitForTimeout(1500);
}

/**
 * Replace each brace span in one editor of the open panel, in order, the way a user selects and types.
 * @param values - What each brace span becomes.
 * @param editorId - The editor's test id: the prompt, or one shot's.
 */
async function fillBraces(values: string[], editorId = 'generate-prompt-editor'): Promise<void> {
  const editor = page.getByTestId(editorId);
  for (const value of values) {
    const found = await editor.evaluate((root) => {
      const ce = (root.matches('[contenteditable="true"]') ? root : root.querySelector('[contenteditable="true"]')) as HTMLElement | null;
      if (ce === null) return false;
      ce.focus();
      const walker = document.createTreeWalker(ce, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
        const s = n.textContent ?? '';
        const a = s.indexOf('{');
        const b = a < 0 ? -1 : s.indexOf('}', a);
        if (b < 0) continue;
        const range = document.createRange();
        range.setStart(n, a);
        range.setEnd(n, b + 1);
        const selection = getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        return true;
      }
      return false;
    });
    if (!found) throw new Error(`no braces left for "${value}"`);
    await page.waitForTimeout(150);
    if (value.startsWith(CUT_MENTION)) {
      // The brace asks the user to @ the clip they cut from the score: the @ replaces it with the clip's chip.
      const clip = cutClips.get(value.slice(CUT_MENTION.length));
      if (clip === undefined) throw new Error(`no cut clip for "${value}"`);
      await page.keyboard.type('@');
      await page.getByTestId(`reference-mention-option-${clip}`).click();
      // The list closing puts the caret back after the chip, so the next brace is picked only once it has gone.
      await expect(page.getByTestId(`reference-mention-option-${clip}`)).toHaveCount(0);
      await page.waitForTimeout(300);
      continue;
    }
    await page.keyboard.type(value);
  }
  await expect(editor).not.toContainText('{');
}

/**
 * Open one shot of a panel on Multi-shot through its row, the way a user does, unless it is open already:
 * only one shot is open at a time, and a folded shot takes no typing.
 * @param n - The shot's number, from 1.
 */
async function openShot(n: number): Promise<void> {
  const toggle = page.getByTestId(`generate-storyboard-shot-${String(n)}-toggle`);
  if ((await toggle.getAttribute('aria-expanded')) === 'true') return;
  await bringIntoView(toggle);
  await toggle.click();
  await expect(page.getByTestId(`generate-storyboard-shot-${String(n)}-editor`).locator('.ProseMirror')).toBeFocused();
}

/**
 * Scroll the canvas up over an empty spot until a control of the open panel clears the viewport toolbar, the way
 * a user does when a tall panel (five shots) runs off the bottom of the screen; a plain wheel pans the canvas.
 * @param control - The control to reach.
 */
async function bringIntoView(control: Locator): Promise<void> {
  /**
   * How far the control still reaches past the top of the viewport toolbar.
   * @returns The overlap in pixels; zero or less once it is clear.
   */
  const overlap = async (): Promise<number> => {
    const box = await control.boundingBox();
    const toolbar = await page.getByTestId('viewport-toolbar').boundingBox();
    return box && toolbar ? box.y + box.height - toolbar.y + 8 : 0;
  };
  if ((await overlap()) <= 0) return;
  const spot = await visibleSpace(page).evaluate((root) => {
    const pane = root.querySelector('.react-flow__pane')?.getBoundingClientRect();
    if (!pane) return null;
    for (let y = pane.top + 20; y < pane.bottom - 20; y += 20) {
      for (let x = pane.left + 80; x < pane.right - 80; x += 40) {
        if (document.elementFromPoint(x, y)?.classList.contains('react-flow__pane')) return { x, y };
      }
    }
    return null;
  });
  if (spot === null) throw new Error('no empty spot to scroll the canvas over');
  await page.mouse.move(spot.x, spot.y);
  // The canvas pans by a fraction of each wheel step, so it scrolls until the control is clear.
  for (let step = 0; step < 10 && (await overlap()) > 0; step += 1) {
    await page.mouse.wheel(0, (await overlap()) + 100);
    await page.waitForTimeout(400);
  }
  expect(await overlap()).toBeLessThanOrEqual(0);
}

/**
 * Pick the open panel's cheapest tier, the way a user does: its lowest resolution and, when its model has one,
 * its lowest quality, the first of the values the model declares. A run judges a template's words against its
 * duration and ratio, which it keeps; resolution and quality change neither, so the run pays for the cheapest tier.
 */
async function cheapestTier(): Promise<void> {
  // The image panel keeps resolution under its ratio popover, the video panel under its params popover.
  const popovers = [
    { trigger: 'generate-ratio-trigger', prefix: 'generate-resolution-option-' },
    { trigger: 'generate-video-params-trigger', prefix: 'generate-video-resolution-option-' },
  ];
  for (const { trigger: id, prefix } of popovers) {
    const trigger = page.getByTestId(id);
    if ((await trigger.count()) === 0) continue;
    await trigger.click();
    const values = (await page.locator(`[data-testid^="${prefix}"]`).evaluateAll((all) => all.map((one) => one.getAttribute('data-testid') ?? '')))
      .map((value) => value.slice(prefix.length));
    const size = (value: string): number => Number.parseFloat(value) * (/k$/i.test(value) ? 1000 : 1);
    const lowest = [...values].sort((a, b) => size(a) - size(b))[0];
    // A node low on the canvas opens its popover past the bottom edge; the canvas is scrolled up, the popover with it.
    if (lowest !== undefined) {
      const option = page.getByTestId(`${prefix}${lowest}`);
      await bringIntoView(option);
      await option.click();
    }
    // Quality sits in the same popover as resolution, so it is picked before the popover closes.
    const quality = page.locator('[data-testid^="generate-param-quality-option-"]');
    if ((await quality.count()) > 0) {
      await bringIntoView(quality.first());
      await quality.first().click();
    }
    // The open popover can sit over its own trigger, so it is closed the way a user dismisses it.
    await page.keyboard.press('Escape');
    await expect(trigger).toHaveAttribute('data-state', 'closed');
  }
}

/** Each node type's Generate button. */
const EXECUTE: Record<Kind, string> = { image: 'generate-execute', video: 'generate-video-execute', audio: 'generate-audio-execute' };

/** How long one generation may take to land on its node. */
const GENERATION_WAIT_MS = 1_500_000;

/** Each node type's file extension for a saved result. */
const EXTENSION: Record<Kind, string> = { image: 'png', video: 'mp4', audio: 'mp3' };

/** Press Generate on the open panel and wait until the node holds a new result. */
async function generate(nodeId: string, kind: Kind): Promise<string> {
  const before = (await graph()).nodes.find((n) => n.id === nodeId)?.data.content ?? '';
  if (!DEFAULT_TIER) await cheapestTier();
  const button = page.getByTestId(EXECUTE[kind]);
  await expect(button).toBeEnabled({ timeout: 20_000 });
  await bringIntoView(button);
  await button.click();
  let content = '';
  let state = '';
  // Stops on the first answer, done or failed, so a failed task does not wait out the whole timeout.
  await expect
    .poll(
      async () => {
        const node = (await graph()).nodes.find((n) => n.id === nodeId);
        content = node?.data.content ?? '';
        state = (node?.data.taskCounts?.failed ?? 0) > 0
          ? 'failed'
          : content !== '' && content !== before && (node?.data.taskCounts?.running ?? 0) === 0 ? 'done' : 'waiting';
        return state;
      },
      { timeout: GENERATION_WAIT_MS, intervals: [5_000] },
    )
    .not.toBe('waiting');
  expect(state).toBe('done');
  return content;
}

/**
 * The text one editor of the open panel shows.
 * @param editorId - The editor's test id: the prompt, or one shot's.
 * @returns Its text.
 */
async function promptText(editorId = 'generate-prompt-editor'): Promise<string> {
  return (await page.getByTestId(editorId).innerText()).trim();
}

/**
 * The dialogue lines the prompt editor shows, each its speaker as the picker
 * names it and its words (inner#1825 design 8.5).
 * @returns One entry per line.
 */
async function dialogueLines(): Promise<{ speaker: string; text: string }[]> {
  const lines = page.getByTestId('generate-prompt-editor').locator('.dialogue-line');
  const shown: { speaker: string; text: string }[] = [];
  for (const line of await lines.all()) {
    shown.push({
      speaker: (await line.getByTestId('dialogue-line-speaker').innerText()).trim(),
      text: (await line.locator('p').innerText()).trim(),
    });
  }
  return shown;
}

/** A slot of the video panel a template node is picked into, by its test-id stem. */
type VideoSlotId = 'first-frame' | 'end-frame' | 'character-image' | 'driving-audio' | 'left-audio' | 'right-audio';

/**
 * Pick a node into one slot of the open video panel, the way a user does: the slot, then the
 * part of the node still showing, since a tall result next to it can cover its centre.
 * @param slot - The slot.
 * @param nodeId - The node.
 * @throws {Error} When no part of the node is showing.
 */
async function pickIntoFrame(slot: VideoSlotId, nodeId: string): Promise<void> {
  await page.getByTestId(`generate-video-tool-${slot}`).click();
  const point = await visibleSpace(page).locator(`.react-flow__node[data-id="${nodeId}"]`).evaluate((node) => {
    const box = node.getBoundingClientRect();
    for (let y = 0.1; y < 1; y += 0.1) {
      for (let x = 0.1; x < 1; x += 0.1) {
        const at = { x: box.left + box.width * x, y: box.top + box.height * y };
        if (document.elementFromPoint(at.x, at.y)?.closest('.react-flow__node') === node) return at;
      }
    }
    return null;
  });
  if (point === null) throw new Error(`no part of node ${nodeId} is showing`);
  await page.mouse.click(point.x, point.y);
  // An audio slot paints no thumbnail; its clear button shows once it holds the pick.
  const filled = slot.endsWith('-audio') ? `generate-video-${slot}-clear` : `generate-video-${slot}-thumbnail`;
  await expect(page.getByTestId(filled)).toBeVisible({ timeout: 30_000 });
}

/**
 * Save a result under the run's output folder. The test's own time limit bounds the download, since a sheet can be 15 MB and a fixed request limit fails a run that already generated.
 * @param url - The result's URL.
 * @param file - The file name to save it as.
 */
async function save(url: string, file: string): Promise<void> {
  writeFileSync(`${OUT}/${file}`, Buffer.from(await (await page.request.get(url, { timeout: 0, failOnStatusCode: true })).body()));
}

/** Append one record line. */
function record(entry: Record<string, unknown>): void {
  appendFileSync(`${OUT}/runs.jsonl`, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
}

/**
 * Write a template text node's words over the ones it is placed with, the way a user does: double-click it, select
 * everything and type (inner#1824). It must first hold the template's own words, braces and all.
 * @param id - The template.
 * @param key - The text node's key.
 * @param words - The words to write, a line break starting a new paragraph.
 */
async function writeText(id: string, key: string, words: string): Promise<void> {
  const nodeId = await keyed(key);
  await fit();
  const node = visibleSpace(page).locator(`.react-flow__node[data-id="${nodeId}"]`);
  for (const piece of draftPieces(`canvas.template.${id}.node.${key}.text`)) await expect(node).toContainText(piece);
  await node.getByTestId('text-node-body').dblclick();
  await expect(node.locator('[data-testid="text-node-body"][contenteditable="true"]')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+a');
  for (const [i, line] of words.split('\n').entries()) {
    if (i > 0) await page.keyboard.press('Enter');
    await page.keyboard.type(line);
  }
  await page.keyboard.press('Escape');
  await expect(node).not.toContainText('{');
}

/**
 * The id of the node a template placed under a key.
 * @param key - The template node's key.
 * @returns Its id.
 */
async function keyed(key: string): Promise<string> {
  const node = (await graph()).nodes.find((n) => n.data.templateNode?.key === key);
  if (!node) throw new Error(`no node placed as ${key}`);
  return node.id;
}

/**
 * The words that open the paragraph of each optional input in one generate node's prompt, as the locale file
 * holds them: what a request carries exactly when that input holds a picture (inner#1811).
 * @param id - The template.
 * @param key - The generate node's key.
 * @returns Input key to the paragraph's opening words.
 */
function optionalLeads(id: string, key: string): Map<string, string> {
  const template = GENERATION_TEMPLATES.find((one) => one.id === id);
  const leads = new Map<string, string>();
  if (template === undefined) return leads;
  const optional = template.inputs.filter((input) => input.optional === true && (input.feeds ?? [template.anchor]).includes(key));
  // A node no optional input feeds is not read: a shot-list node has no prompt string.
  if (optional.length === 0) return leads;
  const words = fromLocale(`canvas.template.${id}.${key === template.anchor ? '' : `node.${key}.`}prompt`).split('\n');
  for (const input of optional) {
    const name = fromLocale(`canvas.template.${id}.input.${input.key}.name`);
    const paragraph = words.find((line) => markedSegments(line).some((s) => s.slot?.kind === 'asset' && s.slot.label === name));
    const lead = paragraph === undefined ? undefined : markedSegments(paragraph).find((s) => s.text?.trim())?.text?.trim();
    if (lead !== undefined) leads.set(input.key, lead);
  }
  return leads;
}

/** The prompt of each generation request the page has sent, in order. */
const requests: string[] = [];

/** Each generation request's whole body, in the same order: a text node wired into the lyrics box is sent there, not in the prompt. */
const bodies: string[] = [];

/**
 * Check one node's last request against its optional inputs: each one's paragraph is sent exactly when the input
 * holds a picture.
 * @param id - The template.
 * @param key - The generate node's key.
 * @param prompt - What the request carried.
 * @param empty - The optional inputs left empty.
 */
function expectOptionalParagraphs(id: string, key: string, prompt: string, empty: ReadonlySet<string> = LEAVE_EMPTY): void {
  for (const [input, lead] of optionalLeads(id, key)) {
    if (empty.has(input)) expect(prompt, `${key} leaves out the ${input} paragraph`).not.toContain(lead);
    else expect(prompt, `${key} sends the ${input} paragraph`).toContain(lead);
  }
}

/** Each dropped file's type and node type, by extension. */
const DROPPED: Record<string, { mime: string; kind: Kind }> = {
  '.png': { mime: 'image/png', kind: 'image' },
  '.jpg': { mime: 'image/jpeg', kind: 'image' },
  '.mp4': { mime: 'video/mp4', kind: 'video' },
  '.mp3': { mime: 'audio/mpeg', kind: 'audio' },
};

/**
 * Drop a file onto the canvas and return its node once it holds the upload.
 * @param file - The file's path.
 * @param bytes - Its bytes, when they are not the file's own.
 * @returns The node's id.
 */
async function dropMedia(file: string, bytes: Buffer = readFileSync(file)): Promise<string> {
  const before = new Set((await graph()).nodes.map((n) => n.id));
  const ext = extname(file).toLowerCase();
  const dropped = DROPPED[ext];
  if (dropped === undefined) throw new Error(`no file type for ${ext}`);
  await dropFile(page, `${dropped.kind}-${Date.now()}${ext}`, dropped.mime, bytes);
  let id = '';
  await expect
    .poll(
      async () => {
        const node = (await graph()).nodes.find((n) => !before.has(n.id) && n.type === dropped.kind);
        id = node?.id ?? '';
        return node?.data.content ?? '';
      },
      { timeout: 120_000 },
    )
    .toMatch(/^https?:/);
  return id;
}

const STYLE = '3D cartoon';

test.beforeEach(async ({ browser }) => {
  cutClips.clear();
  page = await browser.newPage();
  requests.length = 0;
  bodies.length = 0;
  page.on('request', (request) => {
    if (request.method() !== 'POST' || !/\/canvas\/tasks(\?|$)/.test(request.url())) return;
    const body = request.postDataJSON() as { params?: { prompt?: unknown } } | null;
    requests.push(typeof body?.params?.prompt === 'string' ? body.params.prompt : JSON.stringify(body));
    bodies.push(JSON.stringify(body));
  });
  await openSmokeProject(page);
  if (LOCALE) await switchLanguage(page, LOCALE);
  projectId = (/([0-9a-f-]{36})$/.exec(page.url()) ?? [])[1] ?? '';
  spaceId = await createSpace(page, 'canvas', `template-run-${Date.now()}`);
  await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
  const hide = page.getByTestId('viewport-toolbar').getByRole('button', { name: fromLocale('viewportToolbar.minimap.hide'), exact: true });
  if ((await hide.count()) > 0) await hide.click();
});

test.afterEach(async () => {
  try {
    await fit();
    await page.screenshot({ path: `${OUT}/${test.info().title.replace(/\s*@needs-model/, '').replace(/\s+/g, '-')}-${LABEL}-canvas.png` });
    await deleteSpace(page, spaceId);
  } finally {
    // The smoke account is shared, so its language goes back to English.
    if (LOCALE) await switchLanguage(page, 'en');
    await page.close();
  }
});

const INFO = 'Mika, bicycle courier, 25, cheerful, stubborn, curious, quick; racing the rain to deliver on time';

const AGENT_ASK = process.env.TEMPLATE_RUN_ASK;
const ASK_IMAGE = process.env.TEMPLATE_RUN_ASK_IMAGE === undefined ? CHARACTER : process.env.TEMPLATE_RUN_ASK_IMAGE === '' ? undefined : process.env.TEMPLATE_RUN_ASK_IMAGE.split(',').map((name) => join(FIXTURES, name));
const ASK_REPLY = process.env.TEMPLATE_RUN_ASK_REPLY;

if (AGENT_ASK !== undefined) test('agent @needs-model', async () => {
  // Up to two turns, then one generation, plus setup.
  test.setTimeout(2 * TURN_BUDGET_MS + GENERATION_WAIT_MS + 120_000);
  // The agent asks what only the user knows before it fills a template.
  await askInNewConversation(page, AGENT_ASK, { file: ASK_IMAGE, reply: ASK_REPLY });
  const parts = (await storedMessages(page)).filter((m) => m.role === 'assistant').flatMap((m) => m.parts ?? []);
  record({ template: 'agent', label: LABEL, ask: AGENT_ASK, reply: ASK_REPLY, parts });
  // Recorded first, so a turn that ends without a proposal still shows what it did.
  await expect(page.getByTestId('proposal-card').last()).toBeVisible({ timeout: 30_000 });
  if (process.env.TEMPLATE_RUN_ASK_ONLY !== undefined) return;
  const before = new Set((await graph()).nodes.map((n) => n.id));
  await placeProposal(page, page.getByTestId('proposal-card').last());
  await expect.poll(async () => (await graph()).nodes.filter((n) => !before.has(n.id)).length, { timeout: 60_000 }).toBeGreaterThan(0);
  const landed = (await graph()).nodes.filter((n) => !before.has(n.id));
  // A template landing: its input nodes carry their keys, and its anchor carries none.
  const template = GENERATION_TEMPLATES.find((one) => one.id === landed.find((n) => n.data.templateNode !== undefined)?.data.templateNode?.template);
  const empty = new Set(
    landed.filter((n) => n.data.templateNode?.input === true && (n.data.content ?? '') === '').map((n) => n.data.templateNode?.key ?? ''),
  );
  // Each generation the proposal placed, pictures first so a video finds its still made.
  const order: Kind[] = ['image', 'video', 'audio'];
  const targets = landed
    .filter((n) => n.data.templateNode?.input !== true && (n.data.content ?? '') === '' && order.includes(n.type as Kind))
    .sort((a, b) => order.indexOf(a.type as Kind) - order.indexOf(b.type as Kind));
  expect(targets.length, 'the proposal places a generation').toBeGreaterThan(0);
  for (const target of template === undefined ? targets.slice(0, 1) : targets) {
    const key = target.data.templateNode?.key ?? template?.anchor ?? '';
    await openPanel(target.id);
    const prompt = await promptText();
    if (template !== undefined) {
      // An optional input left empty greys its paragraph in the box.
      const optional = [...optionalLeads(template.id, key).keys()].filter((input) => empty.has(input));
      await expect(page.getByTestId('generate-prompt-editor').locator('[data-prompt-held-back]')).toHaveCount(optional.length > 0 ? 1 : 0);
    }
    const sent = requests.length;
    const url = await generate(target.id, target.type as Kind);
    const sentPrompt = requests.at(-1) ?? '';
    expect(requests.length, 'one request per generation').toBe(sent + 1);
    if (template !== undefined) expectOptionalParagraphs(template.id, key, sentPrompt, empty);
    record({ template: 'agent', label: LABEL, node: key, empty: [...empty], result: { prompt, sent: sentPrompt, url } });
    await save(url, `agent-${LABEL}-${key || 'result'}.${EXTENSION[target.type as Kind]}`);
  }
});

const FEATURES = 'short black bob, red hooded raincoat, grey hoodie, yellow sneakers';

/** What every section of the score in four sections shares: genre, tempo, key and instruments. */
const SECTION_SHARED = ['温暖的原声民谣', '96 BPM', 'A 大调', '原声吉他、钢琴和轻打击乐'];

/** The intro's words before its length: the film, then what every section shares. */
const SECTION_FILM = ['一支两分钟的咖啡品牌片', ...SECTION_SHARED];

/**
 * The voice to clone: the speech fixture played twice over, 12.3 seconds of one speaker, since a clone takes 10
 * seconds or more and the fixture runs 6.1. Its frames are constant-rate MP3 with no tag, so the two copies join
 * into one playable file.
 */
const VOICE_SAMPLE = 'voice sample';

/**
 * A file a run wires in, from the fixtures.
 * @param media - Its path under the fixtures, or `voice sample`.
 * @returns The path it is dropped under and its bytes.
 */
function mediaOf(media: string): { file: string; bytes: Buffer } {
  if (media !== VOICE_SAMPLE) return { file: join(FIXTURES, media), bytes: readFileSync(join(FIXTURES, media)) };
  const speech = readFileSync(join(FIXTURES, 'mini-tools/speech.mp3'));
  return { file: join(FIXTURES, 'voice-sample.mp3'), bytes: Buffer.concat([speech, speech]) };
}

/**
 * Generate a short song with vocals on a node of its own, for a cover to redo: the lowest-cost model that sings
 * lyrics it is given.
 * @returns The node's id.
 */
async function generateSong(): Promise<string> {
  const id = crypto.randomUUID();
  // Close to the anchor seeded at 600: opening this panel centres the canvas
  // on the song, and a node seeded outside the viewport is never rendered.
  await seedNode(page, { projectId, spaceId }, id, 'audio', 250, { name: 'song-run', state: 'idle' });
  await openPanel(id);
  await page.getByTestId('generate-audio-mode-trigger').click();
  await page.getByTestId('generate-audio-mode-t2m').click();
  await page.getByTestId('generate-model-trigger').click();
  await page.getByTestId('generate-model-option-mureka-v9.5-generate-song').click();
  await page.getByTestId('generate-prompt-editor').click();
  await page.keyboard.type('温暖的流行民谣，女声，原声吉他伴奏');
  await page.getByTestId('generate-prompt-group-lyrics-toggle').click();
  await expect(page.getByTestId('generate-lyrics-editor').locator('.ProseMirror')).toBeFocused();
  await page.keyboard.type('清晨的街角，面包刚出炉，我们慢慢走，不赶路');
  const url = await generate(id, 'audio');
  record({ template: 'song-cover', node: 'song', label: LABEL, result: { url } });
  return id;
}

/**
 * Pick a node's result into one slot of the open audio panel, the way a user does: the slot, then the part
 * of the node still showing.
 * @param slot - The slot's test-id stem, e.g. `sound-video`.
 * @param nodeId - The node, the anchor or another template node already generated.
 * @throws {Error} When no part of the node is showing.
 */
async function pickIntoAudioSlot(slot: string, nodeId: string): Promise<void> {
  await page.getByTestId(`generate-audio-tool-${slot}`).click();
  const point = await visibleSpace(page).locator(`.react-flow__node[data-id="${nodeId}"]`).evaluate((node) => {
    const box = node.getBoundingClientRect();
    for (let y = 0.1; y < 1; y += 0.1) {
      for (let x = 0.1; x < 1; x += 0.1) {
        const at = { x: box.left + box.width * x, y: box.top + box.height * y };
        if (document.elementFromPoint(at.x, at.y)?.closest('.react-flow__node') === node) return at;
      }
    }
    return null;
  });
  if (point === null) throw new Error(`no part of node ${nodeId} is showing`);
  await page.mouse.click(point.x, point.y);
  await expect(page.getByTestId(`generate-audio-${slot}-clear`)).toBeVisible({ timeout: 30_000 });
}

/** How a template is run. */
interface Run {
  /** The anchor's node type. */
  type: Kind;
  /** Whether a picture is wired in: the character picture, or `image` from the fixtures. */
  photo: boolean;
  image?: string;
  /**
   * A picture from the fixtures for each input, wired in the order the template declares its inputs (inner#1811),
   * in place of `photo`; an optional input in TEMPLATE_RUN_LEAVE_EMPTY is left out and the template places it empty.
   */
  inputs?: Record<string, string>;
  /** A file of another kind wired in, from the fixtures: `voice sample` is the speech fixture played twice over. */
  media?: string;
  /** A song with vocals generated first and wired in: covers refuse an instrumental ("Cover mode needs a song with vocals"). */
  song?: boolean;
  /** The template nodes generated before the anchor. */
  first: string[];
  /** For a node in `first`, another template node generated before it, picked into one of its audio slots first (inner#2090). */
  picks?: Record<string, { slot: string; from: string }>;
  /** The template nodes generated after the anchor, each with the anchor's result picked into one of its slots first. */
  after?: { key: string; slot: string }[];
  /** What each node's braces are filled with, in order; `anchor` for the anchor. */
  fills: Record<string, string[]>;
  /** Other words for the braces when the run's interface language is the key, in the same shape as `fills`. */
  localeFills?: Record<string, Record<string, string[]>>;
  /** What each of the anchor's shots' braces are filled with, in order. */
  shots?: string[][];
  /** The template nodes picked into the anchor's slots once generated. */
  frames?: Partial<Record<VideoSlotId, string>>;
  /**
   * Pieces cut from a generated node's sound, in seconds, each wired into a node (`anchor` for the anchor), as the
   * template's trim step tells the user to do with Cut; a fill of `@cut:<key>` then @s that piece (inner#1822).
   * `file` cuts them from a fixture instead, the user's own song, right after the template is placed (inner#1826).
   */
  cuts?: { from: string; file?: string; pieces: { into: string; start: number; end: number }[] };
  /** Each template text node's words in full, written over the braces it is placed with (inner#1824). */
  texts?: Record<string, string>;
  /** The template nodes generated after the anchor that take it through their pool, in order (inner#1824). */
  then?: string[];
}

/** How each template is run. */
const RUNS: Record<string, Run> = {
  'character-bible': { type: 'image', photo: true, first: [], fills: { anchor: [INFO, STYLE] } },
  'expression-sheet': { type: 'image', photo: true, first: [], fills: { anchor: [STYLE] } },
  'costume-sheet': { type: 'image', photo: true, first: [], fills: { anchor: ['the hands'] } },
  'character-design-from-text': {
    type: 'image',
    photo: false,
    first: ['design'],
    fills: {
      design: ['a young woman bicycle courier, about 25, slim, round face, short black bob, red hooded raincoat over a grey hoodie, dark blue cargo trousers, yellow sneakers, a black delivery box on her back', STYLE],
      anchor: [INFO],
    },
  },
  'single-view-refs-scene': {
    type: 'video',
    photo: true,
    first: ['front', 'side', 'back'],
    fills: {
      anchor: [
        'a red hooded raincoat over a grey hoodie, dark blue cargo trousers, yellow sneakers, a black delivery box on her back',
        'a rainy city street at dusk',
        'she rides her bicycle up to a door and rings the bell',
        'starts wide behind her and moves in to a close-up of her face',
      ],
    },
  },
  'identity-locked-sequence': {
    type: 'video',
    photo: true,
    first: [],
    fills: {
      anchor: [
        FEATURES, 'wide shot, slow push in', FEATURES, 'cycles through the rain on a city street',
        'medium shot, tracking alongside', FEATURES, 'stops at a door and checks her phone',
        'close-up, static', FEATURES, 'smiles and rings the bell',
      ],
    },
  },
  'character-showcase-orbit': { type: 'video', photo: true, first: [], fills: { anchor: ['a rooftop with railings in front and city towers far away'] } },
  'food-money-shot': {
    type: 'video',
    photo: true,
    image: 'dish.jpg',
    first: [],
    fills: { anchor: ['steam rising off the melted cheese', 'a slice lifted with a long cheese pull', 'a soft sizzle and a crisp crunch of the crust'] },
  },
  'recipe-process-montage': {
    type: 'video',
    photo: true,
    image: 'dish.jpg',
    first: [],
    fills: {
      anchor: [
        'top-down over the counter',
        'dough pressed out into a round',
        'tomato sauce spread to the edge',
        'mozzarella torn over the top and basil leaves added',
        'it slides out of the oven, bubbling',
      ],
    },
  },
  'dish-hero-still': { type: 'image', photo: true, image: 'dish.jpg', first: [], fills: { anchor: ['a dark slate table with a linen napkin'] } },
  'app-launch-promo': {
    type: 'video',
    photo: false,
    inputs: { 'screen-1': 'promo/app-screen-1.jpg', 'screen-2': 'promo/app-screen-2.jpg', logo: 'promo/app-logo.jpg' },
    first: [],
    fills: { anchor: ['a habit-tracking app called Streak', 'the streak counter ticks up to 30 days with a small burst of confetti', 'an upbeat electronic pulse'] },
  },
  'brand-origin-film': {
    type: 'video',
    photo: false,
    inputs: { maker: 'promo/maker.jpg', product: 'promo/craft-mug.jpg' },
    first: [],
    fills: {},
    shots: [
      ['shaping wet clay on a wheel'],
      ['a small sunlit workshop by the sea'],
      ['the colour of the sea at dawn through the window'],
      [],
      ['a woman wraps her cold hands around the mug on a rainy morning', '"Made slowly, for slow mornings."'],
    ],
  },
  'launch-story-3-beat': {
    type: 'video',
    photo: false,
    inputs: { product: 'product.jpg' },
    first: ['score'],
    fills: { score: ['modern acoustic-electronic at 110 BPM'] },
    shots: [['a hiker shakes an empty, dented plastic bottle on a hot trail', 'a water bottle', `${CUT_MENTION}anchor`], [], ['the hiker drinks deep from the new bottle by a cool mountain stream']],
    cuts: { from: 'score', pieces: [{ into: 'anchor', start: 20, end: 32 }] },
  },
  'promo-film-assembled': {
    type: 'video',
    photo: false,
    inputs: { brand: 'product.jpg' },
    first: ['score', 'part-2', 'part-3', 'part-4'],
    fills: {
      score: ['cinematic folk-electronic at 100 BPM'],
      anchor: ['Hydra, a refillable outdoor water bottle brand', 'cold northern light, muted greens and greys, a handheld documentary camera', `${CUT_MENTION}anchor`, 'a hiker\'s hand grips a frozen ledge as the wind roars'],
      'part-2': ['Hydra, a refillable outdoor water bottle brand', 'cold northern light, muted greens and greys, a handheld documentary camera', `${CUT_MENTION}part-2`, 'a team packs their gear in a mountain hut at dawn'],
      'part-3': ['Hydra, a refillable outdoor water bottle brand', 'cold northern light, muted greens and greys, a handheld documentary camera', `${CUT_MENTION}part-3`, 'the storm breaks and the team reaches the summit'],
      'part-4': ['Hydra, a refillable outdoor water bottle brand', 'cold northern light, muted greens and greys, a handheld documentary camera', `${CUT_MENTION}part-4`, 'the hikers rest in golden light and drink from their bottles'],
    },
    cuts: {
      from: 'score',
      pieces: [
        { into: 'anchor', start: 0, end: 15 },
        { into: 'part-2', start: 15, end: 30 },
        { into: 'part-3', start: 30, end: 45 },
        { into: 'part-4', start: 45, end: 60 },
      ],
    },
  },
  'space-tour-single-take': {
    type: 'video',
    photo: false,
    inputs: { space: 'space/living.jpg' },
    first: [],
    fills: { anchor: ['at the hallway door, looking into the living room', 'the sofa and rug open up ahead, then the tall windows on the right', 'it stops at the windows with the street outside'] },
  },
  'room-staging-still': {
    type: 'image',
    photo: false,
    inputs: { room: 'space/empty-room.jpg' },
    first: [],
    fills: { anchor: ['warm Scandinavian, light oak and linen', 'a living room for a young family'] },
  },
  'renovation-before-after': {
    type: 'video',
    photo: false,
    inputs: { room: 'space/old-room.jpg' },
    first: ['before', 'after'],
    fills: { after: ['a pale oak floor, white walls, linen curtains and warm pendant lights'], anchor: ['the old wallpaper, carpet and cabinet peel away and the new room sweeps in from left to right'] },
    frames: { 'first-frame': 'before', 'end-frame': 'after' },
  },
  'day-to-night-exterior': {
    type: 'video',
    photo: false,
    inputs: { exterior: 'space/exterior.jpg' },
    first: ['day', 'night'],
    fills: { night: ['warm light in every window and soft garden lights along the path'] },
    frames: { 'first-frame': 'day', 'end-frame': 'night' },
  },
  'before-after-reveal': {
    type: 'video',
    photo: false,
    inputs: { before: 'space/reveal-before.jpg', after: 'space/reveal-after.jpg' },
    first: [],
    fills: { anchor: ['the old wallpaper is stripped, the walls painted and the room refurnished'] },
  },
  'listing-walkthrough-15s': {
    type: 'video',
    photo: false,
    inputs: { exterior: 'space/exterior.jpg', living: 'space/living.jpg', kitchen: 'space/kitchen.jpg', bedroom: 'space/bedroom.jpg' },
    first: [],
    fills: {},
    shots: [['golden hour'], [], [], [], ['treetops and a quiet street']],
  },
  'property-full-tour': {
    type: 'video',
    photo: false,
    inputs: { 'photo-1': 'space/exterior.jpg', 'photo-2': 'space/living.jpg', 'photo-3': 'space/kitchen.jpg', 'photo-4': 'space/bedroom.jpg' },
    first: ['score', 'room-2', 'room-3', 'room-4'],
    fills: {
      score: ['a bright family house', 'light acoustic piano at 90 BPM'],
      anchor: ['a bright family house, soft afternoon light, smooth gimbal moves', `${CUT_MENTION}anchor`, 'a slow drone approach to the front door'],
      'room-2': ['a bright family house, soft afternoon light, smooth gimbal moves', `${CUT_MENTION}room-2`, 'a threshold reveal into the living room'],
      'room-3': ['a bright family house, soft afternoon light, smooth gimbal moves', `${CUT_MENTION}room-3`, 'a slide along the kitchen island'],
      'room-4': ['a bright family house, soft afternoon light, smooth gimbal moves', `${CUT_MENTION}room-4`, 'a push to the bedroom window and the trees outside'],
    },
    cuts: {
      from: 'score',
      pieces: [
        { into: 'anchor', start: 0, end: 10 },
        { into: 'room-2', start: 10, end: 20 },
        { into: 'room-3', start: 20, end: 30 },
        { into: 'room-4', start: 30, end: 40 },
      ],
    },
  },
  'fashion-lookbook': {
    type: 'video',
    photo: false,
    inputs: { model: 'fashion/model.jpg', outfit: 'fashion/outfit-1.jpg' },
    first: [],
    fills: {
      anchor: [
        'a camel trench coat, a white button-up shirt, straight blue jeans, brown leather loafers',
        'a concrete stairwell, a sunlit street, a rooftop at dusk',
        'the trench coat\'s belt',
        'a slow electronic beat',
      ],
    },
  },
  'try-on-still': {
    type: 'image',
    photo: false,
    inputs: { model: 'fashion/model.jpg', garment: 'fashion/coat.jpg' },
    first: [],
    fills: { anchor: ['plain black trousers and white sneakers'] },
  },
  'lookbook-multi-look': {
    type: 'video',
    photo: false,
    inputs: { model: 'fashion/model.jpg', 'outfit-1': 'fashion/outfit-1.jpg', 'outfit-2': 'fashion/outfit-2.jpg', 'outfit-3': 'fashion/outfit-3.jpg' },
    first: ['look-1', 'look-2', 'look-3'],
    fills: {
      'look-1': ['a sunlit street'],
      'look-2': ['a white gallery'],
      'look-3': ['a rooftop at dusk'],
      anchor: ['the model snaps their fingers at the camera', 'an upbeat house track'],
    },
  },
  'name-as-world-typography': {
    type: 'image',
    photo: false,
    first: [],
    fills: { anchor: ['ROME', 'the Colosseum forms the O, aqueduct arches run through the M', 'terracotta red'] },
    localeFills: { 'zh-CN': { anchor: ['成都', '熊猫趴在「成」字的横上，火锅的红汤流过「都」字', '砖红'] } },
  },
  'destination-festival-poster': {
    type: 'image',
    photo: false,
    first: [],
    fills: { anchor: ['Kyoto', 'the autumn maple season', 'KYOTO · AUTUMN'] },
    localeFills: { 'zh-CN': { anchor: ['京都', '秋季红叶季', '京都·红叶'] } },
  },
  'photo-paper-diorama': {
    type: 'image',
    photo: true,
    image: 'pet.jpg',
    first: [],
    fills: { anchor: ['the dog', 'Sunday walks / smell like grass'] },
    localeFills: { 'zh-CN': { anchor: ['那只狗', '周日的散步 / 有青草的味道'] } },
  },
  'vehicle-speed-cutlist': {
    type: 'video',
    photo: true,
    image: 'vehicle.jpg',
    first: [],
    fills: { anchor: ['a driver in sunglasses, both hands on the wheel', 'a dry coastal highway at sunset, cliffs on one side and the sea on the other', 'a low sun ahead at the end of the road'] },
    localeFills: { 'zh-CN': { anchor: ['戴墨镜、双手握方向盘的司机', '日落时干燥的海边公路，一边是悬崖，一边是大海', '路尽头前方低垂的太阳'] } },
  },
  'sports-live-coverage': {
    type: 'video',
    photo: true,
    first: [],
    fills: {
      anchor: [
        'an obstacle course over a pool: a balance beam, a swinging bag, a foam wall',
        'the swinging bag',
        'she falls into the water with a big splash',
        'she climbs out soaked, laughing, and waves to the crowd',
      ],
    },
    localeFills: { 'zh-CN': { anchor: ['水池上的闯关赛道：平衡木、摆锤沙袋、泡沫墙', '摆过来的沙袋', '她掉进水里，水花四溅', '她浑身湿透地爬上岸，笑着向观众挥手'] } },
  },
  'fight-duel-one-take': {
    type: 'video',
    photo: false,
    inputs: { 'fighter-a': 'character.jpg', 'fighter-b': 'mini-tools/portrait.jpg' },
    first: [],
    fills: { anchor: ['a rain-soaked rooftop at night', 'kung fu kicks and palm strikes', 'the first fighter\'s spinning kick breaks through the second fighter\'s guard', 'a neon sign behind them'] },
  },
  'fight-exchange-short': {
    type: 'video',
    photo: false,
    inputs: { 'fighter-a': 'character.jpg', 'fighter-b': 'mini-tools/portrait.jpg' },
    first: [],
    fills: { anchor: ['an empty warehouse lit through high windows', 'the first fighter\'s elbow lands on the second fighter\'s shoulder'] },
  },
  'fight-duel-locked': {
    type: 'video',
    photo: false,
    inputs: { 'fighter-a': 'character.jpg', 'fighter-b': 'mini-tools/portrait.jpg' },
    first: ['sheet-a', 'sheet-b'],
    fills: { 'sheet-a': [], 'sheet-b': [], anchor: ['a rain-soaked rooftop at night', 'kung fu kicks and palm strikes', 'the first fighter\'s spinning kick breaks through the second fighter\'s guard', 'a neon sign behind them'] },
  },
  'hero-orbit-reveal': {
    type: 'video',
    photo: false,
    inputs: { hero: 'character.jpg' },
    first: ['keyframe'],
    frames: { 'first-frame': 'keyframe' },
    fills: { keyframe: ['a cracked street after an explosion', 'a photorealistic film still'], anchor: ['the hero\'s awakening after being knocked down'] },
  },
  'bullet-time-moment': {
    type: 'video',
    photo: false,
    inputs: { hero: 'character.jpg' },
    first: [],
    fills: { anchor: ['a car park at night in the rain', 'leaping over a car as sparks fly'] },
  },
  'impact-frame-hit': {
    type: 'video',
    photo: false,
    inputs: { 'fighter-a': 'character.jpg', 'fighter-b': 'mini-tools/portrait.jpg' },
    first: [],
    fills: { anchor: ['a dojo with paper screens', 'the first fighter\'s fist driving into the second fighter\'s stomach', 'the second fighter skids back across the floor and drops to one knee'] },
  },
  'reference-video-remix': {
    type: 'video',
    photo: false,
    inputs: { reference: 'mini-tools/driving.mp4', subject: 'character.jpg' },
    first: [],
    fills: { anchor: ['the subject does the same moves on a rooftop at sunset', 'the last move ends in a freeze as confetti falls'] },
  },
  'seamless-bridge': {
    type: 'video',
    photo: false,
    inputs: { 'clip-a': 'mini-tools/driving.mp4', 'clip-b': 'clip-ruined-street.mp4' },
    first: [],
    fills: { anchor: ['the white studio wall cracking and falling away to reveal the street behind it'] },
  },
  'extreme-sports-run': {
    type: 'video',
    photo: true,
    first: [],
    fills: {
      anchor: [
        'snowboarding off a kicker on a sunny mountain slope',
        'the board edge carving the snow, spray flying off each turn',
        'one grab of the board',
        'snow bursting out around the board',
      ],
    },
    localeFills: { 'zh-CN': { anchor: ['阳光下的雪山坡，单板滑雪冲上跳台', '板刃切进雪里，每次转弯扬起雪雾', '抓一次板', '雪从板边炸开'] } },
  },
  'pet-selfie-vlog': {
    type: 'video',
    photo: false,
    inputs: { pet: 'pet.jpg', person: 'character.jpg' },
    first: [],
    fills: { anchor: ['a sunny living room', 'jumps onto the sofa and sniffs the phone'] },
  },
  // inner#1811: the e-commerce ads, on the product photo and its colours made in the product (§9).
  'product-ad-15s': {
    type: 'video',
    photo: false,
    inputs: { product: 'product.jpg', person: 'character.jpg' },
    first: ['still'],
    fills: { still: ['a sunlit kitchen counter'], anchor: ['a hand sets the bottle down hard on the counter', 'a sunlit kitchen', 'keeps water ice-cold for 24 hours'] },
    localeFills: { 'zh-CN': { still: ['阳光充足的厨房台面'], anchor: ['一只手把水瓶重重放在台面上', '阳光充足的厨房', '24 小时保冷'] } },
  },
  'ugc-creator-review': {
    type: 'video',
    photo: false,
    inputs: { creator: 'character.jpg', product: 'product.jpg' },
    first: [],
    fills: { anchor: ['Okay, I did not expect this', 'how the bamboo cap clicks shut', 'It stayed cold all day', 'Honestly, I am keeping it'] },
    localeFills: { 'zh-CN': { anchor: ['说真的，我没想到会这样', '竹盖咔哒一声拧紧', '一整天都是冰的', '这个我留着自己用了'] } },
  },
  'product-hero-still': { type: 'image', photo: false, inputs: { product: 'product.jpg' }, first: [], fills: { anchor: ['a slab of pale travertine'] } },
  'product-hero-motion': {
    type: 'video',
    photo: false,
    inputs: { product: 'product.jpg' },
    first: ['still'],
    fills: { still: ['dark wet stone'], anchor: ['a band of light slides slowly across the bottle'] },
    frames: { 'first-frame': 'still' },
  },
  'product-turntable-360': {
    type: 'video',
    photo: false,
    // One photo stands in for all three angles: the fixtures hold no side or back view of the product.
    inputs: { front: 'product.jpg', side: 'product.jpg', back: 'product.jpg' },
    first: [],
    fills: { anchor: ['steady and smooth, for a premium bottle', 'the bamboo cap'] },
  },
  'product-particle-reveal': {
    type: 'video',
    photo: false,
    inputs: { product: 'product.jpg' },
    first: ['render'],
    fills: { render: [], anchor: ['cyan', 'its bamboo cap lifts off'] },
    frames: { 'first-frame': 'render' },
  },
  'product-hero-direct-i2v': { type: 'video', photo: true, image: 'product.jpg', first: [], fills: { anchor: ['cold mist curls off the bottle'] } },
  'product-state-change': {
    type: 'video',
    photo: false,
    inputs: { product: 'product.jpg' },
    first: ['before', 'after'],
    fills: { before: ['a white oak table'], after: ['with its bamboo cap off, lying beside it'], anchor: ['a hand unscrews the cap and sets it down beside the bottle', 'the same hand'] },
    frames: { 'first-frame': 'before', 'end-frame': 'after' },
  },
  'cartoon-gag': {
    type: 'video',
    photo: false,
    inputs: { character: 'character.jpg' },
    first: [],
    fills: { anchor: ['flat 2D cartoon with thick outlines', 'a tiny kitchen at breakfast', 'she tiptoes toward the last cookie', 'the jar snaps shut on her nose and her eyes pop out'] },
  },
  '3d-cartoon-short': {
    type: 'video',
    photo: false,
    first: ['design'],
    fills: {
      design: ['a small round hedgehog', 'a red knitted scarf'],
      anchor: ['an autumn orchard', 'the last apple on a high branch', 'the branch springs back and flings it into the leaves'],
    },
  },
  'stop-motion-short': {
    type: 'video',
    photo: false,
    inputs: { subject: 'object.jpg' },
    first: [],
    fills: { anchor: ['plasticine clay', 'it hops across a tabletop and climbs onto a teacup'] },
  },
  'anime-scene': {
    type: 'video',
    photo: false,
    first: ['scene'],
    fills: { scene: ['a hillside town at dusk after rain'], anchor: ['a slow push toward the town', 'clouds drifting, leaves stirring, a train passing far away'] },
    frames: { 'first-frame': 'scene' },
  },
  'anime-action-climax': {
    type: 'video',
    photo: false,
    inputs: { hero: 'character.jpg' },
    first: [],
    fills: { anchor: ['a ruined rooftop at night', 'a flaming sword slash'] },
  },
  'cinematic-15s-arc': {
    type: 'video',
    photo: false,
    inputs: { character: 'character.jpg' },
    first: [],
    fills: { anchor: ['a rain-wet station platform at night', 'to catch the last train before it leaves', 'they squeeze through the doors as they shut', 'teal-and-orange blockbuster'] },
  },
  'landscape-3-shot': { type: 'video', photo: false, first: [], fills: {}, shots: [['a misty fjord at dawn'], ['water running over dark stones'], []] },
  'epic-fantasy-scifi': {
    type: 'video',
    photo: false,
    inputs: { hero: 'character.jpg' },
    first: [],
    fills: {
      anchor: [
        'high fantasy',
        'a city of white towers on a cliff above a stormy sea',
        'the hero\'s raised hand pulls the sea upward into a wall of water that moves only while the hand stays raised',
        'raises the wall of water against an incoming fleet',
      ],
    },
  },
  'trailer-beat-3-shot': {
    type: 'video',
    photo: false,
    inputs: { hero: 'character.jpg' },
    first: [],
    fills: {},
    shots: [['a dusty frontier town under a red sky'], ['rides a motorbike through a wall of fire'], ['This ends tonight.']],
  },
  'transformation-6-shot': {
    type: 'video',
    photo: false,
    inputs: { subject: 'character.jpg' },
    first: [],
    fills: {},
    shots: [['a quiet forest clearing at dusk'], ['a dark shape bursting from the trees'], [], ['a figure of living flame'], [], []],
  },
  'long-form-acts': {
    type: 'video',
    photo: false,
    first: ['act-2', 'act-3'],
    fills: {
      anchor: ['a small café by a rainy window, warm lamps, soft film grain', 'rain on glass and quiet jazz', 'the café opens and steam rises from the first cup'],
      'act-2': ['a small café by a rainy window, warm lamps, soft film grain', 'rain on glass and quiet jazz', 'people come and go as the rain grows heavier'],
      'act-3': ['a small café by a rainy window, warm lamps, soft film grain', 'rain on glass and quiet jazz', 'evening falls, the lamps glow and the café empties'],
    },
  },
  'anime-opening-15s': {
    type: 'video',
    photo: false,
    inputs: { lead: 'character.jpg', second: 'mini-tools/portrait.jpg', third: 'pet.jpg' },
    first: [],
    fills: {},
    shots: [['a bright summer sky over a seaside town'], ['on a school rooftop'], ['runs and leaps across the rooftops'], [], ['the sunset sky']],
  },
  'storyboard-sheet-9': {
    type: 'image',
    photo: false,
    inputs: { character: 'character.jpg' },
    first: [],
    fills: {
      anchor: [
        '1 she wakes late, 2 grabs her bag, 3 runs down the stairs, 4 misses the bus, 5 borrows a bike, 6 races through the market, 7 skids round a corner, 8 arrives at the school gate, 9 the gate opens just in time',
      ],
    },
  },
  'comic-page': {
    type: 'image',
    photo: false,
    inputs: { character: 'character.jpg' },
    first: [],
    fills: {
      anchor: [
        'left to right, top to bottom',
        'black-and-white manga with screentone',
        '1 a wide shot of a rainy street, 2 she finds a soaked kitten, 3 close-up of the kitten\'s eyes, 4 she hides it in her coat, 5 she smiles at home with it',
      ],
    },
  },
  'comic-4koma': {
    type: 'image',
    photo: false,
    inputs: { character: 'character.jpg' },
    first: [],
    fills: {
      anchor: ['she proudly bakes her first cake', 'she carries it carefully to the table', 'the cat leaps onto the table', 'the cat sits in the cake looking pleased'],
    },
  },
  'storyboard-to-video': {
    type: 'video',
    photo: false,
    inputs: { character: 'character.jpg' },
    first: ['sheet'],
    fills: {
      sheet: ['1 she spots a kite in a tree, 2 climbs the trunk, 3 the branch bends, 4 she grabs the kite, 5 slides down, 6 runs off with it'],
      anchor: ['upbeat music and the sounds of each action'],
    },
  },
  // TEMPLATE_RUN_IMAGE names the comic page the run wires in.
  'comic-page-to-motion': {
    type: 'video',
    photo: true,
    first: [],
    fills: { anchor: ['left to right, top to bottom', 'rain falls, her hair lifts in the wind, the kitten blinks'] },
  },
  // TEMPLATE_RUN_IMAGE names the comic page the run wires in.
  'comic-panels-to-shots': {
    type: 'video',
    photo: true,
    first: [],
    fills: {},
    shots: [['rain starts to fall on the street'], ['she kneels and reaches for the kitten'], ['the kitten blinks slowly'], ['she smiles and hugs the kitten']],
  },
  'film-style-still': { type: 'image', photo: false, first: [], fills: { anchor: ['a lighthouse keeper standing in a quiet street at dusk'] } },
  'era-walkthrough-montage': {
    type: 'video',
    photo: false,
    inputs: { character: 'mini-tools/portrait.jpg' },
    first: ['silent', 'widescreen', 'nineties', 'today'],
    fills: {
      silent: ['a city street with a streetcar'],
      widescreen: ['a grand hotel staircase'],
      nineties: ['a neon-lit diner at night'],
      today: ['a glass tower lobby'],
      anchor: ['a piano rag, a lush orchestra, a guitar riff, a modern synth pulse'],
    },
  },
  'talking-presenter': {
    type: 'video',
    photo: false,
    inputs: { person: 'mini-tools/portrait.jpg' },
    first: ['portrait', 'voice'],
    fills: {
      portrait: ['a bright home office with a bookshelf'],
      voice: ['Hi, I am Mika. Here are three quick ways to keep your desk tidy, and the first one takes ten seconds.'],
      anchor: ['warm and confident, a slight smile at the end'],
    },
    frames: { 'character-image': 'portrait', 'driving-audio': 'voice' },
  },
  'talking-head-pitch': {
    type: 'video',
    photo: false,
    inputs: { person: 'mini-tools/portrait.jpg' },
    first: [],
    fills: { anchor: ['English', 'a sunlit café', 'This one changed my mornings', 'Try it for a week and see'] },
  },
  'two-speaker-talk': {
    type: 'video',
    photo: false,
    inputs: { 'left-person': 'character.jpg', 'right-person': 'mini-tools/portrait.jpg' },
    first: ['scene', 'left-voice', 'right-voice'],
    fills: {
      scene: ['a podcast desk with two microphones'],
      'left-voice': ['So, what got you into making videos?'],
      'right-voice': ['Honestly, I just wanted to show my friends what I cook.'],
      anchor: [],
    },
    frames: { 'character-image': 'scene', 'left-audio': 'left-voice', 'right-audio': 'right-voice' },
  },
  'talking-own-voice': {
    type: 'video',
    photo: false,
    inputs: { portrait: 'mini-tools/portrait.jpg', recording: 'voice.mp3' },
    first: [],
    fills: { anchor: [] },
  },
  'livestream-pitch': {
    type: 'video',
    photo: false,
    inputs: { host: 'mini-tools/portrait.jpg', product: 'product.jpg' },
    first: [],
    fills: { anchor: ['excited and fast', 'it keeps drinks cold for 24 hours and the bamboo cap never leaks'] },
    localeFills: { 'zh-CN': { anchor: ['兴奋、语速快', '24 小时保冷，竹盖拧紧一滴不漏'] } },
  },
  'hype-then-twist-ad': {
    type: 'video',
    photo: false,
    inputs: { product: 'product.jpg' },
    first: [],
    fills: { anchor: ['the plain bottle sits on a cluttered kitchen table under a bare bulb', 'a fridge hums'] },
    localeFills: { 'zh-CN': { anchor: ['朴素的水瓶摆在一张乱糟糟的厨房桌上，头顶一个裸灯泡', '冰箱嗡嗡响'] } },
  },
  'product-commercial-shotlist': {
    type: 'video',
    photo: false,
    inputs: { product: 'product.jpg' },
    first: [],
    fills: { anchor: ['cool, minimal, soft grey and steel', 'the bamboo cap lifts off'] },
    localeFills: { 'zh-CN': { anchor: ['冷调极简、柔和的灰色和金属', '竹盖缓缓抬起'] } },
  },
  'unboxing-ad': {
    type: 'video',
    photo: false,
    inputs: { product: 'product.jpg' },
    first: [],
    fills: { anchor: ['a matte black box with a gold ribbon', 'the bamboo cap and the printed label'] },
    localeFills: { 'zh-CN': { anchor: ['哑光黑盒子系着金色丝带', '竹盖和印刷标签'] } },
  },
  'variant-carousel-ad': {
    type: 'video',
    photo: false,
    inputs: { 'variant-1': 'product.jpg', 'variant-2': 'variant-2.jpg', 'variant-3': 'variant-3.jpg' },
    first: [],
    fills: { anchor: ['warm beige', 'a quick spin'] },
    localeFills: { 'zh-CN': { anchor: ['暖米色', '快速旋转'] } },
  },
  'phone-vlog-realism': {
    type: 'video',
    photo: true,
    first: [],
    fills: { anchor: ['getting ready in the morning, then grabbing a coffee', 'tying her shoes by the door; ordering at a coffee counter; walking out with the cup'] },
  },
  'retro-found-footage': { type: 'video', photo: false, first: [], fills: { anchor: ['a backyard birthday party at dusk', 'the cake slides off the table'] } },
  'time-freeze-rewind': { type: 'video', photo: true, first: [], fills: { anchor: ['a café terrace', 'a waiter trips and a tray of drinks flies into the air'] } },
  'bullet-time-mishap': { type: 'video', photo: false, first: [], fills: { anchor: ['a cat knocks a full glass of milk off the kitchen table'] } },
  'beat-sync-outfit-change': { type: 'video', photo: true, first: [], fills: { anchor: ['street wear, red carpet, astronaut, knight'] } },
  'pov-continuous-shot': {
    type: 'video',
    photo: false,
    first: [],
    fills: { anchor: ['through a night market to a lantern-lit temple gate', 'passes steaming food stalls and squeezes past a crowd', 'the temple gate glowing with lanterns'] },
  },
  'carried-object-transition': {
    type: 'video',
    photo: true,
    image: 'object.jpg',
    first: ['scene-a', 'scene-b'],
    fills: { 'scene-a': ['a sunny beach'], 'scene-b': ['a snowy mountain hut at night'], anchor: ['a hand tosses it up'] },
    frames: { 'first-frame': 'scene-a', 'end-frame': 'scene-b' },
  },
  'fisheye-clone-pov': { type: 'image', photo: true, first: [], fills: { anchor: ['a basketball court'] } },
  'flash-photo-dump-grid': { type: 'image', photo: true, first: [], fills: { anchor: ['a house party at night'] } },
  'game-ui-livestream': {
    type: 'video',
    photo: true,
    first: [],
    fills: { anchor: ['a stylised 3D action game', 'a boss fight in a ruined castle', 'a winning move and a burst of light'] },
  },
  'travel-city-walk': {
    type: 'video',
    photo: true,
    first: [],
    fills: {
      anchor: [
        'Lisbon', 'climbing a steep tiled street', 'riding the yellow tram', 'buying a pastry at a bakery',
        'crossing a square with a fountain', 'walking along the river',
      ],
    },
  },
  'scene-plate': {
    type: 'image',
    photo: false,
    first: [],
    fills: { anchor: ['a cramped hospital break room at night', 'a vending machine, a worn sofa and a window onto the corridor', 'a single flickering fluorescent tube above the sofa'] },
  },
  'drama-single-scene': {
    type: 'video',
    photo: false,
    inputs: { 'character-a': 'character.jpg', 'character-b': 'mini-tools/portrait.jpg' },
    first: ['scene'],
    fills: {
      scene: ['a small kitchen at dusk', 'a table with two chairs and a window over the sink', 'grey daylight from the window'],
      anchor: [
        'a delivery courier and her older brother; he has hidden that the family shop is closing',
        'the brother at the window, the courier in the doorway',
        'she holds up a closing notice she found on the shop door',
        'he turns, sees it and freezes',
        'he answers, then looks away',
        'English',
        'she: "When were you going to tell me?" He: "After the holidays."',
        'grey daylight from the window',
      ],
    },
  },
  'short-drama-reversal': {
    type: 'video',
    photo: false,
    inputs: { 'character-a': 'character.jpg', 'character-b': 'mini-tools/portrait.jpg' },
    first: [],
    fills: {
      anchor: [
        'a luxury car showroom',
        'a salesman sneers at a young delivery courier in a red jacket',
        'he blocks her way, mocks her backpack, then calls security',
        'she calmly takes out her phone and makes one call',
        'the manager rushes in and bows to her: she owns the company',
        'the salesman\'s smile freezes and drains away',
        'bright showroom spotlights',
      ],
    },
  },
  'emotional-dialogue-timeline': {
    type: 'video',
    photo: false,
    inputs: { character: 'character.jpg' },
    first: ['line'],
    fills: {
      line: ['I waited for you. Every single night, I waited.'],
      anchor: ['she has just learned her brother is leaving for good', 'her chin trembles and her breath catches', 'a forced small smile as she speaks', 'a dim kitchen lit by one warm lamp'],
    },
  },
  'horror-suspense': {
    type: 'video',
    photo: false,
    inputs: { character: 'character.jpg' },
    first: [],
    fills: {
      anchor: [
        'an old apartment hallway at night',
        'she walks home down the hallway, keys in hand',
        'a door at the end of the hall that was shut now stands open a crack',
        'the hallway light flickers out, and when it comes back a still, pale figure stands in the doorway',
        'a single buzzing ceiling bulb',
      ],
    },
  },
  'short-drama-episode': {
    type: 'video',
    photo: false,
    inputs: { character: 'character.jpg' },
    texts: {
      script: [
        'Title: The Closing Sign',
        'Characters: Mia, a delivery courier in a red jacket; Leo, her older brother',
        'Place and light: their family noodle shop after closing, lit by one warm lamp over the counter',
        'Scene 1: Mia comes in with her delivery bag and finds a closing notice on the counter. Mia: "What is this?"',
        'Scene 2: Leo admits the shop closes next month. Leo: "I didn\'t want you to worry."',
        'Scene 3: Mia puts down her bag and sits beside him. Mia: "Then we fight for it together."',
      ].join('\n'),
    },
    first: ['cast'],
    then: ['scene-2', 'scene-3'],
    fills: { cast: [], anchor: [] },
  },
  'twist-comedy-skit': {
    type: 'video',
    photo: true,
    first: [],
    fills: {
      anchor: [
        'the burglar was the dog all along', 'a fridge door stands open at midnight', 'a burglar is stealing food',
        'the dog wipes its mouth and looks away',
      ],
    },
  },
  'vertical-15s-quick-tip': {
    type: 'video',
    photo: true,
    image: 'object.jpg',
    first: [],
    fills: {},
    shots: [['the mug spotless and shining inside, the coffee stain gone'], ['a spoon of baking soda into the wet mug'], ['scrubbing the stain and the rim with a damp sponge'], ['rinsing it under the tap'], []],
  },
  'song-with-lyrics': {
    type: 'audio',
    photo: false,
    first: [],
    texts: {
      lyrics: [
        '[Verse]',
        'Streetlights hum your name tonight',
        'I walk the long way home',
        '',
        '[Chorus]',
        'Stay, stay, just one more song',
        'Stay till the morning comes',
        '',
        '[Verse]',
        'Your jacket\'s still on my chair',
        'Your voice is still in the room',
        '',
        '[Chorus]',
        'Stay, stay, just one more song',
        'Stay till the morning comes',
      ].join('\n'),
    },
    fills: { anchor: ['dreamy indie pop', '96 BPM', 'A minor', 'clean electric guitar, soft synth pads and live drums', 'a breathy female lead'] },
  },
  'mv-style-sheet': {
    type: 'image',
    photo: false,
    first: [],
    fills: { anchor: ['bittersweet and restless, late-night city pop', 'neon light in the rain, wet asphalt, 1980s Tokyo'] },
  },
  'mv-performer-sheet': {
    type: 'image',
    photo: false,
    inputs: { performer: 'mini-tools/portrait.jpg' },
    first: ['style'],
    fills: {
      style: ['bittersweet and restless, late-night city pop', 'neon light in the rain, wet asphalt, 1980s Tokyo'],
      anchor: ['a long black vinyl coat over a white shirt, silver rings'],
    },
  },
  'beat-synced-music-clip': {
    type: 'video',
    photo: false,
    inputs: { song: 'music/song-15s.mp3', performer: 'mini-tools/portrait.jpg' },
    first: [],
    fills: { anchor: ['a rooftop at dusk as the city lights come on', 'dances alone, then turns to the camera when the chorus hits'] },
  },
  'music-first-mv': {
    type: 'video',
    photo: false,
    inputs: { performer: 'mini-tools/portrait.jpg' },
    first: ['music'],
    fills: {
      music: ['bright synth-pop at 120 BPM'],
      anchor: [`${CUT_MENTION}anchor`, 'an empty bowling alley lit in pink and blue', 'dances down the lane, then freezes on the hit'],
    },
    cuts: { from: 'music', pieces: [{ into: 'anchor', start: 10, end: 25 }] },
  },
  'mv-chorus-performance': {
    type: 'video',
    photo: false,
    inputs: { performer: 'mini-tools/portrait.jpg', chorus: 'music/song-15s.mp3' },
    first: ['look'],
    fills: {
      look: ['a smoky jazz club lit by one warm spotlight, deep red and gold', 'a black velvet suit'],
      anchor: ['eyes closed on the long notes, swaying gently, one hand on the microphone'],
    },
    frames: { 'character-image': 'look' },
  },
  'mv-full': {
    type: 'image',
    photo: false,
    inputs: { performer: 'mini-tools/portrait.jpg' },
    first: ['style'],
    then: ['section-1', 'section-2'],
    fills: {
      style: ['bittersweet and restless, late-night city pop', 'neon light in the rain, wet asphalt, 1980s Tokyo'],
      anchor: ['a long black vinyl coat over a white shirt, silver rings'],
      'section-1': [`${CUT_MENTION}section-1`, 'the first verse', 'the singer walks alone through a night market, glancing at the camera', 'a slow tracking shot alongside them'],
      'section-2': [`${CUT_MENTION}section-2`, 'the chorus', 'the singer stands in the rain on a crossing as the lights blur around them', 'a slow orbit around them'],
    },
    cuts: { from: 'song', file: 'music/song-30s.mp3', pieces: [{ into: 'section-1', start: 0, end: 15 }, { into: 'section-2', start: 15, end: 30 }] },
  },
  'comic-drama-cast-sheet': {
    type: 'image',
    photo: false,
    inputs: { lead: 'mini-tools/portrait.jpg', partner: 'character.jpg' },
    first: [],
    fills: {
      anchor: [
        'Chinese 2D donghua, clean ink lines, soft cel shading, muted pastel colours',
        'Lin Xia, 19, a stubborn apprentice swordswoman in a white and teal robe',
        'Shen Mo, 22, a cold young sect master in black',
      ],
    },
  },
  'comic-drama-episode': {
    type: 'video',
    photo: false,
    inputs: { cast: 'comic-drama/cast-sheet.jpg' },
    texts: {
      script: [
        'Episode: Episode 1: The Sealed Scroll',
        'Cast: Lin Xia, a stubborn apprentice; Shen Mo, the cold sect master',
        'Place and light: a mountain library at night, lit by paper lanterns',
        'Scene 1, the hook: Lin Xia pulls a glowing scroll from a sealed shelf. Shen Mo: "Put it down."',
        'Scene 2, the turn: The scroll shows Lin Xia\'s own face. Lin Xia: "Why am I in here?"',
        'Scene 3, the cliffhanger: Shen Mo draws his sword on her. Shen Mo: "Because you died here a hundred years ago."',
      ].join('\n'),
    },
    first: [],
    then: ['scene-2', 'scene-3'],
    fills: { anchor: [] },
  },
  'narrated-motion-comic': {
    type: 'video',
    photo: false,
    inputs: { cast: 'comic-drama/cast-sheet.jpg' },
    first: ['panels', 'narration'],
    fills: {
      panels: [
        'a wide shot of an empty night market in the rain, Lin Xia alone under a paper umbrella',
        'a close-up of her hand closing on a stolen jade token',
        'Shen Mo watching her from a rooftop, his face half in shadow',
        'her eyes widening as the token begins to glow',
      ],
      narration: ['That night the market was empty. She had stolen the one thing she was told never to touch. Someone had seen her. And the token had begun to wake.'],
      anchor: [],
    },
  },
  'comic-drama-voice-line': {
    type: 'video',
    photo: false,
    inputs: { character: 'comic-drama/character.jpg' },
    first: ['sample', 'line'],
    picks: { line: { slot: 'ref-audio', from: 'sample' } },
    fills: {
      sample: ['I told you once already. This mountain does not forgive the curious. Every lantern you passed tonight was lit for someone who never came back. Turn around and walk down slowly. Forget the library, forget the scroll, and forget my name.'],
      line: ['You should not have come back here.'],
      anchor: [],
    },
    frames: { 'driving-audio': 'line' },
  },
  'underscore-bgm': {
    type: 'audio',
    photo: false,
    first: [],
    fills: { anchor: ['一段 40 秒的咖啡店产品讲解', '40 秒', 'lo-fi 爵士', '85 BPM', 'F 大调', '电钢琴、柔和的贝斯和刷子鼓', '开头轻，中段稍微推起来，结尾收住'] },
  },
  'ambience-sfx-bed': {
    type: 'audio',
    photo: false,
    first: [],
    fills: { anchor: ['老城区下雨的夜晚街道', '雨打在石板路上、远处低低的车流', '远处一扇门关上、近处有人踩水走过'] },
  },
  'voice-line': { type: 'audio', photo: false, first: [], fills: { anchor: ['欢迎来到我们的小店。今天，新烤的面包刚刚出炉。'] } },
  'two-voice-dialogue': {
    type: 'audio',
    photo: false,
    first: [],
    fills: { anchor: ['你今天怎么来得这么早？', '想赶在人多之前，买到第一炉面包。', '那你运气好，刚好出炉。'] },
  },
  'voice-from-descriptor': { type: 'audio', photo: false, first: [], fills: { anchor: ['今晚的星星特别亮，我们一起去山顶看看吧。'] } },
  'section-mapped-score': {
    type: 'audio',
    photo: false,
    first: ['body', 'reveal', 'outro'],
    fills: {
      anchor: [...SECTION_FILM, '15 秒'],
      body: [...SECTION_SHARED, '60 秒'],
      reveal: [...SECTION_SHARED, '25 秒'],
      outro: [...SECTION_SHARED, '15 秒'],
    },
  },
  'song-cover': { type: 'audio', photo: false, song: true, first: [], fills: { anchor: ['指弹吉他伴奏、轻声演唱的慢板民谣'] } },
  'voice-clone-line': { type: 'audio', photo: false, media: VOICE_SAMPLE, first: [], fills: { anchor: ['今天的风很轻，我们沿着河边慢慢走吧。'] } },
  'score-for-my-video': { type: 'audio', photo: false, media: 'mini-tools/driving.mp4', first: [], fills: { anchor: ['带轻打击乐的温暖原声民谣'] } },
  'music-mood-from-image': { type: 'audio', photo: true, image: 'pet.jpg', first: [], fills: { anchor: ['慢、梦幻'] } },
  'clip-ambience-foley': {
    type: 'video',
    photo: false,
    first: [],
    after: [{ key: 'foley', slot: 'sound-video' }],
    fills: {
      anchor: ['厨师在木砧板上切黄瓜', '刀起落切下第一片', '把切好的片推到一边，再切两刀', '缓慢推近', '左边的窗户'],
      foley: ['刀落在砧板上的清脆声、黄瓜片滑开的声音、远处厨房轻微的环境声'],
    },
  },
};

/**
 * The styles a run of a template goes through: none for an unstyled one; TEMPLATE_RUN_STYLE's, or the set's first.
 * @param id - The template.
 * @returns The styles, or one undefined for an unstyled template.
 */
function stylesOf(id: string): (string | undefined)[] {
  const set = templateStylesOf(GENERATION_TEMPLATES.find((one) => one.id === id) ?? { styles: undefined });
  if (set === undefined) return [undefined];
  const asked = process.env.TEMPLATE_RUN_STYLE;
  if (asked === 'all') return set.styles.map((one) => one.id);
  if (asked !== undefined && asked !== '') return asked.split(',');
  return [set.styles[0]?.id];
}

if (AGENT_ASK === undefined) for (const id of process.env.TEMPLATE_RUN_ONLY ? [process.env.TEMPLATE_RUN_ONLY] : Object.keys(RUNS)) for (const style of stylesOf(id)) for (let n = 1; n <= REPEAT; n += 1) {
  const tag = style === undefined ? id : `${id}-${style}`;
  test(`${tag} ${n} @needs-model`, async () => {
    test.setTimeout(3_600_000);
    const run = RUNS[id];
    if (run === undefined) throw new Error(`no run settings for ${id}`);
    // The words for the braces in the run's interface language, when the run gives some.
    const fills = (LOCALE === undefined ? undefined : run.localeFills?.[LOCALE]) ?? run.fills;
    // The picture is dropped first: dropped onto an empty node, it would upload into that node instead.
    const photo = run.photo ? await dropMedia(run.image === undefined ? CHARACTER : join(FIXTURES, run.image)) : undefined;
    // Each input's picture, in the order the template declares its inputs, so the panel matches them in turn.
    const declared = GENERATION_TEMPLATES.find((template) => template.id === id)?.inputs ?? [];
    const pictures: string[] = [];
    for (const input of declared) {
      const file = run.inputs?.[input.key];
      if (file === undefined || LEAVE_EMPTY.has(input.key)) continue;
      pictures.push(await dropMedia(join(FIXTURES, file)));
    }
    const media = run.media === undefined ? undefined : mediaOf(run.media);
    const material = media === undefined ? undefined : await dropMedia(media.file, media.bytes);
    const song = run.song === true ? await generateSong() : undefined;
    const anchor = crypto.randomUUID();
    await seedNode(page, { projectId, spaceId }, anchor, run.type, 600, { name: `${run.type}-run`, state: 'idle' });
    // Wired in before the template is picked, so it lands in the template's slot.
    for (const wired of [photo, ...pictures, material, song]) if (wired !== undefined) await wire(page, { projectId, spaceId }, wired, anchor);
    await openPanel(anchor);
    await applyTemplate(id, style);
    for (const [key, words] of Object.entries(run.texts ?? {})) await writeText(id, key, words);
    if (run.cuts?.file !== undefined) {
      for (const piece of run.cuts.pieces) {
        const cut = `${OUT}/${tag}-song-${String(piece.start)}-${String(piece.end)}-${LABEL}-${n}.mp3`;
        execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', String(piece.start), '-to', String(piece.end), '-i', join(FIXTURES, run.cuts.file), cut]);
        const clip = await dropMedia(cut);
        await wire(page, { projectId, spaceId }, clip, piece.into === 'anchor' ? anchor : await keyed(piece.into));
        cutClips.set(piece.into, clip);
      }
    }
    /**
     * Each text node's first line must reach the last request, in its prompt or its lyrics box (inner#1824, inner#1826).
     */
    const textsSent = (): void => {
      const sent = bodies[bodies.length - 1] ?? '';
      for (const words of Object.values(run.texts ?? {})) expect(sent).toContain(JSON.stringify(words.split('\n')[0] ?? '').slice(1, -1));
    };
    for (const key of run.first) {
      const node = await keyed(key);
      await openPanel(node);
      const pick = run.picks?.[key];
      if (pick !== undefined) await pickIntoAudioSlot(pick.slot, await keyed(pick.from));
      await fillBraces(fills[key] ?? []);
      const prompt = await promptText();
      assertDraftSent(`canvas.template.${id}.node.${key}.prompt`, prompt);
      assertStyleSent(id, key, style, prompt);
      const kind = ((await graph()).nodes.find((one) => one.id === node)?.type ?? 'image') as Kind;
      const url = await generate(node, kind);
      expect(url).toMatch(/^https?:/);
      const sentPrompt = requests[requests.length - 1] ?? '';
      record({ template: id, node: key, label: LABEL, n, empty: [...LEAVE_EMPTY], result: { prompt, sent: sentPrompt, url } });
      expectOptionalParagraphs(id, key, sentPrompt);
      await save(url, `${tag}-${key}-${LABEL}-${n}.${EXTENSION[kind]}`);
      if (run.cuts?.from === key) {
        for (const piece of run.cuts.pieces) {
          const cut = `${OUT}/${tag}-${key}-${String(piece.start)}-${String(piece.end)}-${LABEL}-${n}.mp3`;
          execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', String(piece.start), '-to', String(piece.end), '-i', `${OUT}/${tag}-${key}-${LABEL}-${n}.${EXTENSION[kind]}`, cut]);
          const clip = await dropMedia(cut);
          await wire(page, { projectId, spaceId }, clip, piece.into === 'anchor' ? anchor : await keyed(piece.into));
          cutClips.set(piece.into, clip);
        }
      }
    }
    await openPanel(anchor);
    for (const [slot, key] of Object.entries(run.frames ?? {})) await pickIntoFrame(slot as VideoSlotId, await keyed(key));
    let prompt = '';
    const registered = GENERATION_TEMPLATES.find((template) => template.id === id);
    if (registered === undefined) throw new Error(`no template "${id}" in the registry`);
    const anchorNode = templateAnchor(registered);
    if (anchorNode.lines !== undefined) {
      // A dialogue: one line per turn, each for the template's speaker, its blank filled in order.
      await fillBraces(fills.anchor ?? []);
      const names = ((anchorNode.params.speakers ?? []) as { speaker: string }[]).map((one) => one.speaker);
      const shown = await dialogueLines();
      expect(shown.map((line) => line.speaker)).toEqual(anchorNode.lines.map((line) => names[line.speaker - 1]));
      for (const [i, line] of shown.entries()) assertDraftSent(`canvas.template.${id}.line.${String(i + 1)}`, line.text);
      prompt = shown.map((line) => `${line.speaker}: ${line.text}`).join('\n');
    } else if ((await page.getByTestId('generate-prompt-not-used').count()) > 0) {
      // The anchor's model takes no prompt (inner#2090): there are no braces to fill and nothing is sent.
      prompt = '';
    } else if (run.shots === undefined) {
      await fillBraces(fills.anchor ?? []);
      prompt = await promptText();
      assertDraftSent(`canvas.template.${id}.prompt`, prompt);
      assertStyleSent(id, registered.anchor, style, prompt);
    } else {
      const shown: string[] = [];
      for (const [i, values] of run.shots.entries()) {
        const editorId = `generate-storyboard-shot-${String(i + 1)}-editor`;
        // Opened before it is read too: a folded shot's box is hidden, and its text then loses the line breaks.
        await openShot(i + 1);
        if (values.length > 0) await fillBraces(values, editorId);
        const text = await promptText(editorId);
        assertDraftSent(`canvas.template.${id}.shot.${String(i + 1)}`, text);
        shown.push(text);
      }
      prompt = shown.join('\n');
    }
    const url = await generate(anchor, run.type);
    expect(url).toMatch(/^https?:/);
    const sentPrompt = requests[requests.length - 1] ?? '';
    record({ template: id, style, label: LABEL, n, empty: [...LEAVE_EMPTY], result: { prompt, sent: sentPrompt, url } });
    expectOptionalParagraphs(id, registered.anchor, sentPrompt);
    textsSent();
    await save(url, `${tag}-${LABEL}-${n}.${EXTENSION[run.type]}`);
    for (const key of run.then ?? []) {
      const node = await keyed(key);
      await openPanel(node);
      await fillBraces(fills[key] ?? []);
      const shown = await promptText();
      assertDraftSent(`canvas.template.${id}.node.${key}.prompt`, shown);
      const kind = ((await graph()).nodes.find((one) => one.id === node)?.type ?? 'video') as Kind;
      const result = await generate(node, kind);
      expect(result).toMatch(/^https?:/);
      const sent = requests[requests.length - 1] ?? '';
      record({ template: id, node: key, label: LABEL, n, result: { prompt: shown, sent, url: result } });
      textsSent();
      await save(result, `${tag}-${key}-${LABEL}-${n}.${EXTENSION[kind]}`);
    }
    for (const { key, slot } of run.after ?? []) {
      const node = await keyed(key);
      await openPanel(node);
      await pickIntoAudioSlot(slot, anchor);
      await fillBraces(fills[key] ?? []);
      const shown = await promptText();
      assertDraftSent(`canvas.template.${id}.node.${key}.prompt`, shown);
      const kind = ((await graph()).nodes.find((one) => one.id === node)?.type ?? 'audio') as Kind;
      const result = await generate(node, kind);
      expect(result).toMatch(/^https?:/);
      record({ template: id, node: key, label: LABEL, n, result: { prompt: shown, url: result } });
      await save(result, `${id}-${key}-${LABEL}-${n}.${EXTENSION[kind]}`);
    }
  });
}
