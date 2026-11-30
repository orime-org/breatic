// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Real saved-result reads and current-Document application; no model request is mocked or made. */
import { randomUUID } from 'node:crypto';
import { expect, type Locator, type Page } from 'playwright/test';
import { test as base, stateFile } from '../helpers/slot';
import { credentialsFor } from '../helpers/credentials';
import { dataOf } from '../helpers/api';
import { selectInBody } from '../helpers/editor-keys';
import { cleanMembership, inviteMember } from '../helpers/project-members';
import { openSmokeProject, smokeProjectId, type Account } from '../helpers/project';
import { createSpace, deleteSpace, DOCUMENT_EDITOR, openSpaceById, visibleSpace } from '../helpers/space';
import { runScript } from '../helpers/tier-account';

interface SavedRun {
  runId: string;
  sourceSpaceId: string;
  result: string;
  actorUserId: string;
  snapshot: Record<string, string | number>;
  actorEmail: string;
  ownerEmail: string;
  projectId: string;
}

interface Fixtures {
  seed: (account?: Account) => SavedRun;
  document: (name: string) => Promise<string>;
}

const test = base.extend<{ records: Fixtures }>({
  viewport: { width: 1680, height: 950 },
  records: async ({ page }, provide) => {
    const runs: SavedRun[] = []; const spaces: string[] = [];
    try {
      await provide({
        seed: (account = 'A'): SavedRun => {
          const scope = { projectId: smokeProjectId(), ownerEmail: credentialsFor('A').email, actorEmail: credentialsFor(account).email };
          const run = { ...JSON.parse(runScript('seed-smoke-text-results.ts', { mode: 'seed', ...scope })) as Omit<SavedRun, keyof typeof scope>, ...scope };
          runs.push(run); return run;
        },
        document: async (name): Promise<string> => {
          const id = await createSpace(page, 'document', name); spaces.push(id);
          await expect(page.locator(DOCUMENT_EDITOR)).toBeVisible({ timeout: 15_000 });
          await expect(page.getByTestId('new-space-button')).toBeFocused();
          return id;
        },
      });
    } finally {
      try {
        if (spaces.length > 0) {
          await openSmokeProject(page);
          for (const id of spaces.reverse()) await deleteSpace(page, id);
        }
      } finally {
        for (const run of runs) runScript('seed-smoke-text-results.ts', { mode: 'remove', projectId: run.projectId, ownerEmail: run.ownerEmail, actorEmail: run.actorEmail, runId: run.runId });
      }
    }
  },
});

/**
 * Read the fixture through the actual list and detail GETs and their real renderer.
 * @param page - The currently authenticated Project page.
 * @param run - The independently seeded original SQL record.
 * @returns Its visible detail section.
 * @throws {Error} When the actual server does not list or return that record.
 */
async function readSaved(page: Page, run: SavedRun): Promise<Locator> {
  const listed = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/v1/mini-tools/text/runs' && response.request().method() === 'GET');
  await page.getByTestId('project-text-records').click();
  const list = await dataOf<{ runs: Array<{ id: string }> }>(await listed, 'read actual private record list');
  expect(list.runs.map((item) => item.id)).toContain(run.runId);
  const reading = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1/mini-tools/text/runs/${run.runId}` && response.request().method() === 'GET');
  const panel = page.getByTestId('project-text-record-panel');
  await panel.getByTestId('text-record-row').nth(list.runs.findIndex((item) => item.id === run.runId)).click();
  expect(await dataOf<{ id: string; result: string }>(await reading, 'read original private result')).toMatchObject({ id: run.runId, result: run.result });
  const detail = panel.getByTestId('text-record-detail');
  await expect(detail.getByTestId('doc-ai-preview')).toHaveText(run.result, { timeout: 20_000 });
  return detail;
}

/**
 * Observe real generation requests without intercepting their API or model path.
 * @param page - The Project page.
 * @returns Requests that would open a new generation.
 */
function generationRequests(page: Page): string[] {
  const sent: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/v1/mini-tools/text' && request.method() === 'POST') sent.push(request.url());
  });
  return sent;
}

/**
 * Confirm no additional run, model usage, charge request or ledger entry was persisted.
 * @param run - The original owned record and its post-seed baseline.
 */
function unchangedBilling(run: SavedRun): void {
  const observed = JSON.parse(runScript('seed-smoke-text-results.ts', { mode: 'inspect', projectId: run.projectId, ownerEmail: run.ownerEmail, actorEmail: run.actorEmail, runId: run.runId })) as { snapshot: SavedRun['snapshot'] };
  expect(observed.snapshot).toEqual(run.snapshot);
}

/**
 * Put the editor's actual first paragraph in the native and ProseMirror selection.
 * @param page - The current writable Document.
 */
async function selectCurrentParagraph(page: Page): Promise<void> {
  await selectInBody(page, () => page.evaluate((selector) => {
    const paragraph = document.querySelector(`${selector} p`);
    if (!paragraph) throw new Error('No current Document paragraph');
    const range = document.createRange(); range.selectNodeContents(paragraph);
    const selection = window.getSelection();
    if (!selection) throw new Error('No Document selection');
    selection.removeAllRanges(); selection.addRange(range);
  }, DOCUMENT_EDITOR));
}

/**
 * Write the case's own current paragraph through the real editor.
 * @param page - The current Document.
 * @param words - Its independently known original content.
 */
async function writeParagraph(page: Page, words: string): Promise<void> {
  const editor = page.locator(DOCUMENT_EDITOR); await editor.click();
  await expect(editor).toBeFocused(); await page.keyboard.insertText(words);
  await expect(editor.locator('p').first()).toHaveText(words);
}

test('reads a completed private record from a Canvas-only Project without generating or charging again', async ({ page, records }) => {
  const run = records.seed(); const generated = generationRequests(page);
  await openSmokeProject(page);
  await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('document-space')).toHaveCount(0);
  const detail = await readSaved(page, run);
  await expect(detail).toContainText('Original Document unavailable');
  await expect(detail).toContainText('Open a writable Document to apply this result.');
  await expect(detail.getByRole('button', { name: 'Use current target', exact: true })).toBeDisabled();
  const refreshed = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith(`/runs/${run.runId}`));
  await detail.getByRole('button', { name: 'Read again', exact: true }).click(); await dataOf(await refreshed, 'refresh the same saved result');
  await expect(detail.getByTestId('doc-ai-preview')).toHaveText(run.result);
  expect(generated).toEqual([]); unchangedBilling(run);
});

test('keeps a saved result across Canvas and Document switches and applies only an explicitly chosen current target', async ({ page, records }) => {
  const run = records.seed(); const generated = generationRequests(page);
  await openSmokeProject(page); await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
  const canvas = await visibleSpace(page).getAttribute('data-space-outlet');
  if (!canvas) throw new Error('No current Canvas identity');
  const first = await records.document(`recovery-first-${randomUUID()}`); await writeParagraph(page, 'First Document stays unchanged.');
  const second = await records.document(`recovery-second-${randomUUID()}`); await writeParagraph(page, 'Second Document receives the result.');
  await openSpaceById(page, canvas);
  const detail = await readSaved(page, run);
  await expect(detail.getByRole('button', { name: 'Use current target', exact: true })).toBeDisabled();
  await openSpaceById(page, first); await selectCurrentParagraph(page);
  await detail.getByRole('button', { name: 'Use current target', exact: true }).click();
  await expect(detail).toContainText('Current text selected.');
  await expect(detail.getByRole('button', { name: 'Replace current selection', exact: true })).toBeEnabled();
  await openSpaceById(page, second);
  await expect(detail.getByRole('button', { name: 'Replace current selection', exact: true })).toBeDisabled();
  await expect(detail.getByTestId('doc-ai-preview')).toHaveText(run.result);
  await selectCurrentParagraph(page);
  await detail.getByRole('button', { name: 'Use current target', exact: true }).click();
  await expect(detail.getByRole('button', { name: 'Replace current selection', exact: true })).toBeEnabled();
  await detail.getByRole('button', { name: 'Replace current selection', exact: true }).click();
  await expect(detail).toHaveCount(0);
  await expect(page.locator(`${DOCUMENT_EDITOR} p`).first()).toHaveText(run.result);
  await openSpaceById(page, first);
  await expect(page.locator(`${DOCUMENT_EDITOR} p`).first()).toHaveText('First Document stays unchanged.');
  await page.getByTestId('project-text-record-panel').getByRole('button', { name: 'Close', exact: true }).click();
  await visibleSpace(page).getByTestId('doc-doc-menu-trigger').click(); await page.getByTestId('doc-text-records').click();
  await expect(page.getByTestId('project-text-record-panel')).toHaveCount(1);
  await expect(page.getByTestId('text-record-scope')).toContainText('Current Document');
  await expect(page.getByTestId('project-text-record-panel')).toContainText('No records in this scope.');
  await readSaved(page, run);
  expect(generated).toEqual([]); unchangedBilling(run);
});

test('reads original text in an archived Project while its Document and recovery actions stay read-only', async ({ page, records }) => {
  const run = records.seed(); const generated = generationRequests(page); const projectId = smokeProjectId();
  await openSmokeProject(page); const document = await records.document(`recovery-archived-${randomUUID()}`);
  await writeParagraph(page, 'Archived Document original.');
  try {
    await dataOf(await page.request.post(`/api/v1/projects/${projectId}/archive`), 'archive this run Project');
    await page.reload(); await openSpaceById(page, document);
    await expect(page.locator(DOCUMENT_EDITOR)).toHaveAttribute('contenteditable', 'false', { timeout: 20_000 });
    const detail = await readSaved(page, run);
    for (const name of ['Use current target', 'Insert after current paragraph', 'Replace current selection']) await expect(detail.getByRole('button', { name, exact: true })).toBeDisabled();
    await expect(page.locator(`${DOCUMENT_EDITOR} p`).first()).toHaveText('Archived Document original.');
    expect(generated).toEqual([]); unchangedBilling(run);
  } finally { await dataOf(await page.request.post(`/api/v1/projects/${projectId}/restore`), 'restore this run Project before Space cleanup'); }
});

test('a real viewer reads only their own saved text and cannot apply it to the read-only Document', async ({ browser, page, records }) => {
  const ownerRun = records.seed(); const projectId = smokeProjectId();
  await openSmokeProject(page); const document = await records.document(`recovery-viewer-${randomUUID()}`);
  await writeParagraph(page, 'Viewer Document original.');
  const other = await browser.newContext({ storageState: stateFile('B') });
  let memberId: string | undefined;
  try {
    const member = await dataOf<{ id: string }>(await other.request.get('/api/v1/auth/me'), 'read actual viewer identity'); memberId = member.id;
    const viewer = await inviteMember(page, other, projectId, credentialsFor('B').email, 'viewer');
    const viewerRun = records.seed('B'); const generated = generationRequests(viewer);
    await viewer.goto(`/project/${projectId}`); await openSpaceById(viewer, document);
    await expect(viewer.locator(DOCUMENT_EDITOR)).toHaveAttribute('contenteditable', 'false', { timeout: 20_000 });
    const detail = await readSaved(viewer, viewerRun);
    await expect(viewer.getByTestId('text-record-row')).toHaveCount(1);
    await expect(viewer.getByTestId('project-text-record-panel')).not.toContainText(ownerRun.result);
    for (const name of ['Use current target', 'Insert after current paragraph', 'Replace current selection']) await expect(detail.getByRole('button', { name, exact: true })).toBeDisabled();
    const foreign = await viewer.request.get(`/api/v1/mini-tools/text/runs/${ownerRun.runId}?project_id=${projectId}`);
    expect(foreign.status()).toBe(404);
    expect(generated).toEqual([]); unchangedBilling(viewerRun); unchangedBilling(ownerRun);
  } finally {
    await other.close();
    if (memberId) await cleanMembership(page, projectId, memberId);
  }
});
