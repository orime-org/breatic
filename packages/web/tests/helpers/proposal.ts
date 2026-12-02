// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Pressing a proposal card's buttons the way a user does (inner#2193): Place
 * or Run opens a menu of the Project's canvases, the open one first and
 * marked Current, and the last row makes a new canvas. The menu is a popover
 * portalled to the page, so its rows are found on the page, not in the card.
 */
import { expect, type Locator, type Page } from 'playwright/test';

/** Which canvas to pick: the one marked Current, a canvas by id, or a new one. */
export type ProposalCanvas = 'current' | 'new' | { spaceId: string };

/**
 * Press Place or Run on a card and pick a canvas from its menu.
 * @param page - The page the card is on.
 * @param card - The proposal card.
 * @param options - Which button, and which canvas; Place on the current canvas by default.
 * @param options.kind - `place` puts the nodes down, `run` also generates them.
 * @param options.canvas - Which canvas to put them on.
 */
export async function pressProposal(
  page: Page,
  card: Locator,
  { kind = 'place', canvas = 'current' }: { kind?: 'place' | 'run'; canvas?: ProposalCanvas } = {},
): Promise<void> {
  await card.getByTestId(`proposal-${kind}`).click();
  const rows = page.locator('[data-testid^="proposal-canvas-"]');
  await expect(rows.last()).toBeVisible();
  const row = canvas === 'new'
    ? page.getByTestId('proposal-canvas-new')
    : canvas === 'current'
      ? rows.first()
      : page.getByTestId(`proposal-canvas-${canvas.spaceId}`);
  if (canvas === 'current') {
    await expect(row, 'a canvas is open, so the first row is the current one').not.toHaveAttribute('data-testid', 'proposal-canvas-new');
  }
  await row.click();
}

/**
 * Press Place on a card and put the nodes on the canvas that is open.
 * @param page - The page the card is on.
 * @param card - The proposal card.
 */
export async function placeProposal(page: Page, card: Locator): Promise<void> {
  await pressProposal(page, card);
}
