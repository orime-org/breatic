// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A proposed node's style paragraph (inner#2196 design 4.3): the agent writes
 * `{ style: <id>, text }` as the last paragraph of a styled template node's
 * prompt, and domain hands it out with the style's full identity and the one
 * line break older pages lay it out by. A style the agent wrote the old way,
 * as plain words, is handed out the same way when the words are one style's
 * part word for word, read by the same matcher collab upgrades old canvases
 * with.
 */
import type { z } from "zod";

import { matchTemplateStyle, promptLines, templateStylePart, type ProposalNode, type PromptSegment } from "@breatic/shared";

import type { inputSchema } from "@domain/agent/tools/proposal-input.js";
import { refuse, type Refusal } from "@domain/agent/tools/proposal-refusals.js";
import type { TemplatePlace } from "@domain/agent/tools/template-expansion.js";

/** A node as the model sent it, its template tag taken off. */
export type SentPlainNode = Omit<z.infer<typeof inputSchema>["nodes"][number], "template">;

/** One prompt segment as the model may send it. */
type SentSegment = NonNullable<SentPlainNode["prompt"]>[number];

/** The style segment the model writes. */
type SentStyle = Extract<SentSegment, { style: string }>;

/**
 * Whether a segment is the style segment the model writes.
 * @param segment - The segment.
 * @returns True for `{ style, text }`.
 */
function isStyle(segment: SentSegment): segment is SentStyle {
  return "style" in segment;
}

/**
 * The template node a place names, when it is one of a template's own nodes.
 * @param place - Where the node stands, if anywhere.
 * @returns The template and key, or undefined for no template or an input.
 */
function ownPlace(place: TemplatePlace | undefined): { template: Extract<TemplatePlace, { key: string }>["template"]; key: string } | undefined {
  return place === undefined || "input" in place ? undefined : { template: place.template, key: place.key };
}

/**
 * A prompt whose last paragraph is one style's words for the node, word for
 * word, with that paragraph handed out as a style segment.
 * @param prompt - The prompt, holding no style segment.
 * @param place - Where the node stands in its template.
 * @param place.template - The template.
 * @param place.template.id - Its id.
 * @param place.key - The node's key.
 * @returns The prompt, its last paragraph turned into a style segment when it is one.
 */
function plainStyleRead(prompt: readonly PromptSegment[], place: { template: { id: string }; key: string }): PromptSegment[] {
  const lines = promptLines(prompt);
  const last = lines.at(-1);
  const tail = prompt.at(-1);
  if (lines.length < 2 || last?.length !== 1 || tail === undefined || tail.text === undefined || tail.slot !== undefined) return [...prompt];
  const words = last[0]?.text ?? "";
  if (!tail.text.endsWith(`\n${words}`)) return [...prompt];
  const style = matchTemplateStyle(words, { template: place.template.id, key: place.key });
  if (style === null) return [...prompt];
  const head = tail.text.slice(0, tail.text.length - words.length - 1);
  return [...prompt.slice(0, -1), ...(head === "" ? [] : [{ text: head }]), { style, text: `\n${words}` }];
}

/**
 * A node's prompt with its style paragraph settled: the agent's style segment
 * checked and given its full identity, or plain words that are one style's
 * read as that style.
 * @param node - The node as the model sent it, its tag taken off.
 * @param place - Where it stands in the template its tag names, if any.
 * @returns The node as the rest of the check reads it, or why its style segment does not stand.
 * @throws {never} Never.
 */
export function settleStyle(node: SentPlainNode, place: TemplatePlace | undefined): { ok: true; node: ProposalNode } | Refusal {
  const named = `"${node.name}"`;
  for (const [form, runs] of [
    ["shot", node.shots?.map((shot) => shot.prompt)],
    ["line", node.lines?.map((line) => line.prompt)],
  ] as const) {
    if (runs?.some((run) => run.some(isStyle))) {
      return refuse("style-outside-prompt", `${named} writes a style segment in a ${form}. A style segment goes only in the node's prompt, as its last paragraph.`);
    }
  }
  const prompt = node.prompt ?? [];
  const styles = prompt.filter(isStyle);
  const own = ownPlace(place);
  const rest = node as ProposalNode;
  if (styles.length === 0) {
    return { ok: true, node: own === undefined || node.prompt === undefined ? rest : { ...rest, prompt: plainStyleRead(node.prompt as PromptSegment[], own) } };
  }
  if (place !== undefined && "input" in place) {
    return refuse("style-untemplated", `${named} is template "${place.template.id}"'s input "${place.input}", which picks no style, and writes a style segment.`);
  }
  if (own === undefined) {
    return refuse("style-untemplated", `${named} writes a style segment and names no template. Only a node of a template that picks a style takes one.`);
  }
  const takes = templateStylePart(own.template, own.key);
  if (takes === undefined) {
    return refuse("style-untemplated", `${named} is template "${own.template.id}"'s "${own.key}", which picks no style, and writes a style segment.`);
  }
  if (styles.length > 1) {
    return refuse("style-repeated", `${named} writes ${String(styles.length)} style segments. A prompt takes one style, once.`);
  }
  const [style] = styles as [SentStyle];
  if (!isStyle(prompt.at(-1) as SentSegment)) {
    return refuse("style-not-last", `${named} writes words after its style segment. The style segment is the prompt's last paragraph.`);
  }
  if (style.text.includes("\n")) {
    return refuse("style-line-break", `${named}'s style segment holds a line break. A style is one paragraph, with no line break in its words.`);
  }
  const { set, part } = takes;
  if (!set.styles.some((one) => one.id === style.style)) {
    return refuse("style-not-in-set", `${named} names style "${style.style}", which set "${set.id}" of template "${own.template.id}" does not hold.`);
  }
  const identity = { template: own.template.id, set: set.id, style: style.style, part };
  return {
    ok: true,
    node: { ...rest, prompt: prompt.map((segment): PromptSegment => (isStyle(segment) ? { style: identity, text: `\n${segment.text}` } : (segment as PromptSegment))) },
  };
}
