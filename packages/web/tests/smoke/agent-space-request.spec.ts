// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Agent reads Spaces, in a browser (inner#1552, inner#2258).
 *
 * The sends are answered here with runs written the way the server writes
 * them (`helpers/fake-run.ts`), so a read is reached without a model. The
 * page reads by itself, with no card to answer: each Space asked for -- ones
 * whose tab is closed over a socket of the read's own -- is read and sent
 * back, and the tabs stay as they were. A read still waiting when the Project
 * page opens again is read and answered then. That the server takes the
 * answer once and hands the content to the model is checked in its
 * integration tests.
 */
import { expect, type Page, type Route } from 'playwright/test';
import { test } from '../helpers/slot';
import { startNewConversation } from '../helpers/conversation';
import { answerRuns, type RunFrames } from '../helpers/fake-run';
import { openSmokeProject } from '../helpers/project';
import { CANVAS_SPACE, liveModuleUrl } from '../helpers/live-module';
import { createSpace, deleteSpace, DOCUMENT_EDITOR, visibleSpace } from '../helpers/space';
import { timelineClipIds } from '../helpers/timeline-media';
import { projectIdOf } from '../helpers/tab-restore';

/** One request body the panel sent. */
type Sent = Record<string, unknown>;

/** Builds the run a send opens from what it sent. */
type Answer = (sent: Sent) => RunFrames;

let page: Page;
const created: string[] = [];

test.beforeEach(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await openSmokeProject(page);
});

test.afterEach(async () => {
  for (const id of created.splice(0)) await deleteSpace(page, id);
  await page.close();
});

/**
 * Make a Space for this case, removed when it ends.
 * @param kind - Its type.
 * @param label - What its name starts with.
 * @returns Its id and name.
 */
async function makeSpace(kind: 'document' | 'canvas' | 'timeline', label: string): Promise<{ id: string; name: string }> {
  const name = `${label}-${String(Date.now())}`;
  const id = await createSpace(page, kind, name);
  created.push(id);
  return { id, name };
}

/**
 * A run the way the server writes one, after its heartbeat.
 * @param chunks - What follows the opening.
 * @returns The run's frames.
 */
function run(chunks: object[]): RunFrames {
  return [{ type: 'data-conversation-titled', data: { title: 'space request' } }, ...chunks];
}

/** The reason the served turn gives. */
const REASON = 'To see what you have written so far.';

/**
 * A turn that stops at a request to look at these Spaces.
 * @param spaces - The Spaces asked for, as the tool names them.
 * @returns The run's frames.
 */
function asks(spaces: object[]): RunFrames {
  return run([
    { type: 'start', messageId: 'm-reply' },
    { type: 'start-step' },
    { type: 'text-start', id: 't0' },
    { type: 'text-delta', id: 't0', delta: 'Let me look first.' },
    { type: 'text-end', id: 't0' },
    { type: 'tool-input-available', toolCallId: 'req-1', toolName: 'request_space_content', input: { reason: REASON, spaces } },
    { type: 'finish-step' },
    { type: 'data-ask-awaiting', data: { toolCallId: 'req-1' } },
    { type: 'finish' },
  ]);
}

/**
 * The turn going on after the page answered: the read's answer, which the
 * fake stores on the call in the history it serves as the server does, then
 * what the turn says next in a reply of its own.
 * @param output - What the card is settled with.
 * @returns The run's frames.
 */
function resumes(output: object): RunFrames {
  return run([
    { type: 'tool-output-available', toolCallId: 'req-1', output },
    { type: 'start', messageId: 'm-reply-resumed' },
    { type: 'start-step' },
    { type: 'text-start', id: 't1' },
    { type: 'text-delta', id: 't1', delta: 'Thanks, carrying on.' },
    { type: 'text-end', id: 't1' },
    { type: 'finish-step' },
    { type: 'finish' },
  ]);
}

/**
 * The resumed turn for what the page read: the summary the server keeps on
 * the call is each Space without its content.
 * @param sent - The answer's request.
 * @returns The run's frames.
 */
const settle: Answer = (sent) => {
  const answer = sent.shared_spaces as { spaces?: Array<Record<string, unknown>> };
  const spaces = (answer.spaces ?? []).map(({ id, name, kind, part, state }) => ({ id, name, kind, part, state }));
  return resumes({ spaces });
};

/**
 * Answer the sends in order, and keep what each one sent.
 * @param answers - The run for each send, in order.
 * @returns What each send carried.
 */
async function serve(answers: Answer[]): Promise<Sent[]> {
  const { bodies } = await answerRuns(page, (body, index) => answers[index]?.(body) ?? run([{ type: 'finish' }]));
  return bodies;
}

/** Say something in a new conversation and wait until the reply has asked to read. */
async function askToRead(): Promise<void> {
  await startNewConversation(page);
  const composer = page.getByTestId('chat-composer-box');
  await composer.fill('What do my other Spaces say?');
  await composer.press('Enter');
  await expect(page.getByText('Let me look first.')).toBeVisible({ timeout: 20_000 });
}

/**
 * The ids of the tabs on the strip.
 * @returns Them, in order.
 */
async function tabIds(): Promise<string[]> {
  return page.locator('[data-testid^="space-tab-name-"]').evaluateAll((els) =>
    els.map((el) => (el.getAttribute('data-testid') ?? '').replace('space-tab-name-', '')),
  );
}

/**
 * Close a Space's tab, so this tab holds its document no longer.
 * @param id - The Space.
 */
async function closeTab(id: string): Promise<void> {
  await page.getByTestId(`space-tab-${id}`).hover();
  await page.getByTestId(`space-tab-close-${id}`).click();
  await expect(page.getByTestId(`space-tab-name-${id}`)).toHaveCount(0);
}

test('reads a document and a canvas whose tabs are closed, with no card, and sends what they hold', async () => {
  const words = `Request smoke words ${String(Date.now())}`;
  const nodeName = `request-smoke-node-${String(Date.now())}`;

  const doc = await makeSpace('document', 'req-allow-doc');
  await page.locator(DOCUMENT_EDITOR).click();
  await page.keyboard.type(words);
  await expect(page.locator(DOCUMENT_EDITOR)).toContainText(words);

  const canvas = await makeSpace('canvas', 'req-allow-canvas');
  const canvasAt = await liveModuleUrl(page, CANVAS_SPACE);
  await page.evaluate(
    async ([pid, sid, url, name]) => {
      const mod = (await import(/* @vite-ignore */ url)) as { addNode: (p: string, s: string, n: unknown) => void };
      mod.addNode(pid, sid, {
        id: 'request-smoke-node',
        type: 'text',
        position: { x: 0, y: 0 },
        data: { name, createdAt: Date.now(), createdBy: 'smoke', locked: false, attachments: [] },
      });
    },
    [projectIdOf(page.url()), canvas.id, canvasAt, nodeName] as const,
  );
  await expect(page.locator('.react-flow__node[data-id="request-smoke-node"]')).toBeVisible({ timeout: 15_000 });

  // A third Space in front; the two asked for are closed, so the read has to
  // connect to them itself.
  await makeSpace('document', 'req-allow-front');
  await closeTab(doc.id);
  await closeTab(canvas.id);

  const sockets: string[] = [];
  page.on('websocket', (ws) => sockets.push(ws.url()));
  const tabsBefore = await tabIds();
  const sent = await serve([() => asks([{ id: doc.id }, { id: canvas.id }]), settle]);
  await askToRead();

  await expect.poll(() => sent.length, { timeout: 30_000 }).toBe(2);
  const answer = sent[1]!;
  expect(answer.message ?? '').toBe('');
  expect(answer.shared_spaces).toMatchObject({ toolCallId: 'req-1' });
  const shared = (answer.shared_spaces as { spaces: Array<Record<string, unknown>> }).spaces;
  expect(shared.map((s) => [s.id, s.kind, s.state])).toEqual([
    [doc.id, 'document', 'read'],
    [canvas.id, 'canvas', 'read'],
  ]);
  expect(shared[0]!.content).toContain(words);
  expect(shared[1]!.content).toContain(nodeName);
  // Neither was held by this tab, so the read opened a connection of its own.
  expect(sockets.length).toBeGreaterThanOrEqual(1);

  await expect(page.getByText('Thanks, carrying on.')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('space-request-card')).toHaveCount(0);
  await expect(page.getByTestId('space-request-allow')).toHaveCount(0);
  // Reading opened no tab and closed none.
  expect(await tabIds()).toEqual(tabsBefore);
});

test('a read still waiting when the Project page opens again is read and answered then', async () => {
  const doc = await makeSpace('document', 'req-reload-doc');
  const input = { reason: REASON, spaces: [{ id: doc.id }] };
  const sent = await serve([() => asks(input.spaces), settle]);
  // The first page's answer is turned away, as a page closed before it could
  // send what it read: the answer the reload makes is the one this case
  // waits for. Routed after the fake, so it is asked first.
  let holding = true;
  let held = 0;
  await page.route('**/chat/message', (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown> | null;
    if (!holding || body === null || !('shared_spaces' in body)) return route.fallback();
    held += 1;
    return route.abort();
  });
  await askToRead();
  await expect.poll(() => held, { timeout: 30_000 }).toBeGreaterThan(0);
  const conversationId = sent[0]!.conversation_id as string;

  // The served turn never reached the server, so the stored conversation is
  // given the rows the server keeps for a turn stopped at the read, and the
  // running list names it as waiting there.
  const ts = new Date().toISOString();
  const stored = [
    { id: 'u-1', role: 'user', parts: [{ type: 'text', text: 'What do my other Spaces say?' }], metadata: { turnIndex: 0, ts } },
    {
      id: 'm-reply',
      role: 'assistant',
      metadata: { turnIndex: 0, ts },
      parts: [
        { type: 'step-start' },
        { type: 'text', text: 'Let me look first.', state: 'done' },
        { type: 'tool-request_space_content', toolCallId: 'req-1', state: 'input-available', input },
        { type: 'data-ask-awaiting', data: { toolCallId: 'req-1' } },
      ],
    },
  ];
  /**
   * Answer with the stored conversation when it is this case's.
   * @param route - The request.
   * @param pick - Where the conversation and its messages are in the answer.
   */
  const withStored = async (route: Route, pick: (json: Record<string, unknown>) => Record<string, unknown>): Promise<void> => {
    const real = await route.fetch();
    const json = (await real.json()) as Record<string, unknown>;
    const held = pick(json);
    if ((held.conversation as { id?: string } | undefined)?.id === conversationId) held.messages = answeredOnceSent();
    await route.fulfill({ response: real, json });
  };
  /**
   * The stored rows, with the read settled once its answer was sent, as the
   * server stores an answer.
   * @returns The rows.
   */
  const answeredOnceSent = (): unknown[] => {
    if (sent.length < 2) return stored;
    const [user, reply] = stored;
    const parts = reply!.parts
      .filter((p) => p.type !== 'data-ask-awaiting')
      .map((p) => (p.type === 'tool-request_space_content' ? { ...p, state: 'output-available', output: { spaces: [{ id: doc.id, state: 'read' }] } } : p));
    return [user!, { ...reply!, parts }];
  };
  await page.route('**/chat/open', (route) => withStored(route, (json) => (json.data as { current: Record<string, unknown> }).current));
  await page.route(`**/chat/conversations/${conversationId}`, (route) => withStored(route, (json) => json.data as Record<string, unknown>));
  await page.route('**/chat/agent-status?*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: { running_ids: [], awaiting_ids: [], unread_ids: [], awaiting_read_ids: sent.length < 2 ? [conversationId] : [] } }),
    }),
  );

  holding = false;
  await page.reload();
  await expect.poll(() => sent.length, { timeout: 30_000 }).toBe(2);
  expect(sent[1]).toMatchObject({ conversation_id: conversationId, shared_spaces: { toolCallId: 'req-1' } });
  const shared = (sent[1]!.shared_spaces as { spaces: Array<Record<string, unknown>> }).spaces;
  expect(shared.map((one) => [one.id, one.state])).toEqual([[doc.id, 'read']]);
  await expect(page.getByTestId('space-request-card')).toHaveCount(0);
});

/**
 * Add a text clip at the playhead of the open Timeline and give it these words; it is left selected.
 * @param words - What it says.
 * @returns Its id.
 */
async function addTimelineText(words: string): Promise<string> {
  const outlet = visibleSpace(page);
  const before = await timelineClipIds(page);
  await outlet.getByTestId('timeline-add-text').click();
  await expect.poll(async () => (await timelineClipIds(page)).filter((id) => !before.includes(id)).length).toBe(1);
  const clipId = (await timelineClipIds(page)).find((id) => !before.includes(id))!;
  const body = outlet.getByTestId('timeline-clip-text-body');
  await expect(body).toBeFocused();
  await body.fill(words);
  await body.blur();
  await expect(outlet.getByTestId(`timeline-clip-${clipId}`)).toContainText(words);
  return clipId;
}

/**
 * The read Space an answer sent, and its content parsed.
 * @param sent - The answer's request.
 * @returns The Space and its content.
 */
function readTimelineOf(sent: Sent): { space: Record<string, unknown>; content: { tracks: Array<{ clips: Array<Record<string, unknown>> }> } } {
  const space = (sent.shared_spaces as { spaces: Array<Record<string, unknown>> }).spaces[0]!;
  return { space, content: JSON.parse(String(space.content)) as { tracks: Array<{ clips: Array<Record<string, unknown>> }> } };
}

test('reads the open Timeline, and each message says where the user is on it (inner#1451)', async () => {
  const words = `Timeline smoke words ${String(Date.now())}`;
  const timeline = await makeSpace('timeline', 'req-timeline');
  const clipId = await addTimelineText(words);

  const sent = await serve([() => asks([{ id: timeline.id }]), settle]);
  await askToRead();
  await expect.poll(() => sent.length, { timeout: 30_000 }).toBe(2);

  expect(sent[0]!.current_space_id).toBe(timeline.id);
  expect(sent[0]!.timeline_view).toMatchObject({ playhead_seconds: 0, selected_clip: { id: clipId, kind: 'text', name: words } });
  const { space, content } = readTimelineOf(sent[1]!);
  expect(space).toMatchObject({ id: timeline.id, kind: 'timeline', state: 'read', timeline: { detail: 'full', clips_total: 1, clips_listed: 1 } });
  const clip = content.tracks.flatMap((track) => track.clips).find((one) => one.id === clipId);
  expect(clip).toMatchObject({ kind: 'text', name: words, text: words, selected: true });
  await expect(page.getByText('Thanks, carrying on.')).toBeVisible({ timeout: 20_000 });
});

test('reads a span of seconds of a Timeline whose tab is closed (inner#1451)', async () => {
  const words = `Timeline span words ${String(Date.now())}`;
  const timeline = await makeSpace('timeline', 'req-timeline-closed');
  const clipId = await addTimelineText(words);
  await makeSpace('document', 'req-timeline-front');
  await closeTab(timeline.id);

  const span = { from: 0, to: 2 };
  const tabsBefore = await tabIds();
  const sent = await serve([() => asks([{ id: timeline.id, seconds: span }]), settle]);
  await askToRead();
  await expect.poll(() => sent.length, { timeout: 30_000 }).toBe(2);

  const { space, content } = readTimelineOf(sent[1]!);
  expect(space).toMatchObject({ id: timeline.id, state: 'read', part: { seconds: span }, timeline: { clips_total: 1, clips_listed: 1 } });
  expect(content.tracks.flatMap((track) => track.clips).map((one) => one.id)).toEqual([clipId]);
  expect(await tabIds()).toEqual(tabsBefore);
});
