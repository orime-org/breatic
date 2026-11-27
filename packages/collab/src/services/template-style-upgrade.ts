// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A canvas prompt's style paragraph gets back the record of which style it is
 * on load (inner#2196): a node written from a styled template before the
 * record existed, or edited on a page that drops it, holds the style's words
 * as a plain paragraph. In each mode's prompt holding no recorded paragraph,
 * the first paragraph from the end whose words are one style's part word for
 * word, in any loaded language, gets `templateStyle`. The words are judged by
 * shared's `matchTemplateStyle`, the same reading domain gives an Agent
 * proposal. A plain paragraph already reads correctly as words, so the editor
 * needs no second reading until this has run.
 */

import * as Y from "yjs";

import { env } from "@breatic/core";
import { CANVAS_NODES_KEY, matchTemplateStyle, readTemplateStyle, styleRecord, TEMPLATE_STYLE_ATTR, type TemplateNodePlace, type TemplateStyleIdentity } from "@breatic/shared";

import type { ConversionOnLoad } from "@collab/services/legacy-table-conversion.js";

/** The transaction origin of the upgrade. */
export const TEMPLATE_STYLE_UPGRADE_ORIGIN = "template-style-upgrade";

/**
 * The lock key for one document's upgrade.
 * @param documentName - The document's full name.
 * @returns The key.
 * @throws {never} Never.
 */
function upgradeLockKey(documentName: string): string {
  return `${env.ENV}:collab:lock:template-style-upgrade:${documentName}`;
}

/**
 * A paragraph's words, when it holds nothing but words.
 * @param element - The paragraph.
 * @returns Its words, or undefined when it holds a mention or anything else.
 * @throws {never} Never.
 */
function plainWords(element: Y.XmlElement): string | undefined {
  let words = "";
  for (const child of element.toArray()) {
    if (!(child instanceof Y.XmlText)) return undefined;
    for (const op of child.toDelta() as { insert: unknown }[]) {
      if (typeof op.insert !== "string") return undefined;
      words += op.insert;
    }
  }
  return words;
}

/**
 * Where a node stands in its template, read off its `templateNode` mark.
 * @param data - The node's data map.
 * @returns Its place, or undefined for a node no mark names (a template's anchor carries none).
 * @throws {never} Never.
 */
function placeOf(data: Y.Map<unknown>): TemplateNodePlace | undefined {
  const mark = data.get("templateNode") as { template?: unknown; key?: unknown } | undefined;
  return typeof mark?.template === "string" && typeof mark.key === "string" ? { template: mark.template, key: mark.key } : undefined;
}

/**
 * Each paragraph a load must record, with the style it is.
 * @param doc - A canvas document.
 * @returns The paragraphs, at most one per mode's prompt.
 * @throws {never} Never.
 */
function unrecorded(doc: Y.Doc): { element: Y.XmlElement; style: TemplateStyleIdentity }[] {
  const out: { element: Y.XmlElement; style: TemplateStyleIdentity }[] = [];
  doc.getMap(CANVAS_NODES_KEY).forEach((node) => {
    if (!(node instanceof Y.Map)) return;
    const data = node.get("data");
    if (!(data instanceof Y.Map)) return;
    const prompts = data.get("prompts");
    if (!(prompts instanceof Y.Map)) return;
    const place = placeOf(data);
    prompts.forEach((fragment) => {
      if (!(fragment instanceof Y.XmlFragment)) return;
      const paragraphs = fragment.toArray().filter((block): block is Y.XmlElement => block instanceof Y.XmlElement && block.nodeName === "paragraph");
      if (paragraphs.some((paragraph) => readTemplateStyle(paragraph.getAttribute(TEMPLATE_STYLE_ATTR)) !== null)) return;
      for (const paragraph of [...paragraphs].reverse()) {
        const words = plainWords(paragraph);
        // A node keeps the mark of the template that made it when another is applied on it, so its own
        // template is tried first and then every styled template's anchor (design 4.4).
        const style = words === undefined ? null : ((place === undefined ? null : matchTemplateStyle(words, place)) ?? matchTemplateStyle(words));
        if (style !== null) {
          out.push({ element: paragraph, style });
          return;
        }
      }
    });
  });
  return out;
}

/**
 * Records the style of every plain style paragraph of a loaded canvas document, unless another instance is doing it.
 * @param load - The document and what the upgrade needs.
 * @returns How many paragraphs this instance recorded.
 * @throws {Error} Whatever taking the lock or reading the stored document throws.
 */
export async function upgradeTemplateStylesOnLoad(load: ConversionOnLoad): Promise<number> {
  if (unrecorded(load.document).length === 0) return 0;
  if (!(await load.takeLock(upgradeLockKey(load.documentName)))) return 0;
  const stored = await load.readStored();
  if (stored !== null) Y.applyUpdate(load.document, stored, TEMPLATE_STYLE_UPGRADE_ORIGIN);
  const found = unrecorded(load.document);
  if (found.length === 0) return 0;
  load.document.transact(() => {
    for (const { element, style } of found) element.setAttribute(TEMPLATE_STYLE_ATTR, styleRecord(style) as unknown as string);
  }, TEMPLATE_STYLE_UPGRADE_ORIGIN);
  return found.length;
}
