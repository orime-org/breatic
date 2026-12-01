// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TextToolControl } from "../../modules/text-tool-run/text-tool-control.js";
import type { TextToolEvent } from "../../modules/text-tool/text-tool.service.js";
import { serializeCreditMicro } from "@breatic/shared";

const h = vi.hoisted(() => ({ control: null as TextToolControl | null, signal: null as AbortSignal | null, gate: Promise.resolve(), finalize: vi.fn(), errors: vi.fn() }));
vi.mock("@breatic/core", async (original) => ({ ...(await original<Record<string, unknown>>()), logger: { error: h.errors, info: vi.fn(), warn: vi.fn(), debug: vi.fn() }, checkRateLimit: async () => ({ allowed: true }), getRedis: () => ({}) }));
vi.mock("@server/middleware/auth.js", () => ({ requireAuth: async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
  c.set("user", { id: "00000000-0000-4000-8000-000000000189" });
  c.set("accountIdentity", { userId: "00000000-0000-4000-8000-000000000189", accessVersion: 0 });
  return next();
} }));
vi.mock("@breatic/domain", async (original) => ({ ...(await original<Record<string, unknown>>()), resolveKeys: async () => ({ keys: { owner: "deployment", keyOf: () => undefined }, keyId: null }) }));
vi.mock("@server/modules/task/model-servable.js", () => ({ assertLlmServable: () => undefined }));
vi.mock("@server/modules", async () => {
  const runService = await import("@server/modules/text-tool-run/text-tool-run.service.js");
  const { createTextToolControl } = await import("@server/modules/text-tool-run/text-tool-control.js");
  return {
    projectService: { assertAccess: async () => undefined }, precheckCredits: async () => undefined,
    textToolRunService: {
      ...runService,
      acceptTextRun: async () => {
        const control = createTextToolControl(); h.control = control;
        return { control, consumer: { isActive: (): boolean => !control.outputSignal.aborted, release: async (): Promise<void> => undefined } };
      },
      finalizeSavedRun: h.finalize,
    },
    textToolService: {
      executeTextTool: async function* (_userId: string, _projectId: string, _tool: string, _params: Record<string, unknown>, signal: AbortSignal): AsyncGenerator<TextToolEvent> {
        h.signal = signal;
        yield { type: "text_delta", text: "First " };
        await h.gate;
        if (signal.aborted) yield { type: "aborted", tokens: 1, creditsUsed: serializeCreditMicro(0n) };
        else {
          yield { type: "text_delta", text: "last" };
          yield { type: "done", tokens: 2, creditsUsed: serializeCreditMicro(0n) };
        }
      },
    },
  };
});

import { textToolsRoute } from "@server/routes/text-tools.js";
let finish!: () => void;
beforeEach(() => { vi.clearAllMocks(); h.control = null; h.signal = null; h.finalize.mockResolvedValue(true); h.gate = new Promise<void>((resolve) => { finish = resolve; }); });

/** Read through the first model chunk so cancellation happens after admission and production. */
async function start(): Promise<ReadableStreamDefaultReader<Uint8Array>> {
  const response = await textToolsRoute.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tool: "polish", project_id: "00000000-0000-4000-8000-000000000189", space_id: "00000000-0000-4000-8000-000000000190", selection: "Words", document: "Words" }) });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  let seen = "";
  while (!seen.includes("First")) {
    const next = await reader.read();
    if (next.done) throw new Error("Output ended before the first accepted chunk");
    seen += new TextDecoder().decode(next.value);
  }
  expect(seen).toContain("accepted");
  return reader;
}

describe("the real SSE adapter keeps accepted text work after freeze", () => {
  it("finishes and persists after frozen output is aborted by Hono", async () => {
    const reader = await start();
    h.control!.stop("freeze");
    await reader.cancel();
    expect(h.signal?.aborted).toBe(false);
    finish();
    await vi.waitFor(() => expect(h.finalize).toHaveBeenCalledTimes(1));
    expect(h.finalize.mock.calls[0]?.[0]).toMatchObject({ status: "completed", result: "First last", tokens: 2, stopReason: "freeze" });
  });
  it("keeps ordinary cancellation first as aborted when freeze follows", async () => {
    const reader = await start();
    await reader.cancel();
    h.control!.stop("freeze");
    expect(h.signal?.aborted).toBe(true);
    finish();
    await vi.waitFor(() => expect(h.finalize).toHaveBeenCalledTimes(1));
    expect(h.finalize.mock.calls[0]?.[0]).toMatchObject({ status: "aborted", result: "First ", tokens: 1, stopReason: "client_left_or_stop" });
  });
});
