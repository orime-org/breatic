// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A tool that throws hands its error to the AI SDK, which sends the error's
 * message to the model as the call's result (`createToolModelOutput`,
 * ai 7.0.68). The model is an outside service, so that message carries no
 * secret (inner#2244); the error stays the same object, because how the call
 * ended is read from it afterwards.
 */

import { afterEach, describe, expect, it } from "vitest";
import { tool, type Tool } from "ai";
import { z } from "zod";
import { clearRegisteredSecrets, registerSecret } from "@breatic/shared";
import { buildToolSet } from "@domain/agent/tools/index.js";
import { hasRedactedErrors, withRedactedErrors } from "@domain/agent/tools/redacted-errors.js";

const KEY = "sk-or-v1-0123456789abcdef0123456789abcdef";
const TOKEN = "f3b1c0de9a8b7c6d5e4f3a2b1c0d9e8f";

afterEach(() => {
  clearRegisteredSecrets();
});

/**
 * A tool whose execute throws what it is given.
 * @param thrown - What it throws.
 * @returns The tool.
 */
function throwing(thrown: unknown): Tool {
  return tool({
    description: "throws",
    inputSchema: z.object({}),
    execute: async (): Promise<unknown> => {
      throw thrown;
    },
  });
}

/**
 * Run a tool's execute and return what it threw.
 * @param t - The tool.
 * @returns The thrown value.
 */
async function thrownBy(t: Tool): Promise<unknown> {
  try {
    await t.execute!({}, { toolCallId: "c1", messages: [] } as never);
  } catch (err) {
    return err;
  }
  throw new Error("expected a throw");
}

describe("withRedactedErrors", () => {
  it("throws the same error with its secrets taken out", async () => {
    registerSecret(KEY);
    const original = new Error(`upstream 401 for ${KEY}; Authorization: Bearer ${TOKEN}`);
    const thrown = await thrownBy(withRedactedErrors(throwing(original)));
    expect(thrown).toBe(original);
    expect((thrown as Error).message).not.toContain(KEY);
    expect((thrown as Error).message).not.toContain(TOKEN);
    expect((thrown as Error).message).toContain("upstream 401");
    expect((thrown as Error).stack ?? "").not.toContain(KEY);
  });

  it("drops the parameters of a database query a tool failed on", async () => {
    const query = 'select * from "agent_memories" where "token" = $1';
    const original = Object.assign(new Error(`Failed query: ${query}\nparams: ${TOKEN}`), { query, params: [TOKEN] });
    const thrown = await thrownBy(withRedactedErrors(throwing(original)));
    expect((thrown as Error).message).not.toContain(TOKEN);
  });

  it("throws the user's stop as the same readable abort error", async () => {
    const stop = new DOMException("This operation was aborted", "AbortError");
    const thrown = await thrownBy(withRedactedErrors(throwing(stop)));
    expect(thrown).toBe(stop);
    expect((thrown as DOMException).name).toBe("AbortError");
    expect((thrown as DOMException).message).toBe("This operation was aborted");
  });

  it("returns what a tool answers unchanged", async () => {
    const answering = tool({ description: "ok", inputSchema: z.object({}), execute: async () => ({ ok: true }) });
    await expect(withRedactedErrors(answering).execute!({}, { toolCallId: "c1", messages: [] } as never)).resolves.toEqual({ ok: true });
  });
});

describe("buildToolSet", () => {
  it("wraps every tool it builds", () => {
    const tools = buildToolSet(["get_product_guide", "save_memory"]);
    expect(Object.keys(tools).length).toBeGreaterThan(0);
    for (const [name, t] of Object.entries(tools)) {
      expect(hasRedactedErrors(t), name).toBe(true);
    }
  });
});
