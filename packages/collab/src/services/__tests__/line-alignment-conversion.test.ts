// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: a stored `right` used to name a side of the screen and now names
 * the side a line ends at, which for Arabic is the left edge. When collab loads
 * a document from before, its right-to-left lines aligned `right` become `left`,
 * so they stay where the user put them, and the document is marked so it
 * happens once.
 */

import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

import { documentBodyFragment, documentFormat, encodeInitialSpaceContent } from "@breatic/shared";

import { conversionLockKey, convertLegacyTables } from "@collab/services/legacy-table-conversion.js";
import { convertStoredAlignmentsOnLoad } from "@collab/services/line-alignment-conversion.js";

vi.mock("@breatic/core", () => ({ env: { ENV: "test" } }));

afterEach(() => {
  vi.restoreAllMocks();
});

const NAME = "project-p/document-s";
const ARABIC = "مرحبا بالعالم";
const HEBREW = "שלום עולם";

/** One stored line: its node, its words or inline nodes, its attributes and what is nested under it. */
interface Line {
  readonly node?: string;
  readonly align?: string;
  readonly text?: string;
  readonly inline?: readonly (Y.XmlText | Y.XmlElement)[];
  readonly attrs?: Record<string, unknown>;
  readonly nested?: readonly Y.XmlElement[];
}

let blockCount = 0;

/**
 * An element with attributes and children.
 * @param name - Its node name.
 * @param attrs - Its attributes.
 * @param children - What it holds.
 * @returns The element, not yet in a document.
 */
function element(name: string, attrs: Record<string, unknown>, children: readonly (Y.XmlText | Y.XmlElement)[] = []): Y.XmlElement {
  const made = new Y.XmlElement(name);
  for (const [key, value] of Object.entries(attrs)) made.setAttribute(key, value as never);
  if (children.length > 0) made.insert(0, [...children]);
  return made;
}

/**
 * A text node.
 * @param text - Its words.
 * @param marks - The marks on all of them.
 * @returns The node.
 */
function words(text: string, marks: Record<string, unknown> = {}): Y.XmlText {
  const node = new Y.XmlText();
  node.insert(0, text, marks);
  return node;
}

/**
 * One block, the way documents store one.
 * @param line - What it holds.
 * @returns The `blockContainer`.
 */
function block(line: Line): Y.XmlElement {
  const { node = "paragraph", align, text, inline, attrs, nested = [] } = line;
  const content = element(
    node,
    { backgroundColor: "default", quoted: false, textColor: "default", ...(align !== undefined && { textAlignment: align }), ...attrs },
    inline ?? (text === undefined ? [] : [words(text)]),
  );
  blockCount += 1;
  return element("blockContainer", { id: `b${String(blockCount)}` }, [
    content,
    ...(nested.length > 0 ? [element("blockGroup", {}, nested)] : []),
  ]);
}

/**
 * A table whose cells hold blocks.
 * @param cells - Per cell, the blocks it holds.
 * @returns The `docTable`.
 */
function table(cells: readonly (readonly Y.XmlElement[])[]): Y.XmlElement {
  return element("docTable", { id: "t" }, [
    element("docTableRow", { id: "r" }, cells.map((blocks, i) => element(i === 0 ? "docTableHeader" : "docTableCell", { id: `c${String(i)}`, colspan: 1, rowspan: 1 }, blocks))),
  ]);
}

/**
 * A document from before the conversion, holding the given blocks.
 * @param blocks - The blocks.
 * @returns The document, without the mark.
 */
function docWith(blocks: readonly Y.XmlElement[]): Y.Doc {
  const doc = new Y.Doc();
  documentBodyFragment(doc).insert(0, [element("blockGroup", {}, blocks)]);
  return doc;
}

/**
 * Every line of a body that carries an alignment, in document order.
 * @param doc - The document.
 * @returns `node:alignment` per line.
 */
function alignments(doc: Y.Doc): string[] {
  const out: string[] = [];
  /**
   * Walk a node's elements, itself first.
   * @param node - Where to start.
   */
  const walk = (node: Y.XmlElement | Y.XmlFragment): void => {
    if (node instanceof Y.XmlElement) {
      const align: unknown = node.getAttribute("textAlignment");
      if (align !== undefined) out.push(`${node.nodeName}:${String(align)}`);
    }
    for (const child of node.toArray()) if (child instanceof Y.XmlElement) walk(child);
  };
  walk(documentBodyFragment(doc));
  return out;
}

/**
 * Whether the document says its alignments are the new ones.
 * @param doc - The document.
 * @returns True when it carries the mark.
 */
function marked(doc: Y.Doc): boolean {
  return documentFormat(doc).get("lineAlignment") === true;
}

/**
 * Load a document on an instance that gets the lock and finds nothing newer stored.
 * @param doc - The document.
 * @returns How many lines changed.
 */
function convert(doc: Y.Doc): Promise<number> {
  return convertStoredAlignmentsOnLoad({ documentName: NAME, document: doc, takeLock: async () => true, readStored: async () => null });
}

/**
 * A second document holding the same content, as another instance or the store has it.
 * @param doc - The document.
 * @returns The copy.
 */
function copyOf(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
}

describe("the lines a conversion moves", () => {
  it.each([
    ["Arabic", ARABIC],
    ["Hebrew", HEBREW],
    ["Arabic after a number and punctuation", `1. «${ARABIC}»`],
    ["Arabic with a Latin name in it", `${ARABIC} Breatic`],
  ])("keeps an %s line that stood on the right there", async (_what, text) => {
    const doc = docWith([block({ align: "right", text })]);
    expect(await convert(doc)).toBe(1);
    expect(alignments(doc)).toEqual(["paragraph:left"]);
    expect(marked(doc)).toBe(true);
  });

  it.each(["paragraph", "heading", "bulletListItem", "numberedListItem", "checkListItem"])("moves a %s", async (node) => {
    const doc = docWith([block({ node, align: "right", text: ARABIC })]);
    expect(await convert(doc)).toBe(1);
    expect(alignments(doc)).toEqual([`${node}:left`]);
  });

  it("moves lines nested under others and lines in table cells, however deep, and counts each", async () => {
    const doc = docWith([
      block({
        align: "center",
        text: "top",
        nested: [block({ align: "right", text: ARABIC, nested: [block({ node: "heading", align: "right", text: ARABIC })] })],
      }),
      table([
        [block({ align: "right", text: ARABIC }), block({ align: "right", text: "total" })],
        [
          block({ align: "left", text: ARABIC, nested: [block({ align: "right", text: ARABIC })] }),
          element("docColumnList", { id: "cl" }, [element("docColumn", { id: "cc", width: 1 }, [block({ align: "right", text: ARABIC })])]),
        ],
      ]),
    ]);

    expect(await convert(doc)).toBe(5);

    expect(alignments(doc)).toEqual([
      "paragraph:center", "paragraph:left", "heading:left",
      "paragraph:left", "paragraph:right",
      "paragraph:left", "paragraph:left", "paragraph:left",
    ]);
  });

  it("reads a line's direction across its text nodes and marks, passing over formulas and other inline nodes", async () => {
    const formula = element("math", { source: "x^2" });
    const doc = docWith([
      block({ align: "right", inline: [words("12 "), formula, words(ARABIC, { bold: {} })] }),
      block({ align: "right", inline: [element("hardBreak", {}), words("total "), words(ARABIC)] }),
    ]);
    expect(await convert(doc)).toBe(1);
    expect(alignments(doc)).toEqual(["paragraph:left", "paragraph:right"]);
  });
});

describe("the lines a conversion leaves", () => {
  it.each([
    // A line that was never aligned holds `left` too, and always stood at its own start.
    ["an Arabic line stored left", { align: "left", text: ARABIC }],
    ["an Arabic line in the centre", { align: "center", text: ARABIC }],
    ["a justified Arabic line", { align: "justify", text: ARABIC }],
    ["an English line on the right", { align: "right", text: "Hello" }],
    ["a line that starts in Latin and goes on in Arabic", { align: "right", text: `Breatic ${ARABIC}` }],
    ["a line of digits and signs", { align: "right", text: "12.34 % — ٢٠٢٦" }],
    ["an empty line", { align: "right" }],
    ["a line holding only a formula", { align: "right", inline: [element("math", { source: "س" })] }],
    ["a line without an alignment", { text: ARABIC }],
    ["an image, whatever its caption says", { node: "image", align: "right", attrs: { caption: ARABIC, name: ARABIC, url: "https://cdn.test/a.png" } }],
    ["a video, whatever its caption says", { node: "video", align: "right", attrs: { caption: ARABIC, name: ARABIC, url: "https://cdn.test/a.mp4" } }],
  ] satisfies [string, Line][])("%s", async (_what, line) => {
    const doc = docWith([block(line)]);
    const before = documentBodyFragment(doc).toString();
    expect(await convert(doc)).toBe(0);
    expect(documentBodyFragment(doc).toString()).toBe(before);
    // Nothing to change is still settled for good: a `right` written from here on means the line's end.
    expect(marked(doc)).toBe(true);
  });

  it("changes a line's alignment only: its words, marks, other attributes and ids stay", async () => {
    const doc = docWith([
      block({ align: "right", inline: [words("نص", { bold: {}, comment: { threadId: "c1", orphan: false } }), words(" طويل")], attrs: { textColor: "red", quoted: true } }),
    ]);
    const expected = documentBodyFragment(doc).toString().replace("textAlignment=\"right\"", "textAlignment=\"left\"");
    await convert(doc);
    expect(documentBodyFragment(doc).toString()).toBe(expected);
  });
});

describe("converting once", () => {
  it("does nothing the second time, and never moves a line aligned after it", async () => {
    const doc = docWith([block({ align: "right", text: ARABIC })]);
    expect(await convert(doc)).toBe(1);
    // The user now presses Align right on the same Arabic line: it is stored as before the change, and means the new thing.
    const line = ((documentBodyFragment(doc).get(0) as Y.XmlElement).get(0) as Y.XmlElement).get(0) as Y.XmlElement;
    line.setAttribute("textAlignment", "right");
    const once = Y.encodeStateAsUpdate(doc);

    const takeLock = vi.fn(async () => true);
    const readStored = vi.fn(async () => null);
    expect(await convertStoredAlignmentsOnLoad({ documentName: NAME, document: doc, takeLock, readStored })).toBe(0);

    expect(takeLock).not.toHaveBeenCalled();
    expect(readStored).not.toHaveBeenCalled();
    expect(Y.encodeStateAsUpdate(doc)).toEqual(once);
  });

  it("never converts a document created from now on", async () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, encodeInitialSpaceContent("document"));
    const line = ((documentBodyFragment(doc).get(0) as Y.XmlElement).get(0) as Y.XmlElement).get(0) as Y.XmlElement;
    line.insert(0, [words(ARABIC)]);
    line.setAttribute("textAlignment", "right");
    const takeLock = vi.fn(async () => true);

    expect(await convertStoredAlignmentsOnLoad({ documentName: NAME, document: doc, takeLock, readStored: async () => null })).toBe(0);

    expect(takeLock).not.toHaveBeenCalled();
    expect(alignments(doc)).toEqual(["paragraph:right"]);
  });

  it("takes one lock per document, its own and not the table conversion's", async () => {
    const keys: string[] = [];
    /**
     * A lock anyone gets.
     * @param key - The key.
     * @returns True.
     */
    const takeLock = async (key: string): Promise<boolean> => {
      keys.push(key);
      return true;
    };
    for (const documentName of [NAME, "project-p/document-other"]) {
      await convertStoredAlignmentsOnLoad({ documentName, document: docWith([block({ text: "a" })]), takeLock, readStored: async () => null });
    }
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^test:collab:lock:/);
    expect(keys[0]).toContain(NAME);
    expect(keys[1]).toContain("project-p/document-other");
    // The table conversion's lock is taken in the same load and never released.
    expect(keys[0]).not.toBe(conversionLockKey(NAME));
  });

  it("leaves the document, and the mark, to the instance holding the lock", async () => {
    const doc = docWith([block({ align: "right", text: ARABIC })]);
    const before = Y.encodeStateAsUpdate(doc);
    const readStored = vi.fn(async () => null);

    expect(await convertStoredAlignmentsOnLoad({ documentName: NAME, document: doc, takeLock: async () => false, readStored })).toBe(0);

    expect(readStored).not.toHaveBeenCalled();
    expect(marked(doc)).toBe(false);
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  });

  it("reads the stored document again under the lock, and moves nothing when it is converted there", async () => {
    // B loaded before A stored its conversion; A's lock has expired, and since
    // then a user of A aligned the line to its end.
    const loadedByB = docWith([block({ align: "right", text: ARABIC })]);
    const storedByA = copyOf(loadedByB);
    await convert(storedByA);
    const line = ((documentBodyFragment(storedByA).get(0) as Y.XmlElement).get(0) as Y.XmlElement).get(0) as Y.XmlElement;
    line.setAttribute("textAlignment", "right");

    const converted = await convertStoredAlignmentsOnLoad({
      documentName: NAME,
      document: loadedByB,
      takeLock: async () => true,
      readStored: async () => Y.encodeStateAsUpdate(storedByA),
    });

    expect(converted).toBe(0);
    expect(marked(loadedByB)).toBe(true);
    expect(alignments(loadedByB)).toEqual(["paragraph:right"]);
  });

  it("converts what the store holds beyond what was loaded, when that is not converted", async () => {
    const loaded = docWith([block({ align: "right", text: ARABIC })]);
    const stored = copyOf(loaded);
    (documentBodyFragment(stored).get(0) as Y.XmlElement).push([block({ align: "right", text: HEBREW })]);

    const converted = await convertStoredAlignmentsOnLoad({
      documentName: NAME,
      document: loaded,
      takeLock: async () => true,
      readStored: async () => Y.encodeStateAsUpdate(stored),
    });

    expect(converted).toBe(2);
    expect(alignments(loaded)).toEqual(["paragraph:left", "paragraph:left"]);
  });

  it("settles on the same lines when two instances both convert", async () => {
    const first = docWith([block({ align: "right", text: ARABIC }), block({ align: "right", text: "Hello" })]);
    const second = copyOf(first);
    await convert(first);
    await convert(second);
    Y.applyUpdate(first, Y.encodeStateAsUpdate(second));
    expect(alignments(first)).toEqual(["paragraph:left", "paragraph:right"]);
    expect(marked(first)).toBe(true);
  });

  it("throws and leaves the document unmarked when the store cannot be read, so the next load tries again", async () => {
    const doc = docWith([block({ align: "right", text: ARABIC })]);
    await expect(convertStoredAlignmentsOnLoad({
      documentName: NAME,
      document: doc,
      takeLock: async () => true,
      readStored: async () => { throw new Error("store down"); },
    })).rejects.toThrow("store down");
    expect(marked(doc)).toBe(false);
    expect(alignments(doc)).toEqual(["paragraph:right"]);
  });
});

describe("a document whose stored tables are not converted yet", () => {
  // The table conversion's lock is held by an instance that went away: its cells still hold the alignment.
  it("waits unmarked for the load that converts them, and moves their lines then", async () => {
    const cell = element("tableCell", { textAlignment: "right" }, [element("tableParagraph", {}, [words(ARABIC)])]);
    const stored = element("blockContainer", { id: "t" }, [element("table", {}, [element("tableRow", {}, [cell])])]);
    const doc = docWith([block({ align: "right", text: ARABIC }), stored]);

    expect(await convert(doc)).toBe(0);
    expect(marked(doc)).toBe(false);

    convertLegacyTables(doc);
    expect(await convert(doc)).toBe(2);
    expect(alignments(doc)).toEqual(["paragraph:left", "paragraph:left"]);
  });
});

describe("any document", () => {
  it("only ever changes right-to-left lines stored right, to left, and settles in one pass", async () => {
    const line = fc.record({
      node: fc.constantFrom("paragraph", "heading", "bulletListItem", "checkListItem", "image"),
      align: fc.constantFrom("left", "center", "right", "justify", undefined),
      // The direction is known from how the text is made, not worked out again here.
      lead: fc.stringMatching(/^[0-9 .,!-]{0,3}$/),
      first: fc.constantFrom("ر", "ש", "a", "д", "中", "ไ", ""),
      rest: fc.constantFrom("", " نص", " text", " 42"),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(line, { minLength: 1, maxLength: 6 }), fc.constantFrom("flat", "nested", "cell"), async (lines, place) => {
        const blocks = lines.map(({ node, align, lead, first, rest }) =>
          node === "image"
            ? block({ node, align, attrs: { caption: first + rest } })
            : block({ node, align, text: lead + first + (first === "" ? "" : rest) }));
        const doc = docWith(place === "flat" ? blocks : place === "nested" ? [block({ text: "top", nested: blocks })] : [table([blocks])]);
        const moves = lines.map(({ node, align, first }) => node !== "image" && align === "right" && (first === "ر" || first === "ש"));

        expect(await convert(doc)).toBe(moves.filter(Boolean).length);

        expect(alignments(doc)).toEqual(
          lines.flatMap(({ node, align }, i) => (align === undefined ? [] : [`${node}:${moves[i] ? "left" : align}`])),
        );
        expect(marked(doc)).toBe(true);
        const once = Y.encodeStateAsUpdate(doc);
        expect(await convert(doc)).toBe(0);
        expect(Y.encodeStateAsUpdate(doc)).toEqual(once);
      }),
    );
  });
});
