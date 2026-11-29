// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { drive } from "@server/__tests__/agent/helpers/clocked-waits.js";

const START = Date.parse("2026-11-19T00:00:00.000Z");
const realSetTimeout = globalThis.setTimeout;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.setSystemTime(START);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("drive", () => {
  it("leaves the fake clock where it is while the call waits on real work", async () => {
    const call = (async (): Promise<number> => {
      await new Promise((resolve) => realSetTimeout(resolve, 200));
      return Date.now();
    })();

    const outcome = await drive(call);

    expect(outcome).toEqual({ ok: true, value: START });
  });

  it("advances the fake clock to fire a timer the call waits on", async () => {
    const call = new Promise<number>((resolve) => setTimeout(() => resolve(Date.now()), 3_000));

    const outcome = await drive(call);

    expect(outcome).toEqual({ ok: true, value: START + 3_000 });
  });
});
