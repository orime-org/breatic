// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One write at a time for a box that closes once collab has written its words (inner#2291 design 7.1): from the
 * press until the answer the box is held still, so a second press sends nothing and the words are there if it fails.
 */

import * as React from 'react';

/** What a box reads about its write, and how it starts one. */
export interface WriteInFlight {
  /** Whether the write is out, for drawing the box. */
  busy: boolean;
  /** Whether the write is out, for a handler that may run before the next render. */
  inFlight: () => boolean;
  /** Start a write; nothing happens while one is out. */
  run: (write: () => Promise<void>) => void;
}

/**
 * Hold a box still while its write is out.
 * @returns The state and the way to start a write.
 */
export function useWriteInFlight(): WriteInFlight {
  const [busy, setBusy] = React.useState(false);
  const out = React.useRef(false);
  const inFlight = React.useCallback((): boolean => out.current, []);
  const run = React.useCallback((write: () => Promise<void>): void => {
    if (out.current) return;
    out.current = true;
    setBusy(true);
    void write().finally(() => {
      out.current = false;
      setBusy(false);
    });
  }, []);
  return { busy, inFlight, run };
}
