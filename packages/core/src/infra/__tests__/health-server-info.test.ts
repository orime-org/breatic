// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * `HealthServerOptions.info()` (breatic#1532 design 4.2): an optional report
 * placed as-is in the `/healthz` body, used for the completion pull loop's
 * last success and last error. It only shows; the status code still follows
 * the checks alone.
 */

import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";

import { startHealthServer } from "@core/infra/health-server.js";

const PULL = { completion_pull: { last_success_at: 1_800_000_000_000, last_error: "ingest 502" } };

/**
 * Start a server and read its probe once.
 * @param ok - What the one check answers.
 * @returns The status and body.
 */
async function probe(ok: boolean): Promise<{ status: number; body: Record<string, unknown> }> {
  const { server, stop } = startHealthServer({
    port: 0,
    serviceName: "worker",
    checks: [{ name: "redis", check: async () => ok }],
    info: () => PULL,
  });
  await new Promise((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  const res = await fetch(`http://127.0.0.1:${port}/healthz`);
  const body = (await res.json()) as Record<string, unknown>;
  await stop();
  return { status: res.status, body };
}

describe("startHealthServer info()", () => {
  it("puts what info() reports into the body of a healthy probe", async () => {
    const { status, body } = await probe(true);

    expect(status).toBe(200);
    expect(body.completion_pull).toEqual(PULL.completion_pull);
    expect(body.status).toBe("ok");
  });

  it("leaves the status code to the checks when info() reports an error", async () => {
    const { status, body } = await probe(false);

    expect(status).toBe(503);
    expect(body.completion_pull).toEqual(PULL.completion_pull);
  });
});
