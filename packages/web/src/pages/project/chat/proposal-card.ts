// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a proposal card says before the user presses it (#229, design §5.5).
 *
 * The card has to answer three things in the space of a chat column: what gets
 * built, which model it runs on, and what is left for the user afterwards.
 * All three are read off the proposal; the catalog only supplies the model's
 * display name.
 */

import { PANEL_EDITOR_PARAM, TEMPLATE_GUIDE_KEY, currentModelName, dialogueText, layersOf, layoutFeedsOf, markText, modelLabel, proposalMarkSegments, runsOnRun, slotEdgesInto } from '@breatic/shared';
import type { CanvasProposal, ModelCatalog, PromptSegment, ProposalNode } from '@breatic/shared';

import { slotForParam } from '@web/spaces/canvas/generate/proposal-fills';

/** What one node contributes to the little shape drawn on the card. */
export interface ShapeChip {
  label: string;
  /** True for a node the user still has to fill in, drawn as an outline. */
  empty: boolean;
  /** True for a node already on the canvas (inner#2039). */
  existing: boolean;
  /** True for a node already on the canvas the proposal deletes. */
  removed: boolean;
}

/**
 * One step of a flow: the nodes that are ready at the same moment.
 *
 * Drawn side by side, with an arrow between one layer and the next. Nodes of
 * one layer never feed each other -- three angles off one photo are three
 * things the user gets, not a chain of three.
 */
export type ShapeLayer = ShapeChip[];

/**
 * One run of the flow, from what it starts with to what it makes.
 *
 * Groups are drawn apart, with no arrow between them: a written note wired to
 * nothing is its own run, and an arrow into the picture beside it would say
 * the copy was the prompt for it -- which is the one thing the proposal
 * deliberately did not say.
 */
export type ShapeGroup = ShapeLayer[];

/**
 * What some nodes still ask of the user, under their own names.
 *
 * More than one name when several nodes ask for the same thing in the same
 * words: three angles each wanting a ratio picked is one line of instruction,
 * and written per node it reads as three separate jobs.
 */
export interface NodeTodos {
  nodes: string[];
  notes: string[];
}

/**
 * The two lines that tell the user where a generation's setup is found.
 *
 * Passed in rather than looked up here, so this file stays free of the
 * translation layer and the card decides the words.
 */
export interface PanelLines {
  /** For a generation whose prompt the agent wrote. */
  prompt: string;
  /** For one whose panel has no prompt box, or that carries no prompt. */
  settings: string;
}

/**
 * The nodes already holding their words, in the order they were proposed.
 *
 * The card draws them out in full. The words are in hand before anything is
 * placed, and a user who wants another version says so in the chat -- with a
 * title alone they would have to place the node, read it, and then undo
 * something they never wanted.
 *
 * A generation has no counterpart here: what it makes does not exist yet, so
 * there is nothing to draw. The difference is not a preference about cards.
 * A template's guide text node is left to {@link guidesOf}.
 * @param proposal - The proposal the card draws.
 * @returns Every node carrying finished words, guides aside.
 * @throws {never} Never.
 */
export function writtenOf(proposal: CanvasProposal): ProposalNode[] {
  // Words rewritten on a node already there show as a change against what it held.
  return proposal.nodes.filter((n) => n.role === 'written' && !isGuide(n) && n.existing === undefined);
}

/**
 * The template guide text nodes, in the order they were proposed (inner#1345).
 *
 * Their steps come after generating, so the card draws them after what is
 * left to do first.
 * @param proposal - The proposal the card draws.
 * @returns Every guide text node.
 * @throws {never} Never.
 */
export function guidesOf(proposal: CanvasProposal): ProposalNode[] {
  return proposal.nodes.filter((n) => n.role === 'written' && isGuide(n));
}

/**
 * Whether a node is a template's guide text node.
 * @param node - The proposed node.
 * @returns True for a guide.
 * @throws {never} Never.
 */
function isGuide(node: ProposalNode): boolean {
  return node.templateNode?.key === TEMPLATE_GUIDE_KEY;
}

/**
 * The one model this flow runs on, when it runs on one.
 *
 * The note beside the name is a single top-level field describing a single
 * model (`inputSchema`). Three generations on three models leave it saying
 * something about no one of them, so the line is not drawn at all.
 * @param proposal - The proposal the card draws.
 * @returns The model every generation uses, or undefined when they differ.
 * @throws {never} Never.
 */
export function modelOf(proposal: CanvasProposal): string | undefined {
  const models = new Set(
    proposal.nodes.flatMap((n) => (n.role === 'generate' && n.model ? [n.model] : [])),
  );
  return models.size === 1 ? [...models][0] : undefined;
}

/**
 * The chips showing what gets built, left to right as they will be placed.
 * @param proposal - The proposal the card draws.
 * @returns One chip per node.
 * @throws {never} Never.
 */
export function shapeOf(proposal: CanvasProposal): ShapeGroup[] {
  const layer = layersOf(proposal);
  const run = runsOf(proposal);
  const groups = new Map<number, Map<number, ShapeChip[]>>();
  proposal.nodes.forEach((node, at) => {
    // A template's resource lands holding the template's file: we fill it, not the user.
    const existing = node.existing !== undefined;
    const chip = {
      label: node.name,
      empty: !existing && node.role === 'source' && node.material === undefined && node.resource === undefined,
      existing,
      removed: node.remove === true,
    };
    const depth = layer[at] ?? 0;
    const home = groups.get(run[at] ?? at) ?? new Map<number, ShapeChip[]>();
    home.set(depth, [...(home.get(depth) ?? []), chip]);
    groups.set(run[at] ?? at, home);
  });
  return [...groups.values()].map((layers) =>
    [...layers.keys()].sort((a, b) => a - b).map((depth) => layers.get(depth) ?? []),
  );
}

/**
 * Which run of the flow each node belongs to.
 *
 * Every node an edge, a slot fill or a template guide touches is in the same
 * run as the node at its other end, whichever way it points: what matters for
 * drawing is that they are one piece of work, not which of them came first.
 * @param proposal - The proposal the card draws.
 * @returns One run number per node, in the proposal's own order.
 * @throws {never} Never.
 */
function runsOf(proposal: CanvasProposal): number[] {
  const run = proposal.nodes.map((_, at) => at);
  const feeds = layoutFeedsOf(proposal);
  for (let pass = 0; pass < proposal.nodes.length; pass += 1) {
    let moved = false;
    for (const edge of feeds) {
      const a = run[edge.fromIndex];
      const b = run[edge.toIndex];
      if (a === undefined || b === undefined || a === b) continue;
      const kept = Math.min(a, b);
      run.forEach((held, at) => {
        if (held === a || held === b) run[at] = kept;
      });
      moved = true;
    }
    if (!moved) break;
  }
  return run;
}

/**
 * The lines saying what the user still has to do, in prompt order.
 *
 * One per marked spot, which is what makes them line up with the marks in the
 * prompt itself: the mark says what goes in that place, the line here says
 * what to do about it before pressing. Filed under the node whose words carry
 * the mark, and nodes asking for the same things in the same words share
 * one group.
 *
 * Every generation ends with one more line saying where its setup is found:
 * what the agent wrote shows in the node's generation panel (#289).
 * @param proposal - The proposal the card draws.
 * @param lines - The words for that last line, in the user's language.
 * @returns One group per node that asks for anything, in the proposal's order.
 * @throws {never} Never.
 */
export function todosOf(proposal: CanvasProposal, lines: PanelLines): NodeTodos[] {
  // Each mark's line goes under the node whose words carry it: the user
  // acts on it there, by hand.
  const notes = new Map<number, string[]>();
  proposal.nodes.forEach((node, at) => {
    const held: string[] = [];
    // The main prompt and then each shot, in the order the user reads them.
    for (const segment of proposalMarkSegments(node)) {
      const slot = segment.slot;
      if (!slot) continue;
      // A note is its own line; the other marks carry the line to draw.
      held.push(slot.kind === 'note' ? slot.label : slot.note);
    }
    // A node already there shows what changes on it instead.
    if (node.role === 'generate' && node.existing === undefined) {
      // A model drawing no prompt box shows nothing the agent wrote, so saying
      // the prompt is written would send the user looking for a box that is
      // not there. The check has already answered which kind this is.
      const writtenPrompt = node.takesPrompt !== false && proposalMarkSegments(node).length > 0;
      held.push(writtenPrompt ? lines.prompt : lines.settings);
    }
    if (held.length > 0) notes.set(at, held);
  });
  const groups: NodeTodos[] = [];
  proposal.nodes.forEach((node, at) => {
    const held = notes.get(at);
    if (held === undefined) return;
    const same = groups.find(
      (group) =>
        group.notes.length === held.length &&
        group.notes.every((note, i) => note === held[i]),
    );
    if (same) same.nodes.push(node.name);
    else groups.push({ nodes: [node.name], notes: held });
  });
  return groups;
}

/**
 * The model's catalog row, whichever kind of generation it belongs to.
 * @param catalog - The model catalog, or undefined while it is being fetched.
 * @param model - The model the proposal chose.
 * @returns Its entry, or undefined when the catalog does not carry it.
 * @throws {never} Never.
 */
export function entryOf(
  catalog: ModelCatalog | undefined,
  model: string | undefined,
): ModelCatalog['image'][number] | undefined {
  if (!catalog || !model) return undefined;
  for (const bucket of [
    catalog.image,
    catalog.video,
    catalog.audio,
    catalog.tts,
    catalog.three_d,
  ]) {
    const entry = bucket.find((m) => m.name === model);
    if (entry) return entry;
  }
  return undefined;
}

/**
 * What to call the model on the card.
 *
 * The name the picker will put on screen one press later, so the user is
 * not left matching an id against the words in front of them. Until the
 * catalog lands, and for a model it does not carry, the id stands in -- the
 * note beside it is written about a particular model and needs one named.
 * @param catalog - The model catalog, or undefined while it is being fetched.
 * @param model - The model the proposal chose.
 * @param mode - The mode it runs in, whose picker the name is the one of.
 * @returns The name to show, or undefined when the proposal names no model.
 * @throws {never} Never.
 */
export function nameOf(
  catalog: ModelCatalog | undefined,
  model: string | undefined,
  mode: string | undefined,
): string | undefined {
  // An older proposal may name a model since retired; it lands on the replacement (#1521).
  const entry = entryOf(catalog, model === undefined ? undefined : currentModelName(model));
  if (!entry || !catalog) return model;
  const peers = (catalog[entry.modality] ?? []).filter((m) => mode !== undefined && [m.mode].flat().includes(mode));
  return modelLabel(entry, peers) || model;
}

/** A setting of a node already on the canvas a proposal changes, as one row of old and new (inner#2039). */
export interface ChangedSetting {
  /** A setting by name, or a param; a slot's param carries the slot's own label. */
  field: 'name' | 'mode' | 'model' | 'outputCount' | 'multiShot' | { param: string; labelKey?: string };
  before: string;
  after: string;
}

/** Words on a node already on the canvas a proposal rewrites, compared word by word. */
export interface ChangedWords {
  field: 'prompt' | 'text' | 'lyrics' | { shot: number };
  before: string;
  after: string;
  /** A shot's seconds before and after, when they change; null where the shot is new or dropped. */
  seconds?: { before: number | null; after: number | null };
}

/** A node already on the canvas the proposal changes. */
export interface NodeEdit {
  nodeId: string;
  name: string;
  /** The model it ran and the one it ends on, which name the values of its params. */
  models: { before?: string; after?: string };
  settings: ChangedSetting[];
  words: ChangedWords[];
}

/** What a proposal does to the nodes already on its canvas. */
export interface CanvasEdits {
  changes: NodeEdit[];
  /** Nodes generated again with nothing changed. */
  reruns: Array<{ nodeId: string; name: string }>;
  /** Nodes deleted, by name. */
  removedNodes: string[];
  /** Edges deleted, each as its two ends' names. */
  removedEdges: Array<{ from: string; to: string }>;
}

/** What the card shows for a setting that holds nothing. */
export const NOTHING = '—';

/**
 * A value as the card shows it: a list entry by entry, an entry of several
 * fields (a speaker and their voice) with its fields side by side by name,
 * since a stored card comes back with its keys reordered.
 * @param value - Anything a setting holds.
 * @returns Its text; a dash for nothing.
 */
function shown(value: unknown): string {
  if (value === undefined || value === null || value === '') return NOTHING;
  if (Array.isArray(value)) {
    return value.map((one: unknown) => (typeof one === 'object' && one !== null ? Object.entries(one).sort(([a], [b]) => (a < b ? -1 : 1)).map(([, field]) => shown(field)).join(' · ') : shown(one))).join(', ') || NOTHING;
  }
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * What a slot held, as the card shows it: each file by the last part of its address.
 * @param value - The slot's value as read: an address, a list of them, or nothing.
 * @returns The text; a dash for nothing.
 */
function shownSlot(value: unknown): string {
  const addresses = (Array.isArray(value) ? value : [value]).flatMap((one) => {
    const url = typeof one === 'string' ? one : typeof one === 'object' && one !== null && typeof (one as { url?: unknown }).url === 'string' ? (one as { url: string }).url : '';
    return url === '' ? [] : [url.split('/').pop() ?? url];
  });
  return addresses.length === 0 ? NOTHING : addresses.join(', ');
}

/**
 * Proposed words as the canvas will read them: an @ as the name of the node it
 * names, a mark as the words it stands for.
 * @param segments - The words.
 * @param names - Each proposal node's name.
 * @returns The text.
 */
function wordsOf(segments: readonly PromptSegment[], names: readonly string[]): string {
  return segments.map((segment) => {
    if (segment.ref !== undefined) return `@${names[segment.ref] ?? ''}`;
    if (segment.slot) return markText(segment.slot);
    return segment.text ?? '';
  }).join('');
}

/**
 * What a proposal does to the nodes already on its canvas: each node it
 * changes with the settings and words that change, the nodes it generates
 * again with nothing changed, and the nodes and edges it deletes.
 * @param proposal - The proposal the card draws.
 * @returns The edits.
 * @throws {never} Never.
 */
export function editsOf(proposal: CanvasProposal): CanvasEdits {
  const names = proposal.nodes.map((node) => node.name);
  /**
   * The lyrics the proposal writes into a node: one @ per text node wired into its lyrics box, a line each.
   * @param index - The node.
   * @returns The lines, or undefined when no lyrics edge goes into it.
   */
  const lyricsInto = (index: number): string | undefined => {
    const into = proposal.edges.filter((edge) => edge.toIndex === index && edge.into === PANEL_EDITOR_PARAM);
    return into.length === 0 ? undefined : into.map((edge) => `@${names[edge.fromIndex] ?? ''}`).join('\n');
  };
  const changes: NodeEdit[] = [];
  const reruns: CanvasEdits['reruns'] = [];
  for (const [index, node] of proposal.nodes.entries()) {
    if (node.existing === undefined || node.remove === true) continue;
    const was = node.before?.generation;
    const settings: ChangedSetting[] = [];
    const words: ChangedWords[] = [];
    const before = node.before;
    if (before !== undefined && before.name !== node.name) settings.push({ field: 'name', before: before.name, after: node.name });
    if (node.mode !== undefined && was !== undefined && was.mode !== node.mode) settings.push({ field: 'mode', before: was.mode, after: node.mode });
    if (node.model !== undefined && was !== undefined && was.model !== node.model) settings.push({ field: 'model', before: was.model, after: node.model });
    for (const [param, value] of Object.entries(node.params ?? {})) {
      const old = was?.params?.[param];
      if (shown(old) !== shown(value)) settings.push({ field: { param }, before: shown(old), after: shown(value) });
    }
    // A slot the proposal fills or wires a step into holds what it puts there and nothing else.
    const slotsPut = new Map(Object.entries(node.fills ?? {}).map(([param, indices]) => [param, indices.map((at) => names[at] ?? '')]));
    for (const edge of slotEdgesInto(proposal.edges, index)) slotsPut.set(edge.into, [...(slotsPut.get(edge.into) ?? []), `@${names[edge.fromIndex] ?? ''}`]);
    // Modes share param names for different slots: the slot is the one of the mode the node ends on.
    const endsOn = node.mode ?? was?.mode ?? '';
    for (const [param, after] of slotsPut) {
      const slot = slotForParam(node.type, endsOn, param);
      settings.push({ field: slot === undefined ? { param } : { param, labelKey: slot.labelKey }, before: shownSlot(was?.slots?.[endsOn]?.[param]), after: after.join(', ') || NOTHING });
    }
    // A node that sets no count asks for one.
    const count = was?.outputCount ?? 1;
    if (node.outputCount !== undefined && count !== node.outputCount) settings.push({ field: 'outputCount', before: shown(count), after: shown(node.outputCount) });
    // One prompt or shots sent to a clip turn Multi-shot off or on.
    const multiShot = node.shots !== undefined;
    if (was?.multiShot !== undefined && (node.shots !== undefined || node.prompt !== undefined) && was.multiShot !== multiShot) {
      settings.push({ field: 'multiShot', before: was.multiShot ? 'multi' : 'single', after: multiShot ? 'multi' : 'single' });
    }
    // Words replace the whole box of the mode the node ends on: a dialogue's notes go with its lines.
    const box = was?.promptsByMode?.[endsOn] ?? '';
    if (node.prompt !== undefined) {
      const after = wordsOf(node.prompt, names);
      if (node.role === 'written') words.push({ field: 'text', before: before?.text ?? '', after });
      else words.push({ field: 'prompt', before: box, after });
    }
    if (node.lines !== undefined) {
      const speakers = (node.params?.speakers ?? was?.params?.speakers ?? []) as ReadonlyArray<{ speaker?: unknown }>;
      const script = dialogueText(node.lines.map((line) => ({ speaker: line.speaker, text: wordsOf(line.prompt, names) })), speakers.map((one) => ({ speaker: String(one.speaker ?? '') })));
      words.push({ field: 'prompt', before: box, after: script });
    }
    // The shots sent replace every shot held: one past the proposal's end is dropped.
    const shotsHeld = node.shots === undefined ? [] : (was?.shots ?? was?.heldShots ?? []);
    for (let k = 0; k < Math.max(node.shots?.length ?? 0, shotsHeld.length); k += 1) {
      const sent = node.shots?.[k];
      const held = shotsHeld[k];
      const seconds = { before: held?.duration ?? null, after: sent?.duration ?? null };
      words.push({
        field: { shot: k + 1 },
        before: held?.prompt ?? '',
        after: sent === undefined ? '' : wordsOf(sent.prompt, names),
        ...(held !== undefined && sent !== undefined && seconds.before !== seconds.after ? { seconds } : {}),
      });
    }
    const lyrics = lyricsInto(index);
    if (lyrics !== undefined) {
      words.push({ field: 'lyrics', before: was?.lyricsByMode?.[endsOn] ?? '', after: lyrics });
    }
    if (settings.length > 0 || words.length > 0) changes.push({ nodeId: node.existing, name: node.name, models: { before: was?.model, after: node.model ?? was?.model }, settings, words });
    // A node that runs with nothing shown changed is still generated again, so the card says so.
    else if (runsOnRun(node)) reruns.push({ nodeId: node.existing, name: node.name });
  }
  return {
    changes,
    reruns,
    removedNodes: proposal.nodes.filter((node) => node.existing !== undefined && node.remove === true).map((node) => node.name),
    removedEdges: (proposal.removeEdges ?? []).map((edge) => ({ from: names[edge.fromIndex] ?? '', to: names[edge.toIndex] ?? '' })),
  };
}
