// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Propose a wired group of nodes for the user to place (#229).
 *
 * The tool hands its input straight back: the card the user presses is
 * drawn from it, and the placing happens on the canvas. What stands between a
 * careless proposal and that card is `checkProposal`, and every rule it
 * applies is read off the live catalog -- which modes a node offers, which
 * models a mode can reach, and whether that mode needs material only the
 * user has.
 *
 * A mode that needs material is proposed with a source node for it: one
 * holding the user's material (a chat upload or a picture saved with
 * save_image), or an empty one for the user to fill.
 * Every way a node reaches a generation is read off the catalog (`waysIn`,
 * design 5.7): the reference pool, mentioned in the prompt by a ref; a slot
 * on the panel, which the user picks it into; or a song model's lyrics box,
 * which landing mentions it in. Each edge says which on `into`.
 *
 * Every character of this tool's description and its field descriptions goes
 * out with every turn of every conversation, and counts toward the request a
 * fold is sized with (`payload-size.ts`) and the window the provider checks. The descriptions carry the
 * rules a first attempt needs to take the right shape; a refusal below says
 * what is wrong, the rule it breaks and the facts of the proposal (design
 * 5.10), and the agent puts the proposal right from that.
 *
 * What this check answers is what the catalog and the product rules settle:
 * this mode exists, this model backs it, this value is one the control
 * offers, these characters fit, this line is one the canvas allows, each node
 * goes a way the model has, and the prompt carries a ref or note for each:
 * each node in the pool is @'d by a ref naming its index, and notes are
 * counted, never paired with nodes. How many nodes a shape takes,
 * what they are called and how they are wired is the agent's to decide: a
 * scene has more than one good answer, and a check that picked one of them
 * would be the rules written out in code.
 */
import { tool, type Tool } from "ai";
import { z } from "zod";

import {
  applyForcesInMode,
  canConnect,
  keyStanding,
  formatCredits,
  GENERATION_TEMPLATES,
  PANEL_EDITOR_PARAM,
  t,
  templateAnchor,
  templateStylesOf,
  templateGuideNode,
  type CanvasProposal,
  type GenerationTemplate,
  type PromptSegment,
  type ProposalAnswer,
  type ProposalNode,
  type ProposalPrice,
  readCanvasSchema,
  runsOnRun,
  type ReadCanvas,
} from "@breatic/shared";

import { PAYER_KEY_WORDS, renderPrice, type StudioToolContext } from "@domain/agent/tools/generation-models.js";
import { planExisting, type ExistingView, type StandingNode } from "@domain/agent/tools/proposal-existing.js";
import { mediaRefusalReason, upstreamRefusal } from "@domain/agent/tools/upstream-refusal.js";
import { onDialogueSide, proposalDialogueText } from "@domain/agent/tools/proposal-dialogue.js";
import { checkBlanks, checkGenerateNode, generateRunOf, takesPromptHere, type HeldSource, type KeptNode } from "@domain/agent/tools/proposal-generate-check.js";
import { checkSourceNodesFit, checkUnsentNotes, hasRing } from "@domain/agent/tools/proposal-group-checks.js";
import { inputSchema, nodesTaking, type ProposalVerdict } from "@domain/agent/tools/proposal-input.js";
import { checkMaterial, checkNodeRole, markTypedAsWords } from "@domain/agent/tools/proposal-node-checks.js";
import { fixEdges, fixGroup, nodeLabel, refuse, type NodeLabel, type Refusal } from "@domain/agent/tools/proposal-refusals.js";
import { aNode, chosenModelOf, routeEdges, spaced, waysOrNone } from "@domain/agent/tools/proposal-routing.js";
import {
  anchoredInstances,
  checkOptionalInputs,
  checkTemplateInstances,
  optionalInputRefs,
  type AnchoredInstance,
} from "@domain/agent/tools/template-consistency.js";
import { settleStyle } from "@domain/agent/tools/proposal-style.js";
import { expandAt, templatePlace, type TemplatePlace } from "@domain/agent/tools/template-expansion.js";
import { GET_GENERATION_TEMPLATE, GET_PRODUCT_GUIDE, REQUEST_SPACE_CONTENT, SAVE_IMAGE, UPLOAD_FILE } from "@domain/agent/tools/tool-names.js";
import { materialFacts, type MaterialTable } from "@domain/asset/material-facts.js";
import { estimateModelCredits, inputRefusalsFor, mediaRefusalsFor } from "@domain/model-catalog/model-catalog.js";
import type { KeyPurpose } from "@domain/provider/account-keys.service.js";
import { resolveKeys, type ResolvedKeys } from "@domain/provider/provider-keys.js";
import type { KeySet, RejectedInput } from "@breatic/provider";
import { sumEstimates, type CreditEstimate } from "@breatic/shared/pricing";

export type { MaterialFacts, MaterialTable } from "@domain/asset/material-facts.js";

/** The table for a proposal that names no material. */
const NO_MATERIAL: MaterialTable = new Map();

/** A proposal that names no node already on the canvas. */
const NO_EXISTING: ExistingView = {
  kept: new Map(),
  removed: new Set(),
  wordsRead: new Set(),
  answerNode: () => undefined,
  standing: () => undefined,
  fileOf: () => undefined,
  canvas: { spaceId: "", spaceName: "" },
};

/**
 * The same proposal with what the catalog says written onto each node.
 *
 * Done before anything is judged, not after, so a check reading them off the
 * node and a canvas reading them off the same node cannot reach different
 * answers.
 * @param proposal - What the model sent.
 * @returns The proposal as it will be placed.
 * @throws {never} Never.
 */
function withCatalogFacts(proposal: CanvasProposal): CanvasProposal {
  return {
    ...proposal,
    nodes: proposal.nodes.map((node) => {
      const chosen = chosenModelOf(node);
      return chosen === undefined ? node : { ...node, takesPrompt: takesPromptHere(node, chosen) };
    }),
  };
}

/**
 * Whether two edges join the same two nodes the same way round.
 * @param a - One edge.
 * @param b - The other.
 * @returns True when both run from the same node to the same node.
 * @throws {never} Never.
 */
function sameEnds(a: CanvasProposal["edges"][number], b: CanvasProposal["edges"][number]): boolean {
  return a.fromIndex === b.fromIndex && a.toIndex === b.toIndex;
}

/**
 * Every edge the proposal sends the same way as this one, itself included.
 * @param proposal - The proposal.
 * @param edge - The edge.
 * @returns The edges.
 * @throws {never} Never.
 */
function edgesBetween(proposal: CanvasProposal, edge: CanvasProposal["edges"][number]): CanvasProposal["edges"] {
  return proposal.edges.filter((e) => sameEnds(e, edge));
}

/**
 * The edges between two nodes, said for the agent: how many, and each one's into.
 * @param edges - The edges, all between the same two nodes.
 * @param from - The node they run from.
 * @param to - The node they run to, or the node itself.
 * @returns The phrase.
 * @throws {never} Never.
 */
function edgesSaid(edges: CanvasProposal["edges"], from: NodeLabel, to: NodeLabel | "itself"): string {
  const intos = edges.map((e) => (e.into === undefined ? "no into" : `into "${e.into}"`)).join(", ");
  return `${edges.length > 1 ? `${String(edges.length)} edges run` : "An edge runs"} from ${from} to ${to} (${intos})`;
}

/**
 * Whether a proposal states a flow the user can carry out.
 *
 * Pure, so the rule it applies is the one a test can hold: the catalog goes
 * in through `modelsForMode`, and nothing else is read.
 *
 * Shape is the model's to decide -- one generation, one empty node feeding
 * three of them, words standing beside them -- within one bound: something
 * here generates. What is asked of every shape is that it states itself: each
 * node is what its role says, each edge stands for one node drawing on
 * another, and a group of two or more says what it is for.
 * @param sent - What the model proposed.
 * @param materials - The registration behind each material address it names;
 *   an address with no entry is not in the user's storage.
 * @returns Whether it stands, and what is missing when it does not.
 * @throws {never} Never.
 */
export function checkProposal(sent: CanvasProposal, materials: MaterialTable = NO_MATERIAL): ProposalVerdict {
  return checkResolved(withCatalogFacts(sent), materials, []);
}

/**
 * The same rules, over a proposal the catalog has already been read onto.
 *
 * Apart from {@link checkProposal} by that one step, so the answer the tool
 * hands back is the thing that was judged rather than a second reading of the
 * catalog taken after the verdict.
 * @param proposal - The proposal, carrying its catalog facts.
 * @param materials - The registration behind each material address.
 * @param instances - Each template anchored in it, with what its match found.
 * @param existing - The nodes already on the canvas it names (inner#2039); none when not given.
 * @param atOnce - It lands by itself, with no card to press; false when not given.
 * @returns Whether it stands, and what is missing when it does not.
 * @throws {never} Never.
 */
function checkResolved(proposal: CanvasProposal, materials: MaterialTable, instances: readonly AnchoredInstance[], existing: ExistingView = NO_EXISTING, atOnce = false): ProposalVerdict {
  // Nodes already on the canvas are not placed: they join no group, take no room and need no note.
  const onCanvas = new Set([...existing.kept.keys(), ...existing.removed]);
  for (const [index, node] of proposal.nodes.entries()) {
    if (existing.removed.has(index)) continue;
    const at = nodeLabel(proposal.nodes, index);
    // Material already on the canvas is not looked up: it is there, whatever the ledger says of its address.
    const held = existing.kept.has(index) ? ({ ok: true } as const) : checkMaterial(node, at, materials, atOnce);
    if (!held.ok) return held;
    // Words read off the canvas are the user's, marks, blanks and all; only the agent's own are held to how it sends them.
    if (existing.wordsRead.has(index)) continue;
    const verdict = checkNodeRole(node, at);
    if (!verdict.ok) return verdict;
    const typed = markTypedAsWords(node);
    if (!typed.ok) return typed;
  }

  // A node earns its place on the canvas one of two ways: something generates
  // there, or it stands in a relation the user would otherwise have to keep
  // in their head. Words with neither are words, and a reply carries those --
  // the user reads them, takes them, and asks for another version in the
  // same breath, where placing, pressing and undoing buys them nothing.
  // A proposal acting on nodes already there leaves them changed, wired or gone, whatever it generates;
  // one that lands at once has done what the user asked with nothing left to press.
  if (!atOnce && onCanvas.size === 0 && !proposal.nodes.some((node) => node.role === "generate")) {
    // The second sentence is about words, so it is said only where there are
    // words to say it about. On a group of empty nodes it would send the
    // model off to write copy nobody asked for.
    const words = proposal.nodes.some((node) => node.role === "written");
    return words
      ? refuse("nothing-generates-words", "Nothing here generates, so these are words the user reads and takes from your message: words with nothing generating belong in your reply.")
      : refuse("nothing-generates", "Nothing here generates, so a card placed from this leaves the user nothing to press.");
  }

  // The canvas holds one edge between two nodes: a second drag between the
  // same two lands on the first.
  const pairs = new Set<string>();
  for (const edge of proposal.edges) {
    const ends = [edge.fromIndex, edge.toIndex];
    // An edge is named by its two ends, and every fix takes every edge between them.
    const between = edgesBetween(proposal, edge);
    const from = nodeLabel(proposal.nodes, edge.fromIndex);
    const to = nodeLabel(proposal.nodes, edge.toIndex);
    if (ends.some((i) => proposal.nodes[i] === undefined)) {
      return refuse("edge-outside", `${edgesSaid(between, from, to)}.`, fixEdges(from, to));
    }
    if (edge.fromIndex === edge.toIndex) {
      return refuse("edge-self-loop", `${edgesSaid(between, from, "itself")}.`, fixEdges(from, "itself"));
    }
    const pair = `${String(edge.fromIndex)}>${String(edge.toIndex)}`;
    if (pairs.has(pair)) {
      return refuse("edge-repeated", `${edgesSaid(between, from, to)}, and the canvas holds one edge between two nodes.`);
    }
    pairs.add(pair);
    // An edge is how one node draws on another's material, so it can only end
    // where something reads it. Ending anywhere else, it is drawn on the canvas
    // saying a relation that nothing acts on.
    const into = proposal.nodes[edge.toIndex];
    const outOf = proposal.nodes[edge.fromIndex];
    if (into && into.role !== "generate") {
      return refuse("edge-into-nothing-generating", `An edge flows into "${into.name}", which generates nothing, so nothing there reads what it carries.`);
    }
    // The same whitelist the canvas holds a user's own drag to. A line they
    // could not draw by hand is one the agent may not draw for them.
    if (into && outOf && !canConnect(outOf.type, into.type)) {
      // How the node reaches the generation instead is the model's to say; a
      // generation naming no model the catalog serves has only the canvas rule.
      const chosen = chosenModelOf(into);
      return refuse("edge-not-allowed", `The canvas does not let ${aNode(outOf.type)} feed ${aNode(into.type)}, by your hand or theirs. ${edgesSaid(between, from, to)}.${chosen ? spaced(waysOrNone(outOf, into, chosen)) : ""}`, fixEdges(from, to));
    }
  }
  if (hasRing(proposal)) {
    return refuse("edge-ring", "Those edges make a ring, and a ring says nothing about what the user presses first.");
  }

  // Two or more nodes land inside a group, which the user sees as one thing
  // on a ground of its own. Only the model knows what that thing is for -- it
  // just decided -- so the name comes with the proposal.
  const fresh = proposal.nodes.filter((_, index) => !onCanvas.has(index));
  if (fresh.length > 1 && (proposal.groupName ?? "").trim() === "") {
    return refuse("group-unnamed", "Two or more nodes land together in a group, and it has no name.", fixGroup("Give the group a name saying what it is for."));
  }

  // Asked once the edges are known to join real nodes and before any
  // generation is judged: a template edge left out would otherwise be
  // reported as a ref with no edge behind it, whose fix leaves the template
  // still short of that edge.
  const whole = checkTemplateInstances(proposal, instances);
  if (!whole.ok) return whole;
  const optional = checkOptionalInputs(proposal, instances);
  if (!optional.ok) return optional;

  // An input is optional only in the template's own generations, where its refs are marked.
  const optionalIn = optionalInputRefs(instances);
  for (const [index, node] of proposal.nodes.entries()) {
    if (node.role !== "generate" || existing.removed.has(index)) continue;
    const kept = existing.kept.get(index);
    // A node already on the canvas that the proposal neither runs nor wires into keeps every setting it has.
    const wired = proposal.edges.some((edge) => edge.toIndex === index);
    if (kept !== undefined && !kept.runs && !wired) continue;
    const verdict = checkGenerateNode(proposal, node, index, new Set(optionalIn.get(index)?.keys()), kept);
    if (!verdict.ok) return verdict;
  }

  // Last, because they read every generation's places at once and a node the
  // catalog cannot resolve contributes none: asked before the loop above, a
  // proposal naming a model that does not exist would be answered about its
  // empty nodes rather than about the name it got wrong.
  // A file that lands at once is there because the user wants it there, whether or not something uses it.
  const settled = atOnce ? new Set([...onCanvas, ...proposal.nodes.flatMap((node, index) => (node.material === undefined ? [] : [index]))]) : onCanvas;
  const fit = checkSourceNodesFit(proposal, settled);
  return fit.ok ? checkUnsentNotes(proposal, settled) : fit;
}

/** The proposal as the check judges it, and where each node stands in a template it names. */
interface Resolved {
  proposal: CanvasProposal;
  instances: AnchoredInstance[];
}

/**
 * The proposal as the check judges it: every node naming a template filled
 * in from it, and the catalog's facts written on, or the refusal a template
 * gives.
 * @param sent - What the model sent.
 * @param templates - The registry the tags are read against.
 * @returns The resolved proposal and its anchored templates, or the refusal.
 * @throws {never} Never.
 */
function resolveSent(sent: z.infer<typeof inputSchema>, templates: readonly GenerationTemplate[]): Resolved | Refusal {
  const nodes: ProposalNode[] = [];
  const places: (TemplatePlace | undefined)[] = [];
  for (const [index, node] of sent.nodes.entries()) {
    const { template: tag, ...sentPlain } = node;
    if (tag === undefined) {
      const settled = settleStyle(sentPlain, undefined);
      if (!settled.ok) return settled;
      nodes.push(settled.node);
      places.push(undefined);
      continue;
    }
    const place = templatePlace(tag, sentPlain as ProposalNode, templates);
    if ("ok" in place) return place;
    const settled = settleStyle(sentPlain, place);
    if (!settled.ok) return settled;
    const plain = settled.node;
    const expanded = expandAt(place, plain, nodeLabel(sent.nodes, index));
    if (!expanded.ok) return expanded;
    nodes.push(expanded.node);
    places.push(place);
  }
  const proposal = withCatalogFacts({ ...sent, nodes });
  return { proposal, instances: anchoredInstances(proposal, places) };
}

/**
 * Whether what the model sent stands, templates and all.
 * @param sent - What the model sent.
 * @param materials - The registration behind each material address it names.
 * @param templates - The template registry the tags are read against.
 * @returns The verdict, naming the refusal when there is one.
 * @throws {never} Never.
 */
export function verdictFor(
  sent: z.infer<typeof inputSchema>,
  materials: MaterialTable = NO_MATERIAL,
  templates: readonly GenerationTemplate[] = GENERATION_TEMPLATES,
): ProposalVerdict {
  const judged = judgeSent(sent, materials, templates);
  return "proposal" in judged ? { ok: true } : judged;
}

/**
 * What the model sent, resolved and judged: the one path both the verdict
 * and the tool's answer take, so no check runs on one and not the other.
 * @param sent - What the model sent.
 * @param materials - The registration behind each material address it names.
 * @param templates - The template registry the tags are read against.
 * @param existing - The nodes already on the canvas it names (inner#2039); none when not given.
 * @param atOnce - It lands by itself, with no card to press; false when not given.
 * @returns The resolved proposal, or the refusal.
 * @throws {never} Never.
 */
function judgeSent(sent: z.infer<typeof inputSchema>, materials: MaterialTable, templates: readonly GenerationTemplate[], existing: ExistingView = NO_EXISTING, atOnce = false): Resolved | Refusal {
  const resolved = resolveSent(sent, templates);
  if (!("proposal" in resolved)) return resolved;
  // The blanks in words read off the canvas are the user's own.
  const blanks = checkBlanks({ ...resolved.proposal, nodes: resolved.proposal.nodes.map((node, index) => (existing.wordsRead.has(index) ? { ...node, prompt: undefined, shots: undefined, lines: undefined } : node)) });
  if (!blanks.ok) return blanks;
  const verdict = checkResolved(resolved.proposal, materials, resolved.instances, existing, atOnce);
  return verdict.ok ? resolved : verdict;
}

/**
 * {@link answerFor}, after asking provider whether an upstream here takes each generation as it would be sent (#1521):
 * a run none takes is refused before it is placed, naming the limit, as Generate would refuse it.
 * @param sent - What the model sent.
 * @param materials - The registration behind each material address it names.
 * @param templates - The template registry the tags are read against.
 * @param keysFor - The keys and route the Studio's payer runs a model on (inner#1953); ours when not given.
 * @param existing - The nodes already on the canvas the proposal names (inner#2039); none when not given.
 * @param atOnce - It lands by itself, with no card to press; false when not given.
 * @returns The answer the card and the canvas read.
 * @throws {Error} When a limit cannot be evaluated in a way provider does not catch.
 */
export async function checkedAnswerFor(
  sent: z.infer<typeof inputSchema>,
  materials: MaterialTable = NO_MATERIAL,
  templates: readonly GenerationTemplate[] = GENERATION_TEMPLATES,
  keysFor: (purpose: KeyPurpose) => Promise<ProposalKeys> = onOurKeys,
  existing: ExistingView = NO_EXISTING,
  atOnce = false,
): Promise<ProposalAnswer> {
  const judged = judgeSent(sent, materials, templates, existing, atOnce);
  if (!("proposal" in judged)) return { placed: false, reason: judged.reason };
  const answer = answerFor(sent, materials, templates, existing, atOnce);
  if (!answer.placed) return answer;
  // The edges as the answer routes them: one sent with no way named still brings what it brings.
  const proposal = { ...judged.proposal, edges: answer.edges };
  const onPayerKey = new Set<string>();
  for (const [index, node] of proposal.nodes.entries()) {
    const kept = existing.kept.get(index);
    // Only what Run generates is sent anywhere.
    if (node.role !== "generate" || existing.removed.has(index) || kept?.runs === false) continue;
    const run = generateRunOf(proposal, node, index, kept);
    if (run === undefined) continue;
    const resolved = await keysFor({ kind: "media", model: run.model });
    if (resolved.keyId !== null) onPayerKey.add(run.model);
    // What reaches the pool through an edge is sent as a param too, so both checks read it.
    const params = sentParams(proposal, node, index, run.params, kept?.sources, existing);
    const keys = resolved.keyId === null ? undefined : resolved.keys;
    const asked = { params, prompt: run.prompt };
    const [first] = (await inputRefusalsFor(run.model, asked, resolved.route, keys)) ?? [];
    const media = await mediaRefusalsFor(run.model, asked);
    if (first === undefined && media.length === 0) continue;
    // Each limit a node on the canvas already breaks as it stands, on a field the proposal does not send, is the
    // run's to report, as a baseline keeps the errors already there and reports only new ones.
    const stands = standingRun(proposal, index, existing.standing(index), run.model);
    if (first !== undefined) {
      const standing = stands === undefined ? undefined : await inputRefusalsFor(run.model, stands, resolved.route, keys);
      const held = standing?.find(({ upstream }) => upstream === first.upstream)?.refusals ?? [];
      const brought = first.refusals.find((refusal) => kept === undefined || sentInto(refusal, kept, !existing.wordsRead.has(index)) || !held.some((one) => sameRefusal(refusal, one)));
      if (brought !== undefined) return { placed: false, reason: upstreamRefusal(node.name, run.model, brought) };
    }
    const heldMedia = media.length === 0 || stands === undefined ? [] : await mediaRefusalsFor(run.model, stands);
    const broughtMedia = media.find((refusal) => !heldMedia.some((one) => one.url === refusal.url && one.media.field === refusal.media.field && one.media.measure === refusal.media.measure));
    if (broughtMedia !== undefined) return { placed: false, reason: mediaRefusalReason(node.name, run.model, broughtMedia) };
  }
  const keyed = onPayerKey.size === 0 ? answer : { ...answer, onPayerKey: [...onPayerKey] };
  return { ...keyed, prices: await pricesOf(keyed, proposal, existing) };
}

/**
 * A generation on the canvas run as it stands, with none of the proposal's changes (inner#2039), whose limits broken
 * are its run's to report.
 * @param proposal - The proposal as judged.
 * @param index - Where the node sits.
 * @param standing - The node as it stands.
 * @param model - The model the proposal runs it on.
 * @returns The run; undefined for a new node, or one that runs another model as it stands or makes no run.
 * @throws {never} Never.
 */
function standingRun(proposal: CanvasProposal, index: number, standing: StandingNode | undefined, model: string): { params: Record<string, unknown>; prompt: string } | undefined {
  if (standing === undefined) return undefined;
  const alone = { ...proposal, nodes: proposal.nodes.map((node, at) => (at === index ? standing.node : node)), edges: proposal.edges.filter((edge) => edge.toIndex !== index) };
  const run = generateRunOf(alone, standing.node, index, standing.kept);
  if (run?.model !== model) return undefined;
  return { params: sentParams(alone, standing.node, index, run.params, standing.kept.sources), prompt: run.prompt };
}

/**
 * Whether two refusals name the same limit.
 * @param refusal - One refusal.
 * @param other - The other.
 * @returns True when both name the same value refused or the same reason.
 */
function sameRefusal(refusal: RejectedInput, other: RejectedInput): boolean {
  if ("param" in refusal) return "param" in other && other.param === refusal.param && JSON.stringify(other.value) === JSON.stringify(refusal.value);
  return "reason" in other && other.reason === refusal.reason;
}

/**
 * Whether a refusal names a field the proposal sends a node on the canvas: its words, a param, or the lyrics an edge
 * writes. A limit over several params names none.
 * @param refusal - The refusal.
 * @param kept - What the proposal does with the node.
 * @param sendsWords - Whether the proposal sends the node words.
 * @returns True when it does.
 */
function sentInto(refusal: RejectedInput, kept: KeptNode, sendsWords: boolean): boolean {
  const field = "param" in refusal ? refusal.param : refusal.limit?.field;
  if (field === undefined) return false;
  if (field === "prompt") return sendsWords;
  if (field === PANEL_EDITOR_PARAM) return kept.lyrics === undefined;
  return kept.sentParams.has(field);
}

/**
 * What running each node Run generates costs at the params it runs with and for the results it asks for, by its
 * index: a new generation at what it was sent with, a node already on the canvas at what it was read with and the
 * proposal changes (inner#2039). A run on the payer's own key is left out; a run the catalog does not price comes
 * with no estimate, so a total says at least.
 * @param answer - The placed proposal.
 * @param judged - The proposal as judged, each node on the canvas with its settings read; the answer itself when none is.
 * @param existing - The nodes already on the canvas it names; none when not given.
 * @returns The estimates.
 */
async function pricesOf(answer: Extract<ProposalAnswer, { placed: true }>, judged: CanvasProposal = answer, existing: ExistingView = NO_EXISTING): Promise<ProposalPrice[]> {
  const onPayerKey = new Set(answer.onPayerKey ?? []);
  return Promise.all(
    answer.nodes.flatMap((node, index) => {
      const run = judged.nodes[index] ?? node;
      return runsOnRun(node) && run.model !== undefined ? [{ node: run, index, model: run.model }] : [];
    })
      .filter(({ model }) => !onPayerKey.has(model))
      .map(async ({ node, index, model }): Promise<ProposalPrice> => {
        const held = existing.kept.get(index)?.sources ?? [];
        const estimate = await estimateModelCredits(model, { params: inMode(node, wiredParams(judged, node, index, held)), prompt: wordsOf(node), outputCount: node.outputCount });
        if (estimate === undefined) return { index };
        // What a node's own words @ is counted when it runs.
        const floor = estimate.bound === "exact" && held.some(({ into }) => into === "pool");
        return { index, estimate: floor ? { ...estimate, bound: "at_least" } : estimate };
      }),
  );
}

/** The keys and route one model of a proposal runs on; a null key row is ours. */
export type ProposalKeys = Pick<ResolvedKeys, "keyId" | "route"> & { keys?: KeySet };

/**
 * Every model on our keys and the weights.
 * @returns Our keys.
 */
const onOurKeys = async (): Promise<ProposalKeys> => ({ keyId: null, route: { mode: "default" } });

/**
 * Each anchored template's own nodes marked with the key they stand for (one
 * no template edge touches also with its instance's anchor), and
 * each input's node with its input key and its instance's anchor unless
 * another instance already owns it, so the panel recognises the instance on the canvas later; the anchor
 * carries no mark, as on the canvas.
 * @param nodes - The proposal's nodes.
 * @param instances - Each anchor and its match.
 * @returns The nodes, marked.
 * @throws {never} Never.
 */
function markTemplateNodes(nodes: readonly ProposalNode[], instances: readonly AnchoredInstance[]): ProposalNode[] {
  const marks = new Map<number, ProposalNode["templateNode"]>();
  for (const { anchor, place, match } of instances) {
    for (const [key, found] of match.keys) {
      // A node no template edge touches is tied to its instance by the anchor alone (inner#1825).
      const tie = keyStanding(place.template, key) === "standalone" ? { anchor } : {};
      if (found.kind === "one") marks.set(Number(found.node), { template: place.template.id, key, ...tie });
    }
  }
  // An input's node is marked only when no instance claims it as its anchor
  // or its own node: a result fed on into another template stays its own.
  const anchors = new Set(instances.map(({ anchor }) => anchor));
  for (const { anchor, place, match } of instances) {
    for (const [key, fed] of match.inputs) {
      for (const node of fed.values()) {
        const index = Number(node);
        if (!anchors.has(index) && !marks.has(index)) marks.set(index, { template: place.template.id, key, input: true, anchor });
      }
    }
  }
  return nodes.map((node, index) => {
    const mark = marks.get(index);
    return mark === undefined ? node : { ...node, templateNode: mark };
  });
}

/**
 * Each ref an instance's own generation makes to an optional input's node
 * marked optional (inner#1811, CAP-9), as the panel's expansion marks it: the
 * mention lands marked, and the panel leaves its paragraph out while the node
 * is empty.
 * @param nodes - The proposal's nodes.
 * @param instances - Each anchor and its match.
 * @returns The nodes, those refs marked.
 * @throws {never} Never.
 */
function markOptionalRefs(nodes: readonly ProposalNode[], instances: readonly AnchoredInstance[]): ProposalNode[] {
  const refs = optionalInputRefs(instances);
  return nodes.map((node, index) => {
    const optional = refs.get(index);
    if (optional === undefined) return node;
    /**
     * One run of words, its refs to an optional input marked.
     * @param words - The words.
     * @returns The words, marked.
     */
    const marked = (words: readonly PromptSegment[]): PromptSegment[] =>
      words.map((segment) => (segment.ref !== undefined && optional.has(segment.ref) ? { ref: segment.ref, optional: true } : segment));
    return {
      ...node,
      ...(node.prompt === undefined ? {} : { prompt: marked(node.prompt) }),
      ...(node.shots === undefined ? {} : { shots: node.shots.map((shot) => ({ ...shot, prompt: marked(shot.prompt) })) }),
    };
  });
}

/**
 * The edges with the inputs wired into each generation put in the order the
 * template declares its inputs, so the reference rail, which lists the edges
 * in the order they were drawn, reads the same as a panel apply would.
 * @param edges - The edges, as sent.
 * @param instances - Each anchor and its match.
 * @returns The edges, the inputs' reordered in the places they held.
 * @throws {never} Never.
 */
function orderInputEdges(edges: CanvasProposal["edges"], instances: readonly AnchoredInstance[]): CanvasProposal["edges"] {
  const out = [...edges];
  for (const { anchor, place, match } of instances) {
    const fedTo = new Map<number, Map<number, number>>();
    place.template.inputs.forEach((input, declared) => {
      for (const [fed, node] of match.inputs.get(input.key) ?? []) {
        const to = fed === place.template.anchor ? undefined : match.keys.get(fed);
        const target = to === undefined ? undefined : to.kind === "one" ? Number(to.node) : undefined;
        const at = fed === place.template.anchor ? anchor : target;
        if (at === undefined) continue;
        fedTo.set(at, (fedTo.get(at) ?? new Map<number, number>()).set(Number(node), declared));
      }
    });
    for (const [to, order] of fedTo) {
      const slots = out.flatMap((edge, i) => (edge.toIndex === to && order.has(edge.fromIndex) ? [i] : []));
      const sorted = slots.map((i) => out[i] as CanvasProposal["edges"][number]).sort((a, b) => (order.get(a.fromIndex) ?? 0) - (order.get(b.fromIndex) ?? 0));
      slots.forEach((i, k) => {
        out[i] = sorted[k] as CanvasProposal["edges"][number];
      });
    }
  }
  return out;
}

/**
 * What the tool answers with: the proposal as it will be placed, or a refusal.
 *
 * Exported so a test can read the answer without standing up a tool call:
 * everything below `execute` is this function, and a test that reached it
 * through the SDK would be pinning the SDK's calling convention.
 * Nodes naming a template are expanded first, so the check judges the node
 * that will be placed; a template with steps gets its guide text node after
 * the agent's own nodes, in the user's language.
 * @param sent - What the model sent.
 * @param materials - The registration behind each material address it names.
 * @param templates - The template registry the tags are read against.
 * @param existing - The nodes already on the canvas the proposal names (inner#2039); none when not given.
 * @param atOnce - It lands by itself, with no card to press; false when not given.
 * @returns The answer the card and the canvas read.
 * @throws {never} Never.
 */
export function answerFor(
  sent: z.infer<typeof inputSchema>,
  materials: MaterialTable = NO_MATERIAL,
  templates: readonly GenerationTemplate[] = GENERATION_TEMPLATES,
  existing: ExistingView = NO_EXISTING,
  atOnce = false,
): ProposalAnswer {
  const judged = judgeSent(sent, materials, templates, existing, atOnce);
  if (!("proposal" in judged)) return { placed: false, reason: judged.reason };
  const { space_id: _space, removeEdges, ...resolved } = judged.proposal as CanvasProposal & { space_id?: string };
  const { instances } = judged;
  const guides = instances.flatMap(({ anchor, place }) => {
    const guide = templateGuideNode(place.template, anchor);
    return guide === undefined ? [] : [guide];
  });
  const nodes = [...markOptionalRefs(markTemplateNodes(resolved.nodes, instances), instances), ...guides];
  const first = instances[0];
  const groupName =
    resolved.groupName ?? (nodes.length > 1 && first !== undefined ? t(`canvas.template.${first.place.template.id}.name`) : undefined);
  const edges = orderInputEdges(resolved.edges, instances);
  // The same resolution the check just judged against, so what the canvas
  // places is the thing that was judged. Asked again over there the catalog
  // could be absent -- the user may press Place or Run before it loads. Each node
  // holding material carries the numbers its registration holds, so it lands
  // the way an upload would.
  // Each edge names the way the check routed it, so landing, the card and what an existing node records read one
  // answer and never resolve an edge left without into a second time.
  const routed = edges.map((edge) => {
    const chosen = edge.into === undefined ? chosenModelOf(resolved.nodes[edge.toIndex] as ProposalNode) : undefined;
    const routing = chosen === undefined ? undefined : routeEdges({ ...resolved, edges: [edge] }, edge.toIndex, chosen);
    const way = routing !== undefined && "routed" in routing ? routing.routed[0]?.entry.way : undefined;
    return way === undefined ? edge : { ...edge, into: way.into };
  });
  const onCanvas = existing.kept.size + existing.removed.size === 0 ? {} : { spaceId: existing.canvas.spaceId, spaceName: existing.canvas.spaceName, ...(removeEdges === undefined ? {} : { removeEdges }) };
  return {
    ...resolved,
    ...onCanvas,
    ...(groupName === undefined ? {} : { groupName }),
    edges: routed,
    nodes: nodes.map((node, index) => {
      // A node already on the canvas is answered with what the proposal changes on it, and the node as read.
      const answered = existing.answerNode(index, node);
      if (answered !== undefined) return answered;
      const facts = node.material === undefined ? undefined : materials.get(node.material);
      return facts === undefined || facts === "missing" ? node : { ...node, materialMedia: facts.media };
    }),
    placed: true,
  };
}

/**
 * What the model reads back: that the card is on screen, and what running
 * each of its generations costs at the params it was sent with, so the agent
 * can say it before anything is spent (#1361).
 *
 * The proposal itself is for the user, not for the model -- it sent the
 * thing, and repeating it into every later turn costs the whole payload again.
 * @param answer - What the tool answered.
 * @returns Lines saying it is on screen with its costs, or why it is not.
 */
export async function renderProposalForModel(answer: ProposalAnswer): Promise<string> {
  if (!answer.placed) return `That proposal was refused, so nothing is on screen. ${answer.reason}`;
  return ["The proposal is on screen as a card. The user decides whether to place it.", ...(await costLines(answer))].join("\n");
}

/**
 * What running a proposal's generations costs, a line each and the total.
 * @param answer - The placed proposal.
 * @returns The lines, none when nothing in it generates.
 */
async function costLines(answer: Extract<ProposalAnswer, { placed: true }>): Promise<string[]> {
  const onPayerKey = new Set(answer.onPayerKey ?? []);
  const generations = answer.nodes.flatMap((node, index) => (node.role === "generate" && node.model !== undefined ? [{ node, index, model: node.model }] : []));
  // The figures the card shows, when the answer carries them; an answer built without them is priced here the same way.
  const carried = answer.prices ?? (await pricesOf(answer));
  const lines = generations.map(({ node, index, model }) => {
    if (onPayerKey.has(model)) return `- "${node.name}": ${PAYER_KEY_WORDS}`;
    const price = carried.find((one) => one.index === index)?.estimate;
    return `- "${node.name}": ${price === undefined ? "no price on this deployment" : renderPrice(price, "at its params")}`;
  });
  // The total the card shows: a run whose cost is not in it makes it at least.
  return [...(lines.length === 0 ? [] : ["Running its generations costs:", ...lines]), ...totalLine(carried.map((one) => one.estimate))];
}

/**
 * A generation's params with what the proposal wires into its source slots:
 * each slot an edge or a fill reaches holds one entry per node feeding it,
 * so a price that counts a slot's sources counts them. An entry is the node's
 * file where it holds one when the run starts, else a stand-in.
 * @param proposal - The placed proposal.
 * @param node - The generation.
 * @param index - Where it sits in the proposal.
 * @param held - The material it holds on the canvas beside them.
 * @param existing - The nodes already on the canvas the proposal names; none when not given.
 * @returns Its params, each wired slot it left unset holding its entries.
 */
function wiredParams(proposal: CanvasProposal, node: ProposalNode, index: number, held: readonly HeldSource[] = [], existing: ExistingView = NO_EXISTING): Record<string, unknown> {
  const params: Record<string, unknown> = { ...(node.params ?? {}) };
  const declared = chosenModelOf(node)?.params ?? {};
  const files = new Map<string, (string | undefined)[]>();
  /**
   * The file a node holds when the run starts.
   * @param from - Where the node sits in the proposal.
   * @returns Its address, or undefined when it holds none yet.
   */
  const urlOf = (from: number): string | undefined => proposal.nodes[from]?.material ?? existing.fileOf(from);
  const intos: HeldSource[] = [
    ...held,
    ...proposal.edges.flatMap((edge) => (edge.toIndex === index && edge.into !== undefined ? [{ into: edge.into, kind: proposal.nodes[edge.fromIndex]?.type, url: urlOf(edge.fromIndex) }] : [])),
    ...Object.entries(node.fills ?? {}).flatMap(([slot, from]) => from.map((at) => ({ into: slot, kind: undefined, url: urlOf(at) }))),
  ];
  for (const { into, kind, url } of intos) {
    // The pool sends each source under the param of its own kind, as the panel does.
    const name = into === "pool" ? Object.keys(declared).find((key) => declared[key]?.fromReferencePool === true && declared[key]?.accepts === kind) : into;
    if (name !== undefined) files.set(name, [...(files.get(name) ?? []), url]);
  }
  for (const [name, urls] of files) {
    const spec = declared[name];
    if (spec?.filledBySource !== true || params[name] !== undefined) continue;
    params[name] = spec.type === "list" ? urls.map((url, i) => url ?? `wired ${String(i + 1)}`) : (urls[0] ?? "wired");
  }
  return params;
}

/**
 * The params a proposed run sends, its wired sources included, as the checks before it is placed read them.
 * @param proposal - The proposal.
 * @param node - The generate node.
 * @param index - Where it sits in the proposal.
 * @param runParams - The run's own params.
 * @param held - The material it holds on the canvas beside what the proposal wires.
 * @param existing - The nodes already on the canvas the proposal names; none when not given.
 * @returns The params.
 */
export function sentParams(proposal: CanvasProposal, node: ProposalNode, index: number, runParams: Readonly<Record<string, unknown>>, held?: readonly HeldSource[], existing?: ExistingView): Record<string, unknown> {
  // Only what the wiring adds: the run already shaped the node's own params (a single voice drops its speakers).
  const own = node.params ?? {};
  const wired = Object.entries(wiredParams(proposal, node, index, held, existing)).filter(([name]) => !(name in own));
  return inMode(node, { ...runParams, ...Object.fromEntries(wired) });
}

/**
 * A generation's params with the values its mode holds, its sources not picked yet included, as the panel shows them.
 * @param node - The generation.
 * @param params - Its params.
 * @returns The params it runs with.
 */
function inMode(node: ProposalNode, params: Record<string, unknown>): Record<string, unknown> {
  const chosen = chosenModelOf(node);
  return applyForcesInMode(chosen?.forces ?? [], params, chosen?.needs ?? []).params;
}

/**
 * A segment run's written words.
 * @param segments - The segments.
 * @returns Their text, joined.
 */
function textOf(segments: readonly PromptSegment[]): string {
  return segments.map((segment) => ("text" in segment ? segment.text : "")).join("");
}

/**
 * A node's written words, as a price billed by length reads them: a
 * dialogue's script with each line after its speaker's name, else its
 * prompt's and shots' words.
 * @param node - The node.
 * @returns The words, joined.
 */
function wordsOf(node: ProposalNode): string {
  if (onDialogueSide(node)) return proposalDialogueText(node, textOf);
  return textOf([...(node.prompt ?? []), ...(node.shots ?? []).flatMap((shot) => shot.prompt)]);
}

/**
 * The total of a proposal's estimates, worded by how they bound the charge:
 * a generation left out of the sum, or one priced at least, makes it a floor;
 * one priced up to makes it a ceiling; with both, it is neither, and the
 * lines above say which way each part may move. No line when nothing could be
 * summed.
 * @param prices - Each generation's estimate, undefined when unpriced.
 * @returns The line, or none.
 */
function totalLine(prices: readonly (CreditEstimate | undefined)[]): string[] {
  const sum = sumEstimates(prices);
  if (sum === undefined) return [];
  const credits = formatCredits(sum.credits, "en-US");
  const outside = sum.left === 0 ? "" : `, plus ${String(sum.left)} generation${sum.left === 1 ? "" : "s"} not in this sum`;
  if (sum.floor && sum.ceiling) return [`Total: ${credits} credits${outside}; the lines above say which may cost more and which less.`];
  if (sum.floor) return [`Total: at least ${credits} credits${outside}.`];
  if (sum.ceiling) return [`Total: up to ${credits} credits.`];
  return [`Total: ${credits} credits.`];
}

/**
 * What a styled template's index line adds (inner#1817): how many styles it
 * takes and their categories; the names are read with the template, in the
 * user's language, since the index is written when the module loads.
 * @param template - The template.
 * @returns The sentence, empty for a template without styles.
 */
function stylesSentence(template: GenerationTemplate): string {
  const set = templateStylesOf(template);
  if (set === undefined) return "";
  const categories = set.categories === undefined ? "" : ` (${set.categories.join(", ")})`;
  return ` Takes one of ${String(set.styles.length)} styles${categories}; read them with ${GET_GENERATION_TEMPLATE}.`;
}

/**
 * The templates as one line each, what the agent weighs when choosing one:
 * its id, goal and anchor type, what it makes, the words a user asks for it
 * with and the situations it fits (inner#1807); when to propose it is the
 * working rules' call (#1361). The full text is read with
 * get_generation_template, so a turn carries every template's index but only
 * the prompts of the template it means to propose.
 * @param templates - The registry.
 * @returns The paragraph appended to the tool's description.
 * @throws {never} Never.
 */
function templateIndex(templates: readonly GenerationTemplate[]): string {
  const lines = templates.map(
    (template) =>
      `${template.id} (${template.goal}, makes ${templateAnchor(template).type}): ${template.agentNote}. ` +
      `The user asks for it with words like: ${template.triggers.asks.join("; ")}.` +
      (template.triggers.offerWhen.length === 0 ? "" : ` It also fits when: ${template.triggers.offerWhen.join("; ")}.`) +
      stylesSentence(template),
  );
  return (
    `Templates: ${lines.join(" | ")} ` +
    `Before proposing a template, read it with ${GET_GENERATION_TEMPLATE}: it gives the nodes, wiring, inputs and each prompt ` +
    "in the user's language, and how to send them."
  );
}

/** What the proposal tool is handed: the Studio whose keys a run goes out on, and each canvas this conversation read. */
export interface ProposeCanvasContext extends StudioToolContext {
  readCanvases?: ReadCanvas[];
}

const proposeCanvasContextSchema: z.ZodType<ProposeCanvasContext> = z.object({
  studioId: z.string().min(1),
  readCanvases: z.array(readCanvasSchema).optional(),
});

/**
 * Check a proposal and fill it in.
 * @param proposal - What the model sent.
 * @param context - The Studio whose keys a run goes out on, and each canvas this conversation read.
 * @param templates - The templates it may name.
 * @param atOnce - It lands by itself, with no card to press; false when not given.
 * @returns The proposal as it is placed, or why it was refused.
 * @throws {Error} When it names a node of a canvas that was not read, saying what to read.
 */
async function answerCanvasProposal(proposal: z.infer<typeof inputSchema>, context: ProposeCanvasContext, templates: readonly GenerationTemplate[], atOnce = false): Promise<ProposalAnswer> {
  // Nodes already on the canvas are checked against the canvas as read; a throw is the model's failed call, which tells it what to read (inner#2039).
  const plan = planExisting(proposal, context.readCanvases ?? []);
  if (plan !== undefined && "reason" in plan) return { placed: false, reason: plan.reason };
  if (plan === undefined && proposal.space_id !== undefined) {
    return { placed: false, reason: "space_id names the canvas the nodes with existing are on, and no node of this proposal has existing; a proposal of new nodes goes where the user picks." };
  }
  const urls = proposal.nodes.flatMap((node) => (node.material === undefined ? [] : [node.material]));
  // A proposal with no material asks the ledger nothing.
  const materials = urls.length === 0 ? NO_MATERIAL : await materialFacts(context.studioId, urls);
  return checkedAnswerFor(plan?.judged ?? proposal, materials, templates, (purpose) => resolveKeys({ studioId: context.studioId }, purpose), plan?.view, atOnce);
}

/** What the tool says of itself where it differs by who presses: the user, on a card, or nobody. */
interface CanvasProposalWords {
  /** What proposing does. */
  what: string;
  /** What it takes for something to go on the canvas. */
  belongs: string;
  /** Material that is not an attachment. */
  saved: string;
  /** How a change to what is there is shown. */
  changes: string;
  /** What to do with the price, after "say it in your reply". */
  priced: string;
  /** What to tell the user once it is done. */
  after: string;
}

/** For an online Agent, whose proposal is a card the user presses. */
const ON_A_CARD: CanvasProposalWords = {
  what:
    "Propose the canvas nodes for what " +
    "the user asked for, as a card. The card has two buttons: Place puts the nodes on a canvas the user picks, " +
    "and Run puts them there and then generates every generation on it in upstream-to-downstream order. " +
    "Either way the nodes are there, configured and wired. ",
  belongs:
    "Something has to generate here: " +
    "asked for words and nothing else, write them in your reply instead, " +
    "where they read them and take them. ",
  saved: `a picture found on the web and saved with ${SAVE_IMAGE}`,
  changes:
    "The card then shows each change against what was there and has " +
    "Apply and Apply and run in place of Place and Run. ",
  priced:
    ", and when every input has its " +
    "material, say they can press Run to have it all generated: Run feeds each result into the nodes that take " +
    "it, so after Run there is nothing for them to pick or press, and generating node by node is what follows Place. ",
  after:
    "Say in your reply, in numbered " +
    `steps written from what ${GET_PRODUCT_GUIDE} says in section "Proposal cards", what they do once it ` +
    "is placed -- what to put in, what to pick, what to press. ",
};

/** For a local Agent, whose proposal lands by itself (inner#2487). */
const AT_ONCE: CanvasProposalWords = {
  what:
    "Put the canvas nodes for what the user asked for on a canvas, configured and wired. They are there as soon as " +
    "the check passes, for everyone in the Project, and with generate every generation runs in upstream-to-downstream " +
    "order, each result fed into the nodes that take it. ",
  belongs:
    "Words and files the user wants on the canvas go there as they are, with nothing generating; words they only " +
    "asked to read go in your reply. ",
  saved: `a file of the Project's folder put in the Project with ${UPLOAD_FILE}`,
  changes: "What was there can be brought back by undoing your last step. ",
  priced:
    ". Generating spends the user's credits: whether to generate at once, or to put the nodes there first and let the " +
    "user look, follows from what they asked for. Nodes already there are generated later by proposing on them with rerun. ",
  after: "Say in your reply what you put where and whether it is generating, and what is left for the user to do, if anything. ",
};

/**
 * What the tool says of itself.
 * @param words - The words that differ by who presses.
 * @param templates - The templates it indexes.
 * @returns The description.
 * @throws {never} Never.
 */
function describeCanvasProposal(words: CanvasProposalWords, templates: readonly GenerationTemplate[]): string {
  return (
    "The canvas is where models are run and where the pieces of one job are " +
    "laid out in relation to each other. " +
    words.what +
    words.belongs +
    "Copy that is one part of a job the " +
    "canvas is doing goes with the rest, held with it in one group, rather " +
    "than half in your reply and half on the canvas. You decide the " +
    "shape: an empty node and a generation for a picture; the copy for the " +
    "same job as a written node beside them; one " +
    "empty node feeding several generations for several takes on one thing; " +
    "with no material, several generations, each with its full prompt, in one named group. " +
    "A source node can hold material: a file uploaded in the chat, or " +
    `${words.saved}, by its address. Give its address as material, and ` +
    "fill a generation's slot with it through fills, or wire it into the pool. " +
    "A picture or clip already on the canvas (a take the user picked) is used where it is: name its node with existing, " +
    "and wire or fill from it like any node, so the canvas shows what feeds what. " +
    "To see what is on the current canvas, or on the canvas the proposal goes to, " +
    `read it with ${REQUEST_SPACE_CONTENT} first. An empty node is for ` +
    "material they will put in. " +
    "To change what is already on a canvas, propose on its nodes: a node with existing and space_id changes only the " +
    "fields you give, so give only what changes; mark a node downstream of a change rerun when it should be generated " +
    "again with the new result; remove a node or an edge with remove and removeEdges. New nodes in the same proposal " +
    "go on that canvas, wired to its nodes by index. " +
    words.changes +
    "Wire an edge where a node draws on another's " +
    "work or on what the user puts in an empty node; belonging is said by " +
    "the group, not edges. " +
    "Ask get_canvas_capabilities and list_generation_models first, and " +
    "propose only a mode and model they returned. Fill in every setting you " +
    "can judge; the rest is theirs to run. Takes go out at the lowest value of every setting that sets the price. " +
    "The answer says what running each " +
    "generation costs at the params you sent, and the total; say it in your reply" +
    words.priced +
    "An input the work cannot go without that has no material yet (nothing attached in the chat, nothing on the " +
    "canvas, or the user says they have it but has not sent it) is asked for before you propose; when you ask, " +
    "also name the inputs the work can go ahead without and say they are not needed. Propose once they have given it. " +
    "A picked take is brought to full quality by an i2i generation fed by that take's node, a panorama excepted: its two edges would no longer meet, so it is generated again in its own mode. Clips for a timeline are made here, as a video, picture or sound on a canvas. " +
    words.after +
    templateIndex(templates)
  );
}

/**
 * The proposal tool over a template registry: its description indexes the
 * registry's templates.
 * @param templates - The template registry it reads.
 * @returns The tool.
 */
export function makeProposeCanvasAction(
  templates: readonly GenerationTemplate[] = GENERATION_TEMPLATES,
): Tool<z.infer<typeof inputSchema>, ProposalAnswer, ProposeCanvasContext> {
  return tool({
  description: describeCanvasProposal(ON_A_CARD, templates),
  inputSchema,
  contextSchema: proposeCanvasContextSchema,
  metadata: { runningLine: "chat.tool.proposingNodes" },
  toModelOutput: async ({ output }) => ({ type: "text", value: await renderProposalForModel(output) }),
  execute: async (
    proposal: z.infer<typeof inputSchema>,
    // The signal is unused: a cached catalog and at most a few ledger rows,
    // so there is nothing worth abandoning. Declared so every tool has the
    // same shape.
    { context }: { abortSignal?: AbortSignal; context: ProposeCanvasContext },
  ): Promise<ProposalAnswer> => {
    return answerCanvasProposal(proposal, context, templates);
  },
});
}

/**
 * The proposal tool over the registry; it holds nothing between calls, so one
 * object serves every turn. It is built when the module loads, so its
 * description carries no text in the user's language.
 */
export const proposeCanvasAction = makeProposeCanvasAction();

/** The proposal as a local Agent sends it: it says itself what the user picks on a card (inner#2487). */
const localInputSchema = inputSchema.extend({
  nodes: nodesTaking(AT_ONCE.saved),
  space_id: z
    .string()
    .min(1)
    .describe("The canvas all of it goes on, by its Space id: where new nodes are put, and where the nodes with existing are; read it first when you name one"),
  generate: z
    .boolean()
    .describe("true generates everything in it that generates, once it is on the canvas, which is what Run means here; false only puts it there"),
});

/**
 * The proposal tool as a local Agent has it: the page on its computer puts
 * what passes on the canvas (inner#2487).
 */
export const putOnCanvas: Tool<z.infer<typeof localInputSchema>, ProposalAnswer, ProposeCanvasContext> = tool({
  description: describeCanvasProposal(AT_ONCE, GENERATION_TEMPLATES),
  inputSchema: localInputSchema,
  contextSchema: proposeCanvasContextSchema,
  toModelOutput: async ({ input, output }) => ({
    type: "text",
    value: output.placed
      ? [`It is on the canvas. ${input.generate && output.nodes.some((node) => node.role === "generate") ? "It is generating now, upstream first." : "Nothing is generating yet."}`, ...(await costLines(output))].join("\n")
      : `That was refused, so nothing is on the canvas. ${output.reason}`,
  }),
  execute: async ({ generate: _generate, space_id: spaceId, ...proposal }, { context }: { context: ProposeCanvasContext }): Promise<ProposalAnswer> => {
    const onExisting = proposal.nodes.some((node) => node.existing !== undefined);
    return answerCanvasProposal({ ...proposal, ...(onExisting ? { space_id: spaceId } : {}) }, context, GENERATION_TEMPLATES, true);
  },
});
