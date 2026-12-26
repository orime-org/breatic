// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The hidden page that runs local Agents (inner#2487, design 3): a window that
 * is never shown, open on the server while someone is signed in, so their
 * Agents work whichever Project they have open, or none.
 */

/** The window, as far as it is used here. */
export interface HostWindow {
  load(): Promise<void>;
  isDestroyed(): boolean;
  destroy(): void;
  /** Hears that the page crashed or could not be loaded. */
  onLost(listener: () => void): void;
  /** Hears that the page begins to load again, which it does by itself for a new version. */
  onLoading(listener: () => void): void;
}

/** What the host needs of the client. */
export interface HostDeps<W extends HostWindow> {
  open(): W;
  /** The page is gone, and the runs it held with it. */
  gone(): void;
  later(task: () => void, ms: number): void;
}

/** The hidden page. */
export interface Host<W extends HostWindow> {
  /** Open it for a user; null closes it. */
  hostFor(userId: string | null): void;
  /** The page came to work. */
  ready(): void;
  /**
   * The app began to quit, or the user kept it running after all. A quit closes
   * the windows there are when it begins, so one opened later would keep the
   * app running unseen.
   */
  quitting(on: boolean): void;
  window(): W | null;
}

/** How long a page that was lost, such as while the server restarts, waits before it is opened again. */
const AGAIN_MS = 10_000;
/** How long a page may take to come to work: an error page of the server's loads as well as any other. */
const READY_MS = 60_000;

/**
 * Keep the hidden page open while someone is signed in.
 * @param deps - What it needs of the client.
 * @returns The hidden page.
 */
export function createHost<W extends HostWindow>(deps: HostDeps<W>): Host<W> {
  let user: string | null = null;
  let window: W | null = null;
  let quitting = false;
  /** The load the page is in, until it came to work. */
  let loading: object | null = null;

  /** Close the page, and end what it runs. */
  const close = (): void => {
    if (!window) return;
    const closing = window;
    window = null;
    if (!closing.isDestroyed()) closing.destroy();
    deps.gone();
  };
  /** Open the page, unless the app is quitting; one that is lost is opened again after a while. */
  const open = (): void => {
    if (quitting) return;
    const opened = deps.open();
    window = opened;
    let lost = false;
    /** Close the page and open another later, unless it was closed meanwhile. */
    const again = (): void => {
      if (lost || window !== opened) return;
      lost = true;
      deps.later(() => {
        if (window !== opened) return;
        close();
        open();
      }, AGAIN_MS);
    };
    /** Open another when this load does not bring the page to work in time. */
    const watch = (): void => {
      if (window !== opened) return;
      const load = (loading = {});
      deps.later(() => {
        if (loading !== load || window !== opened) return;
        close();
        open();
      }, READY_MS);
    };
    opened.onLost(again);
    opened.onLoading(watch);
    watch();
    opened.load().catch(again);
  };

  return {
    hostFor: (userId) => {
      if (userId === user && (userId === null || window)) return;
      user = userId;
      close();
      if (userId !== null) open();
    },
    ready: () => void (loading = null),
    quitting: (on) => {
      if (on === quitting) return;
      quitting = on;
      if (on || user === null) return;
      close();
      open();
    },
    window: () => (window && !window.isDestroyed() ? window : null),
  };
}
