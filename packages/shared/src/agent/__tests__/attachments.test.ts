// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How attached items are laid out for the model, and what their size is
 * measured on.
 *
 * The browser and the server both measure the attachment section against the
 * same limit, so they have to measure the same text: this one function is
 * that text, and the user's own words are counted apart from it.
 */

import { describe, it, expect } from "vitest";

import {
  attachmentMarker,
  attachmentPart,
  attachmentSection,
  chipOfPart,
  messageLength,
  messageSegments,
  wordsForTitle,
  referenceCount,
} from "@shared/agent/attachments.js";
import type { ChatAttachedChip } from "@shared/schemas/api.js";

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

describe("attachmentSection", () => {
  it("is empty when nothing is attached", () => {
    expect(attachmentSection([])).toBe("");
  });

  it("names every item with its type and carries its snapshot", () => {
    const section = attachmentSection([image, doc]);

    expect(section).toContain("### Attachment 1: cover.png (type: image)");
    expect(section).toContain("https://cdn.example/cover.png");
    expect(section).toContain("### Attachment 2: brief.pdf (type: text)");
    expect(section).toContain(JSON.stringify(doc.data_snapshot, null, 2));
  });
});

describe("an attached item on the chat wire", () => {
  it("reads back the item it was written from", () => {
    expect(chipOfPart(attachmentPart(image))).toEqual(image);
  });

  it("reads nothing from any other part", () => {
    expect(chipOfPart({ type: "text" })).toBeUndefined();
  });
});

describe("an unnamed piece of the canvas", () => {
  it("is titled by its kind and node count", () => {
    const piece: ChatAttachedChip = {
      id: "canvas-2-x",
      type: "canvas",
      name: "",
      data_snapshot: { nodes: [{ id: "a" }, { id: "b" }], edges: [] },
    };

    expect(attachmentSection([piece])).toContain("### Attachment 1: canvas, 2 nodes (type: canvas)");
  });
});

describe("a piece of the canvas carrying its read record (inner#2039 design 5.1)", () => {
  const snapshot = { nodes: [{ id: "n-hero", name: "Hero" }], edges: [] };
  const read = {
    spaceId: "c1",
    spaceName: "Cast",
    nodes: [{ id: "n-hero", type: "image", name: "Hero", locked: false, generation: { mode: "t2i", model: "nano-banana-2", params: {}, prompt: "RECORD-ONLY-PROMPT" }, partial: false, cut: [] }],
    edges: [],
  };
  const plain: ChatAttachedChip = { id: "canvas-1-x", type: "canvas", name: "", data_snapshot: snapshot };
  const recorded: ChatAttachedChip = { ...plain, data_snapshot: { ...snapshot, read } };

  it("is laid out for the model as the same piece, with the canvas it is on", () => {
    expect(attachmentSection([recorded])).toBe(attachmentSection([{ ...plain, data_snapshot: { space: { id: "c1", name: "Cast" }, ...snapshot } }]));
  });

  it("does not put the record in what is measured and sent", () => {
    expect(attachmentSection([recorded])).not.toContain("RECORD-ONLY-PROMPT");
    expect(attachmentSection([recorded])).not.toContain("\"read\"");
  });
});

describe("a reference to an attachment inside the typed words", () => {
  const picked: ChatAttachedChip = {
    id: "a4",
    type: "canvas",
    name: "",
    data_snapshot: { nodes: [{ id: "n1" }, { id: "n2" }], edges: [] },
  };

  it("is written as a marker carrying the attachment id", () => {
    expect(attachmentMarker("a1")).toBe("@[attachment:a1]");
  });

  it("reads as the attachment name in a title, and as nothing for an unnamed one", () => {
    expect(wordsForTitle([image, doc], `${attachmentMarker("a1")} and ${attachmentMarker("a2")}`)).toBe(
      "cover.png and brief.pdf",
    );
    expect(wordsForTitle([picked], `merge ${attachmentMarker("a4")} now`)).toBe("merge  now");
    expect(wordsForTitle([], `x ${attachmentMarker("a1")}`)).toBe(`x ${attachmentMarker("a1")}`);
  });

  it("counts as one character toward the message limit", () => {
    const words = `${attachmentMarker("a1")}${attachmentMarker("a1")} hi`;

    expect(messageLength([image], words)).toBe(5);
    expect(messageLength([], words)).toBe(words.length);
  });
});

describe("the typed words split around their references", () => {
  it("gives the text runs and the ids in order", () => {
    expect(messageSegments(`a ${attachmentMarker("x")}b${attachmentMarker("y")}`)).toEqual([
      { kind: "text", text: "a " },
      { kind: "reference", id: "x" },
      { kind: "text", text: "b" },
      { kind: "reference", id: "y" },
    ]);
  });

  it("is one text run when there is no reference", () => {
    expect(messageSegments("plain\nwords")).toEqual([{ kind: "text", text: "plain\nwords" }]);
    expect(messageSegments("")).toEqual([]);
  });
});

describe("how many references a message carries", () => {
  it("counts the ones pointing at its attachments only", () => {
    expect(referenceCount([image], `${attachmentMarker("a1")} ${attachmentMarker("a1")} ${attachmentMarker("x")}`)).toBe(2);
    expect(referenceCount([], attachmentMarker("a1"))).toBe(0);
  });
});

describe("wordsForTitle — a message that assigns an annotation (inner#2413)", () => {
  const annotation = (name: string, assigned: boolean): never =>
    ({ id: "annotation-1", type: "annotation", name, data_snapshot: { assigned } }) as never;

  it("names the conversation after the annotation, not the instruction every assignment sends", () => {
    expect(wordsForTitle([annotation("make the sky warmer", true)], "Please handle this annotation.")).toBe("make the sky warmer");
  });

  it("keeps the typed words when the annotation has no words or was not assigned", () => {
    expect(wordsForTitle([annotation("", true)], "Please handle this annotation.")).toBe("Please handle this annotation.");
    expect(wordsForTitle([annotation("make the sky warmer", false)], "what is this")).toBe("what is this");
  });
});
