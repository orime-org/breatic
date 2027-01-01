// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * While new generation is paused (inner#2522), a text-tool press is refused before its account consumer is
 * registered, so steady refused presses add nothing to the run count a deployment waits on.
 */

import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  registerAccountConsumer: vi.fn(async () => ({ isActive: (): boolean => true, release: async (): Promise<void> => undefined })),
  executeTextTool: vi.fn(),
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  generationAdmissionRepo: {
    assertOpen: async () => {},
    assertOpenNow: async () => {},
    readPause: async () => ({ pausedAt: new Date(), pausedBy: "release-test" }),
  },
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  checkRateLimit: async () => ({ allowed: true }),
  getRedis: () => ({}),
  registerAccountConsumer: h.registerAccountConsumer,
}));

vi.mock("@server/middleware/auth.js", () => ({
  requireAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set("user", { id: "user-1" });
    c.set("accountIdentity", { userId: "user-1", accessVersion: 0 });
    return next();
  },
}));

vi.mock("@breatic/domain", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveKeys: async () => ({ keys: { owner: "deployment", keyOf: () => undefined }, keyId: null, route: { mode: "default" } }),
}));

vi.mock("@server/modules", () => ({
  textToolService: { executeTextTool: h.executeTextTool },
  projectService: { assertAccess: async () => undefined },
  precheckCredits: async () => undefined,
}));

vi.mock("@server/modules/task/model-servable.js", () => ({ assertLlmServable: () => undefined }));

import { createErrorHandler } from "@breatic/core";
import { textToolsRoute } from "@server/routes/text-tools.js";

describe("a text-tool press while new generation is paused", () => {
  it("is answered 503 generation_paused without registering a consumer or running the tool", async () => {
    const app = new Hono();
    app.onError(createErrorHandler({ report: () => {} }));
    app.route("/", textToolsRoute);
    const res = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool: "generate", instructions: "write a line", project_id: "11111111-1111-4111-8111-111111111111" }),
    });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: { reason: string } }).error.reason).toBe("generation_paused");
    expect(res.headers.get("Retry-After")).not.toBeNull();
    expect(h.registerAccountConsumer).not.toHaveBeenCalled();
    expect(h.executeTextTool).not.toHaveBeenCalled();
  });
});
