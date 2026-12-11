// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The annotation requests a page sends collab, under a case's control: held back as a slow network does, or lost. */
import type { Page } from 'playwright/test';

/** How long the page waits for collab's answer before it says an annotation was not sent, and some. */
export const UNANSWERED_MS = 35_000;

/** What becomes of the page's annotation requests and of collab's answers to them. */
export interface AnnotationRequests {
  /** Holds back the requests the page makes from now on. */
  hold: () => void;
  /** Loses the requests the page makes from now on. */
  lose: () => void;
  /** Lets the requests through, but loses collab's answers. */
  loseAnswers: () => void;
  /** Sends what was held, in order, and lets everything through again. */
  release: () => void;
}

/**
 * Put the page's annotation requests under the case's control. It takes the connections the page opens from now on, so
 * it comes before the page is loaded.
 * @param page - The page.
 * @returns The control.
 */
export async function annotationRequests(page: Page): Promise<AnnotationRequests> {
  let way: 'through' | 'held' | 'lost' | 'unanswered' = 'through';
  const held: Array<() => void> = [];
  const asked = new Set<string>();
  await page.routeWebSocket((url) => url.pathname === '/ws', (route) => {
    const server = route.connectToServer();
    route.onMessage((data) => {
      const id = /"id":"([^"]+)","type":"annotation:/.exec(data.toString())?.[1];
      if (id === undefined || way === 'through') server.send(data);
      else if (way === 'held') held.push(() => server.send(data));
      else if (way === 'unanswered') {
        asked.add(id);
        server.send(data);
      }
    });
    server.onMessage((data) => {
      const id = /"id":"([^"]+)","ok":/.exec(data.toString())?.[1];
      if (way === 'unanswered' && id !== undefined && asked.has(id)) return;
      route.send(data);
    });
  });
  return {
    hold: () => {
      way = 'held';
    },
    lose: () => {
      way = 'lost';
    },
    loseAnswers: () => {
      way = 'unanswered';
    },
    release: () => {
      way = 'through';
      held.splice(0).forEach((send) => send());
    },
  };
}
