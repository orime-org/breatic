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
 * stands as material there. The answer view keeps only what the proposal
 * changes, with the values it changes from (`before`), which is what the card
 * shows and the press lands.
 */
import {
  GENERATION_SETTINGS,
  PANEL_EDITOR_PARAM,
  markedSegments,
  runsOnRun,
  type ProposalBefore,
  type ProposalNode,
  type ReadCanvas,
  type ReadCanvasNode,
  type ReadGeneration,
} from "@breatic/shared";

import { turnedAway } from "@domain/agent/tools/failure.js";
import type { inputSchema } from "@domain/agent/tools/proposal-input.js";
import { refsIn } from "@domain/agent/tools/proposal-routing.js";
import { modelsForMode } from "@domain/model-catalog/mode-catalog.js";
import type { z } from "zod";

/** What the model sent. */
type Sent = z.infer<typeof inputSchema>;

/** One node as the model sent it. */
type SentNode = Sent["nodes"][number];

/** What the checks need to know about the existing nodes of a proposal, by index. */
export interface ExistingView {
  /** Existing nodes the proposal keeps, changed or not. */
  kept: ReadonlySet<number>;
  /** Existing nodes the proposal removes. */
  removed: ReadonlySet<number>;
  /** Existing nodes whose words are the ones read, not the agent's. */
  wordsRead: ReadonlySet<number>;
  /** Existing nodes Run generates. */
  runs: ReadonlySet<number>;
  /**
   * An existing node as the answer carries it, from the node as resolved: its
   * changes, what it changes from and what it stands for; undefined for a new node.
   */
  answerNode: (index: number, resolved: ProposalNode) => ProposalNode | undefined;
  /** The canvas the proposal goes to. */
  canvas: { spaceId: string; spaceName: string };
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

/**
 * The role a canvas node plays in a proposal: words, a generation, or material.
 * @param read - The node as read.
 * @returns Its role.
 * @throws {never} Never.
 */
function roleOf(read: ReadCanvasNode): ProposalNode["role"] {
  if (read.type === "text") return "written";
  return read.generation === undefined ? "source" : "generate";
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
 * @returns The field names.
 * @throws {never} Never.
 */
function cutFieldsReplaced(node: SentNode, read: ReadCanvasNode): string[] {
  const replaced = [
    ...(node.prompt === undefined ? [] : [read.type === "text" ? "text" : "prompt"]),
    ...(node.shots === undefined ? [] : ["shots"]),
    ...(node.lines === undefined ? [] : ["lines"]),
  ];
  return replaced.filter((field) => read.cut.includes(field));
}

/**
 * A read generation's params a proposal is checked with: the ones the user
 * sets, without the ones the canvas fills from wired nodes, which the read
 * holds as their addresses.
 * @param read - The node as read.
 * @returns The params.
 * @throws {never} Never.
 */
function ownParamsRead(read: ReadCanvasNode): Record<string, unknown> {
  const generation = read.generation;
  if (generation === undefined || read.type === "text") return {};
  const reachable = modelsForMode(read.type as Exclude<ProposalNode["type"], "text">, generation.mode);
  const declared = reachable.available ? (reachable.models.find((m) => m.name === generation.model)?.params ?? {}) : {};
  return Object.fromEntries(Object.entries(generation.params).filter(([name]) => declared[name]?.filledBySource !== true));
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
  const base = { type: node.type, name, existing: read.id };
  if (read.type === "text") {
    return { ...base, role: "written", prompt: node.prompt ?? (read.text === undefined ? [] : [{ text: read.text }]) };
  }
  // A node only referenced, holding a result or material, is material to what it feeds.
  if (generation === undefined || (!changesSettings(node) && node.rerun !== true && !fed && read.content !== undefined)) {
    return { ...base, role: "source", ...(read.content === undefined ? {} : { material: read.content }) };
  }
  const model = node.model ?? generation.model;
  const params = node.model !== undefined && node.model !== generation.model ? (node.params ?? {}) : { ...ownParamsRead(read), ...node.params };
  // The words go out one way: words sent replace the words read, whichever of prompt, shots or lines they are.
  // With none sent the run sends what the node holds: its words read, or on another mode that mode's box; a clip
  // keeps its shots whichever mode it is on.
  const sendsWords = node.prompt !== undefined || node.shots !== undefined || node.lines !== undefined;
  const mode = node.mode ?? generation.mode;
  const keepsRead = !sendsWords && mode === generation.mode;
  const otherBox = !sendsWords && mode !== generation.mode && generation.shots === undefined ? generation.promptsByMode?.[mode] : undefined;
  const prompt = node.prompt ?? (keepsRead && generation.prompt !== undefined ? markedSegments(generation.prompt) : otherBox === undefined ? undefined : markedSegments(otherBox));
  const shots = node.shots ?? (sendsWords ? undefined : generation.shots?.map((shot) => ({ prompt: markedSegments(shot.prompt), duration: shot.duration })));
  const lines = node.lines ?? (keepsRead ? generation.lines?.map((line) => ({ speaker: line.speaker, prompt: markedSegments(line.prompt) })) : undefined);
  const outputCount = node.outputCount ?? generation.outputCount;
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
 * A read generation as a run of it sends it: the words of other modes and the
 * shots kept aside on Single shot are not part of the run.
 * @param generation - The generation read.
 * @returns What the run sends.
 * @throws {never} Never.
 */
function runsAs(generation: ReadGeneration): ReadGeneration {
  const { promptsByMode, lyricsByMode, heldShots: _held, ...run } = generation;
  /**
   * Words by mode, the run's own mode alone.
   * @param words - Each mode's words.
   * @returns The run's mode's, or undefined when it holds none.
   */
  const own = (words: Record<string, string> | undefined): Record<string, string> | undefined =>
    words?.[run.mode] === undefined ? undefined : { [run.mode]: words[run.mode] ?? "" };
  const prompts = own(promptsByMode);
  const lyrics = own(lyricsByMode);
  return { ...run, ...(prompts === undefined ? {} : { promptsByMode: prompts }), ...(lyrics === undefined ? {} : { lyricsByMode: lyrics }) };
}

/**
 * What an existing node changes from: the fields the proposal changes, with
 * the mode and model whenever a generation setting changes; the whole
 * generation for a node run again; every field for a node removed.
 * @param node - The node as sent.
 * @param read - The node as read.
 * @param into - What each edge of the proposal into it goes into, besides the pool: its lyrics box, which
 *   replaces its mode's lyrics, or a slot, which replaces what the slot holds.
 * @returns The values read, or undefined for a node only referenced.
 * @throws {never} Never.
 */
function beforeOf(node: SentNode, read: ReadCanvasNode, into: readonly string[]): ProposalBefore | undefined {
  if (node.remove === true) {
    return {
      name: read.name,
      ...(read.content === undefined ? {} : { content: read.content }),
      ...(read.text === undefined ? {} : { text: read.text }),
      ...(read.generation === undefined ? {} : { generation: read.generation }),
    };
  }
  const before: ProposalBefore = node.name === undefined ? {} : { name: read.name };
  if (read.type === "text") {
    if (node.prompt !== undefined) before.text = read.text ?? "";
  } else if (read.generation !== undefined && node.rerun === true) {
    before.generation = runsAs(read.generation);
  } else if (read.generation !== undefined && changesSettings(node)) {
    const generation = read.generation;
    // A field read empty is recorded empty, so a press still sees someone fill it since.
    const params = [...Object.keys(node.params ?? {}), ...(node.lines !== undefined && generation.params.speakers !== undefined ? ["speakers"] : [])];
    // Fills and edges into a slot replace what it holds.
    const slots = [...new Set([...Object.keys(node.fills ?? {}), ...into.filter((param) => param !== PANEL_EDITOR_PARAM)])];
    // Words replace the whole box of the mode the node ends on, a dialogue's notes included.
    const box = node.mode ?? generation.mode;
    const writesBox = node.prompt !== undefined || node.lines !== undefined;
    // One prompt or shots sent to a clip turn Multi-shot off or on.
    const switchesShots = read.type === "video" && (node.prompt !== undefined || node.shots !== undefined);
    before.generation = {
      mode: generation.mode,
      model: generation.model,
      ...(params.length === 0 ? {} : { params: Object.fromEntries(params.map((key) => [key, generation.params[key] ?? null])) }),
      ...(slots.length === 0 ? {} : { slots: Object.fromEntries(slots.map((key) => [key, generation.slots?.[key] ?? null])) }),
      ...(writesBox ? { promptsByMode: { [box]: generation.promptsByMode?.[box] ?? "" } } : {}),
      ...(switchesShots ? { multiShot: generation.multiShot ?? false } : {}),
      ...(node.shots === undefined ? {} : { shots: generation.shots ?? generation.heldShots ?? [] }),
      ...(node.outputCount === undefined ? {} : { outputCount: generation.outputCount ?? null }),
    };
  }
  if (read.generation !== undefined && node.rerun !== true && into.includes(PANEL_EDITOR_PARAM)) {
    const mode = node.mode ?? read.generation.mode;
    before.generation = {
      mode: read.generation.mode,
      model: read.generation.model,
      ...before.generation,
      lyricsByMode: { [mode]: read.generation.lyricsByMode?.[mode] ?? "" },
    };
  }
  return Object.keys(before).length === 0 ? undefined : before;
}

/**
 * An existing node as the proposal names it: what it stands for, its role read
 * off the canvas, and the marks it carries, before its words are resolved.
 * @param node - The node as sent.
 * @param read - The node as read.
 * @returns The node, enough to tell whether Run generates it.
 * @throws {never} Never.
 */
function namedNode(node: SentNode, read: ReadCanvasNode): ProposalNode {
  const settings = Object.fromEntries(GENERATION_SETTINGS.flatMap((key) => (node[key] === undefined ? [] : [[key, node[key]]])));
  return {
    ...settings,
    role: roleOf(read),
    type: read.type as ProposalNode["type"],
    name: node.name ?? read.name,
    existing: read.id,
    ...(node.rerun === true ? { rerun: true as const } : {}),
    ...(node.remove === true ? { remove: true as const } : {}),
  };
}

/**
 * An existing node as the answer carries it: what it stands for, its role and
 * name, only the fields the proposal changes, and the values they change from.
 * Its words are the resolved ones, so a style paragraph lands as any does; its
 * params are only the ones the proposal sets. A node Run generates also
 * carries the mode and model it runs with.
 * @param node - The node as sent.
 * @param read - The node as read.
 * @param resolved - The node as resolved and judged.
 * @param into - What each edge of the proposal into it goes into, besides the pool.
 * @returns The node.
 * @throws {never} Never.
 */
function answerNode(node: SentNode, read: ReadCanvasNode, resolved: ProposalNode, into: readonly string[]): ProposalNode {
  const named = namedNode(node, read);
  const runs = runsOnRun(named);
  const words = {
    ...(node.prompt === undefined ? {} : { prompt: resolved.prompt }),
    ...(node.shots === undefined ? {} : { shots: resolved.shots }),
    ...(node.lines === undefined ? {} : { lines: resolved.lines }),
  };
  const before = beforeOf(node, read, into);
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
const SPACED_SCRIPT = /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}]/u;

/**
 * Whether words hold an @ and a name, not the start of a longer word: in a
 * script that spaces its words the name must end there; Chinese, Japanese and
 * Korean run a name straight into the words after it.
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
 * The first node of a proposal whose words write a node of the canvas as an @ and its name.
 * @param sent - What the model sent.
 * @param canvas - The canvas as read.
 * @returns The node's index and the name typed, or undefined.
 * @throws {never} Never.
 */
function typedMention(sent: Sent, canvas: ReadCanvas): { at: number; name: string } | undefined {
  const names = [...new Set(canvas.nodes.map((node) => node.name).filter((name) => name !== ""))].sort((a, b) => b.length - a.length);
  for (const [at, node] of sent.nodes.entries()) {
    // A text node's words land as plain text, where a ref writes nothing.
    if (node.type === "text") continue;
    const segments = [...(node.prompt ?? []), ...(node.shots ?? []).flatMap((shot) => shot.prompt), ...(node.lines ?? []).flatMap((line) => line.prompt)];
    const words = segments.map((segment) => ("text" in segment && typeof segment.text === "string" ? segment.text : "")).join(" ");
    const name = names.find((one) => mentions(words, one));
    if (name !== undefined) return { at, name };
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
    if (node.type !== read.type) return { reason: `${named(read)} is ${read.type === "text" ? "a text" : `an ${read.type}`} node on the canvas, and the proposal sends it as ${node.type}.` };
    if (node.rerun === true && (read.type === "text" || read.generation === undefined)) {
      return { reason: `${named(read)} holds ${read.type === "text" ? "words" : "material"} and generates nothing on the canvas; rerun runs a generation again.` };
    }
    const acts = changesAnything(node) || node.rerun === true || node.remove === true;
    if (read.partial && acts) {
      throw turnedAway(`${named(read)} reached you as its name alone, so what it holds was not read. Read it whole first (request_space_content with its id in node_ids), then propose on it.`);
    }
    const cut = cutFieldsReplaced(node, read);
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

  const runs = new Set([...readAt].filter(([index, read]) => runsOnRun(namedNode(sent.nodes[index] as SentNode, read))).map(([index]) => index));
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
    return { reason: `Node ${String(typed.at)} writes "@${typed.name}" as words, and "${typed.name}" is a node on the canvas; words @ a node only by a ref: name it in the proposal (existing for one already there) and write { ref: its index } where the @ goes.` };
  }

  // A generation on the canvas with no result has nothing for what draws on it until it runs.
  const takenFrom = new Set([
    ...sent.edges.map((edge) => edge.fromIndex),
    ...sent.nodes.flatMap((node) => [...refsIn(node as ProposalNode), ...Object.values(node.fills ?? {}).flat()]),
  ]);
  for (const index of takenFrom) {
    const read = readAt.get(index);
    if (read?.generation !== undefined && read.content === undefined && !runs.has(index) && !removed.has(index)) {
      return { reason: `${named(read)} is a generation that holds no result yet and does not run here, so what draws on it has nothing to take; mark it rerun to generate it first.` };
    }
  }
  // A result goes into a slot when the node holding the slot runs; one already on the canvas that does not run keeps its slot as it is.
  for (const edge of sent.edges) {
    const read = readAt.get(edge.toIndex);
    if (read === undefined || runs.has(edge.toIndex) || edge.into === undefined || edge.into === "pool" || edge.into === PANEL_EDITOR_PARAM) continue;
    return { reason: `An edge puts node ${String(edge.fromIndex)} into the "${edge.into}" slot of ${named(read)}, which does not run here; a slot takes what feeds it when its node runs, so mark ${named(read)} rerun.` };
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

  const fed = new Set(sent.edges.map((edge) => edge.toIndex));
  const judgedNodes = sent.nodes.map((node, index) => {
    const read = readAt.get(index);
    return read === undefined ? node : judgedNode(node, read, fed.has(index));
  });
  const wordsRead = new Set(
    [...readAt.keys()].filter((index) => {
      const node = sent.nodes[index];
      return node !== undefined && node.prompt === undefined && node.shots === undefined && node.lines === undefined;
    }),
  );
  return {
    judged: { ...sent, nodes: judgedNodes },
    view: {
      kept: new Set([...readAt.keys()].filter((index) => !removed.has(index))),
      removed,
      wordsRead,
      runs,
      answerNode: (index, resolved) => {
        const read = readAt.get(index);
        const node = sent.nodes[index];
        const into = sent.edges.flatMap((edge) => (edge.toIndex === index && edge.into !== undefined && edge.into !== "pool" ? [edge.into] : []));
        return read === undefined || node === undefined ? undefined : answerNode(node, read, resolved, into);
      },
      canvas: { spaceId: canvas.spaceId, spaceName: canvas.spaceName },
    },
  };
}
