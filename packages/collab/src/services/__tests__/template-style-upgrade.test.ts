// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2196 design 4.4: when collab loads a canvas document, a node's prompt
 * written from a styled template before the style was recorded, or edited on
 * a page that drops the record, gets it back: in each mode's prompt holding no
 * paragraph with a `templateStyle` attribute, the first paragraph from the end
 * whose words are one style's part word for word, in any of the five
 * languages, gets `{ template, set, style, part, words }`, `words` being that
 * paragraph's own words. A mode that
 * already holds one is left alone. Judged on content at every load, under a
 * per-document lock that is never released and lapses on its own, the way the
 * retired-model conversion runs (`retired-model-conversion.ts`).
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import fc from "fast-check";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

import { INTERFACE_LOCALE_CODES, CANVAS_NODES_KEY, resetLocales, setLocale, setLocaleMessages } from "@breatic/shared";

import type { ConversionOnLoad } from "@collab/services/legacy-table-conversion.js";

vi.mock("@breatic/core", () => ({ env: { ENV: "test" } }));

/** The module under test. */
interface UpgradeModule {
  TEMPLATE_STYLE_UPGRADE_ORIGIN: string;
  upgradeTemplateStylesOnLoad: (load: ConversionOnLoad) => Promise<number>;
}

// Read once before the cases, so a missing export fails each case as "not a
// function" rather than the whole file failing to load. Any other import
// failure is thrown as it is.
let upgradeModule: Partial<UpgradeModule> = {};
beforeAll(async () => {
  const path = "@collab/services/template-style-upgrade.js";
  upgradeModule = (await import(/* @vite-ignore */ path).catch((err: unknown) => {
    if (String(err).includes("Cannot find module") || String(err).includes("Failed to load url")) return {};
    throw err;
  })) as Partial<UpgradeModule>;
});

/**
 * The upgrade under test.
 * @param load - The document and what the upgrade needs.
 * @returns How many paragraphs it gave the attribute.
 */
const upgradeTemplateStylesOnLoad = (load: ConversionOnLoad): Promise<number> => (upgradeModule.upgradeTemplateStylesOnLoad as UpgradeModule["upgradeTemplateStylesOnLoad"])(load);

const NAME = "project-p/canvas-s";
const LOCALES = INTERFACE_LOCALE_CODES;
const LOCALES_DIR = resolve(import.meta.dirname, "../../../../../locales/template-styles");
const ATTR = "templateStyle";

/**
 * One locale's template style catalog.
 * @param locale - The locale.
 * @returns The catalog.
 */
function styleCatalog(locale: string): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(LOCALES_DIR, `${locale}.json`), "utf-8")) as Record<string, unknown>;
}

/**
 * One part of one style in one locale, read straight from its file.
 * @param locale - The locale.
 * @param set - The set.
 * @param style - The style.
 * @param part - The part.
 * @returns The words.
 */
function words(locale: string, set: string, style: string, part: string): string {
  const catalog = styleCatalog(locale) as { canvas: { template: { styleSet: Record<string, { style: Record<string, Record<string, string>> }> } } };
  const found = catalog.canvas.template.styleSet[set]?.style[style]?.[part];
  if (found === undefined) throw new Error(`no ${part} words for ${set}.${style} in ${locale}`);
  return found;
}

beforeAll(() => {
  // The node loader merges these into each locale's catalog; collab calls it at boot (design 4.4).
  for (const locale of LOCALES) setLocaleMessages(locale, styleCatalog(locale));
  setLocale("en");
});

afterAll(() => {
  resetLocales();
});

const docs: Y.Doc[] = [];

afterEach(() => {
  for (const doc of docs.splice(0)) doc.destroy();
});

/** One block of a prompt: a paragraph's words and its attributes, or a note. */
interface Block {
  text: string;
  attrs?: Record<string, unknown>;
  note?: true;
}

/** One node as the test writes it: its type, its template mark and each mode's prompt. */
interface NodeSpec {
  type: string;
  templateNode?: { template: string; key: string };
  prompts: Record<string, Block[]>;
}

/**
 * A canvas document holding these nodes, each mode's prompt a fragment of
 * paragraphs the way the prompt editor stores them.
 * @param nodes - Node id to its spec.
 * @returns The document.
 */
function canvasDoc(nodes: Record<string, NodeSpec>): Y.Doc {
  const doc = new Y.Doc();
  docs.push(doc);
  doc.transact(() => {
    for (const [id, spec] of Object.entries(nodes)) {
      const node = new Y.Map<unknown>();
      doc.getMap(CANVAS_NODES_KEY).set(id, node);
      node.set("type", spec.type);
      const data = new Y.Map<unknown>();
      node.set("data", data);
      if (spec.templateNode !== undefined) data.set("templateNode", spec.templateNode);
      const prompts = new Y.Map<unknown>();
      data.set("prompts", prompts);
      for (const [mode, blocks] of Object.entries(spec.prompts)) {
        const fragment = new Y.XmlFragment();
        prompts.set(mode, fragment);
        for (const block of blocks) {
          const element = new Y.XmlElement(block.note === true ? "promptNote" : "paragraph");
          fragment.push([element]);
          for (const [key, value] of Object.entries(block.attrs ?? {})) element.setAttribute(key, value as string);
          if (block.text !== "") element.push([new Y.XmlText(block.text)]);
        }
      }
    }
  }, "peer");
  return doc;
}

/**
 * One mode's prompt of a node, read back block by block.
 * @param doc - The document.
 * @param id - The node.
 * @param mode - The mode.
 * @returns Each block's words and its style attribute, or null where it has none.
 */
function blocksOf(doc: Y.Doc, id: string, mode: string): Array<{ text: string; style: unknown }> {
  const data = (doc.getMap(CANVAS_NODES_KEY).get(id) as Y.Map<unknown>).get("data") as Y.Map<unknown>;
  const fragment = (data.get("prompts") as Y.Map<unknown>).get(mode) as Y.XmlFragment;
  return fragment.toArray().map((block) => {
    const element = block as Y.XmlElement;
    const text = element.toArray().map((child) => (child instanceof Y.XmlText ? child.toString() : "")).join("");
    return { text, style: element.getAttribute(ATTR) ?? null };
  });
}

/**
 * A copy of a document, as the stored state or a second instance holds it.
 * @param doc - The original.
 * @returns The copy.
 */
function copyOf(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc();
  docs.push(copy);
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
}

/**
 * Upgrade a document with a lock that is always free and no stored copy.
 * @param doc - The document.
 * @returns How many paragraphs it gave the attribute.
 */
function upgrade(doc: Y.Doc): Promise<number> {
  return upgradeTemplateStylesOnLoad({ documentName: NAME, document: doc, takeLock: async () => true, readStored: async () => null });
}

const STILL = words("en", "film-styles", "impasto-oil", "still");
const STILL_IDENTITY = { template: "film-style-still", set: "film-styles", style: "impasto-oil", part: "still" };
/** The record the upgrade writes on the English still words: the identity and those words. */
const STILL_RECORD = { ...STILL_IDENTITY, words: STILL };

describe("upgradeTemplateStylesOnLoad", () => {
  it("gives the style paragraph of a prompt its attribute, leaving every other block and every word as it was", async () => {
    const doc = canvasDoc({
      a: { type: "image", prompts: { i2i: [{ text: "Add a picture first.", note: true }, { text: "Redraw the cat on a harbour." }, { text: STILL }] } },
    });
    expect(await upgrade(doc)).toBe(1);
    expect(blocksOf(doc, "a", "i2i")).toEqual([
      { text: "Add a picture first.", style: null },
      { text: "Redraw the cat on a harbour.", style: null },
      { text: STILL, style: STILL_RECORD },
    ]);
  });

  it("finds the style paragraph with the user's words written after it", async () => {
    const doc = canvasDoc({ a: { type: "image", prompts: { i2i: [{ text: "Redraw the cat." }, { text: STILL }, { text: "Make the sky green." }] } } });
    expect(await upgrade(doc)).toBe(1);
    expect(blocksOf(doc, "a", "i2i").map((block) => block.style)).toEqual([null, STILL_RECORD, null]);
  });

  it("gives the attribute to the first matching paragraph from the end only", async () => {
    const other = words("en", "film-styles", "gothic-charcoal", "still");
    const doc = canvasDoc({ a: { type: "image", prompts: { i2i: [{ text: STILL }, { text: "Then this." }, { text: other }] } } });
    expect(await upgrade(doc)).toBe(1);
    expect(blocksOf(doc, "a", "i2i").map((block) => block.style)).toEqual([
      null,
      null,
      { template: "film-style-still", set: "film-styles", style: "gothic-charcoal", part: "still", words: other },
    ]);
  });

  it("upgrades every mode's prompt of a node on its own, in whatever language its words are", async () => {
    const accent = words("zh-CN", "impact-accents", "white-flash", "accent");
    const still = words("ja", "film-styles", "silent-film-bw", "still");
    const doc = canvasDoc({
      v: {
        type: "video",
        prompts: {
          i2v: [{ text: "A shot." }, { text: still }],
          t2v: [{ text: "A fight." }, { text: accent }],
          multi_shot: [{ text: "Nothing styled here." }],
        },
      },
    });
    expect(await upgrade(doc)).toBe(2);
    expect(blocksOf(doc, "v", "i2v").at(-1)).toEqual({ text: still, style: { template: "film-style-still", set: "film-styles", style: "silent-film-bw", part: "still", words: still } });
    expect(blocksOf(doc, "v", "t2v").at(-1)).toEqual({ text: accent, style: { template: "impact-frame-hit", set: "impact-accents", style: "white-flash", part: "accent", words: accent } });
    expect(blocksOf(doc, "v", "multi_shot")).toEqual([{ text: "Nothing styled here.", style: null }]);
  });

  it("leaves still words plain on a node of a template that was taken out, with or without its old record, and still reads them on a node with no mark (inner#2274)", async () => {
    const oldRecord = { template: "film-style-shot", set: "film-styles", style: "impasto-oil", part: "still", words: STILL };
    const doc = canvasDoc({
      still: { type: "image", templateNode: { template: "film-style-shot", key: "still" }, prompts: { i2i: [{ text: "Redraw it." }, { text: STILL }] } },
      recorded: { type: "image", templateNode: { template: "film-style-shot", key: "still" }, prompts: { i2i: [{ text: "Redraw it." }, { text: STILL, attrs: { [ATTR]: oldRecord } }] } },
      lone: { type: "image", prompts: { i2i: [{ text: "Redraw it." }, { text: STILL }] } },
    });
    expect(await upgrade(doc)).toBe(1);
    expect(blocksOf(doc, "still", "i2i").at(-1)?.style).toBeNull();
    expect(blocksOf(doc, "recorded", "i2i").at(-1)?.style).toEqual(oldRecord);
    expect(blocksOf(doc, "lone", "i2i").at(-1)?.style).toEqual(STILL_RECORD);
  });

  it("reads style words on a node another template marks as the anchor's they are, which a template applied there leaves marked", async () => {
    const doc = canvasDoc({
      scene: { type: "image", templateNode: { template: "anime-scene", key: "scene" }, prompts: { i2i: [{ text: "Redraw it." }, { text: STILL }] } },
    });
    expect(await upgrade(doc)).toBe(1);
    expect(blocksOf(doc, "scene", "i2i").at(-1)?.style).toEqual(STILL_RECORD);
  });

  it("upgrades a mode whose only attribute names no style a template node takes, as the editor reads it", async () => {
    const doc = canvasDoc({
      a: { type: "image", prompts: { i2i: [{ text: "Redraw it.", attrs: { [ATTR]: { ...STILL_RECORD, style: "no-such-style" } } }, { text: STILL }] } },
    });
    expect(await upgrade(doc)).toBe(1);
    expect(blocksOf(doc, "a", "i2i").at(-1)?.style).toEqual(STILL_RECORD);
  });

  it("leaves a mode's prompt alone once it holds an attributed paragraph, even one typed over", async () => {
    const edited = STILL_RECORD;
    const doc = canvasDoc({
      a: { type: "image", prompts: { i2i: [{ text: `${STILL} Brighter.`, attrs: { [ATTR]: edited } }, { text: STILL }] } },
    });
    const takeLock = vi.fn(async () => true);
    expect(await upgradeTemplateStylesOnLoad({ documentName: NAME, document: doc, takeLock, readStored: async () => null })).toBe(0);
    expect(blocksOf(doc, "a", "i2i")).toEqual([
      { text: `${STILL} Brighter.`, style: edited },
      { text: STILL, style: null },
    ]);
    expect(takeLock).not.toHaveBeenCalled();
  });

  it("changes nothing, and takes no lock, when no paragraph matches a style word for word", async () => {
    const doc = canvasDoc({
      a: { type: "image", prompts: { i2i: [{ text: "Redraw it." }, { text: `${STILL} Brighter.` }, { text: STILL.split(". ")[0] ?? "" }] } },
      b: { type: "audio", prompts: { t2m: [{ text: "A slow song." }] } },
    });
    const before = Y.encodeStateVector(doc);
    const takeLock = vi.fn(async () => true);
    expect(await upgradeTemplateStylesOnLoad({ documentName: NAME, document: doc, takeLock, readStored: async () => null })).toBe(0);
    expect(takeLock).not.toHaveBeenCalled();
    expect(Y.encodeStateVector(doc)).toEqual(before);
  });

  it("takes a lock of its own for the document, apart from the retired-model conversion's", async () => {
    const doc = canvasDoc({ a: { type: "image", prompts: { i2i: [{ text: STILL }] } } });
    const takeLock = vi.fn(async (_key: string) => true);
    await upgradeTemplateStylesOnLoad({ documentName: NAME, document: doc, takeLock, readStored: async () => null });
    expect(takeLock).toHaveBeenCalledTimes(1);
    const key = takeLock.mock.calls[0]?.[0] as unknown as string;
    expect(key).toMatch(/^test:collab:lock:[a-z-]+:project-p\/canvas-s$/);
    expect(key).not.toBe("test:collab:lock:retired-model-migrate:project-p/canvas-s");
  });

  it("writes in one transaction under its own origin", async () => {
    const doc = canvasDoc({
      a: { type: "image", prompts: { i2i: [{ text: STILL }] } },
      b: { type: "audio", prompts: { t2m: [{ text: words("ko", "film-styles", "rubber-hose", "still") }] } },
    });
    const origins: unknown[] = [];
    doc.on("afterTransaction", (tr: Y.Transaction) => origins.push(tr.origin));
    expect(await upgrade(doc)).toBe(2);
    expect(origins).toEqual([upgradeModule.TEMPLATE_STYLE_UPGRADE_ORIGIN]);
    expect(typeof upgradeModule.TEMPLATE_STYLE_UPGRADE_ORIGIN).toBe("string");
  });

  it("reads the stored document again under the lock, so an upgrade another instance stored is not done twice", async () => {
    const doc = canvasDoc({ a: { type: "image", prompts: { i2i: [{ text: STILL }] } } });
    const stored = copyOf(doc);
    expect(await upgrade(stored)).toBe(1);
    const converted = await upgradeTemplateStylesOnLoad({
      documentName: NAME,
      document: doc,
      takeLock: async () => true,
      readStored: async () => Y.encodeStateAsUpdate(stored),
    });
    expect(converted).toBe(0);
    expect(blocksOf(doc, "a", "i2i")).toEqual([{ text: STILL, style: STILL_RECORD }]);
  });

  it("skips a load inside the lock period and upgrades on a load after it, the lock never released", async () => {
    // A lock like `SET key value PX ms NX`: taken when free or lapsed, held until it lapses.
    let now = 0;
    const LOCK_MS = 300_000;
    const held = new Map<string, number>();
    const takeLock = async (key: string): Promise<boolean> => {
      const until = held.get(key);
      if (until !== undefined && until > now) return false;
      held.set(key, now + LOCK_MS);
      return true;
    };
    const doc = canvasDoc({ a: { type: "image", prompts: { i2i: [{ text: "Redraw it." }, { text: STILL }] } } });
    const load = (): Promise<number> => upgradeTemplateStylesOnLoad({ documentName: NAME, document: doc, takeLock, readStored: async () => null });
    expect(await load()).toBe(1);
    // An old page edits the prompt and drops the attribute it does not know.
    const fragment = ((((doc.getMap(CANVAS_NODES_KEY).get("a") as Y.Map<unknown>).get("data") as Y.Map<unknown>).get("prompts") as Y.Map<unknown>).get("i2i")) as Y.XmlFragment;
    doc.transact(() => (fragment.get(1) as Y.XmlElement).removeAttribute(ATTR), "old-page");
    now += LOCK_MS - 1;
    expect(await load()).toBe(0);
    expect(blocksOf(doc, "a", "i2i").at(-1)?.style).toBeNull();
    now += 2;
    expect(await load()).toBe(1);
    expect(blocksOf(doc, "a", "i2i").at(-1)?.style).toEqual(STILL_RECORD);
  });

  it("skips a node whose data or prompts are not maps, and a mode whose prompt is not a fragment", async () => {
    const doc = canvasDoc({ a: { type: "image", prompts: { i2i: [{ text: STILL }] } } });
    doc.transact(() => {
      const nodes = doc.getMap(CANVAS_NODES_KEY);
      nodes.set("bad", "x");
      const nodata = new Y.Map<unknown>();
      nodes.set("nodata", nodata);
      const flat = new Y.Map<unknown>();
      nodes.set("flat", flat);
      const data = new Y.Map<unknown>();
      flat.set("data", data);
      data.set("prompts", { i2i: STILL });
      const stringly = new Y.Map<unknown>();
      nodes.set("stringly", stringly);
      const data2 = new Y.Map<unknown>();
      stringly.set("data", data2);
      const prompts = new Y.Map<unknown>();
      data2.set("prompts", prompts);
      prompts.set("i2i", STILL);
    }, "peer");
    expect(await upgrade(doc)).toBe(1);
  });
});

describe("the upgrade between two collaborators", () => {
  it("reaches the other copy, and keeps words a collaborator typed meanwhile in another paragraph", async () => {
    const server = canvasDoc({ a: { type: "image", prompts: { i2i: [{ text: "Redraw the cat." }, { text: STILL }] } } });
    const peer = copyOf(server);
    // The collaborator types into the first paragraph while collab upgrades.
    const peerFragment = ((((peer.getMap(CANVAS_NODES_KEY).get("a") as Y.Map<unknown>).get("data") as Y.Map<unknown>).get("prompts") as Y.Map<unknown>).get("i2i")) as Y.XmlFragment;
    peer.transact(() => ((peerFragment.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(15, " at dusk"), "peer-typing");
    const before = Y.encodeStateVector(server);
    expect(await upgrade(server)).toBe(1);
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(server, Y.encodeStateVector(peer)));
    Y.applyUpdate(server, Y.encodeStateAsUpdate(peer, before));
    const expected = [
      { text: "Redraw the cat. at dusk", style: null },
      { text: STILL, style: STILL_RECORD },
    ];
    expect(blocksOf(server, "a", "i2i")).toEqual(expected);
    expect(blocksOf(peer, "a", "i2i")).toEqual(expected);
  });
});

describe("the upgrade's invariants", () => {
  const style = fc.constantFrom(
    words("en", "film-styles", "impasto-oil", "still"),
    words("ja", "film-styles", "gothic-charcoal", "still"),
    words("zh-TW", "film-styles", "rubber-hose", "still"),
    words("ko", "impact-accents", "black-flash", "accent"),
  );
  const block = fc.record({
    text: fc.oneof(style, fc.string({ maxLength: 12 }), style.map((one) => `${one} More.`)),
    marked: fc.boolean(),
  });
  const prompts = fc.dictionary(fc.constantFrom("i2i", "t2i", "t2m", "t2v"), fc.array(block, { maxLength: 5 }), { noNullPrototype: true });
  const nodes = fc.dictionary(fc.constantFrom("a", "b", "c"), prompts, { noNullPrototype: true });

  it("never changes a paragraph's words, never touches a mode that held an attribute, adds at most one per mode, and a second run changes nothing", async () => {
    await fc.assert(
      fc.asyncProperty(nodes, async (spec) => {
        const doc = canvasDoc(
          Object.fromEntries(
            Object.entries(spec).map(([id, byMode]) => [
              id,
              {
                type: "image",
                prompts: Object.fromEntries(
                  Object.entries(byMode).map(([mode, blocks]) => [
                    mode,
                    blocks.map((one) => (one.marked ? { text: one.text, attrs: { [ATTR]: { ...STILL_IDENTITY, words: one.text } } } : { text: one.text })),
                  ]),
                ),
              },
            ]),
          ),
        );
        const before = Object.fromEntries(Object.entries(spec).flatMap(([id, byMode]) => Object.keys(byMode).map((mode) => [`${id}/${mode}`, blocksOf(doc, id, mode)])));
        await upgrade(doc);
        for (const [id, byMode] of Object.entries(spec)) {
          for (const mode of Object.keys(byMode)) {
            const was = before[`${id}/${mode}`] ?? [];
            const now = blocksOf(doc, id, mode);
            expect(now.map((one) => one.text)).toEqual(was.map((one) => one.text));
            if (was.some((one) => one.style !== null)) expect(now).toEqual(was);
            else expect(now.filter((one) => one.style !== null).length).toBeLessThanOrEqual(1);
          }
        }
        const settled = Y.encodeStateVector(doc);
        expect(await upgrade(doc)).toBe(0);
        expect(Y.encodeStateVector(doc)).toEqual(settled);
      }),
      { numRuns: 60 },
    );
  });
});
