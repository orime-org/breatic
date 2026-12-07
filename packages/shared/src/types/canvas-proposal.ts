// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The shape of a proposed group of canvas nodes (#229).
 *
 * The model sends one of these through the propose tool; the card in the chat
 * column draws it, and the canvas places it. Three readers, so the shape lives
 * here rather than in any one of them -- the check that decides whether a
 * proposal holds together stays on the backend, because only it can read the
 * model catalog.
 */

import { ESTIMATE_BOUNDS } from "@shared/pricing/prepare.js";
import { z } from "zod";

import { t, tInEveryLocale } from "@shared/i18n/index.js";
import { isGenerationNodeType, type GenerationNodeType } from "@shared/types/model-catalog.js";
import type { TemplateStyleIdentity } from "@shared/canvas/template-styles.js";
import { readGenerationSchema } from "@shared/types/read-canvas.js";
import { PANEL_EDITOR_PARAM } from "@shared/types/generate-panel.js";

/**
 * What a marked spot in the prompt asks of the user (inner#977): `asset`
 * names something to @ by hand, `tweak` words to fill in, and `note` how to
 * operate the panel -- shown to the user and never sent to the model.
 */
export type SlotKind = NonNullable<PromptSegment["slot"]>["kind"];

/**
 * One stretch of the prompt: plain words, a place the user acts on, or an
 * @ of another node in the proposal by its index (inner#1315), which lands as
 * the same mention the user would insert by hand.
 */
const promptSegmentSchema = z.union([
  /**
   * A picked template style's paragraph (inner#2196), as domain hands it out:
   * which style it is, and its words after one line break, the form an older
   * page lays out as a paragraph of its own once it drops the key it does not
   * know.
   */
  z.object({
    style: z.object({ template: z.string(), set: z.string(), style: z.string(), part: z.string() }),
    text: z.string(),
    slot: z.undefined().optional(),
    ref: z.undefined().optional(),
  }),
  z.object({ text: z.string(), style: z.undefined().optional(), slot: z.undefined().optional(), ref: z.undefined().optional() }),
  z.object({
    text: z.undefined().optional(),
    style: z.undefined().optional(),
    ref: z.undefined().optional(),
    slot: z.union([
      z.object({ kind: z.enum(["asset", "tweak"]), label: z.string(), note: z.string() }),
      z.object({ kind: z.literal("note"), label: z.string(), note: z.undefined().optional() }),
    ]),
  }),
  z.object({
    ref: z.number().int().nonnegative(),
    /**
     * The ref is to a template input the user may leave empty (inner#1811,
     * CAP-9): it lands as a mention marked optional, and the panel leaves out
     * its paragraph while the node it names holds nothing.
     */
    optional: z.literal(true).optional(),
    text: z.undefined().optional(),
    style: z.undefined().optional(),
    slot: z.undefined().optional(),
  }),
]);

/** One stretch of the prompt, as {@link promptSegmentSchema} describes it. */
export type PromptSegment = z.infer<typeof promptSegmentSchema>;

/**
 * A style paragraph's words without the one line break domain puts in front
 * of them for older pages.
 * @param text - The segment's text.
 * @returns The words.
 * @throws {never} Never.
 */
function styleParagraphWords(text: string): string {
  return text.startsWith("\n") ? text.slice(1) : text;
}

/**
 * A style paragraph as a prompt segment, its words behind the one line break
 * {@link styleParagraphWords} reads past.
 * @param style - The style's identity.
 * @param words - The paragraph's words.
 * @returns The segment.
 * @throws {never} Never.
 */
export function styleSegment(style: TemplateStyleIdentity, words: string): PromptSegment {
  return { style, text: `\n${words}` };
}

/** The brackets and symbol each kind wears where it is written as words. */
const MARK_FORM: Readonly<Record<SlotKind, { open: string; symbol: string; close: string }>> = {
  asset: { open: "[", symbol: "📎", close: "]" },
  tweak: { open: "{", symbol: "✏️", close: "}" },
  note: { open: "(", symbol: "💡", close: ")" },
};

/**
 * A mark as words: the bracket, symbol and label of its kind, the label of a
 * reference wrapped in the words asking the user to @ it. A template's
 * locale prompt writes marks this way, and so does the prompt handed to the
 * agent; {@link markedSegments} reads them back.
 * @param slot - The spot the user acts on.
 * @returns The bracketed text.
 * @throws {never} Never.
 */
export function writtenMark(slot: NonNullable<PromptSegment["slot"]>): string {
  const { open, symbol, close } = MARK_FORM[slot.kind];
  const words = slot.kind === "asset" ? t("canvas.promptMark.reference", { label: slot.label }) : slot.label;
  return `${open}${symbol} ${words}${close}`;
}

/**
 * What one marked spot puts in the prompt text.
 *
 * Written here because two sides need the same answer: the canvas writes this
 * into the box, and the check that decides whether a proposal holds together
 * counts it against the model's input cap. Spelled out twice, a proposal could
 * pass a count of one shape and land as another.
 *
 * A note puts nothing in the text: it lands as a block of its own that is
 * left out of what the model receives.
 * @param slot - The spot the user acts on.
 * @returns The bracketed text, as the user will see it.
 * @throws {never} Never.
 */
export function markText(slot: NonNullable<PromptSegment["slot"]>): string {
  return slot.kind === "note" ? "" : writtenMark(slot);
}

/**
 * A prompt's lines as the box lays them out: a line break in words or in a
 * mark's text starts the next line, a ref stays in the line it is written
 * in, and a note is left out (it lands above the words). The canvas writes
 * the box from these lines and the proposal check judges paragraphs by them
 * (inner#1811), so the two cannot split a prompt differently.
 * @param segments - The prompt as the model or a template wrote it.
 * @returns Each line's words and refs, a mark's text as words.
 * @throws {never} Never.
 */
export function promptLines(segments: readonly PromptSegment[]): PromptSegment[][] {
  const lines: PromptSegment[][] = [[]];
  for (const segment of segments) {
    if (segment.slot?.kind === "note") continue;
    if (segment.ref !== undefined) {
      lines[lines.length - 1]?.push(segment);
      continue;
    }
    if (segment.style !== undefined) {
      // A style is a paragraph of its own (inner#2196), whatever its words hold.
      const line: PromptSegment[] = [{ style: segment.style, text: styleParagraphWords(segment.text) }];
      if (lines[lines.length - 1]?.length === 0) lines[lines.length - 1] = line;
      else lines.push(line);
      continue;
    }
    const [first = "", ...rest] = (segment.slot === undefined ? segment.text : markText(segment.slot)).split("\n");
    lines[lines.length - 1]?.push({ text: first });
    for (const next of rest) lines.push([{ text: next }]);
  }
  return lines;
}

/**
 * Whether a mark written as words reads back as the same mark: a label
 * holding the bracket that closes its kind would read back cut short, and one
 * holding a line break is split across two paragraphs by the box.
 * @param slot - The spot the user acts on.
 * @returns True when {@link markedSegments} gives the same kind and label back.
 * @throws {never} Never.
 */
export function markReadsBack(slot: NonNullable<PromptSegment["slot"]>): boolean {
  const [only, ...rest] = markedSegments(writtenMark(slot));
  return !slot.label.includes("\n") && rest.length === 0 && only?.slot?.kind === slot.kind && only.slot.label === slot.label;
}

/** The kinds in the order {@link MARK_PATTERN} lists them, one capture group each. */
const MARK_KINDS = Object.keys(MARK_FORM) as SlotKind[];

/**
 * A mark as a template's locale prompt writes it, its label captured in the
 * group of its kind: the symbol picks the kind, so brackets the user types
 * stay words.
 */
const MARK_PATTERN = new RegExp(
  MARK_KINDS.map((kind) => {
    const { open, symbol, close } = MARK_FORM[kind];
    return `\\${open}${symbol} ([^\\${close}]+)\\${close}`;
  }).join("|"),
  "gu",
);

/**
 * A reference mark's label with the words {@link markText} asks the user
 * with taken back off. Tried in every language, since the box may have been
 * filled in another one than the language reading it now.
 * @param label - What sits between `[📎 ` and `]`.
 * @returns The label alone.
 * @throws {never} Never.
 */
function bareReferenceLabel(label: string): string {
  for (const wording of tInEveryLocale("canvas.promptMark.reference", { label: "\u0000" })) {
    const [before = "", after = ""] = wording.split("\u0000");
    if (label.length > before.length + after.length && label.startsWith(before) && label.endsWith(after)) {
      return label.slice(before.length, label.length - after.length);
    }
  }
  return label;
}

/** The mark a slot segment stands for. */
type MarkSlot = NonNullable<PromptSegment["slot"]>;

/** A mark typed into words: the mark it stands for, how it is written there and where. */
export interface TypedMark {
  readonly slot: MarkSlot;
  readonly text: string;
  /** Where in the words the mark starts. */
  readonly at: number;
}

/**
 * The marks a stretch of words types out, each read once: the mark it stands
 * for, the label doubling as the card's line where the kind has one, and the
 * mark as it is written there.
 * @param text - The words.
 * @returns Each typed mark, in order.
 * @throws {never} Never.
 */
export function marksTypedIn(text: string): TypedMark[] {
  return [...text.matchAll(MARK_PATTERN)].map((match) => {
    const group = match.findIndex((captured, i) => i > 0 && captured !== undefined);
    const kind = MARK_KINDS[group - 1] ?? "tweak";
    const read = match[group] ?? "";
    const label = kind === "asset" ? bareReferenceLabel(read) : read;
    return { slot: kind === "note" ? { kind, label } : { kind, label, note: label }, text: match[0], at: match.index };
  });
}

/**
 * Read a prompt into segments: each `[📎 …]`, `{✏️ …}` and `(💡 …)` becomes
 * the mark it stands for. The inverse of {@link writtenMark}: a template's
 * locale prompt and a prompt copied out of a box read back to the same label.
 * @param text - The prompt as a locale file or a box writes it.
 * @returns Its segments.
 * @throws {never} Never.
 */
export function markedSegments(text: string): PromptSegment[] {
  const segments: PromptSegment[] = [];
  let at = 0;
  for (const mark of marksTypedIn(text)) {
    if (mark.at > at) segments.push({ text: text.slice(at, mark.at) });
    segments.push({ slot: mark.slot });
    at = mark.at + mark.text.length;
  }
  if (at < text.length) segments.push({ text: text.slice(at) });
  return segments;
}

/**
 * The prompt as the panel will read it back, marks and all.
 *
 * Projected the way the canvas writes it and the editor gives it back: a line
 * break in a proposed stretch of text starts a new block, and the editor puts
 * two between blocks. Counted any other way, a proposal sits inside the
 * model's input cap here and past it by the time the user presses Generate.
 * @param segments - The proposed prompt.
 * @param refWords - What an @ of the node at an index sends, as the panel
 *   serialises it.
 * @returns The text the panel will measure.
 * @throws {never} Never.
 */
export function promptTextOf(
  segments: readonly PromptSegment[],
  refWords: (ref: number) => string,
): string {
  return segments
    .map((s, i) => {
      if (s.slot) return markText(s.slot);
      if (s.ref !== undefined) return refWords(s.ref);
      if (s.style !== undefined) return `${i === 0 ? "" : "\n\n"}${styleParagraphWords(s.text)}`;
      return s.text.replace(/\n/g, "\n\n");
    })
    .join("");
}

/**
 * The same words as they go into a text node's body.
 *
 * Apart from `promptTextOf` by one substitution, and it has to be: that one
 * answers "how much will the prompt box hold once the editor has been through
 * it", and an editor puts two line breaks between blocks. A text node's body
 * cuts its own blocks on single breaks, so doubling them there turns a note
 * with three breaks in it into six loose lines.
 *
 * The marks stay in the words either way -- a place the user rewrites is
 * bracketed in the body exactly as it is in a prompt.
 * @param segments - The proposed words.
 * @returns The text to write into the body.
 * @throws {never} Never.
 */
export function promptPlainText(segments: readonly PromptSegment[]): string {
  return segments.map((s) => (s.slot ? markText(s.slot) : (s.text ?? ""))).join("");
}

/**
 * What a proposed node is, in the group the user is about to place.
 *
 * `source` stands empty for them to drop material into, `generate` waits for
 * them to press Generate, and `written` already holds the words -- the only
 * one of the three whose content is finished before anything is placed.
 */
const proposalRoleSchema = z.enum(["source", "generate", "written"]);

/** What a proposed node is, as {@link proposalRoleSchema} lists it. */
export type ProposalRole = z.infer<typeof proposalRoleSchema>;

/** Every node kind a proposal can place: the three that generate, plus text. */
const proposalNodeTypeSchema = z.union([
  z.literal("text"),
  z.custom<GenerationNodeType>((value) => typeof value === "string" && isGenerationNodeType(value)),
]);

/** Every node kind a proposal can place, as {@link proposalNodeTypeSchema} lists it. */
export type ProposalNodeType = z.infer<typeof proposalNodeTypeSchema>;

/** The numbers a material's registration holds, as a node keeps them. */
const materialMediaSchema = z.object({
  coverUrl: z.string().nullable(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  duration: z.number().nullable(),
  mimeType: z.string().nullable(),
  size: z.number().nullable(),
});

/** One shot of a proposed multi-shot generation. */
const proposalShotSchema = z.object({
  prompt: z.array(promptSegmentSchema),
  duration: z.number(),
});

/** One shot, as {@link proposalShotSchema} describes it. */
export type ProposalShot = z.infer<typeof proposalShotSchema>;

/** One line of a proposed dialogue: who says it, from 1, and its words. */
const proposalLineSchema = z.object({
  speaker: z.number(),
  prompt: z.array(promptSegmentSchema),
});

/** One line, as {@link proposalLineSchema} describes it. */
export type ProposalLine = z.infer<typeof proposalLineSchema>;

/** An existing node's fields as the agent read them, as a proposal on it carries them. */
const proposalBeforeSchema = z.object({
  name: z.string().optional(),
  content: z.string().optional(),
  text: z.string().optional(),
  generation: readGenerationSchema.partial().optional(),
});

/** An existing node's fields as read, as {@link proposalBeforeSchema} describes them. */
export type ProposalBefore = z.infer<typeof proposalBeforeSchema>;

/** One node of a proposal, before anything is placed. */
const proposalNodeSchema = z.object({
  role: proposalRoleSchema,
  type: proposalNodeTypeSchema,
  name: z.string(),
  /**
   * The user's material a source node lands holding: an address in our
   * storage. A source node without it lands empty for the user to fill.
   */
  material: z.string().optional(),
  /**
   * What the check read off the material's registration, so the node lands
   * with the numbers an upload would have given it. Written by the check,
   * never by the model.
   */
  materialMedia: materialMediaSchema.optional(),
  /**
   * The slots of a generation filled straight from material nodes: slot param
   * name to the indices of the source nodes that fill it. The slot takes a
   * snapshot of each, the way a pick in the panel does, and no edge is drawn.
   */
  fills: z.record(z.string(), z.array(z.number())).optional(),
  mode: z.string().optional(),
  model: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  prompt: z.array(promptSegmentSchema).optional(),
  /**
   * The shots of a multi-shot generation, each with its own prompt and whole
   * seconds; given only where the node's model takes shots in its mode, they
   * put the node on Multi-shot and stand in for the main prompt.
   */
  shots: z.array(proposalShotSchema).optional(),
  /**
   * The lines of a dialogue, each naming its speaker by number and holding
   * its words with no name in front; given on the dialogue side of a model
   * whose speakers stand in for its voice, where they stand in for the main
   * prompt (inner#1825 design 8.5).
   */
  lines: z.array(proposalLineSchema).optional(),
  /**
   * Whether the panel will draw a prompt box here, answered by the check.
   *
   * Carried on the node because the catalog is the authority, the check has
   * just read it, and a user can press Place or Run before the catalog has loaded on
   * the canvas. A model drawing no box mounts no editor, so the canvas writes
   * nothing there and the card lists the marks instead. Absent on a node that
   * generates nothing.
   */
  takesPrompt: z.boolean().optional(),
  /**
   * How many results the generation's run makes (inner#2037); the check takes
   * only the counts the node's panel offers. One when absent.
   */
  outputCount: z.number().optional(),
  /**
   * The file we host that a template's resource node lands holding: a path
   * under the hosted-resources address. Filled from the template, never by
   * the model.
   */
  resource: z.string().optional(),
  /**
   * The template node this node stands for (inner#1345): its template and key,
   * and for the guide text node the index of the anchor it explains; an input
   * node carries its input's key with `input`, and its instance's anchor index,
   * as does a node no template edge touches (inner#1825). Written after the template
   * check, never by the model.
   */
  templateNode: z
    .object({ template: z.string(), key: z.string(), anchor: z.number().int().nonnegative().optional(), input: z.literal(true).optional() })
    .optional(),
  /**
   * The canvas node this index stands for (inner#2039): the fields given are
   * what it changes to, the fields left out stay as they are.
   */
  existing: z.string().optional(),
  /** An existing generation run again on Run with nothing changed. */
  rerun: z.literal(true).optional(),
  /** An existing node the proposal deletes. */
  remove: z.literal(true).optional(),
  /**
   * What the check read of an existing node, for the fields the proposal
   * changes or the node as a whole when it is run again or removed: the card
   * shows it as the old value, and the press lands only while the canvas still
   * holds it. Written by the check, never by the model.
   */
  before: proposalBeforeSchema.optional(),
});

/** One node, as {@link proposalNodeSchema} describes it. */
export type ProposalNode = z.infer<typeof proposalNodeSchema>;

/**
 * A whole proposal, as the model sends it and the card reads it.
 *
 * The one description of its shape: the types are read off it, and a proposal
 * read back from storage is checked against it (inner#1499), so one stored
 * before the shape changed is known for what it is rather than placed as if it
 * were current.
 */
export const canvasProposalSchema = z.object({
  nodes: z.array(proposalNodeSchema),
  /**
   * The wiring. `into` says where the node wired in goes on the generation it
   * feeds: `"pool"` for the reference pool, the name of one of its slots, or
   * `PANEL_EDITOR_PARAM` for a song model's lyrics box.
   */
  edges: z.array(z.object({ fromIndex: z.number(), toIndex: z.number(), into: z.string().optional() })),
  modelNote: z.string().optional(),
  rationale: z.string(),
  /**
   * What to call the group these nodes land in.
   *
   * Two or more nodes arrive inside a group, and only the model knows what
   * the group is for -- it just decided. One node places no group and needs
   * no name.
   */
  groupName: z.string().optional(),
  /** The canvas the proposal's existing nodes are on (inner#2039); a proposal naming none is placed where the user picks. */
  spaceId: z.string().optional(),
  spaceName: z.string().optional(),
  /** The edges between existing nodes the proposal deletes, by the indices of their ends. */
  removeEdges: z.array(z.object({ fromIndex: z.number(), toIndex: z.number() })).optional(),
});

/** The settings of a generation an existing node's proposal can change; a change to any of them runs it again. */
export const GENERATION_SETTINGS = ["mode", "model", "params", "prompt", "shots", "lines", "outputCount", "fills"] as const;

/**
 * Whether a proposed node generates when the user presses Run (inner#2039):
 * a new generation, an existing one whose generation settings change, or one
 * marked to run again. A rename, a reference or a removal runs nothing.
 * @param node - The proposed node.
 * @returns True when Run generates it.
 * @throws {never} Never.
 */
export function runsOnRun(node: ProposalNode): boolean {
  if (node.role !== "generate" || node.remove === true) return false;
  if (node.existing === undefined) return true;
  return node.rerun === true || GENERATION_SETTINGS.some((key) => node[key] !== undefined);
}

/** A whole proposal, as {@link canvasProposalSchema} describes it. */
export type CanvasProposal = z.infer<typeof canvasProposalSchema>;

/**
 * Each run of words a node sends, kept apart: the main prompt, then each shot
 * (#2218), then each dialogue line (inner#1825 design 8.5). A mark is read
 * within one run, never across two.
 * @param node - The proposed node.
 * @returns The runs, prompt first; a node with none has none.
 * @throws {never} Never.
 */
export function proposalWordRuns(node: ProposalNode): PromptSegment[][] {
  return [
    ...(node.prompt === undefined ? [] : [node.prompt]),
    ...(node.shots ?? []).map((shot) => shot.prompt),
    ...(node.lines ?? []).map((line) => line.prompt),
  ];
}

/**
 * Every segment of a node that can carry a mark: the main prompt, then each
 * shot in turn (#2218), then each dialogue line.
 * @param node - The proposed node.
 * @returns The segments, prompt first.
 * @throws {never} Never.
 */
export function proposalMarkSegments(node: ProposalNode): PromptSegment[] {
  return proposalWordRuns(node).flat();
}

/**
 * Every place one node of a proposal feeds another: its edges, then each fill.
 *
 * A material node that fills a slot is drawn with no edge, yet it is as much
 * part of the generation it fills as one wired in, so whatever arranges the
 * nodes or groups them reads both through here.
 * @param proposal - The proposal being read.
 * @returns One pair per edge and per filled index, edges first.
 * @throws {never} Never.
 */
export function feedsOf(proposal: CanvasProposal): Array<{ fromIndex: number; toIndex: number }> {
  const fills = proposal.nodes.flatMap((node, toIndex) =>
    Object.values(node.fills ?? {}).flatMap((indices) => indices.map((fromIndex) => ({ fromIndex, toIndex }))),
  );
  return [...proposal.edges.map(({ fromIndex, toIndex }) => ({ fromIndex, toIndex })), ...fills];
}

/**
 * The edges of a proposal into one node that go into a slot: not its
 * reference pool, not its lyrics box. Recording, the card and landing read
 * the same edges, routed, so they agree on which slots a proposal replaces.
 * @param edges - The proposal's edges.
 * @param index - The node.
 * @returns Those edges, in order.
 * @throws {never} Never.
 */
export function slotEdgesInto<E extends { readonly toIndex: number; readonly into?: string }>(edges: readonly E[], index: number): Array<E & { into: string }> {
  return edges.filter((edge): edge is E & { into: string } => edge.toIndex === index && edge.into !== undefined && edge.into !== "pool" && edge.into !== PANEL_EDITOR_PARAM);
}

/** The key a template's guide text node carries; no template node may use it. */
export const TEMPLATE_GUIDE_KEY = "guide";

/**
 * A template guide text node feeding the anchor it explains, one pair per guide.
 * @param proposal - The proposal being read.
 * @returns One pair per guide whose anchor is in the proposal.
 * @throws {never} Never.
 */
function guideFeedsOf(proposal: CanvasProposal): Array<{ fromIndex: number; toIndex: number }> {
  return proposal.nodes.flatMap((node, fromIndex) => {
    const toIndex = node.templateNode?.key === TEMPLATE_GUIDE_KEY ? node.templateNode.anchor : undefined;
    return toIndex === undefined || proposal.nodes[toIndex] === undefined ? [] : [{ fromIndex, toIndex }];
  });
}

/**
 * Every place one node feeds another as far as arranging the nodes goes:
 * {@link feedsOf}, then each template guide text node into its anchor
 * (inner#1345). The guide's pair is drawn on neither the canvas nor the card;
 * it stands the guide one layer left of the anchor and in the anchor's run.
 * @param proposal - The proposal being read.
 * @returns One pair per feed, then one per guide.
 * @throws {never} Never.
 */
export function layoutFeedsOf(proposal: CanvasProposal): Array<{ fromIndex: number; toIndex: number }> {
  return [...feedsOf(proposal), ...guideFeedsOf(proposal)];
}

/**
 * How far downstream each node of a proposal sits, counting from what starts it.
 *
 * One further than the last thing that feeds it; a template guide text node
 * stands one before the anchor it explains, so the anchor is never in the
 * first column with the guide under it where the generate panel opens. Both the card's little
 * diagram and the arrangement on the canvas are drawn from this, so the depth
 * a node is at is one answer -- read twice, the two drift the first time
 * either is changed. What each does on top of it differs: the card splits its
 * chips into runs, and the canvas puts every node of one depth in one column.
 *
 * The walk is bounded by the node count rather than run to a fixed point: the
 * check refuses a ring before any of this is reached, so it settles long
 * before the bound, and a stored row that arrived some other way cannot spin.
 * @param proposal - The proposal being read.
 * @returns One depth per node, in the proposal's own order.
 * @throws {never} Never.
 */
export function layersOf(proposal: CanvasProposal): number[] {
  const depth = proposal.nodes.map(() => 0);
  const feeds = layoutFeedsOf(proposal);
  for (let pass = 0; pass < proposal.nodes.length; pass += 1) {
    let moved = false;
    for (const edge of feeds) {
      const from = depth[edge.fromIndex];
      const to = depth[edge.toIndex];
      if (from === undefined || to === undefined || to > from) continue;
      depth[edge.toIndex] = from + 1;
      moved = true;
    }
    if (!moved) break;
  }
  for (const guide of guideFeedsOf(proposal)) depth[guide.fromIndex] = Math.max(0, (depth[guide.toIndex] ?? 1) - 1);
  return depth;
}

/**
 * One generate node's estimate in a placed proposal: the node's index in the proposal and, when this deployment has a
 * price for its model, the estimate. An entry with none is a run the catalog does not price or one on the payer's own
 * key whose input description takes credits; either way the total says at least.
 */
export const proposalPriceSchema = z.object({
  index: z.number().int(),
  estimate: z.object({ credits: z.number(), bound: z.enum(ESTIMATE_BOUNDS) }).optional(),
});

/** One generate node's estimate in a placed proposal. */
export type ProposalPrice = z.infer<typeof proposalPriceSchema>;

/** What a refused proposal answers with, so the model can send a better one. */
export interface ProposalRefused {
  placed: false;
  reason: string;
}

/**
 * What the tool answers with: the proposal itself, or why it was refused. A placed one names the models the Studio's
 * payer ran on their own key when it was proposed (inner#1953), which cost no credits.
 */
export type ProposalAnswer =
  | (CanvasProposal & {
      placed: true;
      /** Models the Studio's payer runs on their own key (inner#1953). */
      onPayerKey?: string[];
      /**
       * What running each generate node costs at the params it was sent with and for the results it asks for, by
       * its index (inner#2193): the card shows their sum next to Run, and the model reads the same figures. A run on
       * the payer's own key is left out; a run the catalog does not price carries no estimate, so the total says at
       * least.
       */
      prices?: ProposalPrice[];
    })
  | ProposalRefused;
