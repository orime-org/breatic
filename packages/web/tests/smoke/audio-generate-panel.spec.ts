// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Trying to generate audio on a canvas node, end to end (#1960 PR1).
 *
 * What no jsdom test reaches: the voice list comes from a real endpoint, the
 * panel opens off a real context menu on a real canvas node, and
 * the submit gate is judged against a prompt the collaborative editor
 * serialized rather than a string a test handed it.
 *
 * The cases that measure the panel rather than walk an attempt are in
 * `tests/visual/audio-generate-panel.spec.ts`; both files take their opening
 * and their two moves from `tests/helpers/audio-panel.ts`.
 *
 * Needs a running dev stack (`pnpm dev`) and a smoke account:
 *
 *   pnpm --filter @breatic/web test:smoke
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, type Locator, type Page } from 'playwright/test';
import { test } from '../helpers/slot';

import { openGenerate, seedNode, registerCanvasStage, voiceRowCount } from '../helpers/audio-panel';
import { changeLanguage } from '../helpers/language';
import { rowNamesWhole } from '../helpers/second-panel-rows';
import { visibleSpace } from '../helpers/space';

registerCanvasStage();

/** A one-pixel PNG, so a picture node holds something without a fetch. */
const PIXEL_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// One node, one panel, one continuous session — which is also how a person
// uses it: open it, look at it, adjust it, submit. Splitting these into a test
// each would reopen the panel three times and say nothing more.
test('the panel opens, offers what the model declares, and stands the first voice in for an unpicked one', async ({ page }) => {
  const nodeId = crypto.randomUUID();
  await seedNode(nodeId, 'audio');
  await openGenerate(nodeId);

  await expect(page.getByTestId('generate-audio-mode-trigger')).toBeVisible();
  await expect(page.getByTestId('generate-model-trigger')).toBeVisible();
  await expect(page.getByTestId('generate-audio-settings-trigger')).toBeVisible();
  await expect(page.getByTestId('generate-audio-tool-reference')).toBeVisible();
  // The rate, not a total: the model bills by how much text is sent.
  await expect(page.getByTestId('generate-audio-rate')).toBeVisible();

  // The default model declares one range, its speaking speed.
  await page.getByTestId('generate-audio-settings-trigger').click();
  await expect(page.getByRole('slider', { name: /speed/i })).toBeVisible();
  await page.keyboard.press('Escape');

  // Another model, other params: ElevenLabs declares two 0-1 ranges, and
  // stability carries the three positions ElevenLabs names on that scale.
  await page.getByTestId('generate-model-trigger').click();
  await page.getByTestId('generate-model-option-elevenlabs-v3').click();
  await page.getByTestId('generate-audio-settings-trigger').click();
  await expect(page.getByRole('slider', { name: /speed/i })).toHaveCount(0);
  await expect(page.getByRole('slider', { name: /stability/i })).toBeVisible();
  await expect(page.getByRole('slider', { name: /similarity/i })).toBeVisible();
  // Their names are the model's own, in English (value_labels).
  await expect(page.getByTestId('generate-audio-stability-stop-0')).toHaveText('Creative');
  await expect(page.getByTestId('generate-audio-stability-stop-0.5')).toHaveText('Natural');
  await expect(page.getByTestId('generate-audio-stability-stop-1')).toHaveText('Robust');
  // Escape closes the top layer first, and a slider's tooltip can be it.
  const voiceRow = page.getByTestId('generate-audio-row-voice_id');
  await expect(async () => {
    await page.keyboard.press('Escape');
    await expect(voiceRow).toBeHidden({ timeout: 500 });
  }).toPass({ timeout: 5_000 });

  // With no voice picked, the first voice of the model's list is the voice
  // (user 2026-09-29): the pill names it and the list marks it chosen.
  await page.getByTestId('generate-audio-settings-trigger').click();
  await voiceRow.click();
  const first = page.locator('[data-testid^="generate-voice-option-"]').first();
  await expect(first).toHaveAttribute('aria-pressed', 'true', { timeout: 20_000 });
  const firstName = (await first.innerText()).split('\n')[0];
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('generate-audio-settings-trigger')).toContainText(firstName);
});

test('a prompt made only of characters the worker strips is refused as empty', async ({ page }) => {
  const nodeId = crypto.randomUUID();
  await seedNode(nodeId, 'audio');
  await openGenerate(nodeId);

  // Unicode tag characters render as nothing and reach the vendor as nothing.
  const hidden = [...'read this aloud']
    .map((c) => String.fromCodePoint(0xe0000 + c.codePointAt(0)!))
    .join('');
  await page.getByTestId('generate-prompt-editor').click();
  await page.keyboard.insertText(hidden);
  await page.getByTestId('generate-audio-execute').click();

  await expect(page.locator('[data-sonner-toast]').first()).toContainText('Write a prompt first', {
    timeout: 10_000,
  });
});

test('text past the model’s limit is refused before anything is sent', async ({ page }) => {
  const nodeId = crypto.randomUUID();
  await seedNode(nodeId, 'audio');
  await openGenerate(nodeId);

  // The default model, realtime-tts-2, takes 2,000 characters (its catalog
  // entry's `max_input_chars`). Inserted in one go rather than keystroke by
  // keystroke: what is under test is the length, not the typing.
  await page.getByTestId('generate-prompt-editor').click();
  await page.keyboard.insertText('x'.repeat(2001));

  await page.getByTestId('generate-audio-execute').click();

  // Named, not merely refused: the user has to know how much to cut.
  await expect(page.locator('[data-sonner-toast]').first()).toContainText('2,000', { timeout: 10_000 });
});

test('a Gemini script past the bytes Google takes names the limit and sends nothing', async ({ page }) => {
  // Google takes at most 4,000 bytes of Gemini 3.8's text, on every upstream
  // that serves it (inner#2160).
  const nodeId = crypto.randomUUID();
  await seedNode(nodeId, 'audio');
  await openGenerate(nodeId);
  await page.getByTestId('generate-model-trigger').click();
  await page.getByTestId('generate-model-option-gemini-3.8-flash-text-to-speech').click();
  await page.getByTestId('generate-prompt-editor').click();
  await page.keyboard.insertText('Hello.');
  const rate = page.getByTestId('generate-audio-rate');
  await expect(rate).toBeVisible({ timeout: 15_000 });

  const sent: number[] = [];
  page.on('response', (res) => {
    if (res.request().method() === 'POST' && res.url().includes('/canvas/tasks')) sent.push(res.status());
  });
  await page.keyboard.insertText('x'.repeat(3995));
  // The rules have read the run once the price can no longer be given.
  await expect(rate).toBeHidden({ timeout: 15_000 });
  await page.getByTestId('generate-audio-execute').click();

  await expect(page.locator('[data-sonner-toast]').first()).toContainText('takes at most 4,000 bytes in the text', { timeout: 10_000 });
  expect(sent.filter((status) => status < 300)).toEqual([]);
});

test('the voice list matches the deployment it is served from, and a pick survives a reopen @needs-tts', async ({ page }) => {
  const nodeId = crypto.randomUUID();
  await seedNode(nodeId, 'audio');
  await openGenerate(nodeId);

  await page.getByTestId('generate-audio-settings-trigger').click();
  await page.getByTestId('generate-audio-row-voice_id').click();
  const options = page.locator('[data-testid^="generate-voice-option-"]');
  await expect(options.first()).toBeVisible({ timeout: 20_000 });

  // The list is the model's own catalog entry (#2156): WaveSpeed has no voice
  // endpoint to ask. A row previews when its entry carries a sample, so the
  // invariant is that the entry is served whole — every row previews or none
  // does — rather than a count this box happens to hold.
  const rows = await options.count();
  const samples = await page.locator('[data-testid^="generate-voice-sample-"]').count();
  expect(rows).toBeGreaterThan(0);
  expect([0, rows]).toContain(samples);

  // The second row: the first is what an untouched node already stands on.
  const chosen = (await options.nth(1).innerText()).split('\n')[0];
  const saysChosen = new RegExp(chosen.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  await options.nth(1).click();
  await expect(page.getByTestId('generate-audio-settings-trigger')).toHaveText(saysChosen);

  // The pick is a parameter ON THE NODE, not panel state. Going to a second
  // audio node and back reads it off the document twice over: the panel that
  // opens on the untouched node must NOT show the first one's voice, and the
  // one that reopens on the first must still show it.
  const otherId = crypto.randomUUID();
  await seedNode(otherId, 'audio');
  await openGenerate(otherId);
  await expect(page.getByTestId('generate-audio-settings-trigger')).not.toHaveText(saysChosen);

  await openGenerate(nodeId);
  await expect(page.getByTestId('generate-audio-settings-trigger')).toHaveText(saysChosen);
});

test('an audio node with a produced asset can be picked into the talking-head driving slot', async ({ page }) => {
  // The slot's candidate rule is the node's TYPE and whether it holds an asset
  // (`CanvasSpace.tsx:3991`), not how the asset got there — so a seeded one
  // exercises the same path a generated one takes, without a vendor round trip.
  // The video node goes on the LEFT of the pair. A Space this case made for
  // itself frames what is in it, so the pair ends up centred whatever
  // coordinates they carry; the video panel is wide, and hanging below the
  // right-hand node it reaches the minimap in the bottom-right corner, which
  // sits above it and takes the clicks meant for the slot row.
  const audioId = crypto.randomUUID();
  const videoId = crypto.randomUUID();
  await seedNode(videoId, 'video', undefined, -350);
  await seedNode(audioId, 'audio', 'data:audio/mpeg;base64,SUQzBAAAAAAAI1RTU0U=', -50);

  await openGenerate(videoId, 'generate-video-mode-trigger');
  await page.getByTestId('generate-video-mode-trigger').click();
  await page.getByTestId('generate-video-mode-talking-head').click();

  await page.getByTestId('generate-video-tool-driving-audio').click();
  await visibleSpace(page).locator(`.react-flow__node[data-id="${audioId}"]`).click();

  // The clear button, not the thumbnail: a filled slot draws a thumbnail from
  // the pick's cover, and an audio node carries no poster — the toolbar covers
  // the button with the audio icon instead (the `storesCover` comment on
  // `video-slots.ts`'s drivingAudio entry says why). The clear button is what
  // says the slot is holding something whatever the kind is.
  await expect(page.getByTestId('generate-video-driving-audio-clear')).toBeVisible({ timeout: 10_000 });
});

// One node, one panel, one session again: switching to voice cloning, picking
// the recording to clone, and submitting are the steps of a single use, and the
// state each leaves is what the next one reads.
test('voice cloning swaps the voice picker for a slot, and refuses a submit with nothing picked', async ({ page }) => {
  // The candidate rule is the node's TYPE and whether it holds an asset
  // (`CanvasSpace.tsx:3991`), so a seeded audio node exercises the same path a
  // generated one takes without a vendor round trip. Seeded left of the origin
  // for the same reason the talking-head case is: the minimap in the
  // bottom-right corner sits above the panel and takes clicks meant for it.
  const sourceId = crypto.randomUUID();
  const nodeId = crypto.randomUUID();
  await seedNode(sourceId, 'audio', 'data:audio/mpeg;base64,SUQzBAAAAAAAI1RTU0U=', -350);
  await seedNode(nodeId, 'audio', undefined, -50);
  await openGenerate(nodeId);

  // Text to speech first: the picker is there and the slot is not.
  expect(await voiceRowCount(page)).toBe(1);
  await expect(page.getByTestId('generate-audio-tool-ref-audio')).toHaveCount(0);

  await page.getByTestId('generate-audio-mode-trigger').click();
  await page.getByTestId('generate-audio-mode-voice-clone').click();

  // They swap. qwen3 declares no voice param, so a picker would offer a choice
  // that reaches nothing; what it needs instead is a recording to clone.
  await expect(page.getByTestId('generate-audio-tool-ref-audio')).toBeVisible({
    timeout: 15_000,
  });
  expect(await voiceRowCount(page)).toBe(0);
  // Reference stays in both modes: an audio node's edges take text, and a line
  // already written on the canvas is prompt material whichever model runs.
  await expect(page.getByTestId('generate-audio-tool-reference')).toBeVisible();

  // The button stays clickable with the slot empty, and says what is missing —
  // the repo's stated policy for a condition the user can act on
  // (`generate-guards.ts:160-166`).
  await page.getByTestId('generate-prompt-editor').click();
  await page.keyboard.type('Say this in my voice.');
  await expect(page.getByTestId('generate-audio-execute')).toBeEnabled();
  await page.getByTestId('generate-audio-execute').click();
  // Named, not merely present: every other refusal on this panel also raises a
  // toast, so asserting that one appeared says nothing about which condition
  // the gate judged.
  await expect(page.locator('[data-sonner-toast]').first()).toContainText('Pick a voice sample first', {
    timeout: 10_000,
  });

  // Picking fills it. The clear badge, not a thumbnail: an audio node carries
  // no poster, so the button shows the slot's icon (#1946) — the badge is what
  // says it holds something whatever the kind.
  await page.getByTestId('generate-audio-tool-ref-audio').click();
  await visibleSpace(page).locator(`.react-flow__node[data-id="${sourceId}"]`).click();
  await expect(page.getByTestId('generate-audio-ref-audio-clear')).toBeVisible({
    timeout: 10_000,
  });

  // The pick is a value ON THE NODE, so switching back to text to speech and
  // returning finds it still there — and the text-to-speech pass in between shows
  // the picker again rather than a slot holding it.
  await page.getByTestId('generate-audio-mode-trigger').click();
  await page.getByTestId('generate-audio-mode-tts').click();
  await expect(page.getByTestId('generate-audio-settings-trigger')).toBeVisible({
    timeout: 15_000,
  });
  expect(await voiceRowCount(page)).toBe(1);
  await page.getByTestId('generate-audio-mode-trigger').click();
  await page.getByTestId('generate-audio-mode-voice-clone').click();
  await expect(page.getByTestId('generate-audio-ref-audio-clear')).toBeVisible({
    timeout: 15_000,
  });
});

test.describe('reference to music in a window tall enough for its settings', () => {
  // With the style box, the lyrics box and the settings row, the panel runs
  // past a 720px window's bottom, and the settings open above a pill that is
  // already off screen; a wider window keeps the minimap clear of the panel,
  // as agent-proposal-material's does.
  test.use({ viewport: { width: 1500, height: 900 } });

  test('reference to music: style and references or a melody, picked in the settings, and any reference satisfies the gate', async ({ page }) => {
    // Seeded left of the origin: the minimap in the bottom-right corner sits
    // above the panel and takes clicks meant for it (#2051).
    const sourceId = crypto.randomUUID();
    const nodeId = crypto.randomUUID();
    await seedNode(sourceId, 'audio', 'data:audio/mpeg;base64,SUQzBAAAAAAAI1RTU0U=', -350, -240);
    await seedNode(nodeId, 'audio', undefined, -50, -240);
    await openGenerate(nodeId);

    await page.getByTestId('generate-audio-mode-trigger').click();
    await page.getByTestId('generate-audio-mode-a2m').click();

    // Composing from style and references by default: a reference song and a
    // voice to sing with, which Mureka combines freely, and no melody, which it
    // takes only on its own (breatic#1393). None of them is the voice sample the
    // cloning mode asks for.
    await expect(page.getByTestId('generate-audio-tool-music-song')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId('generate-audio-tool-music-vocal')).toBeVisible();
    await expect(page.getByTestId('generate-audio-tool-music-melody')).toHaveCount(0);
    await expect(page.getByTestId('generate-audio-tool-ref-audio')).toHaveCount(0);

    // $0.225 a call is 22.5 credits, part-credits kept (`formatCredits`).
    // Nothing is picked yet, so no upload or clone step is priced in.
    await expect(page.getByTestId('generate-audio-rate')).toHaveText('22.5', {
      timeout: 15_000,
    });

    // With both boxes filled and no slot picked, the click asks for one of
    // the two places on screen. The lyrics go in first because they are
    // refused ahead of the slots — this model demands them too.
    await page.getByTestId('generate-prompt-editor').click();
    await page.keyboard.type('same mood, slower');
    // The lyrics are a row while the style box is open (#1201); opening them
    // puts the caret in their box.
    await page.getByTestId('generate-prompt-group-lyrics-toggle').click();
    await expect(page.getByTestId('generate-lyrics-editor').locator('.ProseMirror')).toBeFocused();
    await page.keyboard.type('same road home');
    await page.getByTestId('generate-audio-execute').click();
    await expect(page.locator('[data-sonner-toast]').first()).toContainText('Pick a song or vocals first', {
      timeout: 10_000,
    });

    // Composing from a melody, chosen in the settings: the melody slot alone,
    // and no style box; the lyrics stay.
    await page.getByTestId('generate-audio-settings-trigger').click();
    await page.getByTestId('generate-param-compose_from-option-melody').click();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('generate-audio-tool-music-melody')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('generate-audio-tool-music-song')).toHaveCount(0);
    await expect(page.getByTestId('generate-audio-tool-music-vocal')).toHaveCount(0);
    await expect(page.getByTestId('generate-prompt-group-prompt')).toHaveCount(0);
    await expect(page.getByTestId('generate-lyrics-editor')).toBeVisible();
    await page.getByTestId('generate-audio-execute').click();
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Pick a melody first' })).toBeVisible({
      timeout: 10_000,
    });

    // The melody alone is enough for the gate.
    await page.getByTestId('generate-audio-tool-music-melody').click();
    await visibleSpace(page).locator(`.react-flow__node[data-id="${sourceId}"]`).click();
    await expect(page.getByTestId('generate-audio-music-melody-clear')).toBeVisible({ timeout: 10_000 });

    // Stopping here rather than clicking submit again: with the gate satisfied
    // the click sends a real task to the vendor and spends what this model
    // bills. What leaves the panel on a melody run is pinned by the unit cases
    // (`AudioGeneratePanelContainer.test.tsx`); what only a real run reaches is
    // the wiring above — the setting shows, the slot renders, the pick lands on
    // the node and the toolbar shows it.
    //
    // The pick and the setting are values ON THE NODE, so a trip through another
    // mode and back finds them still there, and the mode in between offers its
    // own slots rather than these.
    await page.getByTestId('generate-audio-mode-trigger').click();
    await page.getByTestId('generate-audio-mode-voice-clone').click();
    await expect(page.getByTestId('generate-audio-tool-ref-audio')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId('generate-audio-tool-music-melody')).toHaveCount(0);

    await page.getByTestId('generate-audio-mode-trigger').click();
    await page.getByTestId('generate-audio-mode-a2m').click();
    await expect(page.getByTestId('generate-audio-music-melody-clear')).toBeVisible({ timeout: 15_000 });
  });
});

test('Gemini keeps its reading mode and speakers in the settings pill, and its voices a sample language', async ({ page }) => {
  // Design §16: the pill opens a first panel over it, a row there opens a
  // second panel beside it, and the rows read reading mode, then voice.
  // Gemini 3.8 reads the language from the script, so there is no language
  // row; the voice list offers the language its samples play in (#1521).
  const nodeId = crypto.randomUUID();
  await seedNode(nodeId, 'audio', undefined, -350);
  await openGenerate(nodeId);
  await page.getByTestId('generate-model-trigger').click();
  await page.getByTestId('generate-model-option-gemini-3.8-flash-text-to-speech').click();

  const pill = page.getByTestId('generate-audio-settings-trigger');
  await expect(pill).toBeVisible({ timeout: 15_000 });
  expect(await pill.evaluate((el) => getComputedStyle(el).maxWidth)).toBe('150px');
  await pill.click();

  const reading = page.getByTestId('generate-audio-reading-single');
  const voice = page.getByTestId('generate-audio-row-voice_id');
  await expect(voice).toBeVisible();
  await expect(page.getByTestId('generate-audio-row-language')).toHaveCount(0);
  const [r, v, p] = await Promise.all([reading, voice, pill].map((el) => el.boundingBox()));
  expect(r!.y).toBeLessThan(v!.y);
  // The first panel opens over the pill.
  expect(v!.y + v!.height).toBeLessThanOrEqual(p!.y);

  // Voice: a searchable list beside the first panel, its sample language beside the search box.
  await voice.click();
  const second = page.getByTestId('generate-audio-second-panel');
  await expect(second).toBeVisible();
  // Beside the first panel, on whichever side the window has room for it.
  const [vb, sb] = await Promise.all([voice.boundingBox(), second.boundingBox()]);
  const width = page.viewportSize()!.width;
  expect(sb!.x >= vb!.x + vb!.width || sb!.x + sb!.width <= vb!.x).toBe(true);
  expect(sb!.x).toBeGreaterThanOrEqual(0);
  expect(sb!.x + sb!.width).toBeLessThanOrEqual(width);
  const sampleLanguage = page.getByTestId('generate-voice-language');
  await expect(sampleLanguage).toBeVisible();
  const [search, picker] = await Promise.all([page.getByTestId('generate-voice-search').boundingBox(), sampleLanguage.boundingBox()]);
  expect(Math.abs(search!.y - picker!.y)).toBeLessThan(2);
  expect(picker!.x).toBeGreaterThan(search!.x);
  // The list is widened beside the picker so the search box keeps its placeholder whole (#1521).
  expect(Math.round(sb!.width)).toBe(320);
  expect(search!.width).toBeGreaterThanOrEqual(120);
  // The picker's list leaves the voice names to its left readable rather than a sliver of first letters.
  await sampleLanguage.click();
  const languageList = page.getByTestId('generate-voice-language-search').locator('xpath=ancestor::*[@role="dialog"][1]');
  // Measured once the list has finished opening: it grows in from 95%.
  await expect.poll(async () => Math.round((await languageList.boundingBox())?.width ?? 0)).toBe(200);
  await page.keyboard.press('Escape');
  await sampleLanguage.click();
  const options = page.locator('[data-testid^="generate-voice-language-"]:not([data-testid$="-search"])');
  await expect(options).toHaveCount(24);
  // Chosen by fill alone, no tick (design §16.1).
  const chosen = page.locator('[data-testid^="generate-voice-language-"][aria-pressed="true"]');
  await expect(chosen).toHaveCount(1);
  await expect(chosen.locator('svg')).toHaveCount(0);
  const pickedLanguage = (await options.nth(10).innerText()).trim();
  await options.nth(10).click();
  await expect(page.getByTestId('generate-voice-language-search')).toHaveCount(0);
  await expect(sampleLanguage).toContainText(pickedLanguage);

  // Dialogue: the voice row gives way to one voice row per speaker (#2256).
  await page.getByTestId('generate-audio-reading-dialogue').click();
  await expect(page.getByTestId('generate-audio-row-voice_id')).toHaveCount(0);
  const first = page.getByTestId('generate-audio-row-speakers-0');
  const secondSpeaker = page.getByTestId('generate-audio-row-speakers-1');
  await expect(first).toContainText('Speaker 1');
  await expect(secondSpeaker).toContainText('Speaker 2');
  await expect(page.getByTestId('generate-audio-row-speakers-2')).toHaveCount(0);

  // A speaker opens its name over the same voice list the single voice uses.
  await first.click();
  await expect(second).toBeVisible();
  const name = page.getByTestId('generate-audio-speaker-name');
  await name.fill('Ada');
  await name.press('Enter');
  await expect(first).toContainText('Ada');
  const voices = page.locator('[data-testid^="generate-voice-option-"]');
  await expect(voices.first()).toBeVisible({ timeout: 15_000 });
  const picked = await voices.nth(1).innerText();
  await voices.nth(1).click();
  await expect(second).toBeHidden();
  await expect(first).toContainText(`Ada · ${picked.trim()}`);

  // The other speaker opens on a clean search.
  await first.click();
  await page.getByTestId('generate-voice-search').fill('zzz');
  await secondSpeaker.click();
  await expect(page.getByTestId('generate-voice-search')).toHaveValue('');
  await expect(page.getByTestId('generate-audio-speaker-name')).toHaveValue('');
  await expect(secondSpeaker).toHaveAttribute('aria-expanded', 'true');
  await expect(first).toHaveAttribute('aria-expanded', 'false');
  // The rows cross-fade their fill; shoot once the closed row has faded out.
  await expect(first).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await page.screenshot({ path: test.info().outputPath('gemini-speakers.png') });

  // A speaker left unnamed is refused on submit, naming the speakers.
  await page.keyboard.press('Escape');
  await page.getByTestId('generate-prompt-editor').click();
  await page.keyboard.type('Ada: Hello. Bo: Hi.');
  await page.getByTestId('generate-audio-execute').click();
  await expect(page.locator('[data-sonner-toast]').first()).toContainText('Fill in the speakers', {
    timeout: 10_000,
  });
});

test('a Gemini dialogue is written one line per turn, the speaker picked, and sent as the script', async ({ page }) => {
  // inner#1825 design 8.5: lines carry their speaker; names and colons are ours to add.
  const nodeId = crypto.randomUUID();
  await seedNode(nodeId, 'audio', undefined, -350);
  await openGenerate(nodeId);
  await page.getByTestId('generate-model-trigger').click();
  await page.getByTestId('generate-model-option-gemini-3.8-flash-text-to-speech').click();

  const pill = page.getByTestId('generate-audio-settings-trigger');
  await expect(pill).toBeVisible({ timeout: 15_000 });
  await pill.click();
  await page.getByTestId('generate-audio-reading-dialogue').click();
  const first = page.getByTestId('generate-audio-row-speakers-0');
  const secondSpeaker = page.getByTestId('generate-audio-row-speakers-1');
  const name = page.getByTestId('generate-audio-speaker-name');
  const voices = page.locator('[data-testid^="generate-voice-option-"]');
  // A name is kept by moving to the other row; Escape drops what is typed.
  await first.click();
  await name.fill('Ava');
  await secondSpeaker.click();
  await name.fill('Leo');
  await first.click();
  await expect(first).toContainText('Ava');
  await expect(secondSpeaker).toContainText('Leo');
  await expect(voices.first()).toBeVisible({ timeout: 15_000 });
  await voices.nth(0).click();
  await secondSpeaker.click();
  await voices.nth(1).click();
  await expect(first).toContainText('Ava ·');
  await expect(secondSpeaker).toContainText('Leo ·');
  await rowNamesWhole(page, [first, secondSpeaker]);
  await expect(async () => {
    await page.keyboard.press('Escape');
    await expect(pill).toHaveAttribute('aria-expanded', 'false', { timeout: 500 });
  }).toPass({ timeout: 5_000 });

  const prompt = page.getByTestId('generate-prompt-editor');
  const speakers = prompt.getByTestId('dialogue-line-speaker');
  const lines = prompt.locator('.dialogue-line');
  await expect(speakers).toHaveText(['Ava']);
  await lines.first().locator('p').click();
  await page.keyboard.type('Hello there.');
  await page.keyboard.press('Enter');
  await expect(speakers).toHaveText(['Ava', 'Leo']);
  await page.keyboard.type('Hi.');

  // Add line goes to the other speaker, and an empty line says whose it is.
  await page.getByTestId('dialogue-add-line').click();
  await expect(speakers).toHaveText(['Ava', 'Leo', 'Ava']);
  await expect(lines.nth(2).locator('p.is-empty')).toHaveAttribute('data-placeholder', 'Ava\'s line');

  // An empty line runs the way the interface reads, so its placeholder starts beside its speaker; words take their own way (inner#2466).
  const empty = lines.nth(2).locator('p');
  for (const [language, runs, words, wordsRun] of [['ar', 'rtl', 'Go', 'ltr'], ['en', 'ltr', 'مرحبا', 'rtl']] as const) {
    await changeLanguage(page, language);
    await expect.soft(empty, `an empty line in ${language}`).toHaveCSS('direction', runs);
    await expect.soft(lines.first().locator('p'), `a written line in ${language}`).toHaveCSS('direction', 'ltr');
    await empty.click();
    await expect(prompt.locator('.ProseMirror')).toBeFocused();
    await page.keyboard.type(words);
    await expect(empty).toHaveText(words);
    await expect.soft(empty, `a line of "${words}" in ${language}`).toHaveCSS('direction', wordsRun);
    for (const _ of words) await page.keyboard.press('Backspace');
    await expect(empty).toHaveClass(/is-empty/);
  }
  await lines.nth(2).hover();
  await lines.nth(2).getByTestId('dialogue-line-remove').click();
  await expect(speakers).toHaveText(['Ava', 'Leo']);

  // A pasted script lands one line per turn, its typed names taken off.
  await page.getByTestId('dialogue-add-line').click();
  await expect(speakers).toHaveText(['Ava', 'Leo', 'Ava']);
  await prompt.locator('.ProseMirror').evaluate((editor) => {
    const data = new DataTransfer();
    data.setData('text/plain', 'Ava: Go.\nLeo\uFF1ANow.');
    editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(speakers).toHaveText(['Ava', 'Leo', 'Ava', 'Leo']);

  let sent: { params?: Record<string, unknown> } | null = null;
  await page.route('**/canvas/tasks', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    sent = route.request().postDataJSON() as { params?: Record<string, unknown> };
    // A final answer, so the press does not send it again (inner#1490).
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: { id: crypto.randomUUID(), status: 'queued' } }),
    });
  });
  await page.getByTestId('generate-audio-execute').click();
  await expect.poll(() => sent, { timeout: 15_000 }).not.toBeNull();
  const params = (sent as { params?: Record<string, unknown> } | null)?.params ?? {};
  expect(params.prompt).toBe('Ava: Hello there.\nLeo: Hi.\nAva: Go.\nLeo: Now.');
  expect(params).not.toHaveProperty('voice_id');
});

/**
 * Drag a connection from one node's out handle onto another's in handle, the
 * way a hand does.
 * @param page - The page.
 * @param from - The node the edge leaves.
 * @param to - The node it enters.
 * @throws {Error} When either handle is not on screen.
 */
async function dragEdge(page: Page, from: string, to: string): Promise<void> {
  const node = (id: string): Locator => visibleSpace(page).locator(`.react-flow__node[data-id="${id}"]`);
  const [out, into] = await Promise.all([
    node(from).locator('.react-flow__handle.source').first().boundingBox(),
    node(to).locator('.react-flow__handle.target').first().boundingBox(),
  ]);
  if (out === null || into === null) throw new Error(`no handle to drag from ${from} to ${to}`);
  await page.mouse.move(out.x + out.width / 2, out.y + out.height / 2);
  await page.mouse.down();
  await page.mouse.move(into.x + into.width / 2, into.y + into.height / 2, { steps: 12 });
  await page.mouse.up();
}

test('a video and a picture connect into an audio node, and its reference rail shows both as unusable', async ({ page }) => {
  // Design §12, web row (inner#1825): the canvas takes these edges now, and no
  // audio model reads a video or a picture from its reference pool, so the
  // rail lists them dimmed and refuses to insert them.
  await page.route('https://smoke-media.test/**', (route) =>
    route.fulfill({
      status: 200,
      body: readFileSync(join(__dirname, '../fixtures/mini-tools/driving.mp4')),
      headers: { 'access-control-allow-origin': '*', 'content-type': 'video/mp4' },
    }),
  );
  const videoId = crypto.randomUUID();
  const imageId = crypto.randomUUID();
  const audioId = crypto.randomUUID();
  await seedNode(videoId, 'video', 'https://smoke-media.test/clip.mp4', -700, -300);
  await seedNode(imageId, 'image', PIXEL_PNG, -700, 0);
  await seedNode(audioId, 'audio', undefined, -200, -150);
  await page.getByTestId('viewport-toolbar').getByRole('button', { name: 'Fit to viewport', exact: true }).click();
  await page.waitForTimeout(600);

  await dragEdge(page, videoId, audioId);
  await dragEdge(page, imageId, audioId);
  const edges = visibleSpace(page).locator('.react-flow__edge');
  await expect(edges).toHaveCount(2, { timeout: 10_000 });

  await openGenerate(audioId);
  const rows = page.locator('[data-testid^="generate-ref-insert-"]');
  await expect(rows).toHaveCount(2, { timeout: 15_000 });
  for (const row of await rows.all()) {
    await expect(row).toHaveAttribute('aria-disabled', 'true');
    await expect(row).toHaveCSS('opacity', '0.5');
  }
  // Pressed where it sits: Playwright takes an aria-disabled row for one it
  // cannot click, and this one answers a click with a toast.
  const box = await rows.first().boundingBox();
  if (box === null) throw new Error('the first reference row has no box');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator('[data-sonner-toast][data-type="warning"]').first()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('generate-prompt-editor').locator('[data-reference-mention]')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('audio-picture-references.png') });
});

test('every voice of the default model plays its sample from the list', async ({ page }) => {
  // Design §16.4: none of Inworld, Gemini and MiniMax gives a sample we can
  // serve as-is (Inworld's preview needs its key, Gemini's clips carry no clear
  // licence, MiniMax has none), so each voice has one of ours, served from the
  // one address every deployment plays them from (#2239).
  const nodeId = crypto.randomUUID();
  await seedNode(nodeId, 'audio', undefined, -350);
  await openGenerate(nodeId);
  await page.getByTestId('generate-audio-settings-trigger').click();
  await page.getByTestId('generate-audio-row-voice_id').click();

  const rows = page.locator('[data-testid^="generate-voice-option-"]');
  await expect(rows.first()).toBeVisible({ timeout: 20_000 });
  const samples = page.locator('[data-testid^="generate-voice-sample-"]');
  expect(await samples.count()).toBe(await rows.count());

  const answered = page.waitForResponse((r) => r.url().includes('/voice-samples/'));
  await samples.first().click();
  // An audio element asks for a byte range, so the bucket answers 206.
  expect([200, 206]).toContain((await answered).status());
  await expect(samples.first()).toHaveAttribute('data-playing', 'true');
  // The play button sits at the right end of its row (design §16.1).
  const [row, button] = await Promise.all([
    rows.first().locator('..').boundingBox(),
    samples.first().boundingBox(),
  ]);
  expect(row!.x + row!.width - (button!.x + button!.width)).toBeLessThan(8);
  // Its playing ring, drawn 3px outside the button, stays clear of the 8px
  // scrollbar rail the list overlays on its right edge.
  const viewport = await page
    .getByTestId('generate-voice-list-body')
    .locator('[data-radix-scroll-area-viewport]')
    .boundingBox();
  expect(button!.x + button!.width + 3).toBeLessThanOrEqual(viewport!.x + viewport!.width - 8);
});

test('a sample speaks the language of its voice, or the one picked for a Gemini voice', async ({ page }) => {
  // User 2026-09-29: a Mandarin voice's sample is in Mandarin; a Gemini voice
  // plays its sample in the sample language picked in its voice list (#1521).
  const nodeId = crypto.randomUUID();
  await seedNode(nodeId, 'audio', undefined, -350);
  await openGenerate(nodeId);
  const pill = page.getByTestId('generate-audio-settings-trigger');

  await page.getByTestId('generate-model-trigger').click();
  await page.getByTestId('generate-model-option-minimax-speech-2.8-hd').click();
  await pill.click();
  await page.getByTestId('generate-audio-row-voice_id').click();
  await page.getByTestId('generate-voice-search').fill('Mandarin');
  const mandarin = page.locator('[data-testid^="generate-voice-sample-Chinese (Mandarin)_"]').first();
  await expect(mandarin).toBeVisible({ timeout: 20_000 });
  const heard = page.waitForRequest((r) => r.url().includes('/voice-samples/'));
  await mandarin.click();
  expect((await heard).url()).toContain('/minimax-speech-2.8-hd/zh/');
  await expect(async () => {
    await page.keyboard.press('Escape');
    await expect(pill).toHaveAttribute('aria-expanded', 'false', { timeout: 500 });
  }).toPass({ timeout: 5_000 });

  await page.getByTestId('generate-model-trigger').click();
  await page.getByTestId('generate-model-option-gemini-3.8-flash-text-to-speech').click();
  await pill.click();
  await page.getByTestId('generate-audio-row-voice_id').click();
  await page.getByTestId('generate-voice-language').click();
  await page.getByTestId('generate-voice-language-ja').click();
  // A pick closes the language list; its exit runs before the next key reaches the panel.
  await expect(page.getByTestId('generate-voice-language-search')).toHaveCount(0);
  const sample = page.locator('[data-testid^="generate-voice-sample-"]').first();
  await expect(sample).toBeVisible({ timeout: 20_000 });
  // Only this model's samples: the Mandarin one above may still be answering.
  const heardJa = page.waitForResponse((r) => r.url().includes('/voice-samples/gemini-3.8-flash-text-to-speech/'));
  await sample.click();
  const answer = await heardJa;
  expect(answer.url()).toContain('/gemini-3.8-flash-text-to-speech/ja/');
  // The sample is served, so a key the catalog names but nobody uploaded fails here.
  expect(answer.status()).toBeLessThan(400);
});
