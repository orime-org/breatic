// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Keeping the hidden page of local Agents open (inner#2487, design 3). */

import { beforeEach, expect, it, vi } from "vitest";
import { createHost, type Host, type HostWindow } from "@desktop/main/local-agents/host.js";

/** A window under test. */
type Fake = HostWindow & { lose(): void; gone: boolean };
let opened: Fake[];
let waits: Array<() => void>;
let load: () => Promise<void>;
let host: Host<Fake>;
const gone = vi.fn();

beforeEach(() => {
  opened = [];
  waits = [];
  load = async () => undefined;
  gone.mockClear();
  host = createHost<Fake>({
    gone,
    later: (task) => void waits.push(task),
    open: () => {
      let lose = (): void => undefined;
      const window: Fake = {
        gone: false,
        load: () => load(),
        isDestroyed: () => window.gone,
        destroy: () => void (window.gone = true),
        onLost: (listener) => void (lose = listener),
        lose: () => lose(),
      };
      opened.push(window);
      return window;
    },
  });
});

it("opens one page for a user, another for the next, and none once nobody is signed in", () => {
  host.hostFor(null);
  expect(opened).toHaveLength(0);
  host.hostFor("a");
  host.hostFor("a");
  expect(opened).toHaveLength(1);
  host.hostFor("b");
  expect(opened.map((window) => window.gone)).toEqual([true, false]);
  expect(gone).toHaveBeenCalledOnce();
  expect(host.window()).toBe(opened[1]);
  host.hostFor(null);
  expect(host.window()).toBeNull();
  expect(gone).toHaveBeenCalledTimes(2);
});

it("opens a page that crashed or could not be loaded again, once, and ends its runs", async () => {
  load = () => Promise.reject(new Error("unreachable"));
  host.hostFor("a");
  await vi.waitFor(() => expect(waits).toHaveLength(1));
  opened[0]!.lose();
  expect(waits).toHaveLength(1);
  load = async () => undefined;
  waits.shift()!();
  expect(opened.map((window) => window.gone)).toEqual([true, false]);
  expect(gone).toHaveBeenCalledOnce();
});

it("opens no page while the app is quitting, and opens one again when the user stays", () => {
  host.quitting(true);
  host.hostFor("a");
  expect(opened).toHaveLength(0);
  host.quitting(false);
  expect(opened).toHaveLength(1);
  // The quit closed the page, and then the user chose Stay.
  opened[0]!.lose();
  host.quitting(true);
  opened[0]!.destroy();
  waits.shift()!();
  expect(opened).toHaveLength(1);
  host.quitting(false);
  expect(opened).toHaveLength(2);
  expect(host.window()).toBe(opened[1]);
  // A window kept open without a quit leaves the page alone.
  host.quitting(false);
  expect(opened).toHaveLength(2);
});

it("does not open a lost page again for someone who has signed out", () => {
  host.hostFor("a");
  opened[0]!.lose();
  host.hostFor(null);
  waits.shift()!();
  expect(opened).toHaveLength(1);
});
