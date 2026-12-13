// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Bodies over the request limit travel as transfers (inner#1006 SM1–SM2).
 *
 * The API reads at most 1 MiB of any request. Pasting a node and keeping a
 * snapshot can carry more, so the page uploads
 * such a body to storage first and sends `{"transfer":"<key>"}` in its place;
 * the server reads it back and the route runs on the original. What only a
 * real app shows is that the result is the same as for a small body: the
 * pasted node holds the same words and the snapshot lands in history. A chat
 * message stays under the limit (attachments, the typed words and a read of a
 * Space are each capped well below it), so the chat route's transfer is held
 * by the unit tests of `data/upload/transfer-body.ts` alone (inner#2396). The words open with `<svg` because the ingest Worker
 * judges stored bytes by their content, and a transfer must not be taken for
 * a picture.
 *
 * Needs a running dev stack with the ingest Worker that knows the transfer
 * format, and storage:
 *
 *   pnpm --filter @breatic/web test:smoke:all
 */
import { randomUUID } from 'node:crypto';

import { expect } from 'playwright/test';
import { test } from '../helpers/slot';
import { expectOnlyPartsTo, expectOpenedUpload, recordRequests } from '../helpers/upload';

import { openSmokeProject, smokeProjectId } from '../helpers/project';
import {
  PASTE,
  SNAPSHOT,
  TRANSFER_REFERENCE,
  TRANSFER_TICKET,
  addTextNode,
  copyAndPaste,
  historyOf,
  keepSnapshot,
  nodeIds,
  openNodeMenu,
  outline,
  recordPage,
  sentTo,
  textOf,
} from '../helpers/request-bodies';
import { createSpace, deleteSpace, visibleSpace } from '../helpers/space';

test.use({ viewport: { width: 1500, height: 900 } });

/** The Spaces each case made, removed when it ends, even after a timeout. */
const madeSpaces: string[] = [];

test.afterEach(async ({ page }) => {
  while (madeSpaces.length > 0) await deleteSpace(page, madeSpaces.pop() as string);
});

/**
 * A text node's words over the limit: about 1.2 MB once encoded, opening with
 * markup the Worker would otherwise read as a picture.
 */
const LARGE_WORDS = `<svg onload=1>&${'中'.repeat(400_000)}`;

/** Error toasts on screen. */
const ERROR_TOAST = '[data-sonner-toast][data-type="error"]';

test('SM1 pasting a 1.2 MB text node that opens with <svg sends a transfer and pastes the same words @needs-ingest @needs-storage', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const record = recordPage(page);
  await openSmokeProject(page);
  const projectId = smokeProjectId();
  const spaceId = await createSpace(page, 'canvas', `transfer-paste-${Date.now()}`);
  madeSpaces.push(spaceId);
  await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
  const original = randomUUID();
  await addTextNode(page, { projectId, spaceId, nodeId: original }, LARGE_WORDS);
  expect(Buffer.byteLength(LARGE_WORDS)).toBeGreaterThan(1_048_576);
  const before = await nodeIds(page, projectId, spaceId);

  // inner#1595: the server opens the transfer upload; the page only sends parts.
  const sent = recordRequests(page);
  const ticketAnswer = page.waitForResponse(
    (r) => new URL(r.url()).pathname === TRANSFER_TICKET && r.request().method() === 'POST',
    { timeout: 120_000 },
  );
  const pasted = page.waitForResponse((r) => new URL(r.url()).pathname === PASTE && r.request().method() === 'POST', {
    timeout: 120_000,
  });
  await copyAndPaste(page, original);
  const answer = await pasted;
  const { data: opened } = (await (await ticketAnswer).json()) as { data: Record<string, unknown> };
  expectOpenedUpload(opened);
  expect(expectOnlyPartsTo(sent, String(opened.uploadUrl))).toBeGreaterThan(0);

  expect(answer.status()).toBe(200);
  expect(answer.request().postData()).toMatch(TRANSFER_REFERENCE);
  const tickets = sentTo(record, TRANSFER_TICKET);
  expect(tickets.map((r) => [r.method, r.status])).toEqual([['POST', 201]]);

  await expect.poll(async () => (await nodeIds(page, projectId, spaceId)).length, { timeout: 20_000 }).toBe(before.length + 1);
  const copy = (await nodeIds(page, projectId, spaceId)).find((id) => !before.includes(id)) ?? '';
  const want = outline(LARGE_WORDS);
  expect(outline(await textOf(page, { projectId, spaceId, nodeId: original }))).toEqual(want);
  expect(outline(await textOf(page, { projectId, spaceId, nodeId: copy }))).toEqual(want);
  await expect
    .poll(async () => (await historyOf(page, projectId, copy)).map((e) => outline(e.content ?? '')), { timeout: 10_000 })
    .toEqual([want]);

  await expect(page.locator(ERROR_TOAST)).toHaveCount(0);
  expect(record.consoleErrors).toEqual([]);
  expect(record.pageErrors).toEqual([]);
  await test.info().attach('requests.json', {
    body: Buffer.from(JSON.stringify(record.requests, null, 2)),
    contentType: 'application/json',
  });
});

test('SM2 keeping a 1.2 MB snapshot sends a transfer and adds the words to history @needs-ingest @needs-storage', async ({ page }) => {
  const record = recordPage(page);
  await openSmokeProject(page);
  const projectId = smokeProjectId();
  const spaceId = await createSpace(page, 'canvas', `transfer-snapshot-${Date.now()}`);
  madeSpaces.push(spaceId);
  await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
  const nodeId = randomUUID();
  await addTextNode(page, { projectId, spaceId, nodeId }, LARGE_WORDS);
  expect(await historyOf(page, projectId, nodeId)).toEqual([]);

  const kept = page.waitForResponse((r) => new URL(r.url()).pathname === SNAPSHOT && r.request().method() === 'POST', {
    timeout: 120_000,
  });
  await keepSnapshot(page, nodeId);
  const answer = await kept;

  expect(answer.status()).toBe(201);
  expect(answer.request().postData()).toMatch(TRANSFER_REFERENCE);
  expect(sentTo(record, TRANSFER_TICKET).map((r) => [r.method, r.status])).toEqual([['POST', 201]]);
  // The same toast a small snapshot gets.
  await expect(page.locator('[data-sonner-toast][data-type="success"]').filter({ hasText: 'Snapshot kept' })).toBeVisible();

  const want = outline(LARGE_WORDS);
  expect((await historyOf(page, projectId, nodeId)).map((e) => [e.entryType, outline(e.content ?? '')])).toEqual([
    ['snapshot', want],
  ]);
  await openNodeMenu(page, nodeId);
  await page.getByTestId('node-menu-history').click();
  await expect(page.getByTestId('node-history-row')).toHaveCount(1, { timeout: 20_000 });

  await expect(page.locator(ERROR_TOAST)).toHaveCount(0);
  expect(record.consoleErrors).toEqual([]);
  expect(record.pageErrors).toEqual([]);
  await test.info().attach('requests.json', {
    body: Buffer.from(JSON.stringify(record.requests, null, 2)),
    contentType: 'application/json',
  });
});
