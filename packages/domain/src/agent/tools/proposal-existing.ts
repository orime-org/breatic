// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A canvas proposal on nodes already on the canvas (inner#2039).
 *
 * A node may stand for a canvas node by id (`existing`). It is checked against
 * the canvas as this conversation last read it, as a document proposal is
 * checked against the blocks read (`propose-document-edit.ts`): what was never
 * read, or reached the model short, is turned away to be read first; what was
 * read but does not hold is refused with the rule and the facts read.
 *
 * Two views come out. The judged view lays each existing node's changes over
 * what was read, so the proposal's checks and its prices see the settings the
 * node will run with; a node only referenced, holding a result or material,
 * stands as material there. The answer view keeps what the proposal changes,
 * and each node it acts on as read, whole (`before`): the card shows the old
 * values from it, and the press lands only while the node still reads the same.
 */
import {
  GENERATION_SETTINGS,
  OUTPUT_COUNT_TASK_TYPES,
  outputCountFor,
  PANEL_EDITOR_PARAM,
  RELAXED_MODERATION,
  markedSegments,
  readRecordOf,
  runsOnRun,
  type CanvasProposal,
  type ProposalNode,
  type ReadCanvas,
  type ReadCanvasNode,
  type ReadRecord,
} from "@breatic/shared";

import { turnedAway } from "@domain/agent/tools/failure.js";
import type { inputSchema } from "@domain/agent/tools/proposal-input.js";
import { hasRing } from "@domain/agent/tools/proposal-group-checks.js";
import { onDialogueSide, proposalModelEntry } from "@domain/agent/tools/proposal-dialogue.js";
import { takesPromptHere, type HeldSource, type KeptNode } from "@domain/agent/tools/proposal-generate-check.js";
import { chosenModelOf, refsIn } from "@domain/agent/tools/proposal-routing.js";
import { modelsForMode } from "@domain/model-catalog/mode-catalog.js";
import type { z } from "zod";

/** What the model sent. */
type Sent = z.infer<typeof inputSchema>;

/** One node as the model sent it. */
type SentNode = Sent["nodes"][number];

/** What the checks need to know about the existing nodes of a proposal, by index. */
export interface ExistingView {
  /** Existing nodes the proposal keeps, changed or not. */
  kept: ReadonlyMap<number, KeptNode>;
  /** Existing nodes the proposal removes. */
  removed: ReadonlySet<number>;
  /** Existing nodes whose words are the ones read, not the agent's. */
  wordsRead: ReadonlySet<number>;
  /**
   * An existing node as the answer carries it, from the node as resolved: its
   * changes, the node as read (`before`) and what it stands for; undefined for a
   * new node.
   */
  answerNode: (index: number, resolved: ProposalNode) => ProposalNode | undefined;
  /**
   * A generation on the canvas the proposal runs, as it stands with none of the proposal's changes: the node and what
   * it holds; undefined for any other node. A limit the node breaks as it stands is the run's to report (inner#2039).
   */
  standing: (index: number) => StandingNode | undefined;
  /** The address of the file an existing node holds when the proposal's generations run; undefined when it holds none, or its next one is not made yet. */
  fileOf: (index: number) => string | undefined;
  /** The canvas the proposal goes to. */
  canvas: { spaceId: string; spaceName: string };
}

/** A generation on the canvas as it stands: the node as it would run, and what it holds. */
export interface StandingNode {
  node: ProposalNode;
  kept: KeptNode;
}

/** A proposal with existing nodes, laid out for the checks. */
export interface ExistingPlan {
  /** The proposal the checks judge, each existing node's changes laid over what was read. */
  judged: Sent;
  view: ExistingView;
}

/** A proposal refused before its checks run. */
export interface PlanRefused {
  reason: string;
}

/**
 * A node as the model sees it named: its name and its id on the canvas.
 * @param read - The node as read.
 * @returns The label.
 * @throws {never} Never.
 */
function named(read: ReadCanvasNode): string {
  return `"${read.name}" (${read.id})`;
}

/** What a node holds to generate from; the mode, model and settings every picture, video and audio node has do not count. */
const GENERATES_FROM = ["prompt", "shots", "heldShots", "lines", "promptsByMode", "lyricsByMode", "slots"] as const;

/**
 * Whether a picture, video or audio node holds nothing yet: no material or
 * result, and nothing to generate one from. It waits for the user's file.
 * @param read - The node as read.
 * @returns True when it does.
 * @throws {never} Never.
 */
function holdsNothing(read: ReadCanvasNode): boolean {
  const generation = read.generation;
  return read.content === undefined && GENERATES_FROM.every((key) => Object.keys(generation?.[key] ?? {}).length === 0);
}

/**
 * The role a canvas node plays in a proposal: words, a generation, or
 * material. An empty node the proposal neither generates into nor feeds
 * stands for the material the user puts in it.
 * @param node - The node as sent.
 * @param read - The node as read.
 * @param fed - Whether the proposal wires an edge into it.
 * @returns Its role.
 * @throws {never} Never.
 */
function roleOf(node: SentNode, read: ReadCanvasNode, fed: boolean): ProposalNode["role"] {
  if (read.type === "text") return "written";
  const waits = holdsNothing(read) && !changesSettings(node) && node.rerun !== true && !fed;
  return read.generation === undefined || waits ? "source" : "generate";
}

/**
 * Whether a sent node changes any of a generation's settings.
 * @param node - The node as sent.
 * @returns True when it does.
 * @throws {never} Never.
 */
function changesSettings(node: SentNode): boolean {
  return GENERATION_SETTINGS.some((key) => node[key] !== undefined);
}

/**
 * Whether a sent node changes anything of the node it stands for.
 * @param node - The node as sent.
 * @returns True when it does.
 * @throws {never} Never.
 */
function changesAnything(node: SentNode): boolean {
  return node.name !== undefined || changesSettings(node);
}

/**
 * The fields a sent node replaces whose words reached the model cut short.
 * @param node - The node as sent.
 * @param read - The node as read.
 * @param sung - Whether the proposal wires an edge into its lyrics box.
 * @returns The field names.
 * @throws {never} Never.
 */
function cutFieldsReplaced(node: SentNode, read: ReadCanvasNode, sung: boolean): string[] {
  const replaced = [
    ...(node.prompt === undefined ? [] : [read.type === "text" ? "text" : "prompt"]),
    ...(node.shots === undefined ? [] : ["shots"]),
    ...(node.lines === undefined ? [] : ["lines"]),
    ...(sung ? ["lyrics"] : []),
    ...Object.keys(node.params ?? {}),
  ];
  return replaced.filter((field) => read.cut.includes(field));
}

/**
 * A read generation's params a proposal is checked with: the ones the user
 * sets, without the ones the canvas fills from wired nodes, which the read
 * holds as their addresses, a draft its runs do not make off (inner#2496), and the relaxed moderation they go out with
 * on (inner#2512).
 * @param read - The node as read.
 * @returns The params.
 * @throws {never} Never.
 */
function ownParamsRead(read: ReadCanvasNode): Record<string, unknown> {
  const generation = read.generation;
  if (generation === undefined || read.type === "text") return {};
  const reachable = modelsForMode(read.type as Exclude<ProposalNode["type"], "text">, generation.mode);
  const declared = reachable.available ? (reachable.models.find((m) => m.name === generation.model)?.params ?? {}) : {};
  const own = Object.fromEntries(Object.entries(generation.params).filter(([name]) => declared[name]?.filledBySource !== true));
  return { ...own, ...(read.draftOff === true && { draft: false }), ...(read.relaxed === true && { [RELAXED_MODERATION]: true }) };
}

/**
 * An existing node as the checks judge it: what it ends with, words read written back as the segments a proposal
 * writes, each mark a box shows as words read back to the mark it stands for (`markedSegments`).
 * @param node - The node as sent.
 * @param read - The node as read.
 * @param fed - Whether the proposal wires an edge into it.
 * @returns The node.
 * @throws {never} Never.
 */
function judgedNode(node: SentNode, read: ReadCanvasNode, fed: boolean): SentNode {
  const name = node.name ?? read.name;
  const generation = read.generation;
  const base = { type: node.type, name, existing: read.id, ...(node.template === undefined ? {} : { template: node.template }) };
  if (read.type === "text") {
    return { ...base, role: "written", prompt: node.prompt ?? (read.text === undefined ? [] : [{ text: read.text }]) };
  }
  // A node only referenced, holding a result or material, is material to what it feeds.
  const referenced = !changesSettings(node) && node.rerun !== true && !fed && read.content !== undefined;
  if (generation === undefined || referenced || roleOf(node, read, fed) === "source") {
    return { ...base, role: "source", ...(read.content === undefined ? {} : { material: read.content }) };
  }
  const model = node.model ?? generation.model;
  const params = node.model !== undefined && node.model !== generation.model ? (node.params ?? {}) : { ...ownParamsRead(read), ...node.params };
  const mode = node.mode ?? generation.mode;
  const run = { ...base, role: "generate", mode, model, params } as ProposalNode;
  const chosen = chosenModelOf(run);
  // The words go out one way: words sent replace the words held, whichever of prompt, shots or lines they are. With
  // none sent the run sends what the node holds, as its panel does: its shots where the model takes shots, its lines on
  // the dialogue side, else the box of the mode it ends on, where the model draws one.
  const rewritten = sendsWords(node);
  const keepsMode = mode === generation.mode;
  const heldShots = rewritten || (chosen !== undefined && chosen.storyboard === undefined) ? undefined : generation.shots;
  const heldLines = rewritten || heldShots !== undefined || !keepsMode || !onDialogueSide(run) ? undefined : generation.lines;
  const box = rewritten || heldShots !== undefined || heldLines !== undefined || (chosen !== undefined && !takesPromptHere(run, chosen))
    ? undefined
    : ((keepsMode ? generation.prompt : undefined) ?? generation.promptsByMode?.[mode]);
  const prompt = node.prompt ?? (box === undefined ? undefined : markedSegments(box));
  const shots = node.shots ?? heldShots?.map((shot) => ({ prompt: markedSegments(shot.prompt), duration: shot.duration }));
  const lines = node.lines ?? heldLines?.map((line) => ({ speaker: line.speaker, prompt: markedSegments(line.prompt) }));
  // A model that makes one result leaves the count the node holds unsent; a held count the model does not offer runs as
  // its panel shows it, the model's first (inner#2370).
  const entry = proposalModelEntry(run);
  const counts = OUTPUT_COUNT_TASK_TYPES.includes(entry?.modality ?? node.type);
  const held = counts && generation.outputCount !== undefined ? outputCountFor(generation.outputCount, entry?.outputs_per_run) : undefined;
  const outputCount = node.outputCount ?? held;
  return {
    ...base,
    role: "generate",
    mode,
    model,
    params,
    ...(prompt === undefined ? {} : { prompt }),
    ...(shots === undefined ? {} : { shots }),
    ...(lines === undefined ? {} : { lines }),
    ...(outputCount === undefined ? {} : { outputCount }),
    ...(node.fills === undefined ? {} : { fills: node.fills }),
  } as SentNode;
}

/**
 * Whether a sent node carries words for the node it stands for.
 * @param node - The node as sent.
 * @returns True when it does.
 * @throws {never} Never.
 */
function sendsWords(node: SentNode): boolean {
  return node.prompt !== undefined || node.shots !== undefined || node.lines !== undefined;
}

/**
 * Whether the proposal wires an edge into a node's lyrics box.
 * @param sent - What the model sent.
 * @param index - Where the node sits.
 * @returns True when it does.
 * @throws {never} Never.
 */
function sings(sent: Sent, index: number): boolean {
  return sent.edges.some((edge) => edge.toIndex === index && edge.into === PANEL_EDITOR_PARAM);
}

/**
 * The address a slot holds its pick by: the pick itself, or its `url` in a slot that keeps its cover too.
 * @param held - What the slot stores.
 * @returns The address, or undefined when it holds none.
 * @throws {never} Never.
 */
function addressIn(held: unknown): string | undefined {
  const url = typeof held === "object" && held !== null && "url" in held ? held.url : held;
  return typeof url === "string" ? url : undefined;
}

/**
 * The material a generation on the canvas holds beside what the proposal
 * brings it: what its slots hold, and the nodes its own words still @.
 * @param sent - What the model sent.
 * @param index - Where the node sits.
 * @param read - The node as read.
 * @param mentioned - The ids of the nodes its own words still @.
 * @param reads - The nodes read, by id.
 * @param madeAgain - The ids of the nodes the proposal generates again, whose files are not made yet.
 * @returns The material.
 * @throws {never} Never.
 */
function heldSources(sent: Sent, index: number, read: ReadCanvasNode, mentioned: readonly string[], reads: ReadonlyMap<string, ReadCanvasNode>, madeAgain: ReadonlySet<string>): HeldSource[] {
  const node = sent.nodes[index] as SentNode;
  const generation = read.generation;
  if (generation === undefined) return [];
  const brought = sent.edges.filter((edge) => edge.toIndex === index);
  const slots = Object.entries(generation.slots?.[node.mode ?? generation.mode] ?? {}).flatMap(([into, value]): HeldSource[] =>
    node.fills?.[into] !== undefined || brought.some((edge) => edge.into === into)
      ? []
      : (Array.isArray(value) ? value : [value]).map((held) => ({ into, kind: undefined, url: addressIn(held) })));
  // The read names what any of its boxes @; which box it runs is known only when it holds one.
  const oneBox = (node.mode ?? generation.mode) === generation.mode && Object.keys(generation.promptsByMode ?? {}).length <= 1 && generation.heldShots === undefined;
  const wired = new Set(brought.map((edge) => sent.nodes[edge.fromIndex]?.existing));
  return [...slots, ...mentioned.filter((id) => !wired.has(id)).map((id) => ({ into: "pool", kind: oneBox ? reads.get(id)?.type : undefined, url: madeAgain.has(id) ? undefined : reads.get(id)?.content }))];
}

/**
 * What an existing node the proposal changes, runs again or removes was when
 * read: the whole node, which the press finds unchanged or stops at, as a
 * write conditional on a resource's version is refused when it changed
 * (inner#2039); a node only referenced records nothing.
 * @param node - The node as sent.
 * @param read - The node as read.
 * @returns The node as read, or undefined for a node only referenced.
 * @throws {never} Never.
 */
function beforeOf(node: SentNode, read: ReadCanvasNode): ReadRecord | undefined {
  if (!changesAnything(node) && node.rerun !== true && node.remove !== true) return undefined;
  return readRecordOf(read);
}

/**
 * An existing node as the proposal names it: what it stands for, its role read
 * off the canvas, and the marks it carries, before its words are resolved.
 * @param node - The node as sent.
 * @param read - The node as read.
 * @param fed - Whether the proposal wires an edge into it.
 * @returns The node, enough to tell whether Run generates it.
 * @throws {never} Never.
 */
function namedNode(node: SentNode, read: ReadCanvasNode, fed: boolean): ProposalNode {
  const settings = Object.fromEntries(GENERATION_SETTINGS.flatMap((key) => (node[key] === undefined ? [] : [[key, node[key]]])));
  return {
    ...settings,
    role: roleOf(node, read, fed),
    type: read.type as ProposalNode["type"],
    name: node.name ?? read.name,
    existing: read.id,
    ...(node.rerun === true ? { rerun: true as const } : {}),
    ...(node.remove === true ? { remove: true as const } : {}),
  };
}

/**
 * An existing node as the answer carries it: what it stands for, its role and
 * name, only the fields the proposal changes, and the node as read (`before`).
 * Its words are the resolved ones, so a style paragraph lands as any does; its
 * params are only the ones the proposal sets. A node Run generates also
 * carries the mode and model it runs with.
 * @param node - The node as sent.
 * @param read - The node as read.
 * @param resolved - The node as resolved and judged.
 * @param fed - Whether the proposal wires an edge into it.
 * @returns The node.
 * @throws {never} Never.
 */
function answerNode(node: SentNode, read: ReadCanvasNode, resolved: ProposalNode, fed: boolean): ProposalNode {
  const named = namedNode(node, read, fed);
  const runs = runsOnRun(named);
  const words = {
    ...(node.prompt === undefined ? {} : { prompt: resolved.prompt }),
    ...(node.shots === undefined ? {} : { shots: resolved.shots }),
    ...(node.lines === undefined ? {} : { lines: resolved.lines }),
  };
  const before = beforeOf(node, read);
  return {
    ...named,
    ...words,
    ...(runs ? { mode: resolved.mode, model: resolved.model } : {}),
    ...(runs && resolved.takesPrompt !== undefined ? { takesPrompt: resolved.takesPrompt } : {}),
    ...(before === undefined ? {} : { before }),
  };
}

/**
 * Which node a ref, an edge or a fill of the proposal draws on, and from where.
 * @param sent - What the model sent.
 * @returns Each index drawn on, with what draws on it.
 * @throws {never} Never.
 */
function drawnOn(sent: Sent): Array<{ index: number; by: string }> {
  return [
    ...sent.edges.flatMap((edge) => [{ index: edge.fromIndex, by: "an edge" }, { index: edge.toIndex, by: "an edge" }]),
    ...sent.nodes.flatMap((node) => refsIn(node as ProposalNode).map((index) => ({ index, by: "a ref" }))),
    ...sent.nodes.flatMap((node) => Object.values(node.fills ?? {}).flat().map((index) => ({ index, by: "fills" }))),
  ];
}

/** A character of a script that puts spaces between words, where a name runs on only into a longer word. */
const SPACED_SCRIPT = /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Arabic}\p{N}]/u;

/**
 * Whether words hold an @ and a name, not the start of a longer word: in a
 * script that spaces its words the name must end there; Chinese, Japanese,
 * Korean and Thai run a name straight into the words after it.
 * @param words - The words.
 * @param name - The name.
 * @returns True when they do.
 * @throws {never} Never.
 */
function mentions(words: string, name: string): boolean {
  const typed = `@${name}`;
  const spacedEnd = SPACED_SCRIPT.test(name.slice(-1));
  for (let at = words.indexOf(typed); at !== -1; at = words.indexOf(typed, at + 1)) {
    const next = words.charAt(at + typed.length);
    if (!(spacedEnd && SPACED_SCRIPT.test(next))) return true;
  }
  return false;
}

/**
 * The first node of a proposal whose words write a node of the canvas as an @
 * and its name: the name of a node read, or one the words of a node read @,
 * which need not be read itself.
 * @param sent - What the model sent.
 * @param canvas - The canvas as read.
 * @returns The node's index, the name typed and the id it stands for, or undefined.
 * @throws {never} Never.
 */
function typedMention(sent: Sent, canvas: ReadCanvas): { at: number; name: string; id: string } | undefined {
  const idOf = new Map<string, string>([
    ...canvas.nodes.flatMap((node) => Object.entries(node.mentions ?? {}).map(([id, name]): [string, string] => [name, id])),
    ...canvas.nodes.map((node): [string, string] => [node.name, node.id]),
  ]);
  const names = [...idOf].filter(([name]) => name !== "").sort(([a], [b]) => b.length - a.length);
  for (const [at, node] of sent.nodes.entries()) {
    // A text node's words land as plain text, where a ref writes nothing.
    if (node.type === "text") continue;
    const segments = [...(node.prompt ?? []), ...(node.shots ?? []).flatMap((shot) => shot.prompt), ...(node.lines ?? []).flatMap((line) => line.prompt)];
    const words = segments.map((segment) => ("text" in segment && typeof segment.text === "string" ? segment.text : "")).join(" ");
    const found = names.find(([name]) => mentions(words, name));
    if (found !== undefined) return { at, name: found[0], id: found[1] };
  }
  return undefined;
}

/**
 * The canvas a proposal names, as this conversation last read it.
 * @param spaceId - The canvas the proposal names.
 * @param readCanvases - Each canvas as last read.
 * @returns The canvas.
 * @throws {Error} When the conversation has not read it, saying to read it first.
 */
function canvasRead(spaceId: string, readCanvases: readonly ReadCanvas[]): ReadCanvas {
  const read = readCanvases.find((canvas) => canvas.spaceId === spaceId);
  if (read !== undefined) return read;
  throw turnedAway(
    `Canvas ${spaceId} has not been read in this conversation, so none of its nodes can be proposed on. ` +
      "Read the canvas first, then propose on the nodes it shows.",
  );
}

/**
 * A proposal's existing nodes checked against the canvas as read, and the two
 * views the rest of the check and the answer read; undefined for a proposal
 * that names no existing node.
 * @param sent - What the model sent.
 * @param readCanvases - Each canvas this conversation read.
 * @returns The plan, a refusal, or undefined.
 * @throws {Error} When the canvas or a node was not read, or not read whole where the proposal needs it.
 */
export function planExisting(sent: Sent, readCanvases: readonly ReadCanvas[]): ExistingPlan | PlanRefused | undefined {
  const named0 = sent.nodes.flatMap((node, index) => (node.existing === undefined ? [] : [{ node, index, id: node.existing }]));
  if (named0.length === 0) return undefined;
  if (sent.space_id === undefined) {
    return { reason: `${String(named0.length)} node(s) name a node on the canvas with existing, and the proposal names no canvas: space_id names the canvas those nodes are on.` };
  }
  const canvas = canvasRead(sent.space_id, readCanvases);
  const reads = new Map(canvas.nodes.map((node) => [node.id, node]));
  const seen = new Set<string>();
  const readAt = new Map<number, ReadCanvasNode>();
  for (const { node, index, id } of named0) {
    if (seen.has(id)) return { reason: `Two nodes of the proposal stand for ${id}, and one canvas node is one node of a proposal.` };
    seen.add(id);
    const read = reads.get(id);
    if (read === undefined) {
      throw turnedAway(`Node ${id} is not among the nodes read of canvas ${JSON.stringify(canvas.spaceName)}; a node an earlier proposal changed counts as unread, since whether the user applied it is not known. Read it first (request_space_content with its id in node_ids), then propose on it.`);
    }
    if (node.remove === true && (changesAnything(node) || node.rerun === true)) {
      return { reason: `${named(read)} is removed and changed in one node; a node removed carries nothing but remove.` };
    }
    if (node.material !== undefined || (node.template !== undefined && !("input" in node.template))) {
      return { reason: `${named(read)} is already on the canvas, where its material stays as it is; ${node.material !== undefined ? "other material" : "a template's node"} goes into a new node.` };
    }
    if (node.type !== read.type) return { reason: `${named(read)} is ${read.type === "text" ? "a text" : `an ${read.type}`} node on the canvas, and the proposal sends it as ${node.type}.` };
    // Lyrics an edge of the proposal writes replace the node's own.
    const sung = sings(sent, index);
    const acts = changesAnything(node) || node.rerun === true || node.remove === true || sung;
    if (read.partial && acts) {
      throw turnedAway(`${named(read)} reached you as its name alone, so what it holds was not read. Read it whole first (request_space_content with its id in node_ids), then propose on it.`);
    }
    if (node.rerun === true && (read.type === "text" || read.generation === undefined)) {
      return { reason: `${named(read)} holds ${read.type === "text" ? "words" : "material"} and generates nothing on the canvas; rerun runs a generation again.` };
    }
    const cut = cutFieldsReplaced(node, read, sung);
    if (cut.length > 0) {
      throw turnedAway(`The ${cut.join(" and ")} of ${named(read)} reached you cut short, so a replacement would drop words you did not read. Read the node whole first (request_space_content with its id in node_ids).`);
    }
    if (read.locked && acts) return { reason: `${named(read)} is locked, and a locked node is not changed, run or removed; the user unlocks it first. A locked node can still feed other nodes.` };
    readAt.set(index, read);
  }

  const removed = new Set(named0.filter(({ node }) => node.remove === true).map(({ index }) => index));
  const used = drawnOn(sent).find(({ index }) => removed.has(index));
  if (used !== undefined) {
    const read = readAt.get(used.index);
    return { reason: `${read === undefined ? `node ${String(used.index)}` : named(read)} is removed, and ${used.by} of the proposal still draws on it.` };
  }

  const fed = new Set(sent.edges.map((edge) => edge.toIndex));
  const runs = new Set([...readAt].filter(([index, read]) => runsOnRun(namedNode(sent.nodes[index] as SentNode, read, fed.has(index)))).map(([index]) => index));
  for (const node of sent.nodes) {
    for (const index of Object.values(node.fills ?? {}).flat()) {
      const read = readAt.get(index);
      if (read !== undefined && runs.has(index)) {
        return { reason: `fills takes material, and ${named(read)} generates again on Run, so its new result is not there to take yet; a generation goes into a slot by an edge with into naming the slot.` };
      }
    }
  }

  // A node of the canvas is @'d by a ref; written as words, the @ lands as words and draws on nothing.
  const typed = typedMention(sent, canvas);
  if (typed !== undefined) {
    const unread = reads.has(typed.id) ? "" : ` (node ${typed.id}, not read: request_space_content with its id in node_ids reads it)`;
    return { reason: `Node ${String(typed.at)} writes "@${typed.name}" as words, and "${typed.name}" is a node on the canvas${unread}; words @ a node only by a ref: name it in the proposal (existing for one already there) and write { ref: its index } where the @ goes.` };
  }

  // A generation on the canvas with no result has nothing for what draws on it until it runs.
  const takenFrom = new Set([
    ...sent.edges.map((edge) => edge.fromIndex),
    ...sent.nodes.flatMap((node) => [...refsIn(node as ProposalNode), ...Object.values(node.fills ?? {}).flat()]),
  ]);
  for (const index of takenFrom) {
    const read = readAt.get(index);
    if (read?.generation !== undefined && read.content === undefined && !holdsNothing(read) && !runs.has(index)) {
      return { reason: `${named(read)} is a generation that holds no result yet and does not run here, so what draws on it has nothing to take; mark it rerun to generate it first.` };
    }
  }
  // A slot or the lyrics box is what its node runs on: an edge into one changes the node's run, as new words do.
  for (const [index, read] of readAt) {
    const edge = runs.has(index) ? undefined : sent.edges.find((one) => one.toIndex === index && one.into !== undefined && one.into !== "pool");
    if (edge === undefined) continue;
    return { reason: `An edge puts node ${String(edge.fromIndex)} into "${String(edge.into)}" of ${named(read)}, which does not run here; ${named(read)} runs on what feeds it there, so mark ${named(read)} rerun.` };
  }

  const unwired = new Set((sent.removeEdges ?? []).map(({ fromIndex, toIndex }) => `${sent.nodes[fromIndex]?.existing ?? ""}>${String(toIndex)}`));
  const removedIds = new Set([...removed].map((index) => sent.nodes[index]?.existing));
  /**
   * The nodes a node's own words still @ once the proposal lands.
   * @param index - Where the node sits.
   * @returns Their ids; none when the proposal sends it words.
   */
  const ownMentions = (index: number): string[] => {
    const node = sent.nodes[index];
    if (node === undefined || sendsWords(node)) return [];
    return Object.keys(readAt.get(index)?.mentions ?? {}).filter((id) => !removedIds.has(id) && !unwired.has(`${id}>${String(index)}`));
  };
  // Run waits for each generation before the ones that @ it, the nodes' own words included.
  const ownWaits = [...runs].flatMap((toIndex) => {
    const own = ownMentions(toIndex);
    return named0.flatMap(({ id, index: fromIndex }) => (runs.has(fromIndex) && own.includes(id) ? [{ fromIndex, toIndex }] : []));
  });
  if (ownWaits.length > 0 && hasRing({ ...sent, edges: [...sent.edges, ...ownWaits] } as CanvasProposal)) {
    const waiting = [...new Set(ownWaits.flatMap(({ fromIndex, toIndex }) => [fromIndex, toIndex]))].flatMap((index) => {
      const read = readAt.get(index);
      return read === undefined ? [] : [named(read)];
    });
    return { reason: `${waiting.join(" and ")} @ each other, and each one run here waits for the other's new result; run them in separate proposals.` };
  }

  for (const edge of sent.removeEdges ?? []) {
    const from = readAt.get(edge.fromIndex);
    const to = readAt.get(edge.toIndex);
    if (from === undefined || to === undefined) {
      const which = from === undefined ? edge.fromIndex : edge.toIndex;
      const node = sent.nodes[which];
      return { reason: `removeEdges names an edge ending at node ${String(which)}${node?.name === undefined ? "" : ` ("${node.name}")`}, which is not a node on the canvas; only edges between existing nodes are removed.` };
    }
    if (!canvas.edges.some((e) => e.source === from.id && e.target === to.id)) {
      return { reason: `removeEdges names an edge from ${named(from)} to ${named(to)}, and the canvas as read has no such edge.` };
    }
  }

  const judgedNodes = sent.nodes.map((node, index) => {
    const read = readAt.get(index);
    return read === undefined ? node : judgedNode(node, read, fed.has(index));
  });
  const madeAgain = new Set([...runs].flatMap((index) => readAt.get(index)?.id ?? []));
  const wordsRead = new Set(
    [...readAt.keys()].filter((index) => {
      const node = sent.nodes[index];
      return node !== undefined && !sendsWords(node);
    }),
  );
  return {
    judged: { ...sent, nodes: judgedNodes },
    view: {
      kept: new Map([...readAt].flatMap(([index, read]): Array<[number, KeptNode]> => {
        const node = sent.nodes[index];
        const { generation } = read;
        const lyrics = sings(sent, index) ? undefined : generation?.lyricsByMode?.[node?.mode ?? generation.mode];
        const sentParams = new Set(Object.keys(node?.params ?? {}));
        const own = ownMentions(index);
        const mentioned = wordsRead.has(index) ? new Set(named0.flatMap((one) => (own.includes(one.id) ? [one.index] : []))) : undefined;
        return removed.has(index)
          ? []
          : [[index, {
            runs: runs.has(index),
            sentParams,
            ...(lyrics === undefined ? {} : { lyrics }),
            ...(mentioned === undefined ? {} : { mentioned }),
            sources: heldSources(sent, index, read, own, reads, madeAgain),
          }]];
      })),
      removed,
      wordsRead,
      answerNode: (index, resolved) => {
        const read = readAt.get(index);
        const node = sent.nodes[index];
        return read === undefined || node === undefined ? undefined : answerNode(node, read, resolved, fed.has(index));
      },
      standing: (index) => {
        const read = readAt.get(index);
        const generation = read?.generation;
        if (read === undefined || generation === undefined || !runs.has(index) || removed.has(index)) return undefined;
        // Run again as it is: nothing sent on it and no edge of the proposal into it.
        const bare = { role: "generate", type: read.type, existing: read.id, rerun: true } as SentNode;
        const alone = { ...sent, nodes: sent.nodes.map((node, at) => (at === index ? bare : node)), edges: sent.edges.filter((edge) => edge.toIndex !== index) };
        const lyrics = generation.lyricsByMode?.[generation.mode];
        return {
          node: judgedNode(bare, read, false) as ProposalNode,
          kept: {
            runs: true,
            sentParams: new Set(),
            ...(lyrics === undefined ? {} : { lyrics }),
            mentioned: new Set(),
            sources: heldSources(alone, index, read, Object.keys(read.mentions ?? {}), reads, new Set()),
          },
        };
      },
      fileOf: (index) => (runs.has(index) ? undefined : readAt.get(index)?.content),
      canvas: { spaceId: canvas.spaceId, spaceName: canvas.spaceName },
    },
  };
}
