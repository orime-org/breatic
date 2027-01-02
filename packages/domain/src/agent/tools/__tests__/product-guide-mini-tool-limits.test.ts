// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The video tool limits the guide states come from `config/mini-tools.yaml`, and the eraser's seconds from its vendor's
 * provider rejects (inner#1306 execution design §11.5), so a changed limit cannot leave the guide telling the user an old one.
 * inner#2048 (execution design §12.6 product guide row) restores the erase and expand limits.
 * inner#2047 (execution design §13.4 admission and quote row; restore DD product-guide-mini-tool-limits row) restores the lip-sync
 * people and dialogue caps (`executions["video.lip-sync"].max_people` / `max_dialogues`).
 * inner#2262: the segment retake's range comes from its model's catalog `duration`, its picture shapes from its execution.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import type * as Core from "@breatic/core";
import { getMiniToolsConfig, loadLocales } from "@breatic/core";

import { renderProductGuide } from "@domain/agent/tools/product-guide.js";
import { findCatalogEntry } from "@domain/model-catalog/model-catalog.js";
import { initGuideProvider } from "./guide-provider.js";

vi.mock("@domain/mini-tool/model-call-admission.js", async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  modelSecondsRange: (model: string): { minSeconds: number; maxSeconds: number | null } => (model === "bria-video-eraser-mask" ? { minSeconds: 2, maxSeconds: 7 } : { minSeconds: 0, maxSeconds: null }),
}));

vi.mock("@breatic/core", async (importOriginal) => {
  const core = await importOriginal<typeof Core>();
  return {
    ...core,
    getMiniToolsConfig: (): Core.MiniToolsConfig => {
      const config = structuredClone(core.getMiniToolsConfig());
      const { "video.erase": erase, "video.expand": expand, "video.split": split } = config.executions;
      if (erase === undefined || expand === undefined) throw new Error("tracked config lacks video.erase or video.expand");
      expand.max_duration_seconds = 95;
      expand.max_target_side = 2048;
      split.max_outputs = 13;
      // Read by name: the tracked config's type has no lip-sync execution until it is restored.
      const lipSync = Reflect.get(config.executions, "video.lip-sync") as { max_people: number; max_dialogues: number } | undefined;
      if (lipSync !== undefined) {
        lipSync.max_people = 3;
        lipSync.max_dialogues = 11;
      }
      return config;
    },
  };
});

beforeAll(() => {
  loadLocales();
  initGuideProvider();
});

describe("video tool limits in the guide", () => {
  it("states the segment retake range from its model's catalog and the picture shapes its execution sets", () => {
    const guide = renderProductGuide();
    expect(guide).toContain("it takes a range of 4–30 s and the bars stop there");
    expect(guide).toContain("width is not 0.4–2.5 times its height");
  });

  it("states the split limit the config sets", () => {
    expect(renderProductGuide()).toContain("up to 13 segments");
  });

  it("states how long a clip the creative upscale takes and how far it enlarges, from its model's catalog (inner#2496)", () => {
    const { video, upscale_factor: factor } = findCatalogEntry("flux-3-video-upscale")!.params;
    expect(renderProductGuide()).toContain(`clip of up to ${video!.max_total_duration} seconds, ${video!.max_bytes! / 1024 ** 2} MB and 2560 by 1440`);
    expect(video!.max_pixels).toBe(2560 * 1440);
    expect(renderProductGuide()).toContain(`up to ${factor!.max} times while adding detail and up to ${factor!.bounds![0]!.max} times while faithful`);
    const most = (width: number, height: number): string => (Math.floor(Math.sqrt(factor!.max_result_pixels! / (width * height)) * 10) / 10).toString();
    expect(renderProductGuide()).toContain(`(${most(1280, 720)} times for 720p, ${most(1920, 1080)} for 1080p)`);
  });

  it("states what 4K and HDR hold on HappyWan as the model's forced values set them (inner#2496)", () => {
    const { forces } = findCatalogEntry("happywan-text-to-video")!;
    expect(forces).toEqual([
      expect.objectContaining({ id: "hdr_4k", when: { equals: { dynamic_range: "hdr" } }, set: { resolution: "4k" } }),
      expect.objectContaining({ id: "prime_4k", when: { equals: { resolution: "4k" } }, set: { prime: true } }),
    ]);
    const guide = renderProductGuide();
    expect(guide).toContain("picking 4K turns Prime on and holds it there");
    expect(guide).toMatch(/picking HDR under [^,]+, right under the resolution, holds the resolution at 4K \([^)]+\), so Prime is on as well/);
  });

  it("states the erase range from the eraser's provider rejects", () => {
    expect(renderProductGuide()).toContain('"Erase" takes a range of 2–7 s');
  });

  it("states the expand duration and long side the config sets", () => {
    const guide = renderProductGuide();
    expect(guide).toContain("videos up to 95 s");
    expect(guide).toContain("at most 2048 px");
  });

  it("states the lip-sync people and dialogue caps the config sets", () => {
    expect(Reflect.get(getMiniToolsConfig().executions, "video.lip-sync"), "the tracked config offers lip-sync").toBeDefined();
    expect(renderProductGuide()).toContain("up to 3 people and 11 dialogue rows");
  });
});
