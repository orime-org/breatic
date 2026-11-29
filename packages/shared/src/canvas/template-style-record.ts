// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The record a prompt paragraph keeps of the template style it holds
 * (inner#2196): which template, set, style and part, and the words it was
 * written with. It lives in the paragraph's `templateStyle` attribute, written
 * by the template menu, an Agent proposal, a change of style and collab's
 * load-time upgrade, and read on every use: a value of any other shape reads
 * as no record. Whether the user edited the style is read from the paragraph's
 * words against `words`, never stored.
 */
import { GENERATION_TEMPLATES, templateStylePart } from "@shared/canvas/generation-templates.js";
import type { TemplateStyleIdentity } from "@shared/canvas/template-styles.js";

/** The paragraph attribute the record lives in. */
export const TEMPLATE_STYLE_ATTR = "templateStyle";

/** A paragraph's style record. */
export interface TemplateStyleRecord extends TemplateStyleIdentity {
  /** The words the style paragraph was written with, in the language it was written in. */
  words: string;
}

/**
 * A stored value read as a style record, checked against the registry.
 * @param value - The attribute's value.
 * @returns The record, or null when the value names no style a template node takes.
 * @throws {never} Never.
 */
export function readTemplateStyle(value: unknown): TemplateStyleRecord | null {
  if (value === null || typeof value !== "object") return null;
  const { template, set, style, part, words } = value as Record<string, unknown>;
  if (typeof template !== "string" || typeof set !== "string" || typeof style !== "string" || typeof part !== "string" || typeof words !== "string") return null;
  const found = GENERATION_TEMPLATES.find((one) => one.id === template);
  if (found === undefined) return null;
  const takes = found.nodes.map((node) => templateStylePart(found, node.key)).find((one) => one?.part === part);
  if (takes === undefined || takes.set.id !== set || !takes.set.styles.some((one) => one.id === style)) return null;
  return { template, set, style, part, words };
}

/**
 * A stored paragraph's words, when it holds nothing but words: a Yjs element
 * read through the methods it has, as {@link templateStyleOf} reads one.
 * @param block - A child of a prompt fragment.
 * @returns Its words, or null when it holds a mention or anything else besides words.
 * @throws {never} Never.
 */
export function storedParagraphWords(block: unknown): string | null {
  const element = block as { toArray?: unknown } | null;
  if (typeof element?.toArray !== "function") return null;
  let words = "";
  for (const child of (element as { toArray: () => unknown[] }).toArray()) {
    const text = child as { toDelta?: unknown } | null;
    if (typeof text?.toDelta !== "function") return null;
    for (const op of (text as { toDelta: () => { insert: unknown }[] }).toDelta()) {
      if (typeof op.insert !== "string") return null;
      words += op.insert;
    }
  }
  return words;
}

/**
 * Whether a style paragraph's words are no longer the ones it was written with.
 * @param record - The paragraph's record.
 * @param text - The paragraph's words, or null when it holds more than words (a reference).
 * @returns True once they differ.
 * @throws {never} Never.
 */
export function templateStyleEdited(record: TemplateStyleRecord, text: string | null): boolean {
  return text !== record.words;
}

/**
 * The record a stored block holds: a Yjs element's attribute read as a record.
 * @param block - A child of a prompt fragment.
 * @returns The record, or null for a block that holds none or not one element.
 * @throws {never} Never.
 */
export function templateStyleOf(block: unknown): TemplateStyleRecord | null {
  const element = block as { getAttribute?: unknown } | null;
  return typeof element?.getAttribute === "function" ? readTemplateStyle((element as { getAttribute: (name: string) => unknown }).getAttribute(TEMPLATE_STYLE_ATTR)) : null;
}

/**
 * Writes a picked style's record on a stored paragraph. The attribute holds
 * the record as an object, which Yjs's string-typed attribute signature does
 * not name.
 * @param element - A Yjs paragraph element.
 * @param element.setAttribute - Its attribute writer.
 * @param identity - The style's identity.
 * @param words - The words the paragraph is written with.
 * @throws {never} Never.
 */
export function setTemplateStyle(element: { setAttribute: (name: string, value: string) => void }, identity: TemplateStyleIdentity, words: string): void {
  const record: TemplateStyleRecord = { ...identity, words };
  element.setAttribute(TEMPLATE_STYLE_ATTR, record as unknown as string);
}
