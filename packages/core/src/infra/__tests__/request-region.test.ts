// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether the request being served comes from mainland China (inner#2429): the server's middleware opens the scope
 * from Cloudflare's country header, and admission asks it deep in the call stack. Outside a request nobody is in
 * mainland China, as a deployment without the header treats everyone.
 */

import { describe, expect, it } from "vitest";
import * as core from "@core/index.js";
import { requestInMainlandChina, runInRequestRegion } from "@core/infra/request-region.js";

describe("request region context", () => {
  it("is not mainland China outside a request", () => {
    expect(requestInMainlandChina()).toBe(false);
  });

  it.each([true, false])("hands %s to everything the request awaits", async (inMainland) => {
    const seen = await runInRequestRegion(inMainland, async () => {
      await Promise.resolve();
      return requestInMainlandChina();
    });
    expect(seen).toBe(inMainland);
  });

  it("returns what the handler returns", () => {
    expect(runInRequestRegion(true, () => 42)).toBe(42);
  });

  it("keeps concurrent requests apart", async () => {
    const [a, b] = await Promise.all([
      runInRequestRegion(true, async () => {
        await new Promise((r) => setTimeout(r, 5));
        return requestInMainlandChina();
      }),
      runInRequestRegion(false, async () => requestInMainlandChina()),
    ]);
    expect([a, b]).toEqual([true, false]);
  });

  it("is not mainland China again once the request is over", async () => {
    await runInRequestRegion(true, async () => undefined);
    expect(requestInMainlandChina()).toBe(false);
  });

  it("is exported from the package entry", () => {
    expect(core.runInRequestRegion).toBe(runInRequestRegion);
    expect(core.requestInMainlandChina).toBe(requestInMainlandChina);
  });
});
