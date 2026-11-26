// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The dispatcher for Node's `fetch` (inner#1367).
 *
 * undici's `headersTimeout` gives up after 300s however much of the task's two
 * hours is left; every call is bounded by its caller instead.
 */

import { Agent, setGlobalDispatcher } from "undici";

/**
 * Make every `fetch` in this process wait for an answer as long as its caller
 * lets it.
 *
 * `headersTimeout` is switched off: every call made through it is bounded by
 * its caller instead — the transport's own `timeoutMs`, or a task's deadline
 * passed as the signal. `bodyTimeout` keeps undici's default, which is itself
 * an idle window on reading the answer. For an application entry to call once
 * at start; a library never installs it.
 * @returns The dispatcher now installed.
 */
export function installDeadlineBoundDispatcher(): Agent {
  const dispatcher = new Agent({ headersTimeout: 0 });
  setGlobalDispatcher(dispatcher);
  return dispatcher;
}
