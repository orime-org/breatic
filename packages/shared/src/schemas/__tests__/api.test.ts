// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from "vitest";

import {
  canvasPasteSchema,
  chatAttachedChipSchema,
  chatMessageSchema,
  checkoutSchema,
  emailSchema,
  projectCreateSchema,
  sceneGenerationBodySchema,
  spaceRequestAnswerSchema,
  subscriptionChangeSchema,
  subscriptionPlanSchema,
  taskCreateSchema,
} from "@shared/schemas/api.js";
import { REQUEST_SHAPE_PARAMS } from "@shared/api/error-reason.js";
import { SCENE_OBJECT_NAME_MAX } from "@shared/scene.js";

const base = {
  studioId: "11111111-1111-4111-8111-111111111111",
  name: "My Project",
  slug: "my-project",
};

describe("projectCreateSchema — spaceType (B.2 create→seed plumbing)", () => {
  it("defaults spaceType to canvas when omitted", () => {
    expect(projectCreateSchema.parse(base).spaceType).toBe("canvas");
  });

  it("accepts the known Space types including 3D Space", () => {
    for (const type of ["canvas", "document", "timeline", "3d"] as const) {
      expect(projectCreateSchema.parse({ ...base, spaceType: type }).spaceType).toBe(
        type,
      );
    }
  });

  it("rejects an unknown space type", () => {
    expect(() => projectCreateSchema.parse({ ...base, spaceType: "voxel" })).toThrow();
  });
});

describe("taskCreateSchema — source", () => {
  const task = {
    task_type: "image",
    params: {},
    project_id: "11111111-1111-4111-8111-111111111111",
    space_id: "22222222-2222-4222-8222-222222222222",
    mode: "append" as const,
  };

  // The column has one vocabulary, and a caller that names no lane falls to
  // this default rather than to the column's own — which is a word from
  // before that vocabulary existed, and would reach the feed as a row
  // nothing can render.
  it("files a caller that names no lane under the generic one", () => {
    expect(taskCreateSchema.parse(task).source).toBe("task");
  });

  it("keeps the lane a caller does name", () => {
    expect(taskCreateSchema.parse({ ...task, source: "understand" }).source).toBe(
      "understand",
    );
  });

  it("refuses a lane outside the vocabulary", () => {
    expect(() => taskCreateSchema.parse({ ...task, source: "canvas" })).toThrow();
  });
});

describe("taskCreateSchema — output_count by task type (inner#2037)", () => {
  const task = {
    params: { prompt: "a sound" },
    project_id: "11111111-1111-4111-8111-111111111111",
    space_id: "22222222-2222-4222-8222-222222222222",
    mode: "append" as const,
  };

  it.each(["image", "video", "audio"])("takes output_count 2 and 4 on a %s run", (taskType) => {
    for (const count of [2, 4]) expect(taskCreateSchema.safeParse({ ...task, task_type: taskType, output_count: count }).success).toBe(true);
  });

  it.each(["tts", "three_d", "understand"])("refuses output_count above 1 on a %s run", (taskType) => {
    const parsed = taskCreateSchema.safeParse({ ...task, task_type: taskType, output_count: 2 });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues).toContainEqual(expect.objectContaining({ path: ["output_count"] }));
    expect(taskCreateSchema.safeParse({ ...task, task_type: taskType, output_count: 1 }).success).toBe(true);
  });
});

describe("a run's route is the request's own field, never one of its params", () => {
  const task = {
    task_type: "image",
    params: { prompt: "a cat", route: { mode: "upstream", upstream: "wavespeed" } },
    project_id: "11111111-1111-4111-8111-111111111111",
    space_id: "22222222-2222-4222-8222-222222222222",
    mode: "append" as const,
  };
  const scene = { mode: "t23d", model: "tripo-h3.1-t23d", prompt: "a chair", params: { route: "wavespeed" }, origin: "space" };

  it.each([
    ["a task", taskCreateSchema, task],
    ["a 3D generation", sceneGenerationBodySchema, scene],
  ] as const)("refuses %s whose params carry a route, as a request of the wrong shape", (_kind, schema, body) => {
    const parsed = schema.safeParse(body);

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues).toContainEqual(expect.objectContaining({ path: ["params", "route"], params: REQUEST_SHAPE_PARAMS }));
  });

  it("keeps a task whose route is its own field", () => {
    const { route, ...params } = task.params;
    expect(taskCreateSchema.parse({ ...task, params, route }).route).toEqual(route);
  });
});

describe("chatAttachedChipSchema — id", () => {
  const chip = { type: "image", name: "cover.png", data_snapshot: { url: "https://cdn.example/c.png" } };

  it("refuses an id longer than any node or file id", () => {
    expect(chatAttachedChipSchema.safeParse({ ...chip, id: "x".repeat(129) }).success).toBe(false);
  });

  it("takes an id as long as a uuid", () => {
    expect(chatAttachedChipSchema.safeParse({ ...chip, id: "0".repeat(36) }).success).toBe(true);
  });
});

describe("chatMessageSchema — time_zone", () => {
  const message = {
    id: "33333333-3333-4333-8333-333333333333",
    message: "what time is it?",
    project_id: "11111111-1111-4111-8111-111111111111",
    conversation_id: "22222222-2222-4222-8222-222222222222",
  };

  it("takes the zone the browser reports", () => {
    const parsed = chatMessageSchema.parse({ ...message, time_zone: "Asia/Shanghai" });
    expect(parsed.time_zone).toBe("Asia/Shanghai");
  });

  it("takes a message without one", () => {
    expect(chatMessageSchema.parse(message).time_zone).toBeUndefined();
  });

  it("refuses an empty zone and one longer than 64 characters", () => {
    expect(chatMessageSchema.safeParse({ ...message, time_zone: "" }).success).toBe(false);
    expect(chatMessageSchema.safeParse({ ...message, time_zone: "x".repeat(65) }).success).toBe(false);
  });
});

describe("chatMessageSchema — the user's Spaces (inner#1413)", () => {
  const message = {
    id: "33333333-3333-4333-8333-333333333333",
    message: "summarise this",
    project_id: "11111111-1111-4111-8111-111111111111",
    conversation_id: "22222222-2222-4222-8222-222222222222",
  };
  const space = { id: "s1", name: "Storyboard", kind: "document" as const };

  it("takes the Space list and its total", () => {
    const parsed = chatMessageSchema.parse({
      ...message,
      spaces: [space, { id: "s2", name: "Cast", kind: "canvas" }],
      spaces_total: 2,
    });
    expect(parsed.spaces).toHaveLength(2);
    expect(parsed.spaces_total).toBe(2);
  });

  it("takes a message that carries none of them", () => {
    const parsed = chatMessageSchema.parse(message);
    expect(parsed.spaces).toBeUndefined();
    expect(parsed.current_space_id).toBeUndefined();
  });

  it("refuses a kind there is no Space type for", () => {
    expect(chatMessageSchema.safeParse({ ...message, spaces: [{ ...space, kind: "board" }] }).success).toBe(false);
  });

  it("refuses a Space name longer than a Space can be named", () => {
    expect(chatMessageSchema.safeParse({ ...message, spaces: [{ ...space, name: "x".repeat(81) }] }).success).toBe(false);
  });
});

/**
 * A read answer carrying one Space, as the page sends it.
 * @param space - The Space as read.
 * @returns Whether the answer parses.
 */
function readAnswerParses(space: Record<string, unknown>): boolean {
  return spaceRequestAnswerSchema.safeParse({ toolCallId: "req-1", spaces: [space] }).success;
}

describe("a read canvas says how much of it is shown (inner#1413)", () => {
  const canvas = { id: "s2", name: "Cast", kind: "canvas" as const, state: "read" as const, content: "{}", total_chars: 2 };
  const detail = {
    selected_total: 3,
    selected_whole: 2,
    slim: false,
    texts_cut: 0,
    names_only: 0,
    edges_not_listed: 0,
    nodes_not_listed: 0,
    groups_not_listed: 0,
  };

  it("takes a read canvas with what was done to fit it", () => {
    expect(readAnswerParses({ ...canvas, detail })).toBe(true);
  });

  it("refuses a read canvas that does not say what was done to fit it", () => {
    expect(readAnswerParses(canvas)).toBe(false);
  });

  it("refuses a document that carries a canvas's fitting", () => {
    const document = { ...canvas, kind: "document" as const, blocks: [] };
    expect(readAnswerParses({ ...document, detail })).toBe(false);
    expect(readAnswerParses(document)).toBe(true);
  });

  it("refuses counts that are negative or fractional", () => {
    for (const bad of [{ texts_cut: -1 }, { names_only: 1.5 }, { nodes_not_listed: -2 }]) {
      expect(readAnswerParses({ ...canvas, detail: { ...detail, ...bad } })).toBe(false);
    }
  });

  it("refuses more selected nodes whole than were selected", () => {
    const over = { ...detail, selected_total: 2, selected_whole: 3 };
    expect(readAnswerParses({ ...canvas, detail: over })).toBe(false);
  });

  it("takes a page from before inner#2258 that still counts the selected nodes an attachment held", () => {
    expect(readAnswerParses({ ...canvas, detail: { ...detail, selected_attached: 1 } })).toBe(true);
  });
});

describe("a read document's blocks (inner#1509)", () => {
  const document = {
    id: "s1",
    name: "Storyboard",
    kind: "document" as const,
    state: "read" as const,
    content: "<!-- b:1 -->\n# Scene 2\n\n<!-- b:2 -->\nShe turns.",
    total_chars: 40,
  };
  const heading = { id: "b-1", type: "heading", text: "Scene 2", lossy: false, partial: false };
  const paragraph = { id: "b-2", type: "paragraph", text: "She turns.", lossy: true, partial: false };

  it("takes a read document with the blocks its content shows", () => {
    const parsed = spaceRequestAnswerSchema.parse({ toolCallId: "req-1", spaces: [{ ...document, blocks: [heading, paragraph] }] });
    expect(parsed.spaces[0]).toMatchObject({ blocks: [heading, paragraph] });
  });

  it("refuses a read document without blocks", () => {
    expect(readAnswerParses(document)).toBe(false);
  });

  it("refuses a block without an id or a type", () => {
    for (const bad of [{ ...heading, id: "" }, { ...heading, type: "" }]) {
      expect(readAnswerParses({ ...document, blocks: [bad] })).toBe(false);
    }
  });

  it("refuses a partial block that still carries its text", () => {
    const partial = { ...paragraph, partial: true };
    expect(readAnswerParses({ ...document, blocks: [partial] })).toBe(false);
    expect(readAnswerParses({ ...document, blocks: [{ ...partial, text: "" }] })).toBe(true);
  });
});

describe("chatMessageSchema — an answer to a questionnaire (inner#1542)", () => {
  const base = {
    project_id: "11111111-1111-4111-8111-111111111111",
    conversation_id: "22222222-2222-4222-8222-222222222222",
  };
  const answer = { toolCallId: "call-1", answers: [{ index: 0, selected: ["16:9"] }] };

  it("carries the answer with an empty message", () => {
    const parsed = chatMessageSchema.parse({ ...base, message: "", answer });
    expect(parsed.answer).toEqual(answer);
    expect(parsed.message).toBe("");
  });

  it("is either a message or an answer, never both", () => {
    expect(chatMessageSchema.safeParse({ ...base, message: "hello", answer }).success).toBe(false);
  });

  it("still needs words when it carries no answer", () => {
    expect(chatMessageSchema.safeParse({ ...base, message: "" }).success).toBe(false);
  });

  it("refuses an answer of the wrong shape", () => {
    expect(chatMessageSchema.safeParse({ ...base, message: "", answer: { toolCallId: "" , answers: [] } }).success).toBe(false);
  });
});

// inner#1006 §6: written columns get a zod ceiling, so an over-long value is a
// validation refusal (issue code too_big) rather than a database error.

/**
 * The issue codes a refused parse reported.
 * @param result - A failed safeParse result.
 * @returns Each issue's code.
 */
function codesOf(result: { success: boolean; error?: { issues: { code: string }[] } }): string[] {
  return (result.error?.issues ?? []).map((issue) => issue.code);
}

describe("F01 emailSchema — 254 characters after normalizing", () => {
  const local = "u".repeat(64);
  /** 64 + 1 + 63 + 1 + 63 + 1 + 57 + 4 = 254 characters. */
  const at254 = `${local}@${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(57)}.com`;
  const at255 = `${local}@${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(58)}.com`;

  it("builds the fixtures at the lengths the case names", () => {
    expect(at254.length).toBe(254);
    expect(at255.length).toBe(255);
  });

  it("takes a 254-character address", () => {
    expect(emailSchema.safeParse(at254)).toEqual({ success: true, data: at254 });
  });

  it("measures after trimming: 256 characters with the spaces still pass", () => {
    expect(emailSchema.safeParse(` ${at254} `)).toEqual({ success: true, data: at254 });
  });

  it("refuses a 255-character address as too_big", () => {
    const result = emailSchema.safeParse(at255);
    expect(result.success).toBe(false);
    expect(codesOf(result)).toContain("too_big");
  });
});

describe("F03 projectCreateSchema — description", () => {
  it("takes 2000 characters", () => {
    expect(projectCreateSchema.safeParse({ ...base, description: "d".repeat(2000) }).success).toBe(true);
  });

  it("refuses 2001 characters as too_big", () => {
    const result = projectCreateSchema.safeParse({ ...base, description: "d".repeat(2001) });
    expect(result.success).toBe(false);
    expect(codesOf(result)).toEqual(["too_big"]);
  });
});

describe("F05 / F06 taskCreateSchema — task_type and model", () => {
  const task = {
    task_type: "image",
    params: {},
    project_id: "11111111-1111-4111-8111-111111111111",
    space_id: "22222222-2222-4222-8222-222222222222",
    mode: "append" as const,
  };

  it("F05 takes a 50-character task_type", () => {
    expect(taskCreateSchema.safeParse({ ...task, task_type: "t".repeat(50) }).success).toBe(true);
  });

  it("F05 refuses a 51-character task_type as too_big", () => {
    const result = taskCreateSchema.safeParse({ ...task, task_type: "t".repeat(51) });
    expect(result.success).toBe(false);
    expect(codesOf(result)).toEqual(["too_big"]);
  });

  it("F06 takes a 100-character model", () => {
    expect(taskCreateSchema.safeParse({ ...task, model: "m".repeat(100) }).success).toBe(true);
  });

  it("F06 refuses a 101-character model as too_big", () => {
    const result = taskCreateSchema.safeParse({ ...task, model: "m".repeat(101) });
    expect(result.success).toBe(false);
    expect(codesOf(result)).toEqual(["too_big"]);
  });
});

describe("F08 chatAttachedChipSchema — name", () => {
  const chip = { id: "chip-1", type: "text", data_snapshot: { text: "hello" } };

  it("takes a 255-character name", () => {
    expect(chatAttachedChipSchema.safeParse({ ...chip, name: "n".repeat(255) }).success).toBe(true);
  });

  it("refuses a 256-character name as too_big", () => {
    const result = chatAttachedChipSchema.safeParse({ ...chip, name: "n".repeat(256) });
    expect(result.success).toBe(false);
    expect(codesOf(result)).toEqual(["too_big"]);
  });
});

describe("chatMessageSchema — the current Space by id and the selected nodes (inner#2258)", () => {
  const message = {
    id: "33333333-3333-4333-8333-333333333333",
    message: "how should these change",
    project_id: "11111111-1111-4111-8111-111111111111",
    conversation_id: "22222222-2222-4222-8222-222222222222",
  };
  const cast = { id: "c1", name: "Cast", kind: "canvas" as const };
  const script = { id: "d1", name: "Script", kind: "document" as const };
  const spaces = [cast, script];
  const hero = { id: "n1", name: "Hero", type: "image" };
  const brief = { id: "n2", name: "Brief", type: "text" };

  it("takes the current Space's id and the selected nodes' id, name and type", () => {
    const parsed = chatMessageSchema.parse({ ...message, spaces, spaces_total: 2, current_space_id: "c1", selected_nodes: [hero, brief] });

    expect(parsed).toMatchObject({ current_space_id: "c1", selected_nodes: [hero, brief] });
  });

  it("keeps only the id, name and type of a selected node, never its content", () => {
    const parsed = chatMessageSchema.parse({
      ...message,
      spaces,
      current_space_id: "c1",
      selected_nodes: [{ ...hero, data: { prompt: "a red coat" }, content: "x" }],
    });

    expect((parsed as { selected_nodes?: unknown }).selected_nodes).toEqual([hero]);
  });

  it("refuses a current Space id that is not in the Space list", () => {
    expect(chatMessageSchema.safeParse({ ...message, spaces, current_space_id: "c404" }).success).toBe(false);
    expect(chatMessageSchema.safeParse({ ...message, current_space_id: "c1" }).success).toBe(false);
  });

  it("refuses selected nodes when the current Space is not a canvas, or there is none", () => {
    expect(chatMessageSchema.safeParse({ ...message, spaces, current_space_id: "d1", selected_nodes: [hero] }).success).toBe(false);
    expect(chatMessageSchema.safeParse({ ...message, spaces, selected_nodes: [hero] }).success).toBe(false);
  });

  it("refuses a selected node without an id, a name or a type", () => {
    for (const bad of [{ name: "Hero", type: "image" }, { id: "n1", type: "image" }, { id: "n1", name: "Hero" }, { ...hero, id: "" }]) {
      expect(chatMessageSchema.safeParse({ ...message, spaces, current_space_id: "c1", selected_nodes: [bad] }).success).toBe(false);
    }
  });

  it("takes the objects selected in a current 3D Space, by id and name alone, and in no other Space (inner#2488)", () => {
    const scene = { id: "s1", name: "Cafe", kind: "3d" as const };
    const selected = { spaces: [scene, script], selected_objects: [{ id: "o1", name: "Chair".padEnd(SCENE_OBJECT_NAME_MAX, "r"), model: {} }], selected_objects_total: 3 };
    expect(chatMessageSchema.parse({ ...message, ...selected, current_space_id: "s1" })).toMatchObject({ selected_objects: [{ id: "o1" }], selected_objects_total: 3 });
    expect(chatMessageSchema.parse({ ...message, ...selected, current_space_id: "s1" }).selected_objects?.[0]).not.toHaveProperty("model");
    expect(chatMessageSchema.safeParse({ ...message, ...selected, current_space_id: "d1" }).success).toBe(false);
  });

  it("refuses a body that still carries the open Space's content, as a request from a page that predates the release", () => {
    const parsed = chatMessageSchema.safeParse({
      ...message,
      spaces,
      current_space: { ...script, state: "loaded", content: "# Scene 1", total_chars: 9, blocks: [] },
    });

    expect(parsed.success).toBe(false);
    const issue = parsed.error?.issues.find((i) => i.path[0] === "current_space");
    expect(issue).toMatchObject({ code: "custom", params: REQUEST_SHAPE_PARAMS });
  });
});

describe("spaceRequestAnswerSchema — the page reads without asking the user (inner#2258)", () => {
  const WHOLE = {
    selected_total: 0,
    selected_whole: 0,
    slim: false,
    texts_cut: 0,
    names_only: 0,
    edges_not_listed: 0,
    nodes_not_listed: 0,
    groups_not_listed: 0,
  };
  const block = { id: "b-2", type: "paragraph", text: "She turns.", lossy: false, partial: false };
  const readDoc = {
    id: "d1",
    name: "Script",
    kind: "document" as const,
    state: "read" as const,
    part: { blocks: { from: 2, to: 2 } },
    content: "<!-- b:2 -->\nShe turns.",
    total_chars: 23,
    blocks_total: 4,
  };

  it("refuses a declined answer, since there is no card to decline any more", () => {
    expect(spaceRequestAnswerSchema.safeParse({ toolCallId: "req-1", decision: "declined" }).success).toBe(false);
    expect(
      chatMessageSchema.safeParse({
        message: "",
        project_id: "11111111-1111-4111-8111-111111111111",
        conversation_id: "22222222-2222-4222-8222-222222222222",
        shared_spaces: { toolCallId: "req-1", decision: "declined" },
      }).success,
    ).toBe(false);
  });

  it("carries a read document's blocks beside its content, for a proposal to be checked against", () => {
    const parsed = spaceRequestAnswerSchema.parse({ toolCallId: "req-1", spaces: [{ ...readDoc, blocks: [block] }] });

    expect(parsed).toMatchObject({ spaces: [{ id: "d1", blocks: [block] }] });
  });

  it("refuses a read canvas that carries blocks", () => {
    const readCanvas = { id: "c1", name: "Cast", kind: "canvas" as const, state: "read" as const, content: "{}", total_chars: 2, detail: WHOLE };

    expect(spaceRequestAnswerSchema.safeParse({ toolCallId: "req-1", spaces: [readCanvas] }).success).toBe(true);
    expect(
      spaceRequestAnswerSchema.safeParse({ toolCallId: "req-1", spaces: [{ ...readCanvas, blocks: [block] }] }).success,
    ).toBe(false);
  });
});

// One paste is one request (inner#2467): the body's own byte limits bound it, never a count of what it names.
describe("canvasPasteSchema — a paste of any number of addresses and copies", () => {
  const url = (i: number): string => `https://resource-dev.breatic.cc/image/2026-12-01/${i}_18f58aed-b802-4243-a8ea-02d377de9679.png`;

  it("takes every address, pair and history item the copies name", () => {
    const some = Array.from({ length: 5000 }, (_, i) => url(i));
    const parsed = canvasPasteSchema.safeParse({
      project_id: "0b8f9a0e-7c1d-4f7e-9a51-6f0a5c7e1a01",
      urls: some,
      pairs: some.map((cover) => ({ url: `${cover}.mp4`, cover })),
      history: some.map((content) => ({ node_id: "5e2f8c1a-3b4d-4e6f-8a9b-0c1d2e3f4a5b", kind: "media", content })),
    });
    expect(parsed.success).toBe(true);
  });
});

describe("return_url on a checkout or a plan change (inner#2158)", () => {
  const checkout = { price_cents: 1000, time_zone: "UTC", consented: true as const };
  const plan = { tier: "pro" as const, period: "month" as const };

  it.each(["javascript:alert(1)", "data:text/html,<p>x</p>", "ftp://example.test/x"])("refuses %s, which a browser must never be sent back to", (returnUrl) => {
    expect(checkoutSchema.safeParse({ ...checkout, return_url: returnUrl }).success).toBe(false);
    expect(subscriptionPlanSchema.safeParse({ ...plan, return_url: returnUrl }).success).toBe(false);
    expect(subscriptionChangeSchema.safeParse({ ...plan, return_url: returnUrl }).success).toBe(false);
  });

  it.each(["https://app.example.test/s/mine?membership=open", "http://localhost:8800/credits"])("takes %s", (returnUrl) => {
    expect(checkoutSchema.safeParse({ ...checkout, return_url: returnUrl }).success).toBe(true);
    expect(subscriptionPlanSchema.safeParse({ ...plan, return_url: returnUrl }).success).toBe(true);
    expect(subscriptionChangeSchema.safeParse({ ...plan, return_url: returnUrl }).success).toBe(true);
  });
});
