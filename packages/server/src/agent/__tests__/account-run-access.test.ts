// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ToolSet } from "ai";
import { guardAgentTools } from "../account-run-access.js";

/** Run the SDK's supported result shapes to their terminal value. */
async function results(tools: ToolSet): Promise<unknown[]> {
  const value: unknown = await tools.work!.execute!({}, { toolCallId: "call", messages: [], experimental_context: undefined } as never);
  if (typeof value === "object" && value !== null && Symbol.asyncIterator in value) {
    const all: unknown[] = [];
    for await (const item of value as AsyncIterable<unknown>) all.push(item);
    return all;
  }
  return [value];
}

describe("account admission at actual Agent tool execution", () => {
  it("refuses execution before a tool can produce a side effect", async () => {
    const execute = vi.fn(async () => "private");
    const reason = new Error("old account version");
    const admit = vi.fn(async () => { throw reason; });
    const tools = guardAgentTools({ work: { inputSchema: z.object({}), execute } }, admit);
    await expect(results(tools)).rejects.toBe(reason);
    expect(execute).not.toHaveBeenCalled();
  });

  it("admits every call and preserves ordinary results and execution options", async () => {
    const events: string[] = [];
    const execute = vi.fn(async () => { events.push("execute"); return "saved"; });
    const tools = guardAgentTools({ work: { inputSchema: z.object({}), execute } }, async () => { events.push("admit"); });
    expect(await results(tools)).toEqual(["saved"]);
    expect(await results(tools)).toEqual(["saved"]);
    expect(events).toEqual(["admit", "execute", "admit", "execute"]);
    expect(execute.mock.calls[0]).toEqual([{}, expect.objectContaining({ toolCallId: "call" })]);
  });

  it("preserves accepted streaming yields without re-admitting its existing completion", async () => {
    const admit = vi.fn(async () => {});
    const tools = guardAgentTools({ work: { inputSchema: z.object({}), execute: async function* () { yield "progress"; yield "done"; } } }, admit);
    expect(await results(tools)).toEqual(["progress", "done"]);
    expect(admit).toHaveBeenCalledTimes(1);
  });
});
