// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which picked template style a paragraph of plain words is (inner#2196):
 * read by domain when an Agent proposal writes a style the old way, as plain
 * words, and by collab when it upgrades a canvas made before style paragraphs
 * carried their identity. Both read the same function, so the two never
 * disagree on what a paragraph is.
 */
import { GENERATION_TEMPLATES, templateStylePart } from "@shared/canvas/generation-templates.js";
import { templateStyleKey, type TemplateStyleIdentity } from "@shared/canvas/template-styles.js";
import { catalogVersion, messageInLoadedLocales } from "@shared/i18n/index.js";

/** Where a node stands in its template: its `templateNode` mark, or the Agent's tag. */
export interface TemplateNodePlace {
  template: string;
  key: string;
}

/** One style's part as a template node takes it, and whether that node is the template's anchor. */
interface Written extends TemplateStyleIdentity {
  key: string;
  anchor: boolean;
}

/** Every style's part in every loaded locale, by its words, for the catalogs of one version. */
let index: { version: number; byWords: Map<string, Written[]> } | undefined;

/**
 * Every styled template node's part of every style, in every loaded locale,
 * by its words: built once per catalog version, in registry order.
 * @returns The words and what each could be.
 */
function byWords(): Map<string, Written[]> {
  const version = catalogVersion();
  if (index?.version === version) return index.byWords;
  const map = new Map<string, Written[]>();
  for (const template of GENERATION_TEMPLATES) {
    for (const node of template.nodes) {
      const takes = templateStylePart(template, node.key);
      if (takes === undefined) continue;
      for (const style of takes.set.styles) {
        const written: Written = { template: template.id, set: takes.set.id, style: style.id, part: takes.part, key: node.key, anchor: node.key === template.anchor };
        for (const words of messageInLoadedLocales(templateStyleKey(takes.set.id, style.id, takes.part))) {
          map.set(words, [...(map.get(words) ?? []), written]);
        }
      }
    }
  }
  index = { version, byWords: map };
  return map;
}

/**
 * The style a paragraph's words are, word for word, in any loaded locale: as
 * the named node's part, or, for a node no template mark names (a template's
 * anchor carries none), as any styled template's anchor.
 * @param text - The paragraph's words.
 * @param placed - Where its node stands in a template; left out for a node no template mark names.
 * @returns The style's identity, or null when the words are no style's.
 */
export function matchTemplateStyle(text: string, placed?: TemplateNodePlace): TemplateStyleIdentity | null {
  if (text === "") return null;
  const found = (byWords().get(text) ?? []).find((one) => (placed === undefined ? one.anchor : one.template === placed.template && one.key === placed.key));
  return found === undefined ? null : { template: found.template, set: found.set, style: found.style, part: found.part };
}
