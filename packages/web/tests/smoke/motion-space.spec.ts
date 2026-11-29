// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Motion Space (#1490): made from New Space and New Project, its empty state, bottom bar and two panels, the
 * Timeline's way into it, one web animation made, modified, exported, put on a Canvas and found again from the Canvas,
 * annotations shared between members, and the Motion tab spinning for another member's run.
 */
import { expect, type Page } from 'playwright/test';

import { dataOf } from '../helpers/api';
import { acceptedRowId, executeInMotion, motionDetails, motionListTab, waitMotionFinished } from '../helpers/motion';
import { openSmokeProject, smokeProjectId } from '../helpers/project';
import { test } from '../helpers/slot';
import { createSpace, deleteSpace, openSpaceById, visibleSpace } from '../helpers/space';
import { withTimelinePeer } from '../helpers/timeline-media';

/** The shortest prompt whose picture visibly changes over time. */
const PROMPT = 'A red circle moves from left to right across a white background.';
/** The shortest length the dialog allows; nothing here depends on the result's length. */
const SECONDS = 1;

/**
 * Press a Motion bar button and wait for it to be enabled first; Annotations waits while its document connects.
 * @throws {Error} When the button never becomes enabled.
 */
async function press(page: Page, testId: string): Promise<void> {
  const button = visibleSpace(page).getByTestId(testId);
  await expect(button).toBeEnabled({ timeout: 30_000 });
  await button.click();
}

test.use({ viewport: { width: 1680, height: 1100 } });

test('while the web offers no Motion, New Space and New Project show no Motion card and a Timeline offers no Make in Motion (inner#2246)', async ({ page }) => {
  // The second Project of slot A: no case makes web animations there.
  await openSmokeProject(page, 'A', 1);
  let timelineId: string | null = null;
  try {
    await test.step('New Space lists every type but Motion', async () => {
      await page.getByTestId('new-space-button').click();
      const dialog = page.getByTestId('new-space-dialog');
      await expect(dialog.getByTestId('new-space-type-timeline')).toBeVisible();
      await expect(dialog.getByTestId('new-space-type-web_animation')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    });
    await test.step('a Timeline\'s Add web animation offers no Make in Motion', async () => {
      timelineId = await createSpace(page, 'timeline', `No Motion timeline ${crypto.randomUUID()}`);
      await visibleSpace(page).getByTestId('timeline-add-web-animation').click();
      const picker = page.getByTestId('timeline-web-animation-picker');
      await expect(picker).toBeVisible();
      await expect(picker.getByTestId('timeline-web-animation-go-make')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(picker).toHaveCount(0);
    });
  } finally {
    if (timelineId !== null) await deleteSpace(page, timelineId);
  }
  await test.step('New Project lists every type but Motion', async () => {
    const { studioId } = await dataOf<{ studioId: string }>(await page.request.get(`/api/v1/projects/${smokeProjectId()}`), 'read the slot Project scope');
    const studios = await dataOf<Array<{ id: string; slug: string }>>(await page.request.get('/api/v1/studios'), 'list the slot account Studios');
    const studio = studios.find((candidate) => candidate.id === studioId);
    if (studio === undefined) throw new Error('the slot Project Studio is missing');
    await page.goto(`/studio/${studio.slug}/projects`);
    await page.getByTestId('container-toolbar').getByRole('button', { name: 'New project', exact: true }).click();
    const dialog = page.getByTestId('new-project-dialog');
    await expect(dialog.getByTestId('new-project-type-timeline')).toBeVisible();
    await expect(dialog.getByTestId('new-project-type-web_animation')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  });
});

test('one web animation is made, modified, exported, put on a Canvas that View opens, and Open source animation brings back its result or says its Space is gone @needs-model @needs-ingest @needs-storage', async ({ page }) => {
  // Two model runs and one render, each waited up to four minutes.
  test.setTimeout(900_000);
  await openSmokeProject(page);
  const canvasName = `Motion canvas ${crypto.randomUUID()}`;
  const canvasId = await createSpace(page, 'canvas', canvasName);
  const motionId = await createSpace(page, 'web_animation', `Motion make ${crypto.randomUUID()}`);
  let motionDeleted = false;
  try {
    const motion = visibleSpace(page);
    let created = '';
    await test.step('make: the shortest web animation runs and finishes playable', async () => {
      created = await executeInMotion(page, { prompt: PROMPT, seconds: SECONDS });
      await waitMotionFinished(page, created);
      await expect(motion.locator('[data-testid="motion-preview"] hyperframes-player')).toHaveCount(1);
      await expect(motion.getByTestId('motion-action-modify')).toBeVisible();
      await expect(motion.getByTestId('motion-action-export')).toBeVisible();
    });

    let modified = '';
    await test.step('modify: the dialog starts from the result, and the new result is a separate execution', async () => {
      await motion.getByTestId('motion-action-modify').click();
      const dialog = page.getByRole('dialog', { name: 'Modify web animation', exact: true });
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText(PROMPT);
      await expect(dialog.getByTestId('web-animation-duration')).toHaveValue(String(SECONDS));
      await dialog.getByTestId('web-animation-prompt').fill('Make the circle blue.');
      await dialog.getByTestId('web-animation-execute').click();
      await expect(dialog).toHaveCount(0);
      modified = await acceptedRowId(page);
      await expect(motion.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', created);
      await expect(motion.getByTestId(`motion-row-${modified}`)).toContainText(`Modified from “${PROMPT}”: Make the circle blue.`);
      await waitMotionFinished(page, modified);
    });

    let exported = '';
    await test.step('export: the result renders to a video, and the source then offers View video', async () => {
      await motion.getByTestId('motion-action-export').click();
      exported = await acceptedRowId(page);
      await expect(motion.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', modified);
      await expect(motion.getByTestId(`motion-row-${exported}`)).toContainText('Video · ');
      await waitMotionFinished(page, exported, 'video');
      await expect(motion.getByTestId('motion-action-download')).toBeEnabled();
      // The rendered video decodes and plays in the preview.
      await motion.getByTestId('motion-play').click();
      const video = motion.getByTestId('motion-preview').locator('video');
      await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState >= 2 && element.currentTime > 0), { timeout: 30_000 }).toBe(true);
      await motion.getByTestId('motion-play').click();
      await motion.getByTestId('motion-action-view-source').click();
      await expect(motion.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', modified);
      await motion.getByTestId('motion-action-view-video').click();
      await expect(motion.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', exported);
    });

    await test.step('place: the video goes on the chosen Canvas, and the message\'s View opens that Canvas with the video selected', async () => {
      await expect(motion.getByTestId('motion-action-place-on-canvas')).toBeEnabled({ timeout: 30_000 });
      await motion.getByTestId('motion-action-place-on-canvas').click();
      await page.getByTestId(`motion-canvas-${canvasId}`).click();
      const placed = page.locator('[data-sonner-toast]').filter({ hasText: `Put on ${canvasName}` });
      await expect(placed).toBeVisible({ timeout: 60_000 });
      await placed.getByRole('button', { name: 'View', exact: true }).click();
      await expect(page.getByTestId(`space-tab-${canvasId}`)).toHaveAttribute('aria-selected', 'true');
      await expect(visibleSpace(page).locator('.react-flow__node.selected')).toHaveCount(1, { timeout: 30_000 });
      // Another result is in front before the Canvas asks for this one. Accepting the export opened the list.
      await openSpaceById(page, motionId);
      const list = await motionListTab(page, 'Completed');
      await list.getByTestId(`motion-row-${created}`).click();
      await expect(motion.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', created);
      await page.keyboard.press('Escape');
    });

    await test.step('source: Open source animation on the Canvas video brings the Motion Space back on the modified result', async () => {
      await openSpaceById(page, canvasId);
      const node = visibleSpace(page).locator('.react-flow__node');
      await expect(node).toHaveCount(1, { timeout: 30_000 });
      await node.click({ button: 'right' });
      await page.getByTestId('node-menu-open-source-animation').click();
      await expect(page.locator(`[data-space-outlet="${motionId}"]`)).toBeVisible();
      await expect(visibleSpace(page).getByTestId('motion-preview')).toHaveAttribute('data-execution-id', modified);
    });

    await test.step('source gone: once the Motion Space is deleted, Open source animation says its Space is gone', async () => {
      await deleteSpace(page, motionId);
      await expect(page.getByTestId(`space-tab-name-${motionId}`)).toHaveCount(0);
      motionDeleted = true;
      await openSpaceById(page, canvasId);
      const node = visibleSpace(page).locator('.react-flow__node');
      await node.click({ button: 'right' });
      await page.getByTestId('node-menu-open-source-animation').click();
      await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'The Space with the source animation is gone.' })).toBeVisible();
      await expect(page.getByTestId(`space-tab-${canvasId}`)).toHaveAttribute('aria-selected', 'true');
    });
  } finally {
    if (!motionDeleted) await deleteSpace(page, motionId);
    await deleteSpace(page, canvasId);
  }
});

test('an annotation with a point is seen, answered and resolved by another Editor, and a Viewer reads it without write controls @needs-model @needs-ingest', async ({ page, browser }) => {
  // One model run (up to four minutes) and two members joining in turn.
  test.setTimeout(600_000);
  await openSmokeProject(page);
  const projectId = smokeProjectId();
  const projectUrl = page.url();
  const motionId = await createSpace(page, 'web_animation', `Motion annotate ${crypto.randomUUID()}`);
  try {
    const motion = visibleSpace(page);
    const executionId = await executeInMotion(page, { prompt: PROMPT, seconds: SECONDS });
    await waitMotionFinished(page, executionId);
    await page.keyboard.press('Escape');

    const note = 'Make the circle bigger here.';
    let threadId = '';
    await test.step('add: Add annotation pauses, a click marks a point on the frame, and the sent thread has a marker and a pin', async () => {
      await press(page, 'motion-action-add-annotation');
      const draft = motion.getByTestId('motion-annotation-draft');
      await expect(draft).toBeVisible();
      const frame = motion.getByTestId('motion-preview');
      const box = await frame.boundingBox();
      if (box === null) throw new Error('The preview has no geometry');
      await frame.click({ position: { x: box.width * 0.25, y: box.height * 0.3 } });
      await draft.getByTestId('doc-comment-motion-annotation-input').fill(note);
      await draft.getByTestId('doc-comment-motion-annotation-save').click();
      await expect(draft).toHaveCount(0);
      const marker = motion.locator('[data-testid^="motion-marker-"]');
      await expect(marker).toHaveCount(1);
      threadId = ((await marker.getAttribute('data-testid')) ?? '').replace('motion-marker-', '');
      await expect(motion.getByTestId('motion-thread-card')).toContainText(note);
      // The pin's tip, its bottom-left corner, stands where the frame was clicked.
      const pin = await motion.getByTestId(`motion-pin-${threadId}`).boundingBox();
      if (pin === null) throw new Error('The pin has no geometry');
      expect(Math.abs(pin.x - (box.x + box.width * 0.25))).toBeLessThanOrEqual(3);
      expect(Math.abs(pin.y + pin.height - (box.y + box.height * 0.3))).toBeLessThanOrEqual(3);
      // The open-annotation count sits on the Annotations button's corner, beside the button itself.
      await expect(motion.getByTestId('motion-open-annotations').locator('..')).toHaveText('1');
    });

    await test.step('Editor: the other member finds it in Annotations, opens it on its point, replies and resolves', async () => {
      await withTimelinePeer(page, browser, projectId, 'editor', async (peer) => {
        await peer.goto(projectUrl);
        await openSpaceById(peer, motionId);
        const view = visibleSpace(peer);
        await expect(view.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', executionId, { timeout: 30_000 });
        await press(peer, 'motion-open-annotations');
        const item = view.getByTestId(`motion-annotation-${threadId}`);
        await expect(item).toContainText(note);
        await expect(item).toContainText('Marked on frame');
        await item.click();
        const card = view.getByTestId('motion-thread-card');
        await expect(card).toContainText(note);
        await expect(view.getByTestId(`motion-pin-${threadId}`)).toBeVisible();
        await card.getByTestId('doc-comment-reply-input').fill('Done, bigger now.');
        await card.getByTestId('doc-comment-reply-save').click();
        await expect(card.getByTestId('doc-comment-entry')).toHaveCount(2);
        await card.getByTestId('doc-comment-resolve').click();
        await expect(card.getByTestId('doc-comment-reopen')).toBeVisible();
        // Open leaves the resolved thread out.
        await expect(view.getByTestId(`motion-annotation-${threadId}`)).toHaveCount(0);
        await expect(view.getByTestId('motion-panel-annotations')).toContainText('No open annotations');
      });
      // The author sees the reply and the resolve.
      const card = motion.getByTestId('motion-thread-card');
      await expect(card.getByTestId('doc-comment-entry')).toHaveCount(2);
      await expect(card.getByTestId('doc-comment-reopen')).toBeVisible();
    });

    await test.step('Viewer: the result, its annotation and the thread are readable, with no control that writes', async () => {
      await withTimelinePeer(page, browser, projectId, 'viewer', async (peer) => {
        await peer.goto(projectUrl);
        await openSpaceById(peer, motionId);
        const view = visibleSpace(peer);
        await expect(view.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', executionId, { timeout: 30_000 });
        // The finished result anchors the absence checks below.
        await expect(view.getByTestId('motion-play')).toBeEnabled();
        await expect(view.getByTestId('motion-open-executions')).toBeVisible();
        for (const control of ['motion-new', 'motion-action-add-annotation', 'motion-action-modify', 'motion-action-export']) {
          await expect(view.getByTestId(control)).toHaveCount(0);
        }
        await press(peer, 'motion-open-annotations');
        const panel = view.getByTestId('motion-panel-annotations');
        await panel.getByTestId('motion-annotations-filter-all').click();
        await panel.getByTestId(`motion-annotation-${threadId}`).click();
        const card = view.getByTestId('motion-thread-card');
        await expect(card.getByTestId('doc-comment-entry')).toHaveCount(2);
        await expect(card).toContainText(note);
        for (const control of ['doc-comment-reply-input', 'doc-comment-resolve', 'doc-comment-reopen', 'doc-comment-delete']) {
          await expect(card.getByTestId(control)).toHaveCount(0);
        }
        await view.getByTestId('motion-details').click();
        await expect(motionDetails(peer)).toContainText(/Usage\s*[\d.,]+ credits/);
      });
    });
  } finally {
    await deleteSpace(page, motionId);
  }
});

test('a member sees the Motion tab spin for a run another member starts while that Motion Space was never entered, and stop when it is cancelled @needs-model', async ({ page, browser }) => {
  await openSmokeProject(page);
  const projectId = smokeProjectId();
  const projectUrl = page.url();
  const motionId = await createSpace(page, 'web_animation', `Motion peer spinner ${crypto.randomUUID()}`);
  const spaces = [motionId];
  try {
    await withTimelinePeer(page, browser, projectId, 'editor', async (peer) => {
      await peer.goto(projectUrl);
      await openSpaceById(peer, motionId);
      spaces.push(await createSpace(peer, 'canvas', `Canvas in front ${crypto.randomUUID()}`));
      // After a reload the Motion tab is restored but its body has never been shown.
      await peer.reload();
      await expect(peer.getByTestId(`space-tab-name-${motionId}`)).toBeVisible();
      const body = peer.locator(`[data-space-outlet="${motionId}"] [data-testid="motion-space"]`);
      await expect(body).toHaveCount(0);
      await expect(peer.getByTestId(`space-tab-busy-${motionId}`)).toHaveCount(0);

      const id = await executeInMotion(page, { prompt: 'A blue square fades in on a white background.', seconds: 4 });
      // The run reaches the other member's tab bar through the Space's document, without a reload.
      await expect(peer.getByTestId(`space-tab-busy-${motionId}`)).toBeVisible({ timeout: 60_000 });
      const row = visibleSpace(page).getByTestId('motion-panel-executions').getByTestId(`motion-row-${id}`);
      await row.getByTestId('motion-cancel').click();
      // A cancelled run leaves In progress, and both members' tabs stop.
      await expect(row).toHaveCount(0, { timeout: 60_000 });
      await expect(page.getByTestId(`space-tab-busy-${motionId}`)).toHaveCount(0);
      await expect(peer.getByTestId(`space-tab-busy-${motionId}`)).toHaveCount(0, { timeout: 60_000 });
      await expect(body).toHaveCount(0);
    });
  } finally {
    for (const id of spaces.reverse()) await deleteSpace(page, id);
  }
});
