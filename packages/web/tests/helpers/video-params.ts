// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { expect, type Page } from 'playwright/test';

/**
 * Set a video's length in the open settings popover, as a user does: a model offering up to eight lengths shows one
 * button each, a model offering more shows a slider, moved with the keyboard from its shortest length.
 * @param page - The page with the video settings popover open.
 * @param seconds - The length to pick.
 * @throws {Error} When the slider's range does not reach the length.
 */
export async function pickVideoDuration(page: Page, seconds: number): Promise<void> {
  const slider = page.getByTestId('generate-video-duration-slider').getByRole('slider');
  if ((await slider.count()) === 0) {
    await page.getByTestId(`generate-video-duration-option-${seconds}`).click();
    return;
  }
  const min = Number(await slider.getAttribute('aria-valuemin'));
  const max = Number(await slider.getAttribute('aria-valuemax'));
  if (seconds < min || seconds > max) throw new Error(`the duration slider runs ${min} to ${max}, not to ${seconds}`);
  await slider.focus();
  await page.keyboard.press('Home');
  for (let at = min; at < seconds; at += 1) await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveAttribute('aria-valuenow', String(seconds));
}
