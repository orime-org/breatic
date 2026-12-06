// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A proposed edit to the open document (inner#1509): checked against the
 * blocks the user's browser sent this turn, and refused with what is wrong,
 * the rule and the facts the agent needs to put it right.
 */

import { describe, expect, it } from "vitest";
import { documentProposalSchema, type ChatDocumentBlock } from "@breatic/shared";

import {
  answerDocumentEdit,
  documentEditInputSchema,
  makeProposeDocumentEdit,
  renderDocumentProposalForModel,
} from "@domain/agent/tools/propose-document-edit.js";
import type { ReadDocument } from "@domain/agent/tools/read-document.js";

const PROPOSAL_ID = "33333333-3333-4333-8333-333333333333";

/**
 * A block as the browser sends it.
 * @param id - Its id.
 * @param type - Its BlockNote type.
 * @param text - Its plain text.
 * @param more - Anything else it says.
 * @returns The block.
 */
function block(id: string, type: string, text: string, more: Partial<ChatDocumentBlock> = {}): ChatDocumentBlock {
  return { id, type, text, lossy: false, partial: false, ...more };
}

const DOC: ReadDocument = {
  spaceId: "44444444-4444-4444-8444-444444444444",
  spaceName: "Storyboard",
  blocks: [
    block("h1", "heading", "Scene 1"),
    block("p1", "paragraph", "The hero arrives at the gate."),
    block("h2", "heading", "Scene 2"),
    block("t1", "table", "Shot\nAction\nClose\nShe turns", { lossy: true }),
    block("p2", "paragraph", "She turns, and turns again."),
    block("p3", "paragraph", "", { partial: true }),
  ],
};

/**
 * The answer for one input.
 * @param input - What the agent sent.
 * @param open - The document as last read.
 * @returns The answer.
 */
function answer(input: Parameters<typeof answerDocumentEdit>[0], open: ReadDocument = DOC): ReturnType<typeof answerDocumentEdit> {
  return answerDocumentEdit(input, open, PROPOSAL_ID);
}

/**
 * Why an answer was refused.
 * @param input - What the agent sent.
 * @param open - The document as last read.
 * @returns The reason.
 */
function refusal(input: Parameters<typeof answerDocumentEdit>[0], open: ReadDocument = DOC): string {
  const got = answer(input, open);
  if (got.placed) throw new Error("expected a refusal");
  return got.reason;
}

describe("a proposal that holds together", () => {
  it("comments on words in a block, under the nearest heading above it", () => {
    const got = answer({ kind: "comment", block: 4, quote: "Close\nShe turns", body: "Why close?", title: "Shot size" });

    expect(got).toEqual({
      placed: true,
      proposalId: PROPOSAL_ID,
      spaceId: DOC.spaceId,
      spaceName: "Storyboard",
      kind: "comment",
      blockId: "t1",
      quote: "Close\nShe turns",
      body: "Why close?",
      title: "Shot size",
      heading: "Scene 2",
      original: "Shot\nAction\nClose\nShe turns",
      blockType: "table",
      lossy: false,
    });
  });

  it("rewrites a block, carrying whether a Markdown rewrite drops something", () => {
    const got = answer({ kind: "rewrite", block: 4, body: "| Shot | Action |\n|---|---|\n| Wide | She turns |", title: "Wider" });

    expect(got).toMatchObject({ placed: true, kind: "rewrite", blockId: "t1", lossy: true, original: "Shot\nAction\nClose\nShe turns" });
    expect(got).not.toHaveProperty("quote");
  });

  it("inserts after a block, or at the end when it names none", () => {
    expect(answer({ kind: "insert", block: 2, body: "A new line.", title: "Add" })).toMatchObject({
      placed: true,
      blockId: "p1",
      heading: "Scene 1",
      original: "The hero arrives at the gate.",
    });
    expect(answer({ kind: "insert", body: "## Scene 3", title: "Add" })).toMatchObject({
      placed: true,
      blockId: null,
      heading: "Scene 2",
      original: "",
      blockType: null,
    });
  });

  it("answers in the shape the card reads back", () => {
    const got = answer({ kind: "comment", block: 2, quote: "the gate", body: "Which gate?", title: "Gate" });

    expect(documentProposalSchema.safeParse(got).success).toBe(true);
  });

  it("has no heading for a block above every heading", () => {
    const open = { ...DOC, blocks: [block("p0", "paragraph", "Opening line."), ...DOC.blocks] };

    expect(answer({ kind: "rewrite", block: 1, body: "First line.", title: "Open" }, open)).toMatchObject({ heading: "" });
  });
});

describe("a proposal on what was not read is turned away, saying to read it first (inner#2258)", () => {
  it("when the conversation has not read the document it names", async () => {
    const tool = makeProposeDocumentEdit();
    const run = tool.execute?.({ space_id: "never-read", kind: "insert", body: "x", title: "t" }, {
      toolCallId: "c1",
      messages: [],
      context: { readDocuments: [DOC] },
    });

    await expect(Promise.resolve(run)).rejects.toThrow(/read[^.]*first/i);
  });

  it("when only a range was read and the block is outside it, with the range there is", () => {
    const range: ReadDocument = { ...DOC, blocks: DOC.blocks.slice(1, 3), first: 2 };

    expect(() => answer({ kind: "rewrite", block: 5, body: "x", title: "t" }, range)).toThrow(/block 5\b.*2 to 3.*read[^.]*first/i);
    expect(answer({ kind: "rewrite", block: 2, body: "x", title: "t" }, range)).toMatchObject({ placed: true, blockId: "p1" });
  });

  it("when a range from block 1 was read and the block is in the document past it", () => {
    const range: ReadDocument = { ...DOC, blocks: DOC.blocks.slice(0, 2), blocksTotal: 6 };

    expect(() => answer({ kind: "rewrite", block: 4, body: "x", title: "t" }, range)).toThrow(/block 4\b.*1 to 2.*read block 4 first/i);
  });

  it("when a whole read was cut short and the block is in the document past what it showed", () => {
    const cut: ReadDocument = { ...DOC, blocks: DOC.blocks.slice(0, 3), blocksTotal: 6 };

    expect(() => answer({ kind: "rewrite", block: 5, body: "x", title: "t" }, cut)).toThrow(/block 5\b.*1 to 3.*read block 5 first/i);
  });
});

describe("a proposal on a block the document does not have says how many it has (inner#2258)", () => {
  it("after a whole read", () => {
    const whole: ReadDocument = { ...DOC, blocksTotal: 6 };

    expect(refusal({ kind: "rewrite", block: 9, body: "x", title: "t" }, whole)).toMatch(/no block 9\b.*6 blocks/i);
  });

  it("after a range was read, rather than saying to read it", () => {
    const range: ReadDocument = { ...DOC, blocks: DOC.blocks.slice(1, 3), first: 2, blocksTotal: 6 };

    expect(refusal({ kind: "rewrite", block: 9, body: "x", title: "t" }, range)).toMatch(/no block 9\b.*6 blocks/i);
  });
});

describe("a refused proposal says what is wrong and the facts to fix it", () => {
  it("when a comment or a rewrite names no block", () => {
    expect(refusal({ kind: "rewrite", body: "x", title: "t" })).toMatch(/rewrite names the block/i);
    expect(refusal({ kind: "comment", quote: "gate", body: "x", title: "t" })).toMatch(/comment names the block/i);
  });

  it("when the block is not in the document, with the range there is", () => {
    expect(refusal({ kind: "rewrite", block: 9, body: "x", title: "t" })).toMatch(/block 9\b.*1 to 6/i);
  });

  it("when the block was cut at the limit", () => {
    expect(refusal({ kind: "rewrite", block: 6, body: "x", title: "t" })).toMatch(/block 6\b.*cut/i);
  });

  it("when a comment carries no quote, or a rewrite or an insert carries one", () => {
    expect(refusal({ kind: "comment", block: 2, body: "x", title: "t" })).toMatch(/comment .*quote/i);
    expect(refusal({ kind: "rewrite", block: 2, quote: "gate", body: "x", title: "t" })).toMatch(/only a comment/i);
    expect(refusal({ kind: "insert", block: 2, quote: "gate", body: "x", title: "t" })).toMatch(/only a comment/i);
  });

  it("when the quote is not in the block, handing back the block's plain text and how it is matched", () => {
    const reason = refusal({ kind: "comment", block: 4, quote: "| Close | She turns |", body: "x", title: "t" });

    expect(reason).toContain(JSON.stringify("Shot\nAction\nClose\nShe turns"));
    expect(reason).toMatch(/without Markdown/i);
    expect(reason).toMatch(/one per line/i);
  });

  it("when the quote appears more than once, with how many times", () => {
    expect(refusal({ kind: "comment", block: 5, quote: "turns", body: "x", title: "t" })).toMatch(/2 times/);
  });

  it("when the body holds nothing", () => {
    expect(refusal({ kind: "insert", body: "  \n ", title: "t" })).toMatch(/body/i);
  });
});

describe("what the model reads back", () => {
  it("is one line, not the proposal", () => {
    expect(renderDocumentProposalForModel({ placed: false, reason: "No." })).toBe(
      "That proposal was refused, so nothing is on screen. No.",
    );
    expect(renderDocumentProposalForModel(answer({ kind: "insert", body: "x", title: "t" }))).toMatch(/card/);
  });
});

describe("the tool", () => {
  it("reads the document it names from the documents read in its context and gives each proposal its own id", async () => {
    const tool = makeProposeDocumentEdit();
    const run = (): Promise<unknown> =>
      Promise.resolve(
        tool.execute?.({ space_id: DOC.spaceId, kind: "insert", body: "x", title: "t" }, {
          toolCallId: "c1",
          messages: [],
          context: { readDocuments: [DOC] },
        }),
      );

    const [a, b] = (await Promise.all([run(), run()])) as Array<{ placed: boolean; proposalId: string }>;

    expect(a?.placed).toBe(true);
    expect(a?.proposalId).not.toBe(b?.proposalId);
  });
});

describe("an empty quote (inner#1509 review round 1)", () => {
  it("is refused by the input schema", () => {
    expect(documentEditInputSchema.safeParse({ kind: "comment", block: 2, quote: "", body: "x", title: "t" }).success).toBe(false);
  });

  it("is refused by the check rather than searched for", () => {
    expect(refusal({ kind: "comment", block: 2, quote: "", body: "x", title: "t" })).toMatch(/hangs on words/i);
  });
});

describe("a quote with no words (inner#1509 review round 3)", () => {
  it("is refused, saying a comment hangs on words", () => {
    expect(refusal({ kind: "comment", block: 4, quote: "\n", body: "x", title: "t" })).toMatch(/hangs on words/i);
  });
});

describe("the tool's description", () => {
  it("asks for content that follows one place to go in one insert", () => {
    expect(makeProposeDocumentEdit().description).toMatch(/one insert/i);
  });

  it("says the document has three heading levels (review round 4)", () => {
    expect(makeProposeDocumentEdit().description).toMatch(/headings? .*levels? 1 to 3|#, ## and ###/i);
  });
});

describe("a proposal names the document it goes to (inner#2258)", () => {
  const insert = { kind: "insert" as const, body: "x", title: "t" };

  it("takes the document's Space id", () => {
    expect(documentEditInputSchema.safeParse({ ...insert, space_id: DOC.spaceId }).success).toBe(true);
  });

  it("refuses a proposal that names no document", () => {
    expect(documentEditInputSchema.safeParse(insert).success).toBe(false);
  });

  it("tells the model to read the document first and to name it by its id, not to look for the Space the user has open", () => {
    const description = makeProposeDocumentEdit().description ?? "";

    expect(description).toContain("space_id");
    expect(description).toMatch(/read/i);
    expect(description).not.toContain("The Space the user has open");
  });
});

describe("a setting card proposal (inner#2322 design 4.2)", () => {
  const SCRIPT = "55555555-5555-4555-8555-555555555555";
  /** A whole character as the extract tool returns one, with a suggestion for the field the script leaves out. */
  const FORREST = {
    kind: "character" as const,
    name: "阿甘",
    scenes: "1, 3, 7",
    fields: { age: "30 岁左右", gender: "男", identity: "退伍军人", look: "平头", outfit: "浅色西装", personality: "" },
    suggestions: [{ field: "personality" as const, value: "单纯、执着", basis: "第 3、7 场" }],
  };
  /** A card proposal as the model sends it, without the document it names. */
  const card = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ kind: "card", card: FORREST, title: "Forrest's card", ...over });
  /** The answer, with the Spaces this conversation has read. */
  const cardAnswer = (input: Record<string, unknown>, readSpaceIds: readonly string[] = [DOC.spaceId]): ReturnType<typeof answerDocumentEdit> =>
    (answerDocumentEdit as (...args: unknown[]) => ReturnType<typeof answerDocumentEdit>)(input, DOC, PROPOSAL_ID, readSpaceIds);
  /** Why a card proposal was refused. */
  const cardRefusal = (input: Record<string, unknown>, readSpaceIds?: readonly string[]): string => {
    const got = cardAnswer(input, readSpaceIds);
    if (got.placed) throw new Error("expected a refusal");
    return got.reason;
  };

  it("is taken by the input schema with a card in the extract item's shape and no body", () => {
    expect(documentEditInputSchema.safeParse({ ...card(), space_id: DOC.spaceId }).success).toBe(true);
  });

  it("lands at the end with the whole item, its suggestions, and the document itself as the source when none is named", () => {
    const got = cardAnswer(card());

    expect(got).toMatchObject({
      placed: true,
      kind: "card",
      blockId: null,
      card: {
        kind: "character",
        item: { name: "阿甘", scenes: "1, 3, 7", fields: FORREST.fields, suggestions: FORREST.suggestions },
        sourceSpaceId: DOC.spaceId,
      },
    });
    expect(documentProposalSchema.safeParse(got).success).toBe(true);
  });

  it("goes after the block it names", () => {
    expect(cardAnswer(card({ block: 2 }))).toMatchObject({ placed: true, kind: "card", blockId: "p1", heading: "Scene 1" });
  });

  it("names its card in the body, so a card read back as text still says what it was", () => {
    const got = cardAnswer(card());

    expect(got.placed && got.body).toContain("阿甘");
  });

  it("records the Space its content came from when that Space was read in this conversation", () => {
    expect(cardAnswer(card({ source_space_id: SCRIPT }), [DOC.spaceId, SCRIPT])).toMatchObject({ card: { sourceSpaceId: SCRIPT } });
  });

  it("is refused when the Space its content came from was not read in this conversation, listing the ones that were", () => {
    const reason = cardRefusal(card({ source_space_id: SCRIPT }), [DOC.spaceId]);

    expect(reason).toContain(SCRIPT);
    expect(reason).toContain(DOC.spaceId);
  });

  it.each([
    ["a field of its kind missing", { ...FORREST, fields: { age: "30" } }],
    ["a field no character card has", { ...FORREST, fields: { ...FORREST.fields, shotSize: "Close" } }],
    ["a suggestion for a field the kind does not have", { ...FORREST, suggestions: [{ field: "shotSize", value: "x", basis: "y" }] }],
  ])("is refused with %s, naming the fields its kind has", (_name, bad) => {
    expect(cardRefusal(card({ card: bad }))).toMatch(/age.*gender.*identity.*look.*outfit.*personality/);
  });

  it("is refused with a suggestion on a field that already has a value, naming that field (inner#2322)", () => {
    const reason = cardRefusal(card({ card: { ...FORREST, suggestions: [...FORREST.suggestions, { field: "look", value: "中等身材", basis: "第 1 场" }] } }));

    expect(reason).toMatch(/only on a field left empty/);
    expect(reason).toContain("look");
    expect(reason).not.toContain("personality");
  });

  it("is refused with an empty name", () => {
    expect(cardRefusal(card({ card: { ...FORREST, name: "  " } }))).toMatch(/card has no name/i);
  });

  it.each(["scene", "prop", "shot"] as const)("takes a %s card with its own kind's fields", (kind) => {
    const fields = { scene: ["place", "interiorExterior", "time", "lightWeather", "mood", "setDressing"], prop: ["shape", "material", "color", "owner", "storyRole"], shot: ["shotSize", "angle", "movement", "picture", "sound", "duration", "notes"] }[kind];
    const item = { kind, name: "x", scenes: "", fields: Object.fromEntries(fields.map((f) => [f, "v"])), suggestions: [] };

    expect(cardAnswer(card({ card: item }))).toMatchObject({ placed: true, card: { kind } });
  });

  it("is refused without a card, and a card is refused on another kind of proposal", () => {
    expect(cardRefusal({ kind: "card", title: "t" })).toMatch(/card/i);
    expect(cardRefusal({ kind: "insert", body: "x", title: "t", card: FORREST })).toMatch(/card/i);
  });

  it("is described to the model with the four kinds and that the user applies it", () => {
    const description = makeProposeDocumentEdit().description ?? "";

    expect(description).toMatch(/setting card/i);
    for (const kind of ["character", "scene", "prop", "shot"]) expect(description).toContain(kind);
  });
});
