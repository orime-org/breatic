// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The container precheck an analysis is quoted at on a Cloudflare deployment,
 * once its billing rule comes through the domain cloud plug point (inner#2181
 * design 4.15.1, second paragraph; test spec PS-18, `analysis.service.ts`).
 *
 * A scene-cuts analysis on `MiniToolContainerStd1` (vcpu 0.5, memory 4, disk
 * 8) with a 300 s precheck at main's Cloudflare prices costs
 * 300 x (4 x 0.0000025 + 8 x 0.00000007) + 300 x 0.5 x 0.00002 = 0.006168 USD.
 * The quote shows it as credits: that USD times 100 times `CREDIT_MULTIPLIER`,
 * ceiled to the credit cent. The multiplier is large and odd so a different
 * USD figure lands on a different cent. Every read outside the estimate is
 * replaced.
 */

import { describe, expect, it, vi } from "vitest";
import type * as coreModule from "@breatic/core";
import type * as selectedModule from "@domain/mini-tool/selected-tool-input.js";
import { ceilToCreditCent } from "@breatic/shared";

/** A multiplier that spreads the quote over many cents. */
const M = 123_457;
const SOURCE_URL = "https://assets.example.test/video/source.mp4";

vi.mock("@breatic/core", async (importOriginal) => {
  const actual = await importOriginal<typeof coreModule>();
  /** The deployment's configuration as these cases see it. */
  const config = (): Record<string, unknown> => ({ ...actual.getConfig(), CLOUD_PROVIDER: "cloudflare", CREDIT_MULTIPLIER: 123_457 });
  return {
    ...actual,
    getConfig: config,
    env: new Proxy({}, { get: (_target, prop: string) => config()[prop] }),
    projectAuthService: { ...actual.projectAuthService, loadProjectRole: vi.fn(async () => "editor") },
    getStorageAdapter: async () => ({
      keyFromUrl: (url: string): string | null => (url === "https://assets.example.test/video/source.mp4" ? "video/source.mp4" : null),
      publicUrl: (key: string): string => `https://assets.example.test/${key}`,
    }),
    getMiniToolsConfig: () => {
      const real = actual.getMiniToolsConfig();
      return {
        ...real,
        // Main's Cloudflare prices and Std1 size (config/mini-tools.yaml:237-240).
        prices: { vcpu_second_usd: 0.00002, memory_gib_second_usd: 0.0000025, disk_gb_second_usd: 0.00000007 },
        classes: { ...real.classes, MiniToolContainerStd1: { instance_type: "standard-1", vcpu: 0.5, memory_gib: 4, disk_gb: 8 } },
        analyses: { ...real.analyses, scene_cuts: { ...real.analyses.scene_cuts, container_class: "MiniToolContainerStd1", precheck_seconds: 300 } },
      };
    },
  };
});

vi.mock("@domain/asset/asset.repo.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  findLiveByStorageKey: vi.fn(async (key: string) => (key === "video/source.mp4"
    ? { id: "80000000-0000-4000-8000-000000000001", contentHash: "a".repeat(64), storageKey: key, kind: "video", width: 960, height: 540, durationSeconds: 4, mimeType: "video/mp4" }
    : null)),
}));

vi.mock("@domain/mini-tool/selected-tool-input.js", async (importOriginal) => ({
  ...(await importOriginal<typeof selectedModule>()),
  selectedToolInput: vi.fn(async () => ({ display: { frameCount: 96 } })),
}));

import { quote } from "@domain/mini-tool/analysis.service.js";
import { creditsForUsd } from "@domain/credit/usage-cost.js";

describe("PS-18: the container precheck of an analysis on Cloudflare", () => {
  it("PS-18 quotes a 300 s Std1 scene-cuts analysis at 0.006168 USD", async () => {
    const body = {
      analysisRunId: "90000000-0000-4000-8000-000000000001",
      projectId: "10000000-0000-4000-8000-000000000001",
      spaceId: "20000000-0000-4000-8000-000000000001",
      hostNodeId: "30000000-0000-4000-8000-000000000001",
      draftId: "60000000-0000-4000-8000-000000000001",
      revision: "70000000-0000-4000-8000-000000000001",
      source: { nodeId: "30000000-0000-4000-8000-000000000001", canonicalURL: SOURCE_URL, mediaInfo: { width: 960, height: 540, duration: 4, mimeType: "video/mp4" } },
      presentationRef: { source: { toolInputId: "a0000000-0000-4000-8000-000000000001", planSha256: "b".repeat(64) } },
      kind: "scene_cuts" as const,
      params: { range: { start: 0, end: 96 } },
    };

    const { credits } = await quote(body, "u-1");

    expect(credits).toBe(ceilToCreditCent(creditsForUsd(0.006168, M)));
  });
});
