// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TextToolEvent } from "../../modules/text-tool/text-tool.service.js";
import { serializeCreditMicro } from "@breatic/shared";

const h = vi.hoisted(() => ({
  stop: null as (() => void | Promise<void>) | null,
  /** Freeze while the consumer is being registered, before the stream callback runs. */
  frozenAtStart: false,
  stopping: null as Promise<void> | void | null,
  active: true,
  released: vi.fn(),
  info: vi.fn(),
  signal: null as AbortSignal | null,
  gate: Promise.resolve(),
  /** Chunks the model sends before it waits on the gate. */
  chunks: 1,
  /** What the run reached; "drained" is pushed only once its last frame has been read. */
  ended: [] as string[],
}));
vi.mock("@breatic/core", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  // The pause has its own integration tests (inner#2522); here nothing is paused.
  generationAdmissionRepo: { assertOpen: async () => {}, assertOpenNow: async () => {}, readPause: async () => null },
  logger: { error: vi.fn(), info: h.info, warn: vi.fn(), debug: vi.fn() },
  checkRateLimit: async () => ({ allowed: true }),
  getRedis: () => ({}),
  registerAccountConsumer: async (input: { stop: () => void | Promise<void> }) => {
    h.stop = input.stop;
    if (h.frozenAtStart) { h.active = false; h.stopping = input.stop(); }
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
      for (let i = 1; i < h.chunks && !signal.aborted; i++) yield { type: "text_delta", text: `chunk-${i} `.repeat(500) };
      await h.gate;
      if (signal.aborted) {
        yield { type: "aborted", tokens: 1, creditsUsed: serializeCreditMicro(0n) };
        h.ended.push("drained");
        return;
      }
      yield { type: "text_delta", text: "last" };
      yield { type: "done", tokens: 2, creditsUsed: serializeCreditMicro(0n) };
      h.ended.push("drained");
    },
  },
}));

import { textToolsRoute } from "@server/routes/text-tools.js";
import { markShuttingDown, resetShutdownFlagForTests } from "@server/agent/shutdown-flag.js";
let finish!: () => void;
beforeEach(() => {
  vi.clearAllMocks(); resetShutdownFlagForTests();
  h.stop = null; h.active = true; h.signal = null; h.ended = []; h.chunks = 1; h.frozenAtStart = false; h.stopping = null;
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

/**
 * The freeze as the account runtime delivers it: the lease is gone, then the stop hook runs.
 * @returns The stop hook's promise, which the runtime awaits before acknowledging the freeze.
 */
function freeze(): Promise<void> {
  h.active = false;
  return Promise.resolve(h.stop!());
}

describe("a frozen account stops its text run", () => {
  it("aborts the model run, reads it to its end so it is charged, and sends the account nothing more", async () => {
    const { reader, seen } = await start();
    expect(seen).not.toContain("accepted");
    void freeze();
    expect(h.signal?.aborted).toBe(true);
    finish();
    const after = await rest(reader).catch(() => "");
    expect(after).toBe("");
    await vi.waitFor(() => expect(h.ended).toEqual(["drained"]));
    await vi.waitFor(() => expect(h.released).toHaveBeenCalledTimes(1));
  });

  it("sends nothing once the account is no longer active, before its stop has arrived", async () => {
    const { reader } = await start();
    h.active = false;
    finish();
    const after = await rest(reader);
    expect(after).toBe("");
    expect(h.ended).toEqual(["drained"]);
  });

  it("acknowledges the freeze only once the run has been read to its end and charged", async () => {
    await start();
    let acknowledged = false;
    const stopping = freeze().then(() => { acknowledged = true; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.signal?.aborted).toBe(true);
    expect(acknowledged).toBe(false);
    finish();
    await stopping;
    expect(h.ended).toEqual(["drained"]);
  });

  it("stops a run whose account is frozen while it is being admitted", async () => {
    h.frozenAtStart = true;
    finish();
    const response = await textToolsRoute.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tool: "polish", project_id: "00000000-0000-4000-8000-000000000189", selection: "Words", document: "Words" }) });
    expect(await response.text()).toBe("");
    expect(h.signal?.aborted).toBe(true);
    await h.stopping;
    expect(h.ended).toEqual(["drained"]);
    expect(h.info).toHaveBeenCalledWith(expect.objectContaining({ tokens: 1 }), "text_tool_aborted");
    expect(h.released).toHaveBeenCalledTimes(1);
  });

  it("settles at once when the page is open but no longer reading", async () => {
    h.chunks = 50;
    await start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    void freeze();
    finish();
    await vi.waitFor(() => expect(h.ended).toEqual(["drained"]), { timeout: 1_000 });
  });

  it("logs the stopped run's usage", async () => {
    await start();
    void freeze();
    finish();
    await vi.waitFor(() => expect(h.ended).toEqual(["drained"]));
    await vi.waitFor(() => expect(h.info).toHaveBeenCalledWith(expect.objectContaining({ tokens: 1 }), "text_tool_aborted"));
  });

  it("stops and settles the run as soon as the server begins shutting down", async () => {
    await start();
    markShuttingDown();
    expect(h.signal?.aborted).toBe(true);
    finish();
    await vi.waitFor(() => expect(h.info).toHaveBeenCalledWith(expect.objectContaining({ tokens: 1 }), "text_tool_aborted"));
    await vi.waitFor(() => expect(h.released).toHaveBeenCalledTimes(1));
  });

  it("aborts the model run when the user leaves, as before", async () => {
    const { reader } = await start();
    await reader.cancel();
    await vi.waitFor(() => expect(h.signal?.aborted).toBe(true));
    finish();
    await vi.waitFor(() => expect(h.ended).toEqual(["drained"]));
    await vi.waitFor(() => expect(h.released).toHaveBeenCalledTimes(1));
  });

  it("runs to the end when nothing stops it", async () => {
    const { reader } = await start();
    finish();
    const after = await rest(reader);
    expect(after).toContain("last");
    expect(after).toContain("event: done");
    expect(h.ended).toEqual(["drained"]);
    expect(h.released).toHaveBeenCalledTimes(1);
  });
});
