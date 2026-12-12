// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Taking the page's answer to a Space request (inner#1552, inner#2258).
 *
 * The answer is held to the request it answers, and the call is settled with
 * three things kept apart: what the stored part keeps (`output`), a summary
 * per Space with no content; what the model is sent (`forModel`), the result
 * under the call's own tool name without a document's blocks; and those
 * blocks (`readDocuments`), which a document proposal is checked against.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

/** The check the service hands the store, captured per call. */
type Check = (input: unknown) => { reason: string } | { output: unknown; forModel: unknown; readDocuments?: unknown[]; readCanvases?: unknown[] };

const captured = vi.hoisted(() => ({ check: null as Check | null, toolCallId: "" }));

vi.mock("@server/modules/conversation/conversation-message.repo.js", () => ({
  answerWaitingAsk: vi.fn(async (_id: string, toolCallId: string, check: Check) => {
    captured.check = check;
    captured.toolCallId = toolCallId;
    return { kind: "answered", turnIndex: 4 };
  }),
}));
vi.mock("@server/modules/conversation/conversation-delete.service.js", () => ({}));
vi.mock("@server/modules/project/project.service.js", () => ({}));

const conversationService = await import("@server/modules/conversation/conversation.service.js");

/** The request the agent made. */
const REQUEST = { reason: "To read the cast list.", spaces: [{ id: "c1" }, { id: "d1", blocks: { from: 3, to: 5 } }] };

/** Every canvas reduction at zero. */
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

/** The Spaces as the browser read them. */
const SHARED = [
  { id: "c1", name: "Cast", kind: "canvas", state: "read", content: "THE CAST LIST", total_chars: 13, detail: WHOLE },
  { id: "d1", name: "Script", kind: "document", state: "read", part: { blocks: { from: 3, to: 5 } }, content: "SCENE THREE", total_chars: 11, blocks_total: 9 },
];

/**
 * Answer, and run the check the store would run on the stored input.
 * @param answer - What the browser sent.
 * @param input - The call's stored input.
 * @returns What the check settled with, or why it refused.
 * @throws {Error} When the service handed the store no check.
 */
async function settleWith(
  answer: Record<string, unknown>,
  input: unknown,
): Promise<{ reason: string } | { output: unknown; forModel: unknown; readDocuments?: unknown[]; readCanvases?: unknown[] }> {
  const answerSpaceRequest = (conversationService as unknown as {
    answerSpaceRequest: (conversationId: string, answer: Record<string, unknown>) => Promise<unknown>;
  }).answerSpaceRequest;
  expect(typeof answerSpaceRequest).toBe("function");
  await answerSpaceRequest("conv-1", answer);
  if (captured.check === null) throw new Error("no check handed to the store");
  return captured.check(input);
}

beforeEach(() => {
  captured.check = null;
  captured.toolCallId = "";
});

describe("a shared answer", () => {
  it("is taken for the call it names", async () => {
    await settleWith({ toolCallId: "req-1", spaces: SHARED }, REQUEST);
    expect(captured.toolCallId).toBe("req-1");
  });

  it("is drawn from a summary per Space, without any content", async () => {
    const settled = await settleWith({ toolCallId: "req-1", spaces: SHARED }, REQUEST);
    expect(settled).toMatchObject({
      output: {
        spaces: [
          { id: "c1", name: "Cast", kind: "canvas", state: "read" },
          { id: "d1", name: "Script", kind: "document", part: { blocks: { from: 3, to: 5 } }, state: "read" },
        ],
      },
    });
    const drawn = JSON.stringify((settled as { output: unknown }).output);
    expect(drawn).not.toContain("THE CAST LIST");
    expect(drawn).not.toContain("SCENE THREE");
    expect(drawn).not.toContain("total_chars");
  });

  it("is sent to the model in full, under request_space_content", async () => {
    const settled = await settleWith({ toolCallId: "req-1", spaces: SHARED }, REQUEST);
    expect((settled as { forModel: unknown }).forModel).toEqual({
      role: "tool",
      content: [
        { type: "tool-result", toolCallId: "req-1", toolName: "request_space_content", output: { type: "json", value: { spaces: SHARED } } },
      ],
    });
  });

  it("keeps a Space gone from the list without a name or kind", async () => {
    const gone = [SHARED[0], { id: "d1", state: "gone", part: { blocks: { from: 3, to: 5 } } }];
    const settled = await settleWith({ toolCallId: "req-1", spaces: gone }, REQUEST);
    expect((settled as { output: { spaces: unknown[] } }).output.spaces[1]).toEqual({ id: "d1", part: { blocks: { from: 3, to: 5 } }, state: "gone" });
  });
});

describe("a read document's blocks (inner#2258)", () => {
  const block = { id: "blk-3", type: "paragraph", text: "SCENE THREE", lossy: false, partial: false };
  const withBlocks = [SHARED[0], { ...SHARED[1], blocks: [block] }];

  it("are not sent to the model", async () => {
    const settled = await settleWith({ toolCallId: "req-1", spaces: withBlocks }, REQUEST);
    expect(JSON.stringify((settled as { forModel: unknown }).forModel)).not.toContain("blk-3");
  });

  it("are kept beside it, numbered from the start of the range read, with how many the document has", async () => {
    const settled = await settleWith({ toolCallId: "req-1", spaces: withBlocks }, REQUEST);
    expect((settled as { readDocuments?: unknown[] }).readDocuments).toEqual([
      { spaceId: "d1", spaceName: "Script", blocks: [block], first: 3, blocksTotal: 9 },
    ]);
  });
});

describe("a read canvas's record (inner#2039 design 5.1)", () => {
  const record = {
    spaceId: "c1",
    spaceName: "Cast",
    nodes: [
      { id: "node-in-record-only", type: "image", name: "Hero", locked: false, generation: { mode: "t2i", model: "nano-banana-2", params: {}, prompt: "A hero.", outputCount: 1 }, partial: false, cut: [] },
    ],
    edges: [],
  };
  const withRecord = [{ ...SHARED[0], canvas: record }, SHARED[1]];

  it("is not sent to the model", async () => {
    const settled = await settleWith({ toolCallId: "req-1", spaces: withRecord }, REQUEST);
    expect(JSON.stringify((settled as { forModel: unknown }).forModel)).not.toContain("node-in-record-only");
    expect((settled as { forModel: unknown }).forModel).toEqual({
      role: "tool",
      content: [
        { type: "tool-result", toolCallId: "req-1", toolName: "request_space_content", output: { type: "json", value: { spaces: SHARED } } },
      ],
    });
  });

  it("is kept beside it, as the canvas read", async () => {
    const settled = await settleWith({ toolCallId: "req-1", spaces: withRecord }, REQUEST);
    expect((settled as { readCanvases?: unknown[] }).readCanvases).toEqual([record]);
  });

  it("is nothing for a canvas read by a page that sends no record", async () => {
    const settled = await settleWith({ toolCallId: "req-1", spaces: SHARED }, REQUEST);
    expect((settled as { readCanvases?: unknown[] }).readCanvases ?? []).toEqual([]);
  });
});

describe("an answer that does not fit", () => {
  it("is refused when the Spaces answered are not the Spaces asked for", async () => {
    const settled = await settleWith({ toolCallId: "req-1", spaces: [SHARED[0]] }, REQUEST);
    expect(settled).toEqual({ reason: expect.any(String) });
  });

  it("is refused when the call it names is a questionnaire, not a Space request", async () => {
    const questionnaire = { questions: [{ header: "Ratio", question: "Which ratio?", multiSelect: false, options: [{ label: "16:9" }] }] };
    const settled = await settleWith({ toolCallId: "ask-1", spaces: SHARED }, questionnaire);
    expect(settled).toEqual({ reason: expect.any(String) });
  });
});

describe("a questionnaire answer", () => {
  it("is refused when the call it names is a Space request", async () => {
    await conversationService.answerAsk("conv-1", { toolCallId: "req-1", answers: [{ index: 0, selected: ["16:9"] }] });
    if (captured.check === null) throw new Error("no check handed to the store");
    expect(captured.check(REQUEST)).toEqual({ reason: expect.any(String) });
  });
});
