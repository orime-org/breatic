// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Recording into an audio node, and a video's first and last frame from its menu, on the running app (inner#1697).
 *
 * The microphone is Chromium's own fake device, a beep every half second, and headless Chromium plays nothing aloud. What a
 * real system does with its permission dialog, an unplugged device and Safari are walked by hand.
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, type Locator, type Page } from 'playwright/test';
import { test } from '../helpers/slot';

import { registerCanvasStage, seedNode } from '../helpers/audio-panel';
import { deleteSpace, visibleSpace } from '../helpers/space';
import { roomForUploads } from '../helpers/upload-budget';
import { documentNodes, ffmpeg, nodeOf, openCanvas, presented, probe, stored, upload, type Canvas } from '../helpers/video-canvas';
import { smokeProjectId } from '../helpers/project';

test.use({
  viewport: { width: 1440, height: 900 },
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
});

/**
 * Keep a picture of the panel for the run's report.
 * @param page - The page.
 * @param name - The state it shows.
 */
async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

/**
 * Open the record panel from an audio node's menu.
 * @param page - The page.
 * @param nodeId - The node.
 * @returns The panel.
 */
async function openRecord(page: Page, nodeId: string): Promise<Locator> {
  await visibleSpace(page).locator(`.react-flow__node[data-id="${nodeId}"]`).click({ button: 'right' });
  await page.getByTestId('node-menu-record').click();
  const panel = visibleSpace(page).getByTestId('record-panel');
  await expect(panel).toBeVisible();
  return panel;
}

/**
 * How much of a drawn wave is not empty.
 * @param panel - The record panel.
 * @returns The painted pixels, over every canvas in the panel, shadow roots included.
 */
function painted(panel: Locator): Promise<number> {
  return panel.evaluate((root) => {
    const canvases: HTMLCanvasElement[] = [];
    const walk = (at: ParentNode): void => at.querySelectorAll('*').forEach((el) => {
      if (el instanceof HTMLCanvasElement) canvases.push(el);
      if (el.shadowRoot !== null) walk(el.shadowRoot);
    });
    walk(root);
    return canvases.reduce((sum, canvas) => {
      if (canvas.width === 0 || canvas.height === 0) return sum;
      const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
      let seen = 0;
      for (let at = 3; at < data.length; at += 4) if (data[at]! > 0) seen += 1;
      return sum + seen;
    }, 0);
  });
}

/**
 * Record for some seconds and stop.
 * @param panel - The record panel, ready.
 * @param seconds - How long the timer runs first.
 */
async function recordFor(panel: Locator, seconds: number): Promise<void> {
  await panel.getByRole('button', { name: 'Start recording' }).click();
  await expect(panel.getByTestId('record-time')).toHaveText(new RegExp(`0:0${String(seconds)}`), { timeout: 15_000 });
  await panel.getByRole('button', { name: 'Stop' }).click();
  await expect(panel.getByRole('button', { name: 'Use', exact: true })).toBeEnabled({ timeout: 10_000 });
}

test.describe('the record panel', () => {
  registerCanvasStage();

  test('records, pauses, plays back, and asks before a take is thrown away', async ({ page }) => {
    const id = randomUUID();
    await seedNode(id, 'audio');
    const other = randomUUID();
    await seedNode(other, 'audio');
    const panel = await openRecord(page, id);
    const start = panel.getByRole('button', { name: 'Start recording' });
    await expect(start).toBeEnabled({ timeout: 10_000 });
    await expect(panel.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
    await expect(panel).toContainText('Up to 10 min');
    await expect.poll(() => painted(panel), { timeout: 10_000 }).toBeGreaterThan(50);
    await shot(page, '1-ready');

    await start.click();
    await expect(panel.getByTestId('record-count')).toHaveText('3');
    await shot(page, '2-countdown');
    await panel.getByRole('button', { name: 'Cancel' }).click();
    await expect(start).toBeEnabled();
    await start.click();

    const time = panel.getByTestId('record-time');
    await expect(time).toHaveText(/0:02/, { timeout: 15_000 });
    await shot(page, '3-recording');
    await panel.getByRole('button', { name: 'Pause' }).click();
    const held = await time.textContent();
    await page.waitForTimeout(1_500);
    await expect(time).toHaveText(held!);
    await shot(page, '4-paused');

    // Elsewhere on the canvas keeps the panel, undo is refused and says so.
    await visibleSpace(page).locator('.react-flow__pane').click({ position: { x: 120, y: 700 } });
    await expect(panel).toBeVisible();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(page.getByText('Use or discard the recording first.')).toBeVisible();

    await panel.getByRole('button', { name: 'Resume' }).click();
    await expect(time).not.toHaveText(held!, { timeout: 5_000 });
    await panel.getByRole('button', { name: 'Stop' }).click();
    await expect(panel.getByRole('button', { name: 'Use', exact: true })).toBeEnabled({ timeout: 10_000 });
    await expect.poll(() => painted(panel)).toBeGreaterThan(50);
    await shot(page, '5-review');
    await panel.getByRole('button', { name: 'Play' }).click();
    await expect(panel.getByRole('button', { name: 'Pause' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Play' })).toBeVisible({ timeout: 10_000 });

    await panel.getByRole('button', { name: 'Close' }).click();
    const ask = page.getByRole('alertdialog');
    await expect(ask).toContainText('Discard this recording?');
    await page.waitForTimeout(400);
    await shot(page, '6-discard');
    await ask.getByRole('button', { name: 'Keep' }).click();
    await expect(panel.getByRole('button', { name: 'Use', exact: true })).toBeEnabled();

    // Replace, chosen on another node meanwhile, still waits for its node once the take is gone.
    await visibleSpace(page).locator(`.react-flow__node[data-id="${other}"]`).click({ button: 'right' });
    await page.getByTestId('node-menu-replace').click();
    const pick = page.getByText('Click a node of the same kind to use its content');
    await expect(pick).toBeVisible();
    await panel.getByRole('button', { name: 'Close' }).click();
    await ask.getByRole('button', { name: 'Discard' }).click();
    await expect(panel).toHaveCount(0);
    await expect(pick).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(pick).toHaveCount(0);
  });

  test('keeps recording on another tab, and holds back closing the tab and deleting the node', async ({ page }) => {
    const id = randomUUID();
    await seedNode(id, 'audio');
    const script = randomUUID();
    await seedNode(script, 'image');
    const spaceId = (await visibleSpace(page).getAttribute('data-space-outlet'))!;
    let panel = await openRecord(page, id);
    await panel.getByRole('button', { name: 'Start recording' }).click();
    const time = panel.getByTestId('record-time');
    await expect(time).toHaveText(/0:01/, { timeout: 15_000 });
    const other = visibleSpace(page).locator(`.react-flow__node[data-id="${script}"]`);
    await other.click();
    await expect(other).toHaveClass(/selected/);

    await page.locator(`[data-testid^="space-tab-name-"]:not([data-testid="space-tab-name-${spaceId}"])`).first().click();
    await expect(visibleSpace(page)).not.toHaveAttribute('data-space-outlet', spaceId);
    await page.waitForTimeout(3_000);
    await page.getByTestId(`space-tab-name-${spaceId}`).click();
    panel = visibleSpace(page).getByTestId('record-panel');
    await expect(panel.getByTestId('record-time')).toHaveText(/0:0[4-9]/);
    await expect(other).toHaveClass(/selected/);

    await visibleSpace(page).locator(`.react-flow__node[data-id="${id}"]`).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete node' }).click();
    await expect(page.getByText('Use or discard the recording first.')).toBeVisible();
    await expect(visibleSpace(page).locator(`.react-flow__node[data-id="${id}"]`)).toBeVisible();

    await page.getByTestId(`space-tab-name-${spaceId}`).hover();
    await page.getByTestId(`space-tab-close-${spaceId}`).click();
    await expect(page.getByText('An operation is still in progress')).toBeVisible();
    await shot(page, 'close-tab');
    await expect(panel.getByTestId('record-time')).toBeVisible();
    await panel.getByRole('button', { name: 'Stop' }).click();
    await panel.getByRole('button', { name: 'Close' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click();
    await expect(panel).toHaveCount(0);
  });

  test('gives its place to another panel before anything is recorded, and keeps a take from a double click and from Escape meant for the note tool', async ({ page }) => {
    const id = randomUUID();
    await seedNode(id, 'audio');
    let uploads = 0;
    await page.route('**/assets/upload-ticket', async (route) => { uploads += 1; await route.abort(); });
    for (const counting of [false, true]) {
      const panel = await openRecord(page, id);
      await expect(panel.getByRole('button', { name: 'Start recording' })).toBeEnabled();
      if (counting) await panel.getByRole('button', { name: 'Start recording' }).click();
      await visibleSpace(page).locator(`.react-flow__node[data-id="${id}"]`).click({ button: 'right' });
      await page.getByTestId('node-menu-history').click();
      await expect(panel).toHaveCount(0);
      await expect(visibleSpace(page).getByTestId('node-history-empty')).toBeVisible();
      await page.keyboard.press('Escape');
    }

    const panel = await openRecord(page, id);
    await panel.getByRole('button', { name: 'Start recording' }).click();
    await expect(panel.getByTestId('record-time')).toHaveText(/0:02/, { timeout: 15_000 });
    const tool = page.getByTestId('tool-comment');
    await tool.click();
    await expect(tool).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    await expect(tool).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    await panel.getByRole('button', { name: 'Stop' }).dblclick({ delay: 60 });
    await expect(panel.getByRole('button', { name: 'Use', exact: true })).toBeEnabled();
    await page.waitForTimeout(500);
    expect(uploads).toBe(0);
  });

  test('says to refresh the page when the recording library cannot be loaded, and records after it', async ({ page }) => {
    const id = randomUUID();
    await seedNode(id, 'audio');
    await page.route(/extendable-media-recorder/, (route) => route.abort());
    const panel = await openRecord(page, id);
    await expect(panel.getByText('Recording could not be loaded')).toBeVisible();
    await expect(panel.getByText('Refresh the page to use it.')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Try again' })).toHaveCount(0);

    await page.unroute(/extendable-media-recorder/);
    await Promise.all([page.waitForEvent('load'), panel.getByRole('button', { name: 'Reload page' }).click()]);
    await expect((await openRecord(page, id)).getByRole('button', { name: 'Start recording' })).toBeEnabled();
  });

  test('offers another microphone when the one remembered will not open, and keeps to it', async ({ page }) => {
    const id = randomUUID();
    await seedNode(id, 'audio');
    const good = await page.evaluate(async () => {
      const devices = navigator.mediaDevices;
      const real = devices.getUserMedia.bind(devices);
      (await real({ audio: true })).getTracks().forEach((track) => track.stop());
      const [other] = (await devices.enumerateDevices()).filter((device) => device.kind === 'audioinput' && device.deviceId !== 'default');
      // Every microphone but one is held by another app.
      devices.getUserMedia = (constraints) => {
        const asked = (constraints?.audio as MediaTrackConstraints).deviceId as { exact?: string } | undefined;
        return asked?.exact === other!.deviceId ? real(constraints) : Promise.reject(new DOMException('in use', 'NotReadableError'));
      };
      return other!.label;
    });
    const panel = await openRecord(page, id);
    await expect(panel).toContainText('The microphone could not be opened');
    await shot(page, 'blocked-pick');
    await panel.getByTestId('record-microphone').click();
    await page.getByRole('option', { name: good, exact: true }).click();
    await expect(panel.getByRole('button', { name: 'Start recording' })).toBeEnabled({ timeout: 10_000 });
    await expect(panel.getByTestId('record-microphone')).toContainText(good);
    await panel.getByRole('button', { name: 'Close' }).click();
    await expect((await openRecord(page, id)).getByRole('button', { name: 'Start recording' })).toBeEnabled({ timeout: 10_000 });
  });

  test('follows the system default before recording, and names the microphone it records from after', async ({ page }) => {
    const id = randomUUID();
    await seedNode(id, 'audio');
    const panel = await openRecord(page, id);
    const picker = panel.getByTestId('record-microphone');
    await expect(picker).toContainText('Fake Default Audio Input', { timeout: 10_000 });
    /**
     * The system default moves to another microphone: the browser gives its entry another name and reports a change.
     * @param label - The entry's name from now on.
     */
    const moveDefault = (label: string): Promise<void> => page.evaluate((name) => {
      const devices = navigator.mediaDevices;
      const real = MediaDevices.prototype;
      devices.enumerateDevices = async () => (await real.enumerateDevices.call(devices)).map((device) => (
        device.kind === 'audioinput' && device.deviceId === 'default' ? { kind: device.kind, deviceId: device.deviceId, groupId: device.groupId, label: name } as MediaDeviceInfo : device));
      devices.getUserMedia = async (constraints) => {
        const stream = await real.getUserMedia.call(devices, constraints);
        Object.defineProperty(stream.getAudioTracks()[0]!, 'label', { value: name });
        return stream;
      };
      devices.dispatchEvent(new Event('devicechange'));
    }, label);
    await moveDefault('Default - Headset');
    await expect(picker).toContainText('Default - Headset');
    await panel.getByRole('button', { name: 'Start recording' }).click();
    await expect(panel.getByTestId('record-time')).toBeVisible({ timeout: 10_000 });
    await moveDefault('Default - Desk');
    await page.waitForTimeout(500);
    await expect(picker).toContainText('Default - Headset');
    await shot(page, 'default-moved');
  });

  test('opens the microphone that is left when the open one is unplugged, and says there is none once the last one goes', async ({ page }) => {
    const id = randomUUID();
    await seedNode(id, 'audio');
    await page.evaluate(() => {
      const devices = navigator.mediaDevices;
      const real = devices.getUserMedia.bind(devices);
      const names = ['Headset', 'Built-in'];
      // The system's default, named after the one that is left.
      let label = '';
      devices.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'default', groupId: 'one', label } as MediaDeviceInfo];
      devices.getUserMedia = async (constraints) => {
        const name = names.shift();
        if (name === undefined) throw new DOMException('none', 'NotFoundError');
        label = name;
        const stream = await real(constraints);
        const track = stream.getAudioTracks()[0]!;
        Object.defineProperty(track, 'label', { value: name });
        window.addEventListener('unplug-microphone', () => {
          track.stop();
          track.dispatchEvent(new Event('ended'));
          devices.dispatchEvent(new Event('devicechange'));
        }, { once: true });
        return stream;
      };
    });
    const unplug = (): Promise<void> => page.evaluate(() => { window.dispatchEvent(new Event('unplug-microphone')); });
    const panel = await openRecord(page, id);
    const picker = panel.getByTestId('record-microphone');
    await expect(picker).toContainText('Headset', { timeout: 10_000 });
    await panel.getByRole('button', { name: 'Start recording' }).click();
    await expect(panel.getByTestId('record-count')).toBeVisible();
    await unplug();
    await expect(picker).toContainText('Built-in');
    await expect(panel.getByRole('button', { name: 'Start recording' })).toBeEnabled();
    await shot(page, 'unplugged-another');
    await unplug();
    await expect(panel).toContainText('No microphone found');
  });

  test('goes back to the microphone picked once it is plugged in again, and says so when one keeps going away', async ({ page }) => {
    const id = randomUUID();
    await seedNode(id, 'audio');
    // The browser's own microphones, one of which can be out, and each of which can end soon after it opens.
    await page.evaluate(() => {
      const devices = navigator.mediaDevices;
      const real = MediaDevices.prototype;
      const now = Object.assign(window, { mic: { out: '', ends: false, opens: 0, track: null as MediaStreamTrack | null } }).mic;
      devices.enumerateDevices = async () => (await real.enumerateDevices.call(devices)).filter((device) => device.deviceId !== now.out);
      devices.getUserMedia = async (constraints) => {
        const asked = (constraints?.audio as MediaTrackConstraints).deviceId as { exact?: string } | undefined;
        if (asked?.exact !== undefined && asked.exact === now.out) throw new OverconstrainedError('deviceId');
        const stream = await real.getUserMedia.call(devices, constraints);
        const [track] = stream.getAudioTracks();
        now.track = track!;
        now.opens += 1;
        if (now.ends) setTimeout(() => track!.dispatchEvent(new Event('ended')), 200);
        return stream;
      };
    });
    type Mics = { mic: { out: string; ends: boolean; opens: number; track: MediaStreamTrack | null } };
    const panel = await openRecord(page, id);
    const picker = panel.getByTestId('record-microphone');
    const start = panel.getByRole('button', { name: 'Start recording' });
    await expect(picker).toContainText('Fake Default Audio Input', { timeout: 10_000 });
    await picker.click();
    await page.getByRole('option', { name: 'Fake Audio Input 1', exact: true }).click();
    await expect(picker).toContainText('Fake Audio Input 1');
    await expect(start).toBeEnabled({ timeout: 10_000 });

    await page.evaluate(() => {
      const { mic } = window as unknown as Mics;
      mic.out = mic.track!.getSettings().deviceId!;
      mic.track!.dispatchEvent(new Event('ended'));
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    });
    await expect(picker).toContainText('Fake Default Audio Input', { timeout: 10_000 });
    await page.evaluate(() => {
      (window as unknown as Mics).mic.out = '';
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    });
    await expect(picker).toContainText('Fake Audio Input 1', { timeout: 10_000 });
    await expect(start).toBeEnabled();

    // Out again, and the one standing in is chosen from the list, where it is the marked one: it stays.
    await page.evaluate(() => {
      const { mic } = window as unknown as Mics;
      mic.out = mic.track!.getSettings().deviceId!;
      mic.track!.dispatchEvent(new Event('ended'));
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    });
    await expect(picker).toContainText('Fake Default Audio Input', { timeout: 10_000 });
    await picker.click();
    await page.getByRole('option', { name: /Fake Default Audio Input/ }).first().click();
    await expect(start).toBeEnabled({ timeout: 10_000 });
    await page.evaluate(() => {
      (window as unknown as Mics).mic.out = '';
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    });
    await page.waitForTimeout(500);
    await expect(picker).toContainText('Fake Default Audio Input');
    await picker.click();
    await page.getByRole('option', { name: 'Fake Audio Input 1', exact: true }).click();
    await expect(picker).toContainText('Fake Audio Input 1');
    await expect(start).toBeEnabled({ timeout: 10_000 });

    const before = await page.evaluate(() => {
      const { mic } = window as unknown as Mics;
      mic.ends = true;
      mic.track!.dispatchEvent(new Event('ended'));
      return mic.opens;
    });
    await expect(panel).toContainText('The microphone could not be opened', { timeout: 10_000 });
    await page.waitForTimeout(1000);
    await expect(panel).toContainText('The microphone could not be opened');
    expect(await page.evaluate(() => (window as unknown as Mics).mic.opens) - before).toBe(1);
    await shot(page, 'keeps-ending');
    await page.evaluate(() => { (window as unknown as Mics).mic.ends = false; });
    await panel.getByRole('button', { name: 'Try again' }).click();
    await expect(start).toBeEnabled({ timeout: 10_000 });
    await expect(picker).toContainText('Fake Audio Input 1');
  });

  test('opens the microphone picked from the list while the panel is still changing to a new default', async ({ page }) => {
    const id = randomUUID();
    await seedNode(id, 'audio');
    const panel = await openRecord(page, id);
    const picker = panel.getByTestId('record-microphone');
    await expect(picker).toContainText('Fake Default Audio Input', { timeout: 10_000 });
    await picker.click();
    // The default moves, and the browser takes until `microphone-opens` to open the new one.
    await page.evaluate(() => {
      const devices = navigator.mediaDevices;
      const real = MediaDevices.prototype;
      devices.enumerateDevices = async () => (await real.enumerateDevices.call(devices)).map((device) => (
        device.kind === 'audioinput' && device.deviceId === 'default' ? { kind: device.kind, deviceId: device.deviceId, groupId: device.groupId, label: 'Default - Headset' } as MediaDeviceInfo : device));
      let held = false;
      devices.getUserMedia = async (constraints) => {
        if (!held) {
          held = true;
          await new Promise((resolve) => { window.addEventListener('microphone-opens', resolve, { once: true }); });
        }
        return real.getUserMedia.call(devices, constraints);
      };
      devices.dispatchEvent(new Event('devicechange'));
    });
    await expect(panel).toContainText('Opening the microphone');
    await page.getByRole('option', { name: 'Fake Audio Input 2' }).click();
    await page.evaluate(() => { window.dispatchEvent(new Event('microphone-opens')); });
    await expect(panel.getByRole('button', { name: 'Start recording' })).toBeEnabled({ timeout: 10_000 });
    await expect(picker).toContainText('Fake Audio Input 2');
  });

  test('says why the microphone cannot be used, and opens it once it can be', async ({ page }) => {
    const id = randomUUID();
    await seedNode(id, 'audio');
    await page.evaluate(() => {
      const devices = navigator.mediaDevices;
      const real = devices.getUserMedia.bind(devices);
      const refusals = ['NotAllowedError', 'NotFoundError', 'NotReadableError'];
      devices.getUserMedia = (constraints) => {
        const name = refusals.shift();
        return name === undefined ? real(constraints) : Promise.reject(new DOMException('refused', name));
      };
    });
    const panel = await openRecord(page, id);
    const titles = ['No access to the microphone', 'No microphone found', 'The microphone could not be opened'];
    for (const [at, title] of titles.entries()) {
      await expect(panel).toContainText(title);
      await shot(page, `blocked-${String(at)}`);
      await panel.getByRole('button', { name: 'Try again' }).click();
    }
    await expect(panel.getByRole('button', { name: 'Start recording' })).toBeEnabled({ timeout: 10_000 });
    // Nothing was recorded, so a click elsewhere closes the panel.
    await visibleSpace(page).locator('.react-flow__pane').click({ position: { x: 120, y: 700 } });
    await expect(panel).toHaveCount(0);
  });

  test('puts the take in the node as a WAV file, and a second one leaves the first in the history @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
    test.setTimeout(4 * 60_000);
    const id = randomUUID();
    await seedNode(id, 'audio');
    const spaceId = await visibleSpace(page).getAttribute('data-space-outlet');
    const c: Canvas = { page, projectId: smokeProjectId(), spaceId: spaceId!, media: '', sources: new Map() };
    const contents: string[] = [];
    for (const seconds of [2, 3]) {
      await roomForUploads(1);
      const panel = await openRecord(page, id);
      await recordFor(panel, seconds);
      if (contents.length > 0) await expect(panel).toContainText('Replaces what the node holds now');
      const take = panel.getByTestId('media-element');
      await take.evaluate(async (audio: HTMLAudioElement) => { audio.muted = true; audio.loop = true; await audio.play(); });
      const stopped = take.evaluate((audio: HTMLAudioElement) => new Promise<boolean>((resolve) => {
        audio.addEventListener('pause', () => resolve(audio.isConnected), { once: true });
      }));
      await panel.getByRole('button', { name: 'Use', exact: true }).click();
      expect(await stopped, 'the take stops while the panel is still there').toBe(true);
      await expect(panel).toHaveCount(0, { timeout: 60_000 });
      await expect.poll(async () => {
        const at = (await documentNodes(c)).find((n) => n.id === id)?.content ?? '';
        return at !== '' && !contents.includes(at) ? at : '';
      }, { timeout: 90_000, intervals: [1_000] }).toMatch(/^https?:.*\.wav$/);
      contents.push((await documentNodes(c)).find((n) => n.id === id)!.content);

      const file = probe(contents.at(-1)!);
      expect(file.format.format_name).toBe('wav');
      expect(file.streams.map((stream) => stream.codec_name)).toEqual(['pcm_s16le']);
      expect(Number(file.format.duration)).toBeGreaterThanOrEqual(seconds);
      expect(Number(file.format.duration)).toBeLessThan(seconds + 2);
    }
    await shot(page, 'node-after');
    await visibleSpace(page).locator(`.react-flow__node[data-id="${id}"]`).click({ button: 'right' });
    await page.getByTestId('node-menu-history').click();
    await expect(visibleSpace(page).getByRole('button', { name: 'Restore' })).toHaveCount(1, { timeout: 15_000 });
    await shot(page, 'history');
  });
});

test('a video\'s first and last frame land in two connected pictures at once, with no panel @needs-ingest @needs-storage @needs-ffmpeg', async ({ page }) => {
  test.setTimeout(6 * 60_000);
  const dir = mkdtempSync(join(tmpdir(), 'first-last-'));
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25:duration=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-metadata', `comment=first-last ${String(Date.now())}`, join(dir, 'clip.mp4'));
  const c = await openCanvas(page, 'first-last', dir);
  try {
    await upload(c, 'clip.mp4');
    await presented(c, 'clip.mp4');
    const known = new Set((await documentNodes(c)).map((n) => n.id));
    for (const frame of ['first', 'last']) {
      await nodeOf(c, 'clip.mp4').click({ button: 'right' });
      const item = page.getByTestId(`node-menu-${frame}-frame`);
      // Dimmed until the video has been prepared, which takes seconds after it first plays.
      await expect(item).not.toHaveAttribute('aria-disabled', 'true', { timeout: 60_000 });
      if (frame === 'first') await shot(page, 'video-menu');
      await item.click();
    }
    await expect.poll(async () => (await documentNodes(c)).filter((n) => !known.has(n.id)).map((n) => n.type), { timeout: 20_000 })
      .toEqual(['image', 'image']);
    await expect(visibleSpace(page).locator('.react-flow__edge')).toHaveCount(2);
    for (const name of ['FIRST-FRAME-Video', 'LAST-FRAME-Video']) await expect(visibleSpace(page).getByText(name, { exact: true })).toBeVisible();
    await expect(visibleSpace(page).locator('.react-flow__node-image')).toHaveCount(2);
    const [first, last] = await Promise.all([0, 1].map(async (at) => (await visibleSpace(page).locator('.react-flow__node-image').nth(at).boundingBox())!));
    expect(Math.abs(first!.y - last!.y), 'neither picture covers the other').toBeGreaterThanOrEqual(Math.min(first!.height, last!.height));
    await expect(visibleSpace(page).getByTestId('mini-tool-credit')).toHaveCount(0);
    await stored(c, (await documentNodes(c)).filter((n) => !known.has(n.id)).map((n) => n.id));
    await page.getByRole('button', { name: 'Fit to viewport' }).click();
    await page.waitForTimeout(1_000);
    await shot(page, 'frames');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await deleteSpace(page, c.spaceId);
  }
});
