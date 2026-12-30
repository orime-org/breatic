// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The days a usage view covers and the bars over them (inner#1045). */

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { barsOf, windowOf } from "@server/modules/usage/usage-window.js";

describe("the days a range covers", () => {
  it("counts back from the user's own today, which is not UTC's near midnight", () => {
    const now = new Date("2026-12-28T17:30:00Z");
    expect(windowOf("30d", "Asia/Singapore", now)).toEqual({ from: "2026-11-30", until: "2026-12-29", timeZone: "Asia/Singapore" });
    expect(windowOf("30d", "America/New_York", now)).toEqual({ from: "2026-11-29", until: "2026-12-28", timeZone: "America/New_York" });
    expect(windowOf("90d", "UTC", now)).toMatchObject({ from: "2026-09-30", until: "2026-12-28" });
    expect(windowOf("all", "UTC", now)).toMatchObject({ from: null, until: "2026-12-28" });
  });

  it("covers the leap day once", () => {
    expect(windowOf("30d", "UTC", new Date("2028-03-01T12:00:00Z")).from).toBe("2028-02-01");
  });

  it("reads days in UTC for a zone it cannot trust: none, an offset, an unknown name", () => {
    const now = new Date("2026-12-28T20:00:00Z");
    for (const zone of [undefined, "", "+08:00", "Nowhere/City"]) expect(windowOf("30d", zone, now)).toMatchObject({ until: "2026-12-28", timeZone: "UTC" });
  });
});

describe("the chart's bars", () => {
  it("draws one bar a day over 30 days, the empty ones at zero", () => {
    const window = windowOf("30d", "UTC", new Date("2026-12-28T12:00:00Z"));
    const bars = barsOf("30d", window, [{ key: "2026-12-01", consumed: "1.500000" }]);
    expect(bars).toHaveLength(30);
    expect(bars.at(-1)).toEqual({ start: "2026-12-28", end: "2026-12-28", consumed: "0.000000" });
    expect(bars.find((bar) => bar.start === "2026-12-01")?.consumed).toBe("1.500000");
  });

  it("draws spans of 7 days over 90, the oldest one 6 days long", () => {
    const window = windowOf("90d", "UTC", new Date("2026-12-28T12:00:00Z"));
    const bars = barsOf("90d", window, []);
    expect(bars).toHaveLength(13);
    expect(bars[0]).toMatchObject({ start: "2026-09-30", end: "2026-10-05" });
    expect(bars.at(-1)).toMatchObject({ start: "2026-12-22", end: "2026-12-28" });
  });

  it("draws every month since the first one with a run, across a year's end", () => {
    const window = windowOf("all", "UTC", new Date("2027-02-10T12:00:00Z"));
    const bars = barsOf("all", window, [{ key: "2026-11-01", consumed: "2.000000" }, { key: "2027-02-01", consumed: "3.000000" }]);
    expect(bars.map((bar) => [bar.start, bar.end, bar.consumed])).toEqual([
      ["2026-11-01", "2026-11-30", "2.000000"], ["2026-12-01", "2026-12-31", "0.000000"],
      ["2027-01-01", "2027-01-31", "0.000000"], ["2027-02-01", "2027-02-10", "3.000000"],
    ]);
    expect(barsOf("all", window, [])).toEqual([]);
  });

  it("puts each day in exactly one bar, so the bars add up to the total", () => {
    const day = fc.integer({ min: 0, max: 89 });
    fc.assert(fc.property(fc.constantFrom("30d" as const, "90d" as const), fc.date({ min: new Date("2024-01-01"), max: new Date("2030-01-01"), noInvalidDate: true }), fc.array(day, { maxLength: 20 }), (range, now, days) => {
      const window = windowOf(range, "UTC", now);
      const parts = days.filter((back) => range === "90d" || back < 30).map((back) => {
        const at = new Date(`${window.until}T00:00:00Z`);
        at.setUTCDate(at.getUTCDate() - back);
        return { key: at.toISOString().slice(0, 10), consumed: "1.000000" };
      });
      expect(barsOf(range, window, parts).reduce((sum, bar) => sum + Number(bar.consumed), 0)).toBe(parts.length);
    }));
  });
});
