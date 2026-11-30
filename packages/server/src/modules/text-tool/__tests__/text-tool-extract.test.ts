// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The extract tool streams its result as whole items (inner#2142 design 5.3).
 *
 * The model is the double here and `streamText` runs for real, so the items
 * come out of the SDK's own `elementStream` and the error out of its own
 * `fullStream`, the two streams the service reads at once.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ModelStreamPart } from "../../../__tests__/helpers/model-double.js";

const modelRun = vi.hoisted((): { parts: unknown[]; prompt: unknown } => ({ parts: [], prompt: undefined }));
const charge = vi.hoisted(() => ({ calls: [] as unknown[][] }));

vi.mock("@breatic/core", async (importOriginal) => {
  const { coreMock } = await import("../../../__tests__/helpers/mock-core.js");
  const base = await coreMock(importOriginal);
  return {
    ...base,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    env: { ...(base as { env: object }).env, ENV: "test", CREDIT_MULTIPLIER: 1 },
  };
});

vi.mock("@breatic/domain", async () => {
  const { MockLanguageModelV4 } = await import("ai/test");
  const { streamText } = await import("ai");
  return {
    provider: () => ({
      llm: {
        prepare: () => ({
          model: new MockLanguageModelV4({
            doStream: async (options: { prompt: unknown }) => ({
              ...((modelRun.prompt = options.prompt), {}),
              stream: new ReadableStream({
                start(controller) {
                  for (const part of modelRun.parts) controller.enqueue(part as never);
                  controller.close();
                },
              }),
            }),
          }),
          options: { maxRetries: 0 },
          pendingCosts: () => [],
        }),
      },
    }),
    // `streamTextRetry` only adds the retry budget to the SDK call.
    streamTextRetry: (opts: Parameters<typeof streamText>[0]) => streamText(opts),
    watchModelCalls: () => ({ callEnded: () => {}, handOff: async () => undefined, served: () => undefined }),
    createUsageRecorder: (options: { operationKey: string }) => ({
      operation: { operationKey: options.operationKey },
      settleForCharge: async () => ({ credits: 0, writeFailures: [] }),
    }),
    creditLotService: {
      chargeOnce: async (...args: unknown[]) => {
        charge.calls.push(args);
        return null;
      },
    },
  };
});

vi.mock("@server/config/text-tools.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getModelForTool: () => "google/gemini-3.8-flash",
}));

const PROJECT = "11111111-1111-4111-8111-111111111111";

const LIN = {
  name: "Lin Xia",
  scenes: "1, 3, 5",
  fields: { age: "17", gender: "female", identity: "student", look: "", outfit: "school uniform", personality: "quiet" },
  suggestions: [{ field: "look", value: "short black hair", basis: "Scene 3: she pushes her short hair back" }],
};
const ZHOU = {
  name: "Old Zhou",
  scenes: "1, 2",
  fields: { age: "60", gender: "male", identity: "janitor", look: "grey beard", outfit: "", personality: "warm" },
  suggestions: [],
};

/**
 * The model's output as text deltas, in the `{ elements: [...] }` shape the
 * SDK's array output asks for.
 * @param json - The whole text the model sends.
 * @returns One delta part per 20 characters, between a text start and end.
 */
function textParts(json: string): ModelStreamPart[] {
  const deltas: ModelStreamPart[] = [];
  for (let i = 0; i < json.length; i += 20) deltas.push({ type: "text-delta", id: "t", delta: json.slice(i, i + 20) });
  return [{ type: "text-start", id: "t" }, ...deltas, { type: "text-end", id: "t" }];
}

/**
 * Run the extract tool to its end.
 * @param kind - The kind to extract.
 * @param document - The document it reads.
 * @returns Every event it yields.
 */
async function run(kind = "character", document = "# Scene 1\nLin Xia and Old Zhou meet."): Promise<Record<string, unknown>[]> {
  const { executeTextTool } = await import("@server/modules/text-tool/text-tool.service.js");
  const events: Record<string, unknown>[] = [];
  for await (const event of executeTextTool(
    "u-1",
    PROJECT,
    "extract",
    { kind, document },
    new AbortController().signal,
    "key-1",
    { keys: { owner: "deployment", keyOf: () => undefined }, route: { mode: "default" }, keyId: null, payerUserId: null },
  )) {
    events.push(event);
  }
  return events;
}

beforeEach(() => {
  modelRun.parts = [];
  modelRun.prompt = undefined;
  charge.calls = [];
});

describe("extract tool", () => {
  it("yields each item as it completes, then done", async () => {
    const { finishing } = await import("../../../__tests__/helpers/model-double.js");
    modelRun.parts = [...textParts(JSON.stringify({ elements: [LIN, ZHOU] })), finishing("stop", 10)];

    const events = await run();

    expect(events.map((e) => e.type)).toEqual(["item", "item", "done"]);
    expect(events[0]).toEqual({ type: "item", item: LIN });
    expect(events[1]).toEqual({ type: "item", item: ZHOU });
  });

  it("yields the items that arrived and then error, never done, when the model fails mid-stream", async () => {
    // Two whole items, the start of a third, then the provider breaks off.
    const text = `{"elements":[${JSON.stringify(LIN)},${JSON.stringify(ZHOU)},{"name":"Mei`;
    modelRun.parts = [...textParts(text).slice(0, -1), { type: "error", error: new Error("upstream broke off") }];

    const events = await run();

    expect(events.map((e) => e.type)).toEqual(["item", "item", "error"]);
    expect(events[0]).toEqual({ type: "item", item: LIN });
    expect(events[1]).toEqual({ type: "item", item: ZHOU });
    expect((events[2] as { err: Error }).err.message).toBe("upstream broke off");
  });

  it("ends with error, never done, when the model stops before its output is complete", async () => {
    const { finishing } = await import("../../../__tests__/helpers/model-double.js");
    const text = `{"elements":[${JSON.stringify(LIN)},${JSON.stringify(ZHOU)},{"name":"Mei`;
    modelRun.parts = [...textParts(text), finishing("length", 10)];

    const events = await run();

    expect(events.map((e) => e.type)).toEqual(["item", "item", "error"]);
  });

  it("ends with error when an item does not match the kind's fields", async () => {
    const { finishing } = await import("../../../__tests__/helpers/model-double.js");
    const wrong = { ...ZHOU, fields: { place: "school" } };
    modelRun.parts = [...textParts(JSON.stringify({ elements: [LIN, wrong] })), finishing("stop", 10)];

    const events = await run();

    expect(events.map((e) => e.type)).toEqual(["item", "error"]);
    expect(events[0]).toEqual({ type: "item", item: LIN });
  });
});

/**
 * What the model was sent, as one searchable string.
 * @returns The prompt the model double received, serialised.
 */
function sent(): string {
  return JSON.stringify(modelRun.prompt);
}

describe("extracting with no rule (inner#2142 design 17.1)", () => {
  it.each(["character", "scene", "prop", "shot"])("asks for every %s in the document, with no count of scenes", async (kind) => {
    const { finishing } = await import("../../../__tests__/helpers/model-double.js");
    modelRun.parts = [...textParts(JSON.stringify({ elements: [] })), finishing("stop", 10)];

    await run(kind);

    expect(modelRun.prompt).toBeDefined();
    expect(sent()).not.toMatch(/2 or more|two or more/i);
    expect(sent()).not.toMatch(/skipped|skipReason/);
  });
});

describe("extracting shots (inner#2142 design 17.2)", () => {
  const SHOT_1 = {
    name: "Shot 1 Lin Xia waits at the school gate",
    scenes: "1",
    fields: { shotSize: "wide", angle: "eye level", movement: "static", picture: "Lin Xia leans on the gate", sound: "school bell", duration: "4s", notes: "" },
    suggestions: [{ field: "notes", value: "establishes the place", basis: "scene 1 opens here" }],
  };
  const SHOT_2 = {
    name: "Shot 2 Old Zhou sweeps the yard",
    scenes: "1",
    fields: { shotSize: "medium", angle: "", movement: "track", picture: "Old Zhou sweeps leaves", sound: "broom", duration: "3s", notes: "" },
    suggestions: [],
  };

  it("yields each shot as it completes, then done", async () => {
    const { finishing } = await import("../../../__tests__/helpers/model-double.js");
    modelRun.parts = [...textParts(JSON.stringify({ elements: [SHOT_1, SHOT_2] })), finishing("stop", 10)];

    const events = await run("shot");

    expect(events.map((e) => e.type)).toEqual(["item", "item", "done"]);
    expect(events[0]).toEqual({ type: "item", item: SHOT_1 });
    expect(events[1]).toEqual({ type: "item", item: SHOT_2 });
  });

  it("asks the model for shots in story order", async () => {
    const { finishing } = await import("../../../__tests__/helpers/model-double.js");
    modelRun.parts = [...textParts(JSON.stringify({ elements: [] })), finishing("stop", 10)];

    await run("shot");

    expect(sent()).toMatch(/shot/i);
    expect(sent()).toMatch(/story order/i);
  });
});
