// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which cloud the usage row of an Agent page read names (inner#2181 design
 * 4.7.6 "用量行"; test spec CO-11, CO-13 and X.1 #18).
 *
 * The row names the installed cloud the page reader ran on; on Cloudflare it
 * stays `cloudflare-container:web_read`, `cloudflare`. The cloud is the
 * server's own `CLOUD_PROVIDER`, read from core's configuration. Everything
 * else about the row (one row per call, priced from the reader's report) is
 * held by `web-fetch.test.ts`.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Tool } from "ai";
import type { z } from "zod";
import type { ReadPagesRequest } from "@breatic/shared";
import type * as coreModule from "@breatic/core";

const cloud = vi.hoisted(() => ({ value: "cloudflare" }));

vi.mock("@breatic/core", async (importOriginal) => {
  const actual = await importOriginal<typeof coreModule>();
  /** The deployment's configuration as these cases see it. */
  const config = (): Record<string, unknown> => ({ CLOUD_PROVIDER: cloud.value, CREDIT_MULTIPLIER: 1 });
  return {
    ...actual,
    getConfig: config,
    env: new Proxy({}, { get: (_target, prop: string) => config()[prop] }),
    getAgentConfig: () => ({
      ...actual.getAgentConfig(),
      web_fetch_max_urls: 20,
      web_fetch_timeout_ms: 90_000,
      web_fetch_page_timeout_ms: 30_000,
      web_fetch_settle_ms: 8_000,
      web_fetch_concurrency: 6,
      web_fetch_max_chars: 100,
      web_fetch_max_bytes: 20_971_520,
    }),
    getMiniToolsConfig: () => {
      const real = actual.getMiniToolsConfig();
      return {
        ...real,
        prices: { vcpu_second_usd: 0.5, memory_gib_second_usd: 0.25, disk_gb_second_usd: 0.125 },
        classes: { ...real.classes, WebReaderContainer: { instance_type: "standard-2", vcpu: 1, memory_gib: 4, disk_gb: 8 } },
      };
    },
  };
});

vi.stubGlobal("fetch", () => {
  throw new Error("a real fetch escaped: web_fetch must read through readPages");
});

import { makeWebTools } from "@domain/agent/tools/web-tools.js";
import type { ReadPages } from "@domain/agent/tools/web-fetch.js";
import { usageSpy } from "@domain/agent/__tests__/helpers/usage-spy.js";

const PAGE = "https://example.com/article";

/**
 * Run one web_fetch call over a reader that read the page, and read the usage rows it wrote.
 * @returns The rows.
 * @throws {Error} When web_fetch has no execute.
 */
async function rowsOfOneCall(): Promise<unknown[]> {
  const tools = makeWebTools({ mediaUrlAllowed: () => false, pageUrlFor: async (url: string) => url }) as { web_fetch: Tool };
  const execute = tools.web_fetch.execute;
  if (execute === undefined) throw new Error("web_fetch has no execute");
  const readPages = vi.fn<ReadPages>(async (request: ReadPagesRequest) => ({
    pages: request.urls.map((url) => ({ url, status: "ok" as const, httpStatus: 200, title: "A page", kind: "html" as const, text: "Text." })),
    usage: { wallMs: 10_000, cpuUsec: 4_000_000 },
  }));
  const spy = usageSpy();
  const input = (tools.web_fetch.inputSchema as unknown as z.ZodType).parse({ pages: [{ url: PAGE }] });
  await execute(input, { toolCallId: "t1", messages: [], context: { usage: spy.recorder, readPages } } as never);
  return spy.serviceCalls;
}

beforeEach(() => {
  cloud.value = "cloudflare";
});

describe("the usage row of a web_fetch call", () => {
  it("CO-13: still names cloudflare-container:web_read and cloudflare on a Cloudflare deployment", async () => {
    expect(await rowsOfOneCall()).toEqual([expect.objectContaining({ service: "cloudflare-container:web_read", provider: "cloudflare" })]);
  });
});

describe("the usage row of a web_fetch call through the cloud plug point", () => {
  it("PS-13 names cloudflare-container:web_read and cloudflare on a Cloudflare deployment", async () => {
    const rows = (await rowsOfOneCall()) as { service: string; provider: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.service).toBe("cloudflare-container:web_read");
    expect(rows[0]!.provider).toBe("cloudflare");
  });
});
