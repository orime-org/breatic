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

const modelRun = vi.hoisted((): { parts: unknown[]; prompt: unknown; queue: unknown[][]; prompts: unknown[] } => ({
  parts: [],
  prompt: undefined,
  queue: [],
  prompts: [],
}));
const sectioning = vi.hoisted(() => ({ chars: 4000, context: 800, gleanings: 0 }));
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
    ...(await import("../../../../../domain/src/credit/charge-activity.js")),
    provider: () => ({
      llm: {
        prepare: () => ({
          model: new MockLanguageModelV4({
            doStream: async (options: { prompt: unknown }) => {
              modelRun.prompt = options.prompt;
              modelRun.prompts.push(options.prompt);
              const parts = modelRun.queue.shift() ?? modelRun.parts;
              return {
                stream: new ReadableStream({
                  start(controller) {
                    for (const part of parts) controller.enqueue(part as never);
                    controller.close();
                  },
                }),
              };
            },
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

vi.mock("@server/config/text-tools.js", async (importOriginal) => {
  const real = await importOriginal<{ getTextToolsConfig: () => Record<string, unknown> }>();
  return {
    ...real,
    getModelForTool: () => "google/gemini-3.8-flash",
    getTextToolsConfig: () => ({
      ...real.getTextToolsConfig(),
      extract_section_chars: sectioning.chars,
      extract_context_chars: sectioning.context,
      extract_max_gleanings: sectioning.gleanings,
    }),
  };
});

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
 * @param stopAtFirstItem - Stops the run, as the user's stop does, once the first item arrives.
 * @returns Every event it yields.
 */
async function run(kind = "character", document = "# Scene 1\nLin Xia and Old Zhou meet.", stopAtFirstItem = false): Promise<Record<string, unknown>[]> {
  const { executeTextTool } = await import("@server/modules/text-tool/text-tool.service.js");
  const events: Record<string, unknown>[] = [];
  const stop = new AbortController();
  for await (const event of executeTextTool(
    "u-1",
    PROJECT,
    "extract",
    { kind, document },
    stop.signal,
    "key-1",
    { keys: { owner: "deployment", keyOf: () => undefined }, route: { mode: "default" }, keyId: null, payerUserId: null },
  )) {
    events.push(event);
    if (stopAtFirstItem && event.type === "item") stop.abort();
  }
  return events;
}

beforeEach(() => {
  modelRun.parts = [];
  modelRun.prompt = undefined;
  modelRun.queue = [];
  modelRun.prompts = [];
  sectioning.chars = 4000;
  sectioning.context = 800;
  // The follow-up calls are switched off except where a test is about them.
  sectioning.gleanings = 0;
  charge.calls = [];
});

describe("extract tool", () => {
  it("yields each item as it completes, then done", async () => {
    const { finishing } = await import("../../../__tests__/helpers/model-double.js");
    modelRun.parts = [...textParts(JSON.stringify({ elements: [LIN, ZHOU] })), finishing("stop", 10)];

    const events = await run();

    expect(events.map((e) => e.type)).toEqual(["item", "item", "done"]);
    expect(events[0]).toEqual({ type: "item", item: LIN, section: 0 });
    expect(events[1]).toEqual({ type: "item", item: ZHOU, section: 0 });
  });

  it("yields the items that arrived and then error, never done, when the model fails mid-stream", async () => {
    // Two whole items, the start of a third, then the provider breaks off.
    const text = `{"elements":[${JSON.stringify(LIN)},${JSON.stringify(ZHOU)},{"name":"Mei`;
    modelRun.parts = [...textParts(text).slice(0, -1), { type: "error", error: new Error("upstream broke off") }];

    const events = await run();

    expect(events.map((e) => e.type)).toEqual(["item", "item", "error"]);
    expect(events[0]).toEqual({ type: "item", item: LIN, section: 0 });
    expect(events[1]).toEqual({ type: "item", item: ZHOU, section: 0 });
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
    expect(events[0]).toEqual({ type: "item", item: LIN, section: 0 });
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
    expect(events[0]).toEqual({ type: "item", item: SHOT_1, section: 0 });
    expect(events[1]).toEqual({ type: "item", item: SHOT_2, section: 0 });
  });

  it("asks the model to number unnumbered scenes in story order (design 17.6)", async () => {
    const { finishing } = await import("../../../__tests__/helpers/model-double.js");
    modelRun.parts = [...textParts(JSON.stringify({ elements: [] })), finishing("stop", 10)];

    await run("shot");

    expect(sent()).toMatch(/does not number its scenes, number them in story order from 1/i);
  });

  it("asks the model for shots in story order", async () => {
    const { finishing } = await import("../../../__tests__/helpers/model-double.js");
    modelRun.parts = [...textParts(JSON.stringify({ elements: [] })), finishing("stop", 10)];

    await run("shot");

    expect(sent()).toMatch(/shot/i);
    expect(sent()).toMatch(/story order/i);
  });
});

describe("extracting a long document section by section (inner#2142 design 17.6)", () => {
  const SCENE_1 = "# Scene 1\nLin Xia and Old Zhou meet at the gate.\n";
  const SCENE_2 = "# Scene 2\nThe gate closes at dusk.\n";
  const SCENE_3 = "# Scene 3\nOld Zhou sweeps the yard.\n";
  const LONG = SCENE_1 + SCENE_2 + SCENE_3;

  /**
   * One model answer.
   * @param items - The items it returns.
   * @returns Its stream parts.
   */
  async function answer(items: unknown[]): Promise<unknown[]> {
    const { finishing } = await import("../../../__tests__/helpers/model-double.js");
    return [...textParts(JSON.stringify({ elements: items })), finishing("stop", 10)];
  }

  /**
   * What one model call was sent.
   * @param at - Which call.
   * @returns Its prompt, serialised.
   */
  function sentTo(at: number): string {
    return JSON.stringify(modelRun.prompts[at]);
  }

  it("sends a document that fits as one call, worded as before", async () => {
    modelRun.parts = await answer([LIN]);

    const events = await run("character", LONG);

    expect(modelRun.prompts).toHaveLength(1);
    expect(sentTo(0)).not.toMatch(/part 1 of/i);
    expect(events.map((e) => e.type)).toEqual(["item", "done"]);
  });

  it("calls the model once per section, in order, each item carrying its section", async () => {
    sectioning.chars = SCENE_1.length + 2;
    modelRun.queue = [await answer([LIN]), await answer([ZHOU]), await answer([])];

    const events = await run("character", LONG);

    expect(modelRun.prompts).toHaveLength(3);
    expect(sentTo(0)).toContain("Lin Xia and Old Zhou meet");
    expect(sentTo(1)).toContain("The gate closes at dusk");
    expect(sentTo(1)).not.toContain("Old Zhou sweeps");
    expect(events).toEqual([
      { type: "item", item: LIN, section: 0 },
      { type: "item", item: ZHOU, section: 1 },
      expect.objectContaining({ type: "done" }),
    ]);
  });

  it("tells a later section where it is, how far the scenes went and how the last one ended", async () => {
    const document = "# Act 1\n## Scene 5\nLin Xia waits at the gate.\nThe bell rings twice and she runs.\n";
    sectioning.chars = 40;
    modelRun.queue = [await answer([]), await answer([LIN]), await answer([])];

    await run("character", document);

    expect(modelRun.prompts).toHaveLength(3);
    const third = sentTo(2);
    expect(third).toMatch(/part 3 of 3/i);
    expect(third).toContain("# Act 1");
    expect(third).toContain("## Scene 5");
    // LIN appears in scenes 1, 3 and 5.
    expect(third).toMatch(/scene 5/i);
    expect(third).toMatch(/context only/i);
    expect(third).toContain("Lin Xia waits at the gate.");
  });

  it("lists the characters found so far with their scenes and fields, once per name across sections", async () => {
    sectioning.chars = SCENE_1.length + 2;
    const later = { ...LIN, scenes: "7", fields: { ...LIN.fields, look: "short hair" }, suggestions: [] };
    modelRun.queue = [await answer([LIN]), await answer([later]), await answer([])];

    await run("character", LONG);

    const third = sentTo(2);
    expect(third.match(/Lin Xia/g)).toHaveLength(1);
    expect(third).toContain("1, 3, 5, 7");
    expect(third).toContain("school uniform");
    expect(third).toContain("short hair");
    expect(third).toMatch(/exactly the same name/i);
    expect(third).toMatch(/tells? them apart/i);
  });

  it("numbers a later section's shots on from those before, listing no shots", async () => {
    sectioning.chars = SCENE_1.length + 2;
    const shot = { name: "Shot 1", scenes: "1", fields: { shotSize: "wide", angle: "", movement: "", picture: "gate", sound: "", duration: "", notes: "" }, suggestions: [] };
    modelRun.queue = [await answer([shot, { ...shot, name: "Shot 2" }]), await answer([]), await answer([])];

    await run("shot", LONG);

    expect(sentTo(1)).toMatch(/number the shots from 3/i);
    // The last shot so far, as the pattern the next names follow, and no other shot.
    expect(sentTo(1)).toContain("Shot 2");
    expect(sentTo(1)).not.toContain("Shot 1");
  });

  it("asks a later section for everything in that part, even where it reads like the end of the one before", async () => {
    sectioning.chars = SCENE_1.length + 2;
    modelRun.queue = [await answer([LIN]), await answer([]), await answer([])];

    await run("character", LONG);

    expect(sentTo(1)).toMatch(/every character who appears in this part/i);
    expect(sentTo(1)).not.toMatch(/in the document\./i);
    expect(sentTo(1)).toMatch(/extract everything in this part/i);
  });

  it("calls no further section once the user stops", async () => {
    sectioning.chars = SCENE_1.length + 2;
    modelRun.queue = [await answer([LIN]), await answer([ZHOU]), await answer([])];

    const events = await run("character", LONG, true);

    expect(modelRun.prompts).toHaveLength(1);
    expect(events.at(-1)?.type).toBe("aborted");
  });

  it("fails the whole run when a later section fails", async () => {
    sectioning.chars = SCENE_1.length + 2;
    const { finishing } = await import("../../../__tests__/helpers/model-double.js");
    modelRun.queue = [await answer([LIN]), [...textParts(`{"elements":[${JSON.stringify(ZHOU)},{"name":"Mei`), finishing("length", 10)], await answer([])];

    const events = await run("character", LONG);

    expect(events.map((e) => e.type)).toEqual(["item", "item", "error"]);
    expect(modelRun.prompts).toHaveLength(2);
  });
});

describe("asking again within a section for what the first call missed (inner#2142 design 17.6)", () => {
  const SCENE_1 = "# Scene 1\nLin Xia and Old Zhou meet at the gate.\n";
  const SCENE_2 = "# Scene 2\nThe gate closes at dusk.\n";
  const SHOT = { name: "Shot 1", scenes: "1", fields: { shotSize: "wide", angle: "", movement: "", picture: "gate", sound: "", duration: "", notes: "" }, suggestions: [] };

  /**
   * One model answer with a list.
   * @param items - The items it returns.
   * @returns Its stream parts.
   */
  async function answer(items: unknown[]): Promise<unknown[]> {
    const { finishing } = await import("../../../__tests__/helpers/model-double.js");
    return [...textParts(JSON.stringify({ elements: items })), finishing("stop", 10)];
  }

  /**
   * One plain-text model answer, as to the yes-or-no question.
   * @param text - What it says.
   * @returns Its stream parts.
   */
  async function says(text: string): Promise<unknown[]> {
    const { finishing } = await import("../../../__tests__/helpers/model-double.js");
    return [...textParts(text), finishing("stop", 1)];
  }

  /**
   * What one model call was sent.
   * @param at - Which call.
   * @returns Its prompt, serialised.
   */
  function sentTo(at: number): string {
    return JSON.stringify(modelRun.prompts[at]);
  }

  beforeEach(() => {
    sectioning.gleanings = 2;
  });

  it("asks two follow-ups by default", async () => {
    const actual = await vi.importActual<{ getTextToolsConfig: () => { extract_max_gleanings: number } }>("@server/config/text-tools.js");

    expect(actual.getTextToolsConfig().extract_max_gleanings).toBe(2);
  });

  it("follows the first call up in the same conversation, with its answer and a request for what is not listed", async () => {
    modelRun.queue = [await answer([LIN]), await answer([]), await says("N")];

    await run("character", SCENE_1);

    expect(modelRun.prompts.length).toBeGreaterThanOrEqual(2);
    const second = sentTo(1);
    expect(second).toContain("Lin Xia and Old Zhou meet");
    const reply = (modelRun.prompts[1] as { role: string }[]).find((message) => message.role === "assistant");
    expect(JSON.stringify(reply)).toContain(LIN.name);
    expect(second).toMatch(/not listed above/i);
    expect(second).toMatch(/tells? them apart/i);
  });

  it("asks the yes-or-no question after an empty follow-up, and stops on N", async () => {
    modelRun.queue = [await answer([LIN]), await answer([]), await says("N")];

    const events = await run("character", SCENE_1);

    expect(modelRun.prompts).toHaveLength(3);
    expect(sentTo(2)).toMatch(/single letter, Y or N/i);
    expect(sentTo(2)).toMatch(/tells? them apart/i);
    expect(events.map((e) => e.type)).toEqual(["item", "done"]);
  });

  it("asks again on Y, and asks no question after the last follow-up", async () => {
    modelRun.queue = [await answer([LIN]), await answer([]), await says("Y"), await answer([ZHOU])];

    const events = await run("character", SCENE_1);

    expect(modelRun.prompts).toHaveLength(4);
    expect(sentTo(3)).toMatch(/not listed above/i);
    expect(events).toEqual([
      { type: "item", item: LIN, section: 0 },
      { type: "item", item: ZHOU, section: 2 },
      expect.objectContaining({ type: "done" }),
    ]);
  });

  it("asks no follow-up when the setting is 0", async () => {
    sectioning.gleanings = 0;
    modelRun.queue = [await answer([LIN])];

    await run("character", SCENE_1);

    expect(modelRun.prompts).toHaveLength(1);
  });

  it("numbers each call, so a follow-up's item of the same name is listed once to later sections", async () => {
    sectioning.chars = SCENE_1.length + 2;
    const again = { ...LIN, scenes: "5, 9", fields: { ...LIN.fields, look: "short hair" }, suggestions: [] };
    modelRun.queue = [await answer([LIN]), await answer([again]), await says("N"), await answer([]), await answer([]), await says("N")];

    const events = await run("character", SCENE_1 + SCENE_2);

    expect(events.filter((e) => e.type === "item")).toEqual([
      { type: "item", item: LIN, section: 0 },
      { type: "item", item: again, section: 1 },
    ]);
    const nextSection = sentTo(3);
    expect(nextSection).toContain("The gate closes at dusk");
    // Listed once among the entries; the previous section's end, shown as context, names her too.
    expect(nextSection.match(/- Lin Xia \(/g)).toHaveLength(1);
    expect(nextSection).toContain("1, 3, 5, 9");
  });

  it("goes on with the shots after the last one, and the next section numbers on from every shot so far", async () => {
    sectioning.chars = SCENE_1.length + 2;
    modelRun.queue = [await answer([SHOT]), await answer([{ ...SHOT, name: "Shot 2" }]), await says("N"), await answer([]), await answer([]), await says("N")];

    const events = await run("shot", SCENE_1 + SCENE_2);

    expect(sentTo(1)).toMatch(/after the last shot above/i);
    expect(sentTo(2)).toMatch(/stop short of the end of this part/i);
    expect(events.filter((e) => e.type === "item").map((e) => (e.item as { name: string }).name)).toEqual(["Shot 1", "Shot 2"]);
    expect(sentTo(3)).toMatch(/number the shots from 3/i);
    expect(sentTo(3)).toContain("Shot 2");
  });

  it("fails the whole run when a follow-up fails", async () => {
    const { finishing } = await import("../../../__tests__/helpers/model-double.js");
    modelRun.queue = [await answer([LIN]), [...textParts(`{"elements":[${JSON.stringify(ZHOU)},{"name":"Mei`), finishing("length", 10)]];

    const events = await run("character", SCENE_1);

    expect(events.map((e) => e.type)).toEqual(["item", "item", "error"]);
  });

  it("calls nothing more once the user stops during a follow-up", async () => {
    modelRun.queue = [await answer([]), await answer([LIN]), await says("Y"), await answer([])];

    const events = await run("character", SCENE_1, true);

    expect(modelRun.prompts).toHaveLength(2);
    expect(events.at(-1)?.type).toBe("aborted");
  });
});
