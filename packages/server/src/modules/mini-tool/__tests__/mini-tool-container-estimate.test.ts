// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The precheck a container mini-tool is held to on a Cloudflare deployment,
 * once its billing rule comes through the domain cloud plug point (inner#2181
 * design 4.15.1, second paragraph; test spec PS-18, `mini-tool.service.ts`).
 *
 * `crop` runs on `MiniToolContainerStd1` (vcpu 0.5, memory 4, disk 8) with a
 * 300 s precheck; at main's Cloudflare prices that is
 * 300 x (4 x 0.0000025 + 8 x 0.00000007) + 300 x 0.5 x 0.00002 = 0.006168 USD,
 * held as that USD's credits. The multiplier is large so the credits clear the
 * task minimum. Domain is the real one apart from the asset ledger and the
 * presentation read.
 */

import { describe, expect, it, vi } from "vitest";
import type * as coreModule from "@breatic/core";
import type * as domainModule from "@breatic/domain";

const BUCKET = "https://assets.example.com/";

vi.mock("@breatic/core", async (importOriginal) => {
  const actual = await importOriginal<typeof coreModule>();
  /** The deployment's configuration as this case sees it. */
  const config = (): Record<string, unknown> => ({ ...actual.getConfig(), CLOUD_PROVIDER: "cloudflare", CREDIT_MULTIPLIER: 123_457 });
  return {
    ...actual,
    getConfig: config,
    env: new Proxy({}, { get: (_target, prop: string) => config()[prop] }),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    // Main's public config/mini-tools.yaml, with the Cloudflare prices, the Std1 size and the crop precheck this case pins.
    getMiniToolsConfig: () => {
      const real = actual.getMiniToolsConfig();
      return {
        ...real,
        prices: { vcpu_second_usd: 0.00002, memory_gib_second_usd: 0.0000025, disk_gb_second_usd: 0.00000007 },
        classes: { ...real.classes, MiniToolContainerStd1: { ...real.classes.MiniToolContainerStd1, vcpu: 0.5, memory_gib: 4, disk_gb: 8 } },
        ops: { ...real.ops, crop: { ...real.ops.crop, container_class: "MiniToolContainerStd1", precheck_seconds: 300 } },
      };
    },
    getStorageAdapter: async () => ({
      keyFromUrl: (url: string): string | null => (url.startsWith("https://assets.example.com/") ? url.slice("https://assets.example.com/".length) : null),
    }),
  };
});

vi.mock("@breatic/domain", async (importOriginal) => ({
  ...(await importOriginal<typeof domainModule>()),
  assetRepo: {
    findLiveByStorageKey: vi.fn(async (key: string) => ({ storageKey: key, kind: "video", sizeBytes: 10_000_000, durationSeconds: 5, contentHash: "c".repeat(64) })),
  },
  // An opaque source with no presentation yet, as main's alpha admission tests read one.
  readPresentation: vi.fn(async () => ({ presentation: null, preparation: { failure: null } })),
}));

import { creditsForUsd } from "@breatic/domain";
import { miniToolById, type MiniToolRequest, type MiniToolSpec } from "@breatic/shared/mini-tools";

import { prepareRun } from "@server/modules/mini-tool/mini-tool.service.js";

/** The multiplier the mocked deployment runs with. */
const M = 123_457;

describe("PS-18: the container precheck of a mini-tool on Cloudflare", () => {
  it("PS-18 holds a 300 s Std1 crop at 0.006168 USD", async () => {
    const crop = miniToolById("video.crop") as MiniToolSpec;
    const body = {
      tool: crop.id,
      project_id: "11111111-1111-4111-8111-111111111111",
      space_id: "22222222-2222-4222-9222-222222222222",
      node_ids: ["33333333-3333-4333-8333-333333333333"],
      source: { url: `${BUCKET}v/a.mp4` },
      params: {},
      slots: {},
    } as unknown as MiniToolRequest;

    const run = await prepareRun(crop, body);

    expect(run.credits).toBeCloseTo(creditsForUsd(0.006168, M), 6);
  });
});
