// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The record a prompt paragraph keeps of the template style it holds
 * (inner#2196): which template, set, style and part, and whether the user has
 * changed its words since. It lives in the paragraph's `templateStyle`
 * attribute, written by the template menu, an Agent proposal and collab's
 * load-time upgrade, and read on every use: a value of any other shape reads
 * as no record.
 */
import { GENERATION_TEMPLATES, templateStylePart } from "@shared/canvas/generation-templates.js";
import type { TemplateStyleIdentity } from "@shared/canvas/template-styles.js";

/** The paragraph attribute the record lives in. */
export const TEMPLATE_STYLE_ATTR = "templateStyle";

/** A paragraph's style record. */
export interface TemplateStyleRecord extends TemplateStyleIdentity {
  /** Whether the user has changed the style's words since it was picked. */
  edited: boolean;
}

/**
 * A stored value read as a style record, checked against the registry.
 * @param value - The attribute's value.
 * @returns The record, or null when the value names no style a template node takes.
 * @throws {never} Never.
 */
export function readTemplateStyle(value: unknown): TemplateStyleRecord | null {
  if (value === null || typeof value !== "object") return null;
  const { template, set, style, part, edited } = value as Record<string, unknown>;
  if (typeof template !== "string" || typeof set !== "string" || typeof style !== "string" || typeof part !== "string" || typeof edited !== "boolean") return null;
  const found = GENERATION_TEMPLATES.find((one) => one.id === template);
  if (found === undefined) return null;
  const takes = found.nodes.map((node) => templateStylePart(found, node.key)).find((one) => one?.part === part);
  if (takes === undefined || takes.set.id !== set || !takes.set.styles.some((one) => one.id === style)) return null;
  return { template, set, style, part, edited };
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
 * Writes a picked style's record on a stored paragraph, unedited. The
 * attribute holds the record as an object, which Yjs's string-typed attribute
 * signature does not name.
 * @param element - A Yjs paragraph element.
 * @param element.setAttribute - Its attribute writer.
 * @param identity - The style's identity.
 * @throws {never} Never.
 */
export function setTemplateStyle(element: { setAttribute: (name: string, value: string) => void }, identity: TemplateStyleIdentity): void {
  element.setAttribute(TEMPLATE_STYLE_ATTR, styleRecord(identity) as unknown as string);
}

/**
 * The record a picked style is written with: its identity, its words untouched.
 * @param identity - The style's identity.
 * @returns The record.
 * @throws {never} Never.
 */
export function styleRecord(identity: TemplateStyleIdentity): TemplateStyleRecord {
  return { ...identity, edited: false };
}
