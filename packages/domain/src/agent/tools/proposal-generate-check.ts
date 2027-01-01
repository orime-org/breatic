// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The check one generation node answers: its mode and model are in the
 * catalog, its values are ones the panel offers, every node reaching it goes
 * a way the model has with the ref or note that way asks for, and the boxes it
 * fills pass the gate Generate holds them to.
 */
import {
  completeEntries,
  evaluateExecute,
  extractPromptText,
  neutralReference,
  OUTPUT_COUNT_TASK_TYPES,
  outputCountsFor,
  PANEL_EDITOR_PARAM,
  promptPlainText,
  promptTaken,
  promptTextOf,
  proposalMarkSegments,
  referencePool,
  standInOf,
  storyboardPrompt,
  wireParams,
  withStandInOn,
  type CanvasProposal,
  type ExecuteVerdict,
  type ModelEntry,
  type ProposalNode,
} from "@breatic/shared";

import type { ProposalVerdict } from "@domain/agent/tools/proposal-input.js";
import { onDialogueSide, proposalDialogueText, proposalModelEntry } from "@domain/agent/tools/proposal-dialogue.js";
import { fixOn, gateWords, nodeLabel, refAsSent, refuse, type NodeLabel, type Refusal } from "@domain/agent/tools/proposal-refusals.js";
import { checkForced, checkParams } from "@domain/agent/tools/proposal-params-check.js";
import { quoted } from "@domain/agent/tools/template-expansion.js";
import {
  aNode,
  entriesFor,
  entryPhrase,
  fillsOf,
  goingWay,
  holdingOf,
  holdingSubject,
  notesAsked,
  notesIn,
  refsIn,
  routeEdges,
  slotSentence,
  timesNamed,
  waysOrNone,
  waysSentence,
  type Arriving,
} from "@domain/agent/tools/proposal-routing.js";
import { modelsForMode, waysIn, type ModelInfo } from "@domain/model-catalog/mode-catalog.js";
import { getModelCatalog } from "@domain/model-catalog/model-catalog.js";

/**
 * The model a generation node names, or why the catalog cannot place it.
 * @param node - The node.
 * @param index - Where it sits, for naming it in a refusal.
 * @returns The model, or the refusal.
 * @throws {never} Never.
 */
function resolveModel(node: ProposalNode, index: number): { chosen: ModelInfo } | Refusal {
  const { mode, model } = node;
  if (node.type === "text") {
    return refuse("text-generates", `"${node.name}" is a text node, and nothing is generated into one; words go on a written node.`);
  }
  if (!mode || !model) return refuse("no-mode-model", `Node ${index} generates, so it needs a mode and a model.`);
  // A mode this node never had and a mode no model here backs are the same
  // answer from the user's side -- it cannot be proposed -- and
  // `modelsForMode` already names what the node does offer instead.
  const reachable = modelsForMode(node.type, mode);
  if (!reachable.available) {
    const offers = reachable.offered.length > 0 ? ` It offers: ${reachable.offered.join(", ")}.` : "";
    return refuse("mode-unbacked", `No model here backs "${mode}" on ${aNode(node.type)}.${offers}`);
  }
  const chosen = reachable.models.find((m) => m.name === model);
  return chosen
    ? { chosen }
    : refuse("model-not-in-mode", `"${model}" does not back "${mode}". Those that do: ${reachable.models.map((m) => m.name).join(", ")}.`);
}

/**
 * The catalog entry of the model a generation names.
 * @param node - The generation.
 * @returns The entry, or undefined for a text node or a model the catalog lacks.
 * @throws {never} Never.
 */
function entryOf(node: ProposalNode): ModelEntry | undefined {
  return node.type === "text" ? undefined : getModelCatalog()[node.type]?.find((m) => m.name === node.model);
}

/**
 * Whether the run a generation describes takes its prompt, asked the way the
 * panel and the server ask it: Mureka V9.5 Song composing from a melody takes none.
 * @param node - The generation.
 * @param chosen - Its model.
 * @returns True when the panel draws the prompt box for this run.
 * @throws {never} Never.
 */
export function takesPromptHere(node: ProposalNode, chosen: ModelInfo): boolean {
  const entry = entryOf(node);
  return entry === undefined ? chosen.takesPrompt : promptTaken(entry, node.mode, node.params ?? {});
}

/**
 * Whether the node's values, shots and prompt suit its model.
 * @param node - The node.
 * @param chosen - Its model.
 * @param at - The node, as a fix names it.
 * @param sentParams - The params the proposal sends; every one the node carries when not given.
 * @returns Whether it stands, and what is wrong when it does not.
 * @throws {never} Never.
 */
function checkSettings(node: ProposalNode, chosen: ModelInfo, at: NodeLabel, sentParams?: ReadonlySet<string>): ProposalVerdict {
  const values = checkParams(chosen, node, at, sentParams);
  if (!values.ok) return values;
  const forced = checkForced(chosen, node, sentParams);
  if (!forced.ok) return forced;
  // The count control is on the picture, video, music and sound-effect panels only, with these counts (inner#2037); a
  // sound node's speech models make one result, so the model's modality decides. A model whose one request makes
  // several results offers only multiples of them (inner#2370).
  const entry = proposalModelEntry(node);
  const perRun = entry?.outputs_per_run;
  const counts: readonly number[] = OUTPUT_COUNT_TASK_TYPES.includes(entry?.modality ?? node.type) ? outputCountsFor(perRun).counts : [1];
  if (node.outputCount !== undefined && !counts.includes(node.outputCount)) {
    const on = perRun === undefined ? "" : ` on "${node.model}", which makes ${perRun} results a request`;
    return refuse("output-count-not-offered", `outputCount ${node.outputCount} is not a count the ${node.type} panel offers${on}; it takes ${counts.join(", ")}.`, fixOn(at, `set outputCount to one of ${counts.join(", ")}.`));
  }
  // Defined for a model that takes shots in the node's mode; a node carrying
  // shots is a multi-shot node (inner#2192).
  const board = chosen.storyboard;
  if (node.shots !== undefined && board === undefined) {
    return refuse("shots-not-taken", `"${chosen.name}" takes no shots in "${node.mode ?? ""}".`, fixOn(at, "leave shots out."));
  }
  // The multi-shot run sends the shots in place of the main prompt, so marks
  // in a main prompt beside them would be counted and priced but never sent.
  if (node.shots !== undefined && (node.prompt?.length ?? 0) > 0) {
    return refuse("shots-with-prompt", "With shots the main prompt is not sent; its words, refs and notes go in the shots.", fixOn(at, "leave prompt out."));
  }
  const lines = checkLines(node, chosen, at);
  if (!lines.ok) return lines;
  // A model drawing no box mounts no editor and forces the box empty: only a
  // note, which the user reads on the card and which is never sent, has a
  // place there. Words, a tweak and an @ all need a box.
  const written = proposalMarkSegments(node).some((segment) => segment.slot?.kind !== "note");
  if (written && !chosen.takesPrompt) {
    return refuse("no-prompt-box", `"${chosen.name}" draws no prompt box, so words, tweak marks and refs written there reach nobody.`, fixOn(at, "keep only notes saying what the user picks in the panel."));
  }
  if (written && chosen.promptWhen !== undefined && !takesPromptHere(node, chosen)) {
    return refuse("prompt-box-gated-off", `"${chosen.name}" draws its prompt box only while ${gateWords(chosen.promptWhen)}, so words, tweak marks and refs written there reach nobody.`);
  }
  return { ok: true };
}

/**
 * Whether a node's dialogue lines suit its model (inner#1825 design 8.5): on
 * the dialogue side of a model whose speakers stand in for its voice the
 * lines are what is read, in place of the prompt, each naming one of the
 * speakers; elsewhere a node sends no lines.
 * @param node - The node.
 * @param chosen - Its model.
 * @param at - The node, as a fix names it.
 * @returns Whether it stands, and what is wrong when it does not.
 * @throws {never} Never.
 */
function checkLines(node: ProposalNode, chosen: ModelInfo, at: NodeLabel): ProposalVerdict {
  const entry = proposalModelEntry(node);
  const standIn = standInOf(entry);
  if (standIn === null || entry === undefined) {
    return node.lines === undefined
      ? { ok: true }
      : refuse("lines-without-stand-in", `"${chosen.name}" reads in one voice, and lines are a dialogue between named speakers.`, fixOn(at, "leave lines out."));
  }
  const params = node.params ?? {};
  if (node.lines === undefined) {
    return onDialogueSide(node)
      ? refuse("lines-missing", `With speakers in its params "${chosen.name}" reads a dialogue, and its lines are what is read.`, fixOn(at, "give lines, one per turn, each { speaker, prompt }: speaker the number of a speaker in params counted from 1, prompt only the words said, with no name or colon in front."))
      : { ok: true };
  }
  const complete = completeEntries(params[standIn.name], entry.params[standIn.name]?.fields ?? {}).length;
  if (complete < standIn.min) {
    return refuse("speakers-missing", `"${chosen.name}" reads a dialogue between ${String(standIn.min)} speakers, each named and voiced in params ${standIn.name}, and this proposal completes ${String(complete)} of them.`);
  }
  if ((node.prompt?.length ?? 0) > 0) {
    return refuse("lines-with-prompt", "With lines the main prompt is not sent; its words, refs and notes go in the lines.", fixOn(at, "leave prompt out."));
  }
  const count = Array.isArray(params[standIn.name]) ? (params[standIn.name] as unknown[]).length : 0;
  const stray = node.lines.findIndex((line) => line.speaker < 1 || line.speaker > count);
  if (stray >= 0) {
    return refuse("line-speaker-out-of-range", `Line ${String(stray + 1)} names speaker ${String(node.lines[stray]?.speaker)}, and "${node.name}" has ${String(count)} speakers, numbered from 1.`);
  }
  return { ok: true };
}

/**
 * The refusal for a ref to a node that is not in the generation's pool.
 * @param proposal - The whole proposal.
 * @param node - The generation.
 * @param chosen - Its model.
 * @param arriving - The nodes going into it, each with its entry.
 * @param stray - The index the ref names.
 * @param at - The generation, as a fix names it.
 * @returns The refusal.
 * @throws {never} Never.
 */
function strayRefReason(
  proposal: CanvasProposal,
  node: ProposalNode,
  chosen: ModelInfo,
  arriving: readonly Arriving[],
  stray: number,
  at: NodeLabel,
): Refusal {
  const named = proposal.nodes[stray];
  // The stray index may be @'d more than once, and every copy has to go.
  const count = refsIn(node).filter((i) => i === stray).length;
  const takeOut = fixOn(at, `take every ${refAsSent(stray)} out.`);
  if (!named) return refuse("ref-outside", `A ref in "${node.name}" points outside the group: ${refAsSent(stray)}${timesNamed(count)}.`, takeOut);
  if (named === node) return refuse("ref-self", `"${node.name}" @s itself with ${refAsSent(stray)}${timesNamed(count)}, and a node cannot @ itself.`, takeOut);
  // Arriving another way -- an edge into a slot or the lyrics box, or a slot
  // filled through fills -- the node is already where it goes; a ref would
  // only send it a second time.
  const elsewhere = arriving.find(({ node: n }) => n === named);
  if (elsewhere) {
    return refuse("ref-arrives-otherwise", `"${named.name}" goes into "${node.name}" ${entryPhrase(elsewhere.entry, node.name)}, and only a node wired into the pool takes a ref.`);
  }
  const ways = waysOrNone(named, node, chosen);
  const byRefs = count > 1 ? `${String(count)} refs` : "a ref";
  const params = node.params ?? {};
  const pool = (waysIn(chosen, params).get(named.type) ?? []).find((way) => way.mark === "ref");
  if (pool === undefined || !entriesFor(chosen, named.type, holdingOf(named), params).some((entry) => entry.ref)) {
    return refuse("ref-not-pooled-no-pool", `"${named.name}" is @'d by ${byRefs} in "${node.name}", and only a node in its pool takes a ref, while "${chosen.name}" has no pool for ${aNode(named.type)}. ${ways}`, takeOut);
  }
  const held = goingWay(arriving, named.type, pool.into);
  return refuse("ref-not-pooled", `"${named.name}" is @'d by ${byRefs} in "${node.name}" but is not wired into its pool, and only a node in its pool takes a ref. ${ways} The pool of "${node.name}" takes ${roomOf(pool.room)} ${named.type} node(s) and holds ${namesOrNone(held)}.`);
}

/**
 * How many nodes a way takes, said for the agent.
 * @param room - The way's room.
 * @returns The number, or "any number" for a way with no cap.
 * @throws {never} Never.
 */
function roomOf(room: number): string {
  return Number.isFinite(room) ? String(room) : "any number of";
}

/**
 * Nodes, named for the agent.
 * @param nodes - The nodes.
 * @returns Their names, or "none".
 * @throws {never} Never.
 */
function namesOrNone(nodes: readonly ProposalNode[]): string {
  return nodes.length === 0 ? "none" : nodes.map((n) => `"${n.name}"`).join(", ");
}

/** What a generation's wiring settles: the nodes it takes by edge, and which of them sit in its pool. */
interface Wiring {
  arriving: Arriving[];
  pooled: number[];
}

/**
 * Whether every node reaching a generation goes a way its model has, within
 * that way's room, with the ref or note the way asks for.
 * @param proposal - The whole proposal.
 * @param node - The generation.
 * @param index - Its index.
 * @param chosen - Its model.
 * @param at - The generation, as a fix names it.
 * @param optionalNodes - The indices of the nodes standing for an optional input of a template this generation belongs to.
 * @param kept - What the proposal does with it when it is already on the canvas.
 * @returns What the wiring settles, or the refusal.
 * @throws {never} Never.
 */
function checkWiring(
  proposal: CanvasProposal,
  node: ProposalNode,
  index: number,
  chosen: ModelInfo,
  at: NodeLabel,
  optionalNodes: ReadonlySet<number>,
  kept?: KeptNode,
): Wiring | Refusal {
  const routing = routeEdges(proposal, index, chosen);
  if ("refusal" in routing) return routing;
  const filling = fillsOf(proposal, node, chosen, at);
  if ("refusal" in filling) return filling;
  const arriving = [...routing.routed, ...filling.filled];
  // Over a way's room is said first: every count below would otherwise ask
  // for a mark or note for a node that may not stay. Only the places drawn for
  // the node's settings are room.
  const params = node.params ?? {};
  for (const [kind, list] of waysIn(chosen, params)) {
    for (const option of list) {
      const going = goingWay(arriving, kind, option.into);
      if (going.length <= option.room) continue;
      const over = `"${chosen.name}" takes ${String(option.room)} ${kind} node(s) by "${option.into}", and ${String(going.length)} are going that way (${namesOrNone(going)}).`;
      // The rule for each kind of node going this way, and the room and
      // holders of every other way the kind has.
      const holdings = [...new Set(going.map(holdingOf))];
      const rules = holdings.map((holding) => waysSentence(holdingSubject(kind, holding), node, entriesFor(chosen, kind, holding, params)));
      const others = list.filter((way) => way !== option).map((way) => `"${way.into}" takes ${roomOf(way.room)} ${kind} node(s) and holds ${namesOrNone(goingWay(arriving, kind, way.into))}.`);
      return refuse("way-over-room", [over, ...rules, ...others].join(" "));
    }
  }
  // Every node arriving by an entry with a ref is @'d, and a ref @s only such
  // a node: the mention lands as one the user would insert from the pool.
  const pooled = arriving.filter(({ entry }) => entry.ref).map(({ node: n }) => proposal.nodes.indexOf(n));
  const refs = refsIn(node);
  const stray = refs.find((i) => !pooled.includes(i));
  if (stray !== undefined) return strayRefReason(proposal, node, chosen, arriving, stray, at);
  // Marks go where the words are sent: with shots, in the shot.
  const where = node.shots === undefined ? "in the prompt" : "in the shot";
  // Every one at once, so a single retry puts them all in.
  const unmentioned = pooled.filter((i) => !refs.includes(i) && kept?.mentioned?.has(i) !== true);
  if (unmentioned.length > 0) {
    const names = namesOrNone(unmentioned.flatMap((i) => proposal.nodes[i] ?? []));
    const each = unmentioned.map(refAsSent).join(", ");
    return refuse("ref-missing", `${names} ${unmentioned.length === 1 ? "is" : "are"} wired into the pool of "${node.name}" and no ref @s ${unmentioned.length === 1 ? "it" : "them"}. A node in the pool is used only where a ref @s it ${where}: ${each}.`);
  }
  // A node run on its own words takes what an edge brings with no note: those words are the user's.
  if (kept?.mentioned !== undefined) return { arriving, pooled };
  const asked = notesAsked(arriving, (n) => optionalNodes.has(proposal.nodes.indexOf(n)));
  const notes = notesIn(node);
  if (notes < asked.length) {
    return refuse("notes-missing", `"${node.name}" needs a note for each of ${asked.map(({ node: n, why }) => `"${n.name}" (${why})`).join(", ")}, and carries ${String(notes)}.`, fixOn(at, `give each one a note ${where}: which slot to pick it into, what to do first with a node that lands empty, or that an optional input can be left empty.`));
  }
  return { arriving, pooled };
}

/**
 * What the panel sends in place of each ref, the way it serialises it: a text
 * node's words, and a picture, clip or track as a neutral reference to its
 * place in its pool, numbered within its kind in the order the pool lists
 * them (inner#1743).
 * @param proposal - The whole proposal.
 * @param node - The generation.
 * @param pooled - The indices wired into its pool, in order.
 * @returns The words for one ref.
 * @throws {never} Never.
 */
function refWordsFor(proposal: CanvasProposal, node: ProposalNode, pooled: readonly number[]): (at: number) => string {
  const pool = node.type === "text"
    ? {}
    : referencePool(entryOf(node), node.mode ?? "");
  return (at) => {
    const target = proposal.nodes[at];
    if (!target) return "";
    if (target.type === "text") return promptPlainText(target.prompt ?? []);
    const kind = pool[target.type];
    if (kind?.mention === undefined) return "";
    const n = pooled.filter((i) => proposal.nodes[i]?.type === target.type).indexOf(at);
    return neutralReference(kind.param, n + 1);
  };
}

/**
 * The refusal the panel's gate gives, said for the agent.
 * @param verdict - The gate's verdict.
 * @param node - The generation.
 * @param chosen - Its model.
 * @param sent - The prompt as it goes out.
 * @param scripts - The text nodes @'d into it.
 * @param at - The generation, as a fix names it.
 * @returns The reason, or null where the gate lets it through.
 * @throws {never} Never.
 */
function gateReason(verdict: ExecuteVerdict, node: ProposalNode, chosen: ModelInfo, sent: string, scripts: readonly ProposalNode[], at: NodeLabel): Refusal | null {
  const model = chosen.name;
  // The storyboard counts only on a node writing its shots out.
  const board = node.shots === undefined ? undefined : chosen.storyboard;
  switch (verdict.refusal) {
    case "storyboard-shot-empty":
      return refuse("shot-empty", `Shot ${String(verdict.shot)} writes nothing. Every shot needs its own words.`);
    case "storyboard-too-many":
      return refuse("too-many-shots", `"${model}" takes at most ${String(verdict.limit)} shots, and this proposal gives ${String(verdict.found)}.`);
    case "storyboard-duration-mismatch":
      return refuse("shots-duration", `The shots add up to ${String(verdict.seconds?.shots)} seconds and ${String(board?.totalParam)} is ${String(verdict.seconds?.total)}.`);
    case "prompt-missing":
    case "style-missing":
      return refuse("prompt-missing", `"${model}" generates from what the prompt says, and this proposal writes nothing in it.`, fixOn(at, "write a prompt."));
    case "lyrics-missing":
      return refuse("lyrics-missing", `"${model}" sings the words in its lyrics box, and this proposal leaves it empty. ${slotSentence(chosen, node, "text", PANEL_EDITOR_PARAM)}`);
    case "prompt-too-long": {
      const written = [...extractPromptText(sent)].length;
      const holding = scripts.map((n) => `"${n.name}"`);
      return refuse("prompt-too-long", `"${model}" takes ${String(chosen.maxInputChars)} characters and this prompt is ${String(written)}${board === undefined ? "" : " with the shots written into it"}${holding.length > 0 ? `, counting the words in ${holding.join(", ")}` : ""}.`);
    }
    default:
      return null;
  }
}

/**
 * What a generation sends as its prompt: its lines written out as the script for a dialogue, the shots written into
 * one on a node with shots, else its prompt, each ref in the words that reach the model.
 * @param proposal - The whole proposal.
 * @param node - The generation.
 * @param chosen - Its model.
 * @param pooled - The nodes wired into its pool.
 * @returns The prompt sent, and the shots as written.
 * @throws {never} Never.
 */
function sentPrompt(proposal: CanvasProposal, node: ProposalNode, chosen: ModelInfo, pooled: readonly number[]): { sent: string; shots: { text: string; duration: NonNullable<ProposalNode["shots"]>[number]["duration"] }[] } {
  const refWords = refWordsFor(proposal, node, pooled);
  // The storyboard counts only on a node writing its shots out.
  const board = node.shots === undefined ? undefined : chosen.storyboard;
  const shots = (node.shots ?? []).map((shot) => ({ text: promptTextOf(shot.prompt, refWords), duration: shot.duration }));
  const sent = onDialogueSide(node)
    ? proposalDialogueText(node, (segments) => promptTextOf(segments, refWords))
    : board === undefined
      ? promptTextOf(node.prompt ?? [], refWords)
      : storyboardPrompt(board, shots.map((shot) => ({ prompt: shot.text, duration: shot.duration })));
  return { sent, shots };
}

/**
 * What a song model's lyrics box sends: the words of the nodes wired into it, a line apart, or with none wired the
 * lyrics it holds on the canvas.
 * @param node - The generation.
 * @param chosen - Its model.
 * @param arriving - The nodes wired into it and the way each comes in.
 * @param held - The lyrics it holds on the canvas; none for a new node.
 * @returns The lyrics, or undefined when the model draws no lyrics box with these settings.
 * @throws {never} Never.
 */
function lyricsSent(node: ProposalNode, chosen: ModelInfo, arriving: Wiring["arriving"], held = ""): string | undefined {
  if (waysIn(chosen, node.params ?? {}).get("text")?.some((way) => way.into === PANEL_EDITOR_PARAM) !== true) return undefined;
  const wired = arriving.filter(({ entry }) => entry.way.into === PANEL_EDITOR_PARAM);
  return wired.length === 0 ? held : wired.map(({ node: n }) => promptPlainText(n.prompt ?? [])).join("\n");
}

/**
 * The run a generation that passed {@link checkGenerateNode} sends, for asking whether an upstream takes it (#1521).
 * @param proposal - The whole proposal.
 * @param node - The generation.
 * @param index - Where it sits.
 * @param kept - What the proposal does with it when it is already on the canvas; a new node when left out.
 * @returns Its model, its params with the lyrics it sings, and its prompt as sent; undefined when its model or
 *   wiring does not resolve.
 * @throws {never} Never.
 */
export function generateRunOf(proposal: CanvasProposal, node: ProposalNode, index: number, kept?: KeptNode): { model: string; params: Record<string, unknown>; prompt: string } | undefined {
  const resolved = resolveModel(node, index);
  if ("refusal" in resolved) return undefined;
  // Which inputs are optional changes only a refusal's wording, and a refusal here means no run.
  const wiring = checkWiring(proposal, node, index, resolved.chosen, nodeLabel(proposal.nodes, index), new Set(), kept);
  if ("refusal" in wiring) return undefined;
  const lyrics = lyricsSent(node, resolved.chosen, wiring.arriving, kept?.lyrics);
  const entry = proposalModelEntry(node);
  return {
    model: resolved.chosen.name,
    // The params the landed node sends: on the side its switch is on, without the switch.
    params: { ...wireParams(entry, withStandInOn(entry, node.params ?? {})), ...(lyrics === undefined || lyrics === "" ? {} : { [PANEL_EDITOR_PARAM]: lyrics }) },
    // Cleaned as the worker cleans every prompt before it is sent, as the server asks about it.
    prompt: extractPromptText(sentPrompt(proposal, node, resolved.chosen, wiring.pooled).sent),
  };
}

/**
 * Whether the boxes a generation fills pass the gate Generate holds them to,
 * asked with the text they will hold. A note is left out of it.
 * @param proposal - The whole proposal.
 * @param node - The generation.
 * @param chosen - Its model.
 * @param wiring - What its wiring settled.
 * @param at - The generation, as a fix names it.
 * @param kept - What the proposal does with it when it is already on the canvas; a new node when left out.
 * @returns Whether it stands, and the gate's refusal when it does not.
 * @throws {never} Never.
 */
function checkPanelGate(proposal: CanvasProposal, node: ProposalNode, chosen: ModelInfo, wiring: Wiring, at: NodeLabel, kept?: KeptNode): ProposalVerdict {
  const { arriving, pooled } = wiring;
  // The storyboard counts only on a node writing its shots out.
  const board = node.shots === undefined ? undefined : chosen.storyboard;
  const scripts = pooled.flatMap((at) => {
    const target = proposal.nodes[at];
    return target?.type === "text" ? [target] : [];
  });
  const totalParam = board?.totalParam;
  const total = totalParam === undefined ? undefined : Number(node.params?.[totalParam] ?? chosen.params[totalParam]?.default);
  // A dialogue's words are its lines, each held to having words as the
  // panel holds the box, and sent as the script they write out.
  const refWords = refWordsFor(proposal, node, pooled);
  const blank = onDialogueSide(node) ? (node.lines ?? []).findIndex((line) => extractPromptText(promptTextOf(line.prompt, refWords)).length === 0) : -1;
  if (blank >= 0) return refuse("line-empty", `Line ${String(blank + 1)} writes nothing. Every line needs its own words.`);
  const { sent, shots } = sentPrompt(proposal, node, chosen, pooled);
  // A song model's lyrics box is a second box the panel holds to the same
  // gate: the words of the nodes wired into it, a line apart.
  const lyricsText = lyricsSent(node, chosen, arriving, kept?.lyrics);
  const lyricsRequired = lyricsText !== undefined;
  const verdict = evaluateExecute({
    promptText: sent,
    model: chosen.name,
    nodeExists: true,
    isSubmitting: false,
    promptRequired: takesPromptHere(node, chosen),
    ...(lyricsRequired ? { lyricsRequired, lyricsText: lyricsText ?? "" } : {}),
    ...(chosen.maxInputChars === undefined || kept?.mentioned !== undefined ? {} : { maxInputChars: chosen.maxInputChars }),
    ...(node.shots !== undefined && total !== undefined
      ? { storyboard: { shots, total, ...(board === undefined ? {} : { maxShots: board.maxShots }) } }
      : {}),
  });
  return (verdict === null ? null : gateReason(verdict, node, chosen, sent, scripts, at)) ?? { ok: true };
}

/**
 * The labels of the tweak blanks a node's words hold, once each, from its
 * prompt, every shot and every dialogue line.
 * @param node - The node.
 * @returns The labels, in the order they first appear.
 */
function tweakLabels(node: ProposalNode): string[] {
  return [...new Set(proposalMarkSegments(node).flatMap((segment) => (segment.slot?.kind === "tweak" ? [segment.slot.label] : [])))];
}

/** How a blank left in a generation's words is filled: the remedy every blank refusal gives. */
export const FILL_BLANKS = "write each one from what the user said, or ask them, make takes first, or choose it, as your working rules say, and send the words in its place.";

/**
 * The written nodes whose words a generation sends, as the run reads them:
 * each one a generation's words @, and each one routed into a song's lyrics
 * box (inner#1824). An edge that is only a creative link sends nothing.
 * @param proposal - The proposal, templates expanded.
 * @returns Their indices.
 */
function writtenNodesSent(proposal: CanvasProposal): Set<number> {
  const sent = new Set<number>();
  for (const [index, node] of proposal.nodes.entries()) {
    if (node.role !== "generate") continue;
    for (const segment of proposalMarkSegments(node)) if (segment.ref !== undefined) sent.add(segment.ref);
    // A generation whose model does not resolve is refused by its own check.
    const resolved = resolveModel(node, index);
    if ("refusal" in resolved) continue;
    const routing = routeEdges(proposal, index, resolved.chosen);
    if (!("routed" in routing)) continue;
    for (const { node: from, entry } of routing.routed) if (entry.way.into === PANEL_EDITOR_PARAM) sent.add(proposal.nodes.indexOf(from));
  }
  return sent;
}

/**
 * Whether the agent's proposal sends every generation with its words filled.
 * A blank left in them is something the result is made without, whoever
 * wrote it (#1361), a template's own blanks among them. A written node whose
 * words a generation sends, in its prompt or its lyrics, counts too
 * (inner#1824); any other is copy beside the generations, its blanks left to
 * the user. The panel applies a template with its blanks for the user to
 * fill, so only the agent's entry asks this.
 * @param proposal - The proposal, templates expanded.
 * @returns The verdict.
 * @throws {never} Never.
 */
export function checkBlanks(proposal: CanvasProposal): ProposalVerdict {
  const sent = writtenNodesSent(proposal);
  for (const [index, node] of proposal.nodes.entries()) {
    if (node.role !== "generate" && !(node.role === "written" && sent.has(index))) continue;
    const blanks = tweakLabels(node);
    if (blanks.length > 0) {
      return refuse("template-tweak-unfilled", `"${node.name}" still holds the blanks ${quoted(blanks)}.`, fixOn(nodeLabel(proposal.nodes, index), FILL_BLANKS));
    }
  }
  return { ok: true };
}

/** What a proposal does with a node already on the canvas that the node as judged does not say (inner#2039). */
export interface KeptNode {
  /** Whether Run generates it. */
  runs: boolean;
  /** The params the proposal sends; the rest of those it is judged with are the ones it holds. */
  sentParams: ReadonlySet<string>;
  /** The lyrics it holds in the mode it ends on, when the proposal wires none in. */
  lyrics?: string;
  /**
   * The proposal's nodes its own words still @; absent when the proposal sends it words. What its own words and the
   * material they @ come to is worked out where it runs, so a limit they break as they stand is the run's to report
   * (inner#2039).
   */
  mentioned?: ReadonlySet<number>;
  /** The material it holds beside what the proposal brings it. */
  sources: readonly HeldSource[];
}

/** One piece of material a node holds. */
export interface HeldSource {
  /** The param it goes into, or the pool. */
  into: string;
  /** Its kind, for one in the pool; absent when which words @ it, or what it is, is not known. */
  kind: string | undefined;
  /** Its address, where it holds a file now. */
  url?: string | undefined;
}

/**
 * Judge one generation node against the catalog and its own group.
 * @param proposal - The whole proposal, for reading the group around it.
 * @param node - The node being judged.
 * @param index - Where it sits, for naming it in a refusal.
 * @param optionalNodes - The indices of the nodes standing for an optional input of a template this generation belongs to, whose refs here are marked optional (inner#1811).
 * @param kept - What the proposal does with it when it is already on the canvas; a new node when left out.
 * @returns Whether it stands, and what is missing when it does not.
 * @throws {never} Never.
 */
export function checkGenerateNode(proposal: CanvasProposal, node: ProposalNode, index: number, optionalNodes: ReadonlySet<number>, kept?: KeptNode): ProposalVerdict {
  const resolved = resolveModel(node, index);
  if ("refusal" in resolved) return resolved;
  const { chosen } = resolved;
  const at = nodeLabel(proposal.nodes, index);
  const settings = checkSettings(node, chosen, at, kept?.sentParams);
  if (!settings.ok) return settings;
  const wiring = checkWiring(proposal, node, index, chosen, at, optionalNodes, kept);
  if ("refusal" in wiring) return wiring;
  return kept?.runs === false ? { ok: true } : checkPanelGate(proposal, node, chosen, wiring, at, kept);
}
