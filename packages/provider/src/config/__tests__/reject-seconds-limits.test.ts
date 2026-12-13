// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1306 §11.5, §12.4 provider row: a vendor's per-call length limit is a reject whose condition reads `get_duration`
 * of one of our params, and it states that length as its `limit` in seconds, so the application reads the number from
 * provider (panels, admission messages, the Agent's guide) and keeps no second copy.
 */

import { describe, expect, it } from "vitest";
import { rejectSchema } from "@provider/pricing/estimate.js";
import { createProvider } from "@provider/provider.js";
import { shipped } from "@provider/config/__tests__/shipped.js";

interface ShippedReject { when: string; limit?: Record<string, unknown> }
interface ShippedModel { rejects?: ShippedReject[] }

/** A whole length of one param: `get_duration(F) > N` or `get_duration(F) < N`. */
const LENGTH = /^get_duration\((\w+)\) ([<>]) (\d+(?:\.\d+)?)$/;

/**
 * Every model-level reject in the shipped media configuration.
 * @returns Each reject with its model.
 */
function modelRejects(): { model: string; reject: ShippedReject }[] {
  const models = shipped().media.models as unknown as Record<string, ShippedModel>;
  return Object.entries(models).flatMap(([model, m]) => (m.rejects ?? []).map((reject) => ({ model, reject })));
}

describe("seconds limits", () => {
  it("accept seconds as a measure of a param's length", () => {
    const parsed = rejectSchema.safeParse({
      when: "get_duration(video) > 60", reason: "at most 60 s",
      limit: { field: "video", measure: "seconds", max: 60 },
    });
    expect(parsed.success).toBe(true);
  });

  it("are stated by every shipped reject on one param's whole length", () => {
    const wrong: string[] = [];
    for (const { model, reject } of modelRejects()) {
      const length = LENGTH.exec(reject.when);
      if (length === null) continue;
      const want = { field: length[1], measure: "seconds", [length[2] === ">" ? "max" : "min"]: Number(length[3]) };
      if (JSON.stringify(reject.limit) !== JSON.stringify(want)) wrong.push(`${model}: ${reject.when} has ${JSON.stringify(reject.limit)}`);
    }
    expect(wrong).toEqual([]);
  });

  it("give the batch 6 models their measured per-call lengths", () => {
    const limitsOf = (model: string): unknown[] => modelRejects().filter((r) => r.model === model).map((r) => r.reject.limit);
    expect(limitsOf("bria-video-eraser-mask")).toEqual([
      { field: "video", measure: "seconds", min: 1 }, { field: "video", measure: "seconds", max: 5 },
    ]);
    expect(limitsOf("bria-fibo-video-background-remover")).toEqual([{ field: "video", measure: "seconds", max: 60 }]);
    expect(limitsOf("sam3-video-rle")).toEqual([{ field: "video", measure: "seconds", max: 600 }]);
    // VACE's 5 and 10 s windows are the tool's own (config/mini-tools.yaml), not a vendor reject.
    expect(limitsOf("wan-2.1-14b-vace")).toEqual([]);
  });

  // inner#2047 design §13.3 "时长上下限": only what the vendor page states; a model whose page states none refuses nothing.
  it("give the lip-sync models only the lengths their vendor pages state", () => {
    const limitsOf = (model: string): unknown[] => modelRejects().filter((r) => r.model === model).map((r) => r.reject.limit);
    const bound = new Set(Object.keys(shipped().media.models));
    const models = ["sync-lipsync-2-pro", "sync-lipsync-2", "bytedance-latentsync", "veed-lipsync", "veed-lipsync-v2", "pixverse-lipsync", "kling-lipsync", "bytedance-lipsync"];
    expect(models.filter((model) => !bound.has(model)), "lip-sync models with no provider entry").toEqual([]);
    expect(limitsOf("sync-lipsync-3")).toEqual([{ field: "video", measure: "seconds", max: 300 }]);
    expect(limitsOf("sync-lipsync-2-pro")).toEqual([{ field: "audio", measure: "seconds", max: 300 }]);
    expect(limitsOf("sync-lipsync-2")).toEqual([{ field: "video", measure: "seconds", max: 120 }]);
    const kling = limitsOf("kling-lipsync");
    expect(kling).toHaveLength(3);
    expect(kling).toEqual(expect.arrayContaining([
      { field: "audio", measure: "seconds", min: 2 },
      { field: "video", measure: "seconds", min: 2 },
      { field: "video", measure: "seconds", max: 10 },
    ]));
    for (const model of ["bytedance-latentsync", "veed-lipsync", "veed-lipsync-v2", "pixverse-lipsync", "bytedance-lipsync"]) {
      expect(limitsOf(model), model).toEqual([]);
    }
  });

  it("are handed to the application by inputLimits, in the model's order", () => {
    const provider = createProvider({ config: shipped(), keyOf: () => undefined, llmMaxRetries: 0, cleanText: (text) => text });
    expect(provider.inputLimits("bria-video-eraser-mask")).toEqual([
      { field: "video", measure: "seconds", min: 1 }, { field: "video", measure: "seconds", max: 5 },
    ]);
    expect(provider.inputLimits("bria-fibo-video-background-remover")).toEqual([{ field: "video", measure: "seconds", max: 60 }]);
    expect(provider.inputLimits("sam3-video-rle")).toEqual([{ field: "video", measure: "seconds", max: 600 }]);
    expect(provider.inputLimits("no-such-model")).toEqual([]);
    // A reject that states no count hands over no limit; the model's counted rejects still do.
    const uncounted = modelRejects().find((r) => r.reject.limit === undefined);
    expect(uncounted).toBeDefined();
    expect(provider.inputLimits(uncounted!.model)).toEqual(modelRejects().filter((r) => r.model === uncounted!.model && r.reject.limit !== undefined).map((r) => r.reject.limit));
  });

  it("hands over a limit announced for a date only from that date on, as the estimate holds it (inner#2160)", () => {
    const config = structuredClone(shipped()) as unknown as { media: { models: Record<string, { rejects?: unknown[] }> } };
    const model = config.media.models["sam3-video-rle"]!;
    model.rejects = [
      ...(model.rejects ?? []),
      { when: "$length(prompt) > 10", reason: "past", source: "https://example.com/a", from: "2020-01-01T00:00:00Z", limit: { field: "prompt", measure: "characters", max: 10 } },
      { when: "$length(prompt) > 20", reason: "future", source: "https://example.com/b", from: "2999-01-01T00:00:00Z", limit: { field: "prompt", measure: "characters", max: 20 } },
    ];
    const provider = createProvider({ config: config as unknown as ReturnType<typeof shipped>, keyOf: () => undefined, llmMaxRetries: 0, cleanText: (text) => text });
    expect(provider.inputLimits("sam3-video-rle")).toEqual([
      { field: "video", measure: "seconds", max: 600 }, { field: "prompt", measure: "characters", max: 10 },
    ]);
  });
});
