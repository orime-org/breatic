// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** A collab connection whose writes a case can hold back, as a slow network does. */
import type { Page } from 'playwright/test';

/** Holds what the page sends to collab, and lets it go. */
export interface HeldWrites {
  hold: () => void;
  /** Sends what was held, in order. */
  release: () => void;
}

/**
 * Put the page's collab connection under the case's control. It takes the connections the page opens from now on, so it
 * comes before the page is loaded.
 * @param page - The page.
 * @returns The control.
 */
export async function holdableWrites(page: Page): Promise<HeldWrites> {
  let holding = false;
  const held: Array<() => void> = [];
  await page.routeWebSocket((url) => url.pathname === '/ws', (route) => {
    const server = route.connectToServer();
    route.onMessage((data) => {
      if (holding) held.push(() => server.send(data));
      else server.send(data);
    });
    server.onMessage((data) => route.send(data));
  });
  return {
    hold: () => {
      holding = true;
    },
    release: () => {
      holding = false;
      held.splice(0).forEach((send) => send());
    },
  };
}
