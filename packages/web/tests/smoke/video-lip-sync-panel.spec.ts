// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The lip-sync panel of a video node with a dialogue's audio already picked.
 * The media and the video's presentation are answered here, so nothing is
 * uploaded, prepared or run.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { expect } from 'playwright/test';

import { inLanguage } from '../helpers/language';
import { openTool, seedNode } from '../helpers/mini-tool';
import { openSmokeProject, smokeProjectId } from '../helpers/project';
import { test } from '../helpers/slot';
import { createSpace, deleteSpace } from '../helpers/space';

const FIXTURES = resolve(__dirname, '../fixtures/mini-tools');
const VIDEO = 'https://smoke-media.test/lip-sync.mp4';
const AUDIO = 'https://smoke-media.test/lip-sync.mp3';

test.use({ viewport: { width: 1680, height: 1000 } });

for (const language of ['en', 'ar']) {
  test(`a dialogue's long audio name is cut before its clear button, in ${language} (inner#2466)`, async ({ page }) => {
    const name = 'Lin Xia tells the gatekeeper about the last night before the flood, second take';
    for (const [url, file, contentType] of [[VIDEO, 'driving.mp4', 'video/mp4'], [AUDIO, 'speech.mp3', 'audio/mpeg']] as const) {
      await page.route(url, (route) => route.fulfill({ status: 200, body: readFileSync(resolve(FIXTURES, file)), headers: { 'access-control-allow-origin': '*', 'content-type': contentType } }));
    }
    await page.route('**/assets/video-presentation?**', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: {
        sourceBinding: { assetId: randomUUID(), contentHash: 'c'.repeat(64), canonicalURL: VIDEO, kind: 'video', mediaInfo: { width: null, height: null, duration: null, mimeType: 'video/mp4' } },
        presentation: null,
        preparation: { targetPolicyVersion: 1, jobId: 'stand-in', stage: null, failure: 'classification_unknown' },
        coverURL: null,
      } }),
    }));
    await inLanguage(page, language);
    await openSmokeProject(page);
    const where = { projectId: smokeProjectId(), spaceId: await createSpace(page, 'canvas', `lip-sync-${String(Date.now())}`) };
    try {
      const [video, audio, dialogueId, inputId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
      await seedNode(page, where, audio, 'audio', 900, { name, content: AUDIO, mimeType: 'audio/mpeg', duration: 6.144 });
      const facts = { width: 1280, height: 720, duration: 8.042, mimeType: 'video/mp4' };
      await seedNode(page, where, video, 'video', 400, {
        content: VIDEO,
        mediaWidth: facts.width,
        mediaHeight: facts.height,
        duration: facts.duration,
        mimeType: facts.mimeType,
        'miniToolDraft:video.lip-sync': {
          version: 1,
          draftId: randomUUID(),
          revision: randomUUID(),
          source: { nodeId: video, canonicalURL: VIDEO, mediaInfo: facts },
          inputs: [{ inputId, url: AUDIO, mediaInfo: { duration: 6.144, mimeType: 'audio/mpeg' }, sourceNodeId: audio }],
          params: { anchor: { frameIndex: 0 }, dialogues: [{ dialogueId, personId: null, analysisRunId: null, audioInputId: inputId, startTime: 0 }], syncMode: 'cut_off' },
        },
      });
      await openTool(page, video, 'video.lip-sync');
      const words = page.getByTestId(`video-audio-${dialogueId}`).getByText(name, { exact: true });
      await expect(words).toBeVisible({ timeout: 15_000 });
      const clear = page.getByTestId(`video-audio-clear-${dialogueId}`);
      const [shown, over] = [(await words.boundingBox())!, (await clear.boundingBox())!];
      const whole = await words.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect().width;
      });
      expect.soft(shown.width, `the name is cut short of its ${String(whole)} px`).toBeLessThan(whole);
      expect.soft(language === 'ar' ? shown.x - over.x - over.width : over.x - shown.x - shown.width, 'from the name\'s end to the clear button').toBeGreaterThanOrEqual(0);
      await expect.soft(words, 'the end of a name cut short').toHaveCSS('text-overflow', 'ellipsis');
    } finally {
      await deleteSpace(page, where.spaceId);
    }
  });
}
