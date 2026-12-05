// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Cutting a long document into sections for extraction, and what each later
 * section carries from the ones before it (inner#2142 design 17.6).
 */

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { sectionContext, splitSections } from "@server/modules/text-tool/extract-sections.js";

/** A Markdown line: a heading of some level or a line of prose. */
const line = fc.oneof(
  fc.tuple(fc.integer({ min: 1, max: 3 }), fc.string({ minLength: 1, maxLength: 12 }).filter((t) => !t.includes("\n"))).map(([level, text]) => `${"#".repeat(level)} ${text}`),
  fc.string({ maxLength: 40 }).filter((t) => !t.includes("\n") && !t.startsWith("#")),
);
const markdown = fc.array(line, { maxLength: 40 }).map((lines) => lines.join("\n"));

describe("splitSections", () => {
  it("is one section when the document fits", () => {
    expect(splitSections("# Scene 1\nLin waits.", 4000)).toEqual(["# Scene 1\nLin waits."]);
  });

  it("puts the sections back together as the document, none over the limit", () => {
    fc.assert(
      fc.property(markdown, fc.integer({ min: 10, max: 120 }), (document, max) => {
        const sections = splitSections(document, max);
        expect(sections.join("")).toBe(document);
        for (const section of sections) expect(section.length).toBeLessThanOrEqual(max);
      }),
    );
  });

  it("breaks before a heading, keeping each heading's part whole while it fits", () => {
    const one = "# Scene 1\nLin waits at the gate.\n";
    const two = "# Scene 2\nLin runs home.\n";
    const three = "# Scene 3\nZhou sweeps.";
    expect(splitSections(one + two + three, one.length + two.length)).toEqual([one + two, three]);
  });

  it("never cuts a heading's part that fits within the limit", () => {
    fc.assert(
      fc.property(markdown, fc.integer({ min: 30, max: 200 }), (document, max) => {
        const parts = document.split(/(?=^#{1,6} )/m);
        const cuts = new Set<number>();
        let at = 0;
        for (const section of splitSections(document, max).slice(0, -1)) cuts.add((at += section.length));
        let start = 0;
        for (const part of parts) {
          if (part.length <= max) for (let i = start + 1; i < start + part.length; i++) expect(cuts.has(i)).toBe(false);
          start += part.length;
        }
      }),
    );
  });

  it("breaks a heading's part that is too long between whole lines", () => {
    const part = "# Scene 1\n" + "Lin waits at the gate.\n".repeat(6);
    const sections = splitSections(part, 60);
    expect(sections.join("")).toBe(part);
    for (const section of sections.slice(0, -1)) expect(section.endsWith("\n")).toBe(true);
  });

  it("cuts a single line longer than the limit at the limit", () => {
    expect(splitSections("x".repeat(25), 10)).toEqual(["x".repeat(10), "x".repeat(10), "x".repeat(5)]);
  });
});

describe("sectionContext", () => {
  const sections = ["# Act 1\n## Scene 1\nLin waits.\n## Scene 2\nLin runs ", "home and finds the door open.\n", "# Act 2\nZhou sweeps."];

  it("gives the headings in effect where a section starts", () => {
    expect(sectionContext(sections, 1, 800).headings).toEqual(["# Act 1", "## Scene 2"]);
  });

  it("gives no headings when the section starts with one", () => {
    expect(sectionContext(sections, 2, 800).headings).toEqual([]);
  });

  it("gives the end of the previous section from its last heading", () => {
    expect(sectionContext(sections, 1, 800).tail).toBe("## Scene 2\nLin runs ");
  });

  it("gives the whole previous section when it has no heading", () => {
    expect(sectionContext(sections, 2, 800).tail).toBe("home and finds the door open.\n");
  });

  it("keeps the end within the limit, in whole lines from the end", () => {
    const long = ["# Scene 1\nLine one.\nLine two.\nLine three.\n", "Next."];
    expect(sectionContext(long, 1, 25).tail).toBe("Line two.\nLine three.\n");
  });

  it("gives nothing for the first section", () => {
    expect(sectionContext(sections, 0, 800)).toEqual({ headings: [], tail: "" });
  });
});
