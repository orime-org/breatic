// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One user message as the model is sent it: what it attached, then what it
 * typed, with each reference written as the numbered attachment it points at.
 */

import { describe, it, expect } from "vitest";

import { attachmentMarker, attachmentSection } from "@breatic/shared";
import type { ChatAttachedChip } from "@breatic/shared";
import { userMessageForModel, userTurnForModel as modelUserTurn } from "@server/agent/user-turn.js";

/**
 * Narrow the legacy fixtures, which supply no prepared pictures, to their text contract.
 * @param args - The original fixture arguments.
 * @returns The unchanged text result.
 * @throws {Error} When a fixture unexpectedly produces native media content.
 */
function userTurnForModel(...args: Parameters<typeof modelUserTurn>): string {
  const content = modelUserTurn(...args);
  if (typeof content !== "string") throw new Error("A legacy fixture without prepared pictures must remain text");
  return content;
}

const image: ChatAttachedChip = {
  id: "a1",
  type: "image",
  name: "cover.png",
  data_snapshot: { url: "https://cdn.example/cover.png" },
};
const doc: ChatAttachedChip = {
  id: "a2",
  type: "text",
  name: "brief.pdf",
  data_snapshot: { text: "Line one\nLine two" },
};

describe("userTurnForModel", () => {
  it("is the typed words unchanged when nothing is attached", () => {
    expect(userTurnForModel({ chips: [], message: "hello" })).toBe("hello");
  });

  it("puts the attachments first and the typed words after them", () => {
    const turn = userTurnForModel({ chips: [image], message: "what is in this?" });

    expect(turn.startsWith(attachmentSection([image]))).toBe(true);
    expect(turn.endsWith("what is in this?")).toBe(true);
    expect(turn.indexOf("cover.png")).toBeLessThan(turn.indexOf("what is in this?"));
  });

  it("leaves the attachment section measured apart from the words", () => {
    // The limit on attachments is measured on the section alone, so a long
    // question must not change what the attachments weigh.
    const before = attachmentSection([doc]);
    userTurnForModel({ chips: [doc], message: "y".repeat(10_000) });
    expect(attachmentSection([doc])).toBe(before);
  });
});

describe("a reference to an attachment inside the typed words", () => {
  const twin: ChatAttachedChip = { ...image, id: "a3" };
  const picked: ChatAttachedChip = {
    id: "a4",
    type: "canvas",
    name: "",
    data_snapshot: { nodes: [{ id: "n1" }, { id: "n2" }], edges: [] },
  };

  it("reaches the model as the numbered attachment it points at", () => {
    const turn = userTurnForModel({
      chips: [image, doc],
      message: `compare ${attachmentMarker("a2")} with ${attachmentMarker("a1")}`,
    });

    expect(turn.endsWith("compare [Attachment 2: brief.pdf] with [Attachment 1: cover.png]")).toBe(true);
  });

  it("tells apart two attachments with the same name and nameless canvas picks", () => {
    const turn = userTurnForModel({
      chips: [image, twin, picked],
      message: `${attachmentMarker("a3")} ${attachmentMarker("a4")}`,
    });

    expect(turn).toContain("### Attachment 2: cover.png (type: image)");
    expect(turn).toContain("### Attachment 3: canvas, 2 nodes (type: canvas)");
    expect(turn.endsWith("[Attachment 2: cover.png] [Attachment 3: canvas, 2 nodes]")).toBe(true);
  });

  it("stays as typed text when its id is not attached to this message", () => {
    const words = `see ${attachmentMarker("elsewhere")}`;

    expect(userTurnForModel({ chips: [image], message: words }).endsWith(words)).toBe(true);
    expect(userTurnForModel({ chips: [], message: words })).toBe(words);
  });
});

describe("a piece of the canvas carrying its read record (inner#2039 design 5.1)", () => {
  const snapshot = { nodes: [{ id: "n-hero", name: "Hero" }], edges: [] };
  const read = {
    spaceId: "c1",
    spaceName: "Cast",
    nodes: [
      { id: "n-hero", type: "image", name: "Hero", locked: false, generation: { mode: "t2i", model: "nano-banana-2", params: {}, prompt: "RECORD-ONLY-PROMPT", outputCount: 1 }, partial: false, cut: [] },
    ],
    edges: [],
  };
  const plain: ChatAttachedChip = { id: "a5", type: "canvas", name: "", data_snapshot: snapshot };
  const recorded: ChatAttachedChip = { ...plain, data_snapshot: { ...snapshot, read } };

  it("reaches the model as the same piece, with the canvas it is on", () => {
    const message = `look at ${attachmentMarker("a5")}`;
    const placed = { ...plain, data_snapshot: { space: { id: "c1", name: "Cast" }, ...snapshot } };
    expect(userTurnForModel({ chips: [recorded], message })).toBe(userTurnForModel({ chips: [placed], message }));
  });

  it("does not put the record in the text the model receives", () => {
    const turn = userTurnForModel({ chips: [recorded], message: "what is this?" });
    expect(turn).not.toContain("RECORD-ONLY-PROMPT");
    expect(turn).not.toContain("\"read\"");
  });
});

describe("the Spaces the user is in (inner#1413, inner#2258)", () => {
  const storyboard = { id: "s1", name: "Storyboard", kind: "document" as const };
  const cast = { id: "s2", name: "Cast", kind: "canvas" as const };
  const spaces = [storyboard, cast];

  it("lists every Space by name and kind, and marks the current one", () => {
    const turn = userTurnForModel({ chips: [], message: "hi", spaces, spaces_total: 2, current_space_id: "s1" });

    expect(turn).toContain(
      '## Spaces in this project\n\n- "Storyboard" (document, id: s1) — the current Space, whose tab the user has showing\n- "Cast" (canvas, id: s2)',
    );
  });

  it("marks none as current when the message names none", () => {
    const turn = userTurnForModel({ chips: [], message: "hi", spaces, spaces_total: 2 });

    expect(turn).toContain('- "Storyboard" (document, id: s1)\n- "Cast" (canvas, id: s2)');
    expect(turn).not.toContain("the current Space");
  });

  it("says how many Spaces were left off the list", () => {
    const turn = userTurnForModel({ chips: [], message: "hi", spaces, spaces_total: 5 });

    expect(turn).toContain('- "Cast" (canvas, id: s2)\n(3 more not listed)');
  });

  it("says how many selected nodes were left off their list", () => {
    const selected = [{ id: "n1", name: "Hero", type: "image" }];
    const turn = userTurnForModel({ chips: [], message: "hi", spaces, current_space_id: "s2", selected_nodes: selected, selected_nodes_total: 4 });

    expect(turn).toContain('- "Hero" (image, id: n1)\n(3 more selected, not listed)');
  });

  it("puts the user's words under their own heading after the Spaces", () => {
    const turn = userTurnForModel({ chips: [], message: "summarise this", spaces, spaces_total: 2 });

    expect(turn.endsWith("\n\n## User message\n\nsummarise this")).toBe(true);
    expect(turn.startsWith("## Spaces in this project")).toBe(true);
  });

  it("puts the Spaces first, then the selected nodes, then the attachments, then the words", () => {
    const turn = userTurnForModel({
      chips: [image],
      message: "what is in this?",
      spaces,
      spaces_total: 2,
      current_space_id: "s2",
      selected_nodes: [{ id: "n1", name: "Hero", type: "image" }],
    });

    const selected = turn.indexOf("## Nodes the user has selected on the current canvas");
    const attached = turn.indexOf(attachmentSection([image]));
    const words = turn.indexOf("## User message\n\nwhat is in this?");
    expect(turn.indexOf("## Spaces in this project")).toBe(0);
    expect(selected).toBeGreaterThan(0);
    expect(attached).toBeGreaterThan(selected);
    expect(words).toBeGreaterThan(attached);
    expect(turn.endsWith("what is in this?")).toBe(true);
  });

  it("is the bare words when the project has no Space and nothing is attached", () => {
    expect(userTurnForModel({ chips: [], message: "hi", spaces: [], spaces_total: 0 })).toBe("hi");
  });
});

describe("userMessageForModel", () => {
  it("opens with the user's clock and closes with the reminder of the user's language", () => {
    expect(userMessageForModel("The user's clock reads 09:00.", { chips: [], message: "画一只猫" })).toBe(
      "The user's clock reads 09:00.\n\n画一只猫\n\n" +
        "(Reply and write every text the user will read or edit in the language this message is written in, " +
        "unless the user or the Project Instructions ask for a specific language or the work itself sets one. " +
        "Keep the product terms the system prompt lists in English, even where this message translates them.)",
    );
  });

  it("names a language the Project Instructions ask for as an exception, so the reminder does not override them (#1400)", () => {
    const reminder = String(userMessageForModel("clock", { chips: [], message: "hi" })).split("\n\n").at(-1) ?? "";
    expect(reminder).toMatch(/^\(Reply and write every text/);
    expect(reminder).toMatch(/unless[^.]*Project Instructions[^.]*ask for a specific language/);
  });

  it("keeps the message body between the clock and the reminder", () => {
    const message = userMessageForModel("clock", { chips: [image], message: "what is in this?" });
    expect(message).toContain(userTurnForModel({ chips: [image], message: "what is in this?" }));
  });
});
