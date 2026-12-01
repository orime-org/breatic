// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TextToolEvent } from "../../modules/text-tool/text-tool.service.js";
import { serializeCreditMicro } from "@breatic/shared";

const h = vi.hoisted(() => ({
  stop: null as (() => void | Promise<void>) | null,
  active: true,
  released: vi.fn(),
  signal: null as AbortSignal | null,
  gate: Promise.resolve(),
  ended: [] as string[],
}));
vi.mock("@breatic/core", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  checkRateLimit: async () => ({ allowed: true }),
  getRedis: () => ({}),
  registerAccountConsumer: async (input: { stop: () => void | Promise<void> }) => {
    h.stop = input.stop;
    return { isActive: (): boolean => h.active, release: async (): Promise<void> => { h.released(); } };
  },
}));
vi.mock("@server/middleware/auth.js", () => ({ requireAuth: async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
  c.set("user", { id: "00000000-0000-4000-8000-000000000189" });
  c.set("accountIdentity", { userId: "00000000-0000-4000-8000-000000000189", accessVersion: 0 });
  return next();
} }));
vi.mock("@breatic/domain", async (original) => ({ ...(await original<Record<string, unknown>>()), resolveKeys: async () => ({ keys: { owner: "deployment", keyOf: () => undefined }, keyId: null }) }));
vi.mock("@server/modules/task/model-servable.js", () => ({ assertLlmServable: () => undefined }));
vi.mock("@server/modules", () => ({
  projectService: { assertAccess: async () => undefined },
  precheckCredits: async () => undefined,
  textToolService: {
    executeTextTool: async function* (_userId: string, _projectId: string, _tool: string, _params: Record<string, unknown>, signal: AbortSignal): AsyncGenerator<TextToolEvent> {
      h.signal = signal;
      yield { type: "text_delta", text: "First " };
      await h.gate;
      if (signal.aborted) {
        h.ended.push("aborted");
        yield { type: "aborted", tokens: 1, creditsUsed: serializeCreditMicro(0n) };
        return;
      }
      yield { type: "text_delta", text: "last" };
      h.ended.push("done");
      yield { type: "done", tokens: 2, creditsUsed: serializeCreditMicro(0n) };
    },
  },
}));

import { textToolsRoute } from "@server/routes/text-tools.js";
let finish!: () => void;
beforeEach(() => {
  vi.clearAllMocks();
  h.stop = null; h.active = true; h.signal = null; h.ended = [];
  h.gate = new Promise<void>((resolve) => { finish = resolve; });
});

/**
 * Read through the first model chunk so the freeze lands while the model is producing.
 * @returns The open stream's reader and what it has read so far.
 */
async function start(): Promise<{ reader: ReadableStreamDefaultReader<Uint8Array>; seen: string }> {
  const response = await textToolsRoute.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tool: "polish", project_id: "00000000-0000-4000-8000-000000000189", selection: "Words", document: "Words" }) });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  let seen = "";
  while (!seen.includes("First")) {
    const next = await reader.read();
    if (next.done) throw new Error("Output ended before the first chunk");
    seen += new TextDecoder().decode(next.value);
  }
  return { reader, seen };
}

/**
 * Read the rest of the stream.
 * @param reader - The open stream's reader.
 * @returns Everything sent after the point already read.
 */
async function rest(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> {
  let text = "";
  for (;;) {
    const next = await reader.read();
    if (next.done) return text;
    text += new TextDecoder().decode(next.value);
  }
}

describe("a frozen account stops its text run", () => {
  it("aborts the model run itself and settles what it used", async () => {
    const { reader, seen } = await start();
    expect(seen).not.toContain("accepted");
    h.active = false;
    await h.stop!();
    expect(h.signal?.aborted).toBe(true);
    finish();
    const after = await rest(reader);
    expect(h.ended).toEqual(["aborted"]);
    expect(after).not.toContain("last");
    await vi.waitFor(() => expect(h.released).toHaveBeenCalledTimes(1));
  });

  it("aborts the model run when the user leaves, as before", async () => {
    const { reader } = await start();
    await reader.cancel();
    await vi.waitFor(() => expect(h.signal?.aborted).toBe(true));
    finish();
    await vi.waitFor(() => expect(h.ended).toEqual(["aborted"]));
    await vi.waitFor(() => expect(h.released).toHaveBeenCalledTimes(1));
  });

  it("runs to the end when nothing stops it", async () => {
    const { reader } = await start();
    finish();
    const after = await rest(reader);
    expect(after).toContain("last");
    expect(after).toContain("event: done");
    expect(h.ended).toEqual(["done"]);
    expect(h.released).toHaveBeenCalledTimes(1);
  });
});
