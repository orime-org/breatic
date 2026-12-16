// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A finished run's values (inner#2410, design 5.2): a reference the gateway answers beside the files (a Seedance 2.5
 * draft's `orf_` reference) rides on the finished run as `values`, never among the outputs, and the outputs are still
 * cut to the count the task writes.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@breatic/core", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import type { MediaAnswer } from "@breatic/provider/media";

import { doneOf } from "@worker/handlers/media-run.js";

const REF = "orf_0123456789abcdef0123456789abcdef";

/**
 * A done answer from provider.
 * @param extra - Fields beside the outputs and costs.
 * @returns The answer.
 */
const answered = (extra: Record<string, unknown>): Extract<MediaAnswer, { state: "done" }> => ({
  state: "done",
  outputs: [{ kind: "url", url: "https://gw.test/a.mp4" }, { kind: "url", url: "https://gw.test/b.mp4" }],
  costs: [],
  servedBy: "orime",
  passedOverCosts: [],
  ...extra,
}) as unknown as Extract<MediaAnswer, { state: "done" }>;

describe("doneOf", () => {
  it("hands the answer's values on beside the outputs, cut to the count the task writes", () => {
    const done = doneOf({ outputCount: 1 }, answered({ values: [REF] })) as ReturnType<typeof doneOf> & { values?: string[] };
    expect(done.outputs).toEqual([{ kind: "url", url: "https://gw.test/a.mp4" }]);
    expect(done.values).toEqual([REF]);
  });
});
