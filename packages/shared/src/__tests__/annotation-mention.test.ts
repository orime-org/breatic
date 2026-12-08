// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2342: a mention in an annotation, in both body formats annotations are stored in -- a BlockNote document
 * (document and media annotations) and markdown (canvas stickies and their replies).
 */
import { describe, expect, it } from "vitest";
import fc from "fast-check";

import {
  bodyFromMentionText,
  mentionInline,
  mentionParts,
  isUserId,
  mentionTextFromBody,
  mentionMarkdown,
  mentionPlainText,
  mentionedUserIds,
  newlyMentioned,
} from "@shared/annotation-mention.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

/**
 * A BlockNote comment body of one paragraph.
 * @param content - The paragraph's inline content.
 * @returns The body.
 */
function body(...content: unknown[]): unknown {
  return [{ type: "paragraph", content }];
}

const text = (t: string): unknown => ({ type: "text", text: t, styles: {} });

describe("mentionInline", () => {
  it("is the inline content a BlockNote body carries for a mention", () => {
    expect(mentionInline(A, "Ann")).toEqual({ type: "mention", props: { userId: A, name: "Ann" } });
  });
});

describe("mentionMarkdown", () => {
  it("is a markdown link any markdown reader shows as @name", () => {
    expect(mentionMarkdown(A, "Ann")).toBe(`[@Ann](mention:${A})`);
  });

  it("escapes the characters that would end the link text early", () => {
    expect(mentionMarkdown(A, "a]b\\c")).toBe(`[@a\\]b\\\\c](mention:${A})`);
    expect(mentionPlainText(mentionMarkdown(A, "a]b\\c"))).toBe("@a]b\\c");
  });
});

describe("mentionedUserIds", () => {
  it("reads the people a BlockNote body mentions, once each, in order", () => {
    expect(mentionedUserIds(body(text("hi "), mentionInline(B, "Bo"), text(" and "), mentionInline(A, "Ann"), mentionInline(B, "Bo")))).toEqual([B, A]);
  });

  it("reads the people a markdown body mentions, once each, in order", () => {
    expect(mentionedUserIds(`hi ${mentionMarkdown(B, "Bo")} and ${mentionMarkdown(A, "Ann")} ${mentionMarkdown(B, "Bo")}`)).toEqual([B, A]);
  });

  it("ignores a link to anything but a mention, and a mention whose id is not a user id", () => {
    expect(mentionedUserIds("[@x](https://example.test) [@y](mention:not-an-id)")).toEqual([]);
    expect(mentionedUserIds(body({ type: "mention", props: { userId: "nope", name: "x" } }))).toEqual([]);
  });

  it("finds nothing in a body that is not one of the two formats", () => {
    for (const odd of [null, undefined, 3, {}, [{ type: "paragraph", content: "plain" }], [null], [{ content: [null, 4] }]]) {
      expect(mentionedUserIds(odd)).toEqual([]);
    }
  });

  it("never throws, whatever it is given", () => {
    fc.assert(fc.property(fc.anything(), (value) => {
      expect(Array.isArray(mentionedUserIds(value))).toBe(true);
    }));
  });
});

describe("mentionPlainText", () => {
  it("reads a markdown body's mentions as @name and leaves other links alone", () => {
    expect(mentionPlainText(`ask ${mentionMarkdown(A, "Ann")} about [this](https://example.test)`)).toBe("ask @Ann about [this](https://example.test)");
  });
});

describe("newlyMentioned", () => {
  it("is who the rewritten body mentions that the old one did not", () => {
    expect(newlyMentioned(mentionMarkdown(A, "Ann"), `${mentionMarkdown(A, "Ann")} ${mentionMarkdown(B, "Bo")}`)).toEqual([B]);
    expect(newlyMentioned(body(mentionInline(A, "Ann"), mentionInline(B, "Bo")), body(mentionInline(A, "Ann")))).toEqual([]);
  });
});

describe("bodyFromMentionText and mentionTextFromBody", () => {
  it("turn the write box's text into a BlockNote body with inline mentions, and back", () => {
    const written = `ask ${mentionMarkdown(A, "Ann")} now`;
    const body = bodyFromMentionText(written);
    expect(body).toEqual([{ type: "paragraph", content: [text("ask "), mentionInline(A, "Ann"), text(" now")] }]);
    expect(mentionTextFromBody(body)).toBe(written);
  });

  it("keeps a body with no mention as one text run, as comments were stored before", () => {
    expect(bodyFromMentionText("line one\nline two")).toEqual([{ type: "paragraph", content: [text("line one\nline two")] }]);
  });

  it("round-trips whatever text the box can hold", () => {
    fc.assert(fc.property(fc.array(fc.oneof(fc.string().filter((t) => !t.includes("[")), fc.constant(mentionMarkdown(B, "Bo")))), (parts) => {
      const written = parts.join("");
      expect(mentionTextFromBody(bodyFromMentionText(written))).toBe(written);
    }));
  });
});

describe("names that hold markdown punctuation (inner#2342 review)", () => {
  it("round-trips any ASCII punctuation in a name, as one mention", () => {
    for (const name of ["Ann [PM]", "*Ann*", "x`y`", "a_b", "<b>", "(n)!"]) {
      const text = `hi ${mentionMarkdown(A, name)} ok`;
      expect(mentionedUserIds(text)).toEqual([A]);
      expect(mentionPlainText(text)).toBe(`hi @${name} ok`);
    }
  });
});

describe("mentionParts", () => {
  it("splits text into its plain runs and its mentions, in order", () => {
    expect(mentionParts(`a ${mentionMarkdown(A, "Ann")} b`)).toEqual(["a ", mentionInline(A, "Ann"), " b"]);
  });
});

describe("text typed before a mention (inner#2342 review round 2)", () => {
  it("keeps an unclosed [@ the user typed as text, apart from the mention after it", () => {
    const text = `[@todo please check ${mentionMarkdown(A, "Bob")} ok`;
    expect(mentionParts(text)).toEqual(["[@todo please check ", mentionInline(A, "Bob"), " ok"]);
    expect(mentionPlainText(text)).toBe("[@todo please check @Bob ok");
  });
});

describe("a backslash typed just before a mention (inner#2342 review round 3)", () => {
  it("keeps the typed text, backslash included, apart from the mention", () => {
    const text = `[@x\\${mentionMarkdown(A, "Bob")}`;
    expect(mentionParts(text)).toEqual(["[@x\\", mentionInline(A, "Bob")]);
  });
});

describe("isUserId", () => {
  it("accepts a user id and refuses anything else", () => {
    expect(isUserId(A)).toBe(true);
    for (const other of ["", "abc", `${A}x`, "----------------------------------->"]) expect(isUserId(other)).toBe(false);
  });
});
