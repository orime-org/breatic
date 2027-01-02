// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Where an LLM call goes and how each vendor is asked to reason, cache and
 * sample, read off the requests that reach each fake vendor. Asserting on the
 * request body is the only way to tell "asked for" from "meant to ask for".
 */

import { generateText, streamText, tool, type ModelMessage } from "ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { NoUpstreamAvailable } from "../../errors.js";
import type { CallWants, SystemParts } from "../api.js";
import { llmProvider, posted, startFakes, stopFakes, type LlmFakes } from "./llm-harness.js";

let fakes: LlmFakes;

beforeEach(async () => {
  fakes = await startFakes();
});

afterEach(async () => {
  await stopFakes(fakes);
});

const OFF: CallWants = { thinking: false, cache: false };

/**
 * Run one call and answer the request the vendor received.
 * @param keys - The deployment's keys.
 * @param model - Our model id.
 * @param wants - What the call asks for.
 * @param system - The system prompt parts, if any.
 * @returns Which fake received it, its path, body and headers.
 */
async function call(
  keys: Record<string, string>,
  model: string,
  wants: CallWants = OFF,
  system?: SystemParts,
): Promise<{ vendor: keyof LlmFakes; path: string; body: Record<string, unknown>; headers: Record<string, string> }> {
  const prepared = llmProvider(fakes, keys).llm.prepare(model, wants);
  await generateText({
    model: prepared.model,
    ...(system ? { system: prepared.system(system) } : {}),
    prompt: "hi",
    ...prepared.options,
  });
  for (const vendor of Object.keys(fakes) as (keyof LlmFakes)[]) {
    const request = fakes[vendor].seen.find((s) => s.method === "POST");
    if (request) return { vendor, path: request.path, body: request.body as Record<string, unknown>, headers: request.headers };
  }
  throw new Error("no request was made");
}

describe("routing", () => {
  it("posts to OpenRouter's chat completions when only OpenRouter has a key", async () => {
    const req = await call({ OPENROUTER_API_KEY: "or" }, "deepseek/deepseek-v4-pro");
    expect(req.vendor).toBe("openrouter");
    expect(req.path).toBe("/api/v1/chat/completions");
    expect(req.body.model).toBe("deepseek/deepseek-v4-pro");
  });

  it("posts to DeepSeek directly when its key is configured, with the vendor's own id", async () => {
    const req = await call({ DEEPSEEK_API_KEY: "ds", OPENROUTER_API_KEY: "or" }, "deepseek/deepseek-v4-pro");
    expect(req.vendor).toBe("deepseek");
    expect(req.path).toBe("/chat/completions");
    expect(req.body.model).toBe("deepseek-v4-pro");
  });

  it.each([
    ["anthropic/claude-x", "ANTHROPIC_API_KEY", "anthropic"],
    ["deepseek/x", "DEEPSEEK_API_KEY", "deepseek"],
    ["google/x", "GOOGLE_API_KEY", "google"],
    ["openai/gpt-5", "OPENAI_API_KEY", "openai"],
  ] as const)("routes %s to its direct vendor with the key, and to OpenRouter without it", async (model, key, vendor) => {
    expect((await call({ [key]: "k", OPENROUTER_API_KEY: "or" }, model)).vendor).toBe(vendor);
    await stopFakes(fakes);
    fakes = await startFakes();
    expect((await call({ OPENROUTER_API_KEY: "or" }, model)).vendor).toBe("openrouter");
  });

  it("throws NoUpstreamAvailable naming every missing key when no route upstream has one", () => {
    let thrown: unknown;
    try {
      llmProvider(fakes, {}).llm.prepare("deepseek/deepseek-v4-pro", OFF);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(NoUpstreamAvailable);
    expect((thrown as NoUpstreamAvailable).reasons).toEqual([
      { upstream: "deepseek", kind: "missing_key", envVar: "DEEPSEEK_API_KEY" },
      { upstream: "openrouter", kind: "missing_key", envVar: "OPENROUTER_API_KEY" },
    ]);
  });

  it("goes only to the named upstream in upstream mode", async () => {
    const prepared = llmProvider(fakes, { DEEPSEEK_API_KEY: "ds", OPENROUTER_API_KEY: "or" }).llm.prepare("deepseek/deepseek-v4-pro", OFF, {
      mode: "upstream",
      upstream: "openrouter",
    });
    await generateText({ model: prepared.model, prompt: "hi", ...prepared.options });
    expect(posted(fakes.deepseek)).toHaveLength(0);
    expect(posted(fakes.openrouter)).toHaveLength(1);
  });
});

describe("the ids each vendor serves", () => {
  it("sends the hyphenated id Anthropic serves for a dotted version, and the dotted one to OpenRouter", async () => {
    expect((await call({ ANTHROPIC_API_KEY: "k" }, "anthropic/claude-opus-5.6")).body.model).toBe("claude-opus-5-6");
    await stopFakes(fakes);
    fakes = await startFakes();
    expect((await call({ OPENROUTER_API_KEY: "or" }, "anthropic/claude-opus-5.6")).body.model).toBe("anthropic/claude-opus-5.6");
  });

  it("leaves an Anthropic id that is already hyphenated as it is", async () => {
    expect((await call({ ANTHROPIC_API_KEY: "k" }, "anthropic/claude-sonnet-4-6")).body.model).toBe("claude-sonnet-4-6");
  });

  it("sends the name DeepSeek serves Flash 1214 under, and the pinned id to OpenRouter", async () => {
    expect((await call({ DEEPSEEK_API_KEY: "k" }, "deepseek/deepseek-v4.1-flash-1214")).body.model).toBe("deepseek-flash");
    await stopFakes(fakes);
    fakes = await startFakes();
    expect((await call({ OPENROUTER_API_KEY: "or" }, "deepseek/deepseek-v4.1-flash-1214")).body.model).toBe("deepseek/deepseek-v4.1-flash-1214");
  });
});

/**
 * Every route, from the boolean a caller passes to the bytes that leave, and
 * the key it authenticates with. Literals, never read off the routing table.
 */
const SPELLINGS = [
  {
    model: "deepseek/deepseek-v4-pro",
    key: "DEEPSEEK_API_KEY",
    name: "deepseek",
    authHeader: "authorization",
    authPrefix: "Bearer ",
    onWire: { thinking: { type: "enabled" }, reasoning_effort: "max" },
    offWire: { thinking: { type: "disabled" } },
  },
  {
    model: "anthropic/claude-sonnet-4-6",
    key: "ANTHROPIC_API_KEY",
    name: "anthropic",
    authHeader: "x-api-key",
    authPrefix: "",
    onWire: { thinking: { type: "adaptive", display: "summarized" }, output_config: { effort: "high" } },
    offWire: {},
  },
  {
    model: "google/gemini-2.5-flash",
    key: "GOOGLE_API_KEY",
    name: "google",
    authHeader: "x-goog-api-key",
    authPrefix: "",
    onWire: { generationConfig: { thinkingConfig: { thinkingBudget: -1, includeThoughts: true } } },
    offWire: { generationConfig: { thinkingConfig: { thinkingBudget: 0 } } },
  },
  {
    model: "openai/gpt-5",
    key: "OPENAI_API_KEY",
    name: "openai",
    authHeader: "authorization",
    authPrefix: "Bearer ",
    onWire: { reasoning: { effort: "high", summary: "detailed" } },
    offWire: { reasoning: { effort: "none" } },
  },
  {
    model: "meta/llama-4",
    key: "OPENROUTER_API_KEY",
    name: "openrouter",
    authHeader: "authorization",
    authPrefix: "Bearer ",
    onWire: { reasoning: { effort: "high" } },
    offWire: { reasoning: { effort: "none" } },
  },
] as const;

describe("what each route sends for thinking", () => {
  it.each(SPELLINGS)("puts $name's reasoning request on the wire, on and off", async (spelling) => {
    expect((await call({ [spelling.key]: `REAL-${spelling.name}` }, spelling.model, { thinking: true, cache: false })).body).toMatchObject(spelling.onWire);
    await stopFakes(fakes);
    fakes = await startFakes();
    expect((await call({ [spelling.key]: `REAL-${spelling.name}` }, spelling.model, OFF)).body).toMatchObject(spelling.offWire);
  });

  it("drops DeepSeek's effort level when reasoning is turned off", async () => {
    expect((await call({ DEEPSEEK_API_KEY: "k" }, "deepseek/deepseek-v4-pro", OFF)).body.reasoning_effort).toBeUndefined();
  });

  it.each(SPELLINGS)("authenticates $name with its own key", async (spelling) => {
    const req = await call({ [spelling.key]: `REAL-${spelling.name}` }, spelling.model, { thinking: true, cache: false });
    expect(req.headers[spelling.authHeader]).toBe(`${spelling.authPrefix}REAL-${spelling.name}`);
  });

  // inner#1650 measured DeepSeek Flash 1017 at `max` and Claude at `high`;
  // MiniMax M4 thinks at `high` for its comparison with DeepSeek (inner#2335).
  it.each([
    ["deepseek/deepseek-v4.1-flash-1214", "max"],
    ["anthropic/claude-opus-5.6", "high"],
    ["minimax/minimax-m4", "high"],
    ["openai/gpt-6.3-astra", "high"],
    ["google/gemini-4-neon", "high"],
  ])("asks OpenRouter for %s to think at %s", async (model, effort) => {
    expect((await call({ OPENROUTER_API_KEY: "or" }, model, { thinking: true, cache: false })).body.reasoning).toEqual({ effort });
  });

  it("asks Google directly for Gemini 4 Neon to think at high, with no budget", async () => {
    const body = (await call({ GOOGLE_API_KEY: "g" }, "google/gemini-4-neon", { thinking: true, cache: false })).body;
    expect((body.generationConfig as Record<string, unknown>)["thinkingConfig"]).toEqual({ thinkingLevel: "high", includeThoughts: true });
  });

  it("leaves the thinking field out for Claude not asked to think, directly and through OpenRouter", async () => {
    expect((await call({ ANTHROPIC_API_KEY: "k" }, "anthropic/claude-opus-5.6", OFF)).body.thinking).toBeUndefined();
    await stopFakes(fakes);
    fakes = await startFakes();
    expect((await call({ OPENROUTER_API_KEY: "or" }, "anthropic/claude-opus-5.6", OFF)).body.reasoning).toBeUndefined();
  });
});

describe("a conversation straight to OpenAI (inner#2525)", () => {
  // OpenAI keeps a response 30 days, and none for an organization with Zero Data Retention, so a turn that named
  // earlier items by id would be refused once they are gone.
  it.each([true, false])("sends every earlier reasoning, tool call and reply whole and stores nothing, thinking %s", async (thinking) => {
    const output = [
      { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "SEALED" },
      { type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "looking", annotations: [] }] },
      { type: "function_call", id: "fc_1", call_id: "call_1", name: "look", arguments: "{}", status: "completed" },
    ];
    fakes.openai.answer(() => ({
      status: 200,
      body: { id: "resp_1", object: "response", created_at: 1, model: "gpt-6.3-astra", status: "completed", output, usage: { input_tokens: 5, output_tokens: 5 } },
    }));
    const prepared = llmProvider(fakes, { OPENAI_API_KEY: "k" }).llm.prepare("openai/gpt-6.3-astra", { thinking, cache: "1h" });
    const tools = { look: tool({ inputSchema: z.object({}), execute: () => "a cat" }) };
    const asked = { role: "user" as const, content: "what is it?" };
    const first = await generateText({ model: prepared.model, tools, messages: [asked], ...prepared.options });
    await generateText({ model: prepared.model, tools, messages: [asked, ...first.response.messages, { role: "user", content: "sure?" }], ...prepared.options });

    const [one, two] = fakes.openai.seen.map((s) => s.body as { store?: unknown; input: Record<string, unknown>[] });
    expect([one!.store, two!.store]).toEqual([false, false]);
    expect(two!.input.map((item) => item["type"] ?? item["role"])).toEqual(["user", "reasoning", "assistant", "function_call", "function_call_output", "user"]);
    expect(two!.input[1]).toMatchObject({ encrypted_content: "SEALED" });
    expect(two!.input[2]).toMatchObject({ content: [{ type: "output_text", text: "looking" }] });
  });
});

describe("a conversation straight to Google on Gemini 4 Neon (inner#2540)", () => {
  /**
   * The parts of the model's turn a second request sends back after a tool call.
   * @param replayed - What the history holds of the first answer.
   * @returns The parts of the model's turn.
   */
  const replay = async (replayed: (messages: ModelMessage[]) => ModelMessage[]): Promise<unknown> => {
    fakes.google.answer(() => ({
      status: 200,
      body: {
        candidates: [{ content: { role: "model", parts: [{ functionCall: { name: "look", args: {} }, thoughtSignature: "SIGNED" }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5, totalTokenCount: 10 },
      },
    }));
    const prepared = llmProvider(fakes, { GOOGLE_API_KEY: "k" }).llm.prepare("google/gemini-4-neon", { thinking: true, cache: "1h" });
    const tools = { look: tool({ inputSchema: z.object({}), execute: () => "a cat" }) };
    const asked = { role: "user" as const, content: "what is it?" };
    const first = await generateText({ model: prepared.model, tools, messages: [asked], ...prepared.options });
    await generateText({ model: prepared.model, tools, messages: [asked, ...replayed(first.response.messages), { role: "user", content: "sure?" }], ...prepared.options });
    return (fakes.google.seen[1]!.body as { contents: { role: string; parts: unknown[] }[] }).contents.find((c) => c.role === "model")?.parts;
  };

  it("sends back the thought signature of its own tool call", async () => {
    expect(await replay((messages) => messages)).toEqual([expect.objectContaining({ thoughtSignature: "SIGNED" })]);
  });

  it("marks a tool call another model made, which has no signature, as one to accept", async () => {
    const unsigned = (messages: ModelMessage[]): ModelMessage[] => messages.map((m) => (typeof m.content === "string" ? m
      : { ...m, content: (m.content as { providerOptions?: unknown }[]).map(({ providerOptions: _gone, ...part }) => part) } as ModelMessage));
    expect(await replay(unsigned)).toEqual([expect.objectContaining({ thoughtSignature: "skip_thought_signature_validator" })]);
  });
});

describe("a reply Google cut at its own limit for one request (inner#2540)", () => {
  // Google ends such a reply with CONTINUATION rather than MAX_TOKENS when more was asked for than one request writes
  // (its long-decode page); the AI SDK does not know the word.
  const cut = (finishReason: string): Record<string, unknown> => ({
    candidates: [{ content: { role: "model", parts: [{ text: "half an answ" }] }, finishReason, index: 0 }],
    usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 65_536, totalTokenCount: 65_541 },
  });
  const prepare = (): ReturnType<ReturnType<typeof llmProvider>["llm"]["prepare"]> =>
    llmProvider(fakes, { GOOGLE_API_KEY: "k" }).llm.prepare("google/gemini-4-neon", { thinking: true, cache: "1h" });

  it.each([["CONTINUATION", "length"], ["MAX_TOKENS", "length"], ["STOP", "stop"], ["OTHER", "other"]])("ends a reply Google finished with %s as %s, streamed or not", async (reason, finish) => {
    fakes.google.answer((request) => (request.path.includes("streamGenerateContent")
      ? { status: 200, raw: `data: ${JSON.stringify(cut(reason))}\n\n`, contentType: "text/event-stream" }
      : { status: 200, body: cut(reason) }));
    const whole = prepare();
    expect((await generateText({ model: whole.model, prompt: "hi", maxOutputTokens: 128_000, ...whole.options })).finishReason).toBe(finish);
    const streamed = prepare();
    const stream = streamText({ model: streamed.model, prompt: "hi", maxOutputTokens: 128_000, ...streamed.options });
    expect(await stream.text).toBe("half an answ");
    expect(await stream.finishReason).toBe(finish);
  });
});

describe("prompt caching", () => {
  it("asks Anthropic directly for automatic caching, with the one-hour lifetime when asked", async () => {
    expect((await call({ ANTHROPIC_API_KEY: "k" }, "anthropic/claude-opus-5.6", { thinking: true, cache: "5m" })).body.cache_control).toEqual({ type: "ephemeral" });
    await stopFakes(fakes);
    fakes = await startFakes();
    expect((await call({ ANTHROPIC_API_KEY: "k" }, "anthropic/claude-opus-5.6", { thinking: true, cache: "1h" })).body.cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
  });

  it("asks OpenRouter for automatic caching on a Claude model", async () => {
    expect((await call({ OPENROUTER_API_KEY: "or" }, "anthropic/claude-opus-5.6", { thinking: true, cache: "5m" })).body.cache_control).toEqual({ type: "ephemeral" });
  });

  it("sends nothing about caching for a model that caches a prefix on its own, or when not asked", async () => {
    expect((await call({ OPENROUTER_API_KEY: "or" }, "deepseek/deepseek-v4-pro", { thinking: true, cache: "5m" })).body.cache_control).toBeUndefined();
    await stopFakes(fakes);
    fakes = await startFakes();
    expect((await call({ ANTHROPIC_API_KEY: "k" }, "anthropic/claude-opus-5.6", { thinking: true, cache: false })).body.cache_control).toBeUndefined();
  });

  it.each(["anthropic/claude-opus-5.6", "deepseek/deepseek-v4-pro"])("pins a conversation through OpenRouter to one backend, %s", async (model) => {
    expect((await call({ OPENROUTER_API_KEY: "or" }, model, { thinking: true, cache: "1h", session: "conv-1" })).body.session_id).toBe("conv-1");
  });

  it("sends no session id to a vendor reached directly", async () => {
    expect((await call({ ANTHROPIC_API_KEY: "k" }, "anthropic/claude-opus-5.6", { thinking: true, cache: "1h", session: "conv-1" })).body.session_id).toBeUndefined();
  });
});

describe("the system prompt in parts", () => {
  const PARTS = { base: "persona", project: "project memory", conversation: "this conversation's memory" };
  const ONE_HOUR = { type: "ephemeral", ttl: "1h" };
  const WHOLE = `${PARTS.base}\n\n${PARTS.project}\n\n${PARTS.conversation}`;
  const systemMessages = (body: Record<string, unknown>): unknown[] =>
    (body.messages as { role: string }[]).filter((m) => m.role === "system");

  it("marks the end of the base prompt and of the project's memory when calling Anthropic directly", async () => {
    expect((await call({ ANTHROPIC_API_KEY: "k" }, "anthropic/claude-opus-5.6", { thinking: true, cache: "1h" }, PARTS)).body.system).toEqual([
      { type: "text", text: PARTS.base, cache_control: ONE_HOUR },
      { type: "text", text: PARTS.project, cache_control: ONE_HOUR },
      { type: "text", text: PARTS.conversation },
    ]);
  });

  it("marks the same two ends when reaching Claude through OpenRouter", async () => {
    expect(systemMessages((await call({ OPENROUTER_API_KEY: "or" }, "anthropic/claude-opus-5.6", { thinking: true, cache: "1h" }, PARTS)).body)).toEqual([
      { role: "system", content: [{ type: "text", text: PARTS.base, cache_control: ONE_HOUR }] },
      { role: "system", content: [{ type: "text", text: PARTS.project, cache_control: ONE_HOUR }] },
      { role: "system", content: [{ type: "text", text: PARTS.conversation }] },
    ]);
  });

  it("sends only the base prompt, marked, when there is no memory", async () => {
    expect((await call({ ANTHROPIC_API_KEY: "k" }, "anthropic/claude-opus-5.6", { thinking: true, cache: "1h" }, { base: PARTS.base })).body.system).toEqual([
      { type: "text", text: PARTS.base, cache_control: ONE_HOUR },
    ]);
  });

  it("goes from the marked base prompt straight to the conversation's memory when the project has none", async () => {
    const parts = { base: PARTS.base, conversation: PARTS.conversation };
    expect((await call({ ANTHROPIC_API_KEY: "k" }, "anthropic/claude-opus-5.6", { thinking: true, cache: "1h" }, parts)).body.system).toEqual([
      { type: "text", text: PARTS.base, cache_control: ONE_HOUR },
      { type: "text", text: PARTS.conversation },
    ]);
  });

  it("sends the prompt whole, as one message, for a model that caches a prefix on its own", async () => {
    expect(systemMessages((await call({ OPENROUTER_API_KEY: "or" }, "deepseek/deepseek-v4-pro", { thinking: true, cache: "1h" }, PARTS)).body)).toEqual([
      { role: "system", content: [{ type: "text", text: WHOLE }] },
    ]);
  });

  it("sends the prompt whole, as one block, when the caller does not ask for caching", async () => {
    expect((await call({ ANTHROPIC_API_KEY: "k" }, "anthropic/claude-opus-5.6", OFF, PARTS)).body.system).toEqual([{ type: "text", text: WHOLE }]);
  });
});

describe("an Agent's role in the system prompt", () => {
  const PARTS = { base: "persona", project: "project memory", role: "the Agent's role", conversation: "this conversation's memory", projectInstructions: "the Project's instructions" };
  const ONE_HOUR = { type: "ephemeral", ttl: "1h" };

  it("sends the role after the project's memory and before the conversation's when the prompt goes in parts", async () => {
    expect((await call({ ANTHROPIC_API_KEY: "k" }, "anthropic/claude-opus-5.6", { thinking: true, cache: "1h" }, PARTS)).body.system).toEqual([
      { type: "text", text: PARTS.base, cache_control: ONE_HOUR },
      { type: "text", text: PARTS.project, cache_control: ONE_HOUR },
      { type: "text", text: PARTS.role },
      { type: "text", text: PARTS.conversation },
      { type: "text", text: PARTS.projectInstructions },
    ]);
  });

  it("sends the role in the same place when the prompt goes whole", async () => {
    expect((await call({ ANTHROPIC_API_KEY: "k" }, "anthropic/claude-opus-5.6", OFF, PARTS)).body.system).toEqual([
      { type: "text", text: [PARTS.base, PARTS.project, PARTS.role, PARTS.conversation, PARTS.projectInstructions].join("\n\n") },
    ]);
  });
});

describe("the temperature a call asks for", () => {
  const AT_ZERO: CallWants = { thinking: false, cache: false, temperature: 0 };

  it("reaches a model that takes it", async () => {
    expect((await call({ OPENROUTER_API_KEY: "or" }, "deepseek/deepseek-v4-pro", AT_ZERO)).body.temperature).toBe(0);
  });

  it("is left out for Claude, directly and through OpenRouter", async () => {
    expect((await call({ ANTHROPIC_API_KEY: "k" }, "anthropic/claude-opus-5.6", AT_ZERO)).body.temperature).toBeUndefined();
    await stopFakes(fakes);
    fakes = await startFakes();
    expect((await call({ OPENROUTER_API_KEY: "or" }, "anthropic/claude-opus-5.6", AT_ZERO)).body.temperature).toBeUndefined();
  });
});

/**
 * A caller that names how hard the model should think (inner#1860: the text tools run Gemini 3.8 Flash at `low`).
 * Gemini 3 takes a level, not a budget (Google, "Gemini thinking": sending both is an error), and OpenRouter takes
 * the same word as `reasoning.effort`; moved from domain's llm.test.ts.
 */
describe("a thinking level the caller names", () => {
  const LEVELS = ["low", "medium", "high"] as const;

  it.each(LEVELS)("asks OpenRouter for effort %s", async (level) => {
    const req = await call({ OPENROUTER_API_KEY: "or" }, "google/gemini-3.8-flash", { thinking: true, cache: false, thinkingLevel: level });
    expect(req.body.reasoning).toEqual({ effort: level });
  });

  it.each(LEVELS)("asks Google directly for thinking level %s and no budget", async (level) => {
    const req = await call({ GOOGLE_API_KEY: "g" }, "google/gemini-3.8-flash", { thinking: true, cache: false, thinkingLevel: level });
    const thinking = (req.body.generationConfig as { thinkingConfig?: Record<string, unknown> }).thinkingConfig;
    expect(thinking).toMatchObject({ thinkingLevel: level });
    expect(thinking).not.toHaveProperty("thinkingBudget");
  });

  it("asks a route that takes no level for its own depth", async () => {
    const req = await call({ ANTHROPIC_API_KEY: "k" }, "anthropic/claude-opus-5.6", { thinking: true, cache: false, thinkingLevel: "low" });
    expect(req.body).toMatchObject({ thinking: { type: "adaptive", display: "summarized" }, output_config: { effort: "high" } });
  });
});

/**
 * The Project Instructions (#1400) go last and unmarked: a Project's members can change them at any moment, so a
 * mark after them would write an entry nobody reads; moved from domain's llm.test.ts.
 */
describe("the Project Instructions in the system prompt", () => {
  const PARTS = { base: "persona", project: "project memory", conversation: "this conversation's memory" };
  const INSTRUCTIONS = "## Project Instructions\n\nthe members' standing requirements";
  const ONE_HOUR = { type: "ephemeral", ttl: "1h" };
  const systemMessages = (body: Record<string, unknown>): unknown[] =>
    (body.messages as { role: string }[]).filter((m) => m.role === "system");

  it("sends them last and unmarked when calling Anthropic directly", async () => {
    expect((await call({ ANTHROPIC_API_KEY: "k" }, "anthropic/claude-opus-5.6", { thinking: true, cache: "1h" }, { ...PARTS, projectInstructions: INSTRUCTIONS })).body.system).toEqual([
      { type: "text", text: PARTS.base, cache_control: ONE_HOUR },
      { type: "text", text: PARTS.project, cache_control: ONE_HOUR },
      { type: "text", text: PARTS.conversation },
      { type: "text", text: INSTRUCTIONS },
    ]);
  });

  it("sends them last and unmarked when reaching Claude through OpenRouter", async () => {
    expect(systemMessages((await call({ OPENROUTER_API_KEY: "or" }, "anthropic/claude-opus-5.6", { thinking: true, cache: "1h" }, { ...PARTS, projectInstructions: INSTRUCTIONS })).body)).toEqual([
      { role: "system", content: [{ type: "text", text: PARTS.base, cache_control: ONE_HOUR }] },
      { role: "system", content: [{ type: "text", text: PARTS.project, cache_control: ONE_HOUR }] },
      { role: "system", content: [{ type: "text", text: PARTS.conversation }] },
      { role: "system", content: [{ type: "text", text: INSTRUCTIONS }] },
    ]);
  });

  it("sends them right after the marked memory entries when there is no progress note", async () => {
    expect((await call({ ANTHROPIC_API_KEY: "k" }, "anthropic/claude-opus-5.6", { thinking: true, cache: "1h" }, { base: PARTS.base, project: PARTS.project, projectInstructions: INSTRUCTIONS })).body.system).toEqual([
      { type: "text", text: PARTS.base, cache_control: ONE_HOUR },
      { type: "text", text: PARTS.project, cache_control: ONE_HOUR },
      { type: "text", text: INSTRUCTIONS },
    ]);
  });

  it("ends the prompt sent whole with them, for a model that caches a prefix on its own", async () => {
    const sent = systemMessages((await call({ OPENROUTER_API_KEY: "or" }, "deepseek/deepseek-v4-pro", { thinking: true, cache: "1h" }, { ...PARTS, projectInstructions: INSTRUCTIONS })).body);
    expect(sent).toEqual([{ role: "system", content: [{ type: "text", text: `${PARTS.base}\n\n${PARTS.project}\n\n${PARTS.conversation}\n\n${INSTRUCTIONS}` }] }]);
  });

  it("ends the prompt sent whole with them when the caller does not ask for caching", async () => {
    const body = (await call({ ANTHROPIC_API_KEY: "k" }, "anthropic/claude-opus-5.6", { thinking: true, cache: false }, { ...PARTS, projectInstructions: INSTRUCTIONS })).body;
    expect(body.system).toEqual([{ type: "text", text: `${PARTS.base}\n\n${PARTS.project}\n\n${PARTS.conversation}\n\n${INSTRUCTIONS}` }]);
  });
});
