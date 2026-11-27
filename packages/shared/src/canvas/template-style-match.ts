// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which picked template style a paragraph of plain words is (inner#2196):
 * read by domain when an Agent proposal writes a style the old way, as plain
 * words, and by collab when it upgrades a canvas made before style paragraphs
 * carried their identity. Both read the same function, so the two never
 * disagree on what a paragraph is.
 */
import { GENERATION_TEMPLATES, type GenerationTemplate } from "@shared/canvas/generation-templates.js";
import { templateStyleKey, templateStylesOf, type TemplateStyleIdentity } from "@shared/canvas/template-styles.js";
import { messageInLoadedLocales } from "@shared/i18n/index.js";

/** Where a node stands in its template: its `templateNode` mark, or the Agent's tag. */
export interface TemplateNodePlace {
  template: string;
  key: string;
}

/** A template and the part of a style one of its nodes takes. */
interface StyledPart {
  template: GenerationTemplate;
  part: string;
}

/**
 * The parts a paragraph could be: the named node's, or, for a node no
 * template mark names (a template's anchor carries none), every styled
 * template's anchor.
 * @param placed - Where the node stands, if known.
 * @returns The candidates.
 */
function candidates(placed: TemplateNodePlace | undefined): StyledPart[] {
  const templates = placed === undefined ? GENERATION_TEMPLATES : GENERATION_TEMPLATES.filter((one) => one.id === placed.template);
  return templates.flatMap((template) => {
    const node = template.nodes.find((one) => one.key === (placed?.key ?? template.anchor));
    return node?.role === "generate" && node.styleWords !== undefined && template.styles !== undefined ? [{ template, part: node.styleWords }] : [];
  });
}

/**
 * The style a paragraph's words are, word for word, in any loaded locale.
 * @param text - The paragraph's words.
 * @param placed - Where its node stands in a template; left out for a node no template mark names.
 * @returns The style's identity, or null when the words are no style's.
 */
export function matchTemplateStyle(text: string, placed?: TemplateNodePlace): TemplateStyleIdentity | null {
  if (text === "") return null;
  for (const { template, part } of candidates(placed)) {
    const set = templateStylesOf(template);
    if (set === undefined) continue;
    const style = set.styles.find((one) => messageInLoadedLocales(templateStyleKey(set.id, one.id, part)).includes(text));
    if (style !== undefined) return { template: template.id, set: set.id, style: style.id, part };
  }
  return null;
}
