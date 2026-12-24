// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The request a generation node sends, built with no panel mounted
 * (inner#2193, design 4.4).
 *
 * A proposal card's Run places a group of nodes and sends every generation of
 * the group to the server at once, so each step's request is built here off
 * the document: the same view model, prompt and payload builder the node's own
 * panel uses when the user presses its generate button. The panels build their
 * payload through the `*TaskRequest` functions below too, so the two cannot
 * drift; only the panel's gates (lock, execute verdict, size) stay in the panel.
 *
 * A step that takes another step's result has no address for it yet. It is
 * built with that upstream node standing in under a marker address, wherever
 * the address would be (its content for a reference the prompt mentions, the
 * downstream's slot for an edge into a slot), and every marker in the built
 * params is then swapped for `{ $fromNode: <node id> }`, which the server fills
 * in once that step has a result.
 */

import {
  currentModelName,
  FROM_NODE_KEY,
  mapParamValues,
  runsOnRun,
  usableUrls,
  type CanvasProposal,
  type CanvasRunCreateInput,
  type ModelCatalog,
  type ModelEntry,
  type TaskCreateInput,
} from '@breatic/shared';
import { catalogEntryOf } from '@breatic/shared/mini-tools';

import {
  getLyricsFragment,
  getPromptFragment,
  readCanvasGraph,
  type CanvasEdge,
} from '@web/data/yjs/canvas-space';
import type { KeyPlan } from '@web/data/api/byok';
import { readShots } from '@web/data/yjs/node-storyboard';
import { asContentView, type NodeRef } from '@web/data/yjs/node-view';
import { readTextBodies } from '@web/data/yjs/use-text-body';
import { AUDIO_MODE_OPTIONS } from '@web/spaces/canvas/generate/audio-mode-options';
import {
  buildAudioPanelViewModel,
  withListDefaultVoice,
  type AudioPanelViewModel,
} from '@web/spaces/canvas/generate/audio-panel-view-model';
import { audioSlotsForModel, modelTakesLyrics, type AudioSlot } from '@web/spaces/canvas/generate/audio-slots';
import { buildAudioTaskPayload } from '@web/spaces/canvas/generate/audio-task-payload';
import { deriveReferences } from '@web/spaces/canvas/generate/derive-references';
import {
  mentionedSourceIds,
  serializeDialogueFragment,
  serializePromptFragment,
} from '@web/spaces/canvas/generate/fragment-prompt';
import { modelsForModality } from '@web/spaces/canvas/generate/modality-buckets';
import { filterAvailableModes, resolveAvailableMode } from '@web/spaces/canvas/generate/mode-selection';
import { buildGeneratePanelViewModel, type GeneratePanelViewModel } from '@web/spaces/canvas/generate/panel-view-model';
import { slotForParam, slotsFor } from '@web/spaces/canvas/generate/proposal-fills';
import { NO_MENTION_TOKENS, poolParams } from '@web/spaces/canvas/generate/reference-urls';
import { shotsOn, storyboardRun, totalOf, type StoryboardRun } from '@web/spaces/canvas/generate/storyboard-run';
import { buildGenerateTaskPayload } from '@web/spaces/canvas/generate/task-payload';
import { VIDEO_MODE_OPTIONS } from '@web/spaces/canvas/generate/video-mode-options';
import {
  buildVideoPanelViewModel,
  nodeVideoMode,
  type VideoPanelViewModel,
} from '@web/spaces/canvas/generate/video-panel-view-model';
import { buildVideoTaskPayload } from '@web/spaces/canvas/generate/video-task-payload';

/** The node a request is for. */
export interface NodeTarget {
  projectId: string;
  spaceId: string;
  nodeId: string;
}

/** Reads a model's first listed voice from the cache: undefined while unknown, null for an empty list. */
export type FirstVoiceOf = (model: string) => { id: string } | null | undefined;

/** What {@link taskRequestForNode} reads besides the document. */
export interface NodeTaskRequestInput extends NodeTarget {
  catalog: ModelCatalog;
  /**
   * The voice an audio node with none picked runs, as the audio panel reads it
   * off the query cache (`firstVoiceKey`); without it such a node sends no voice.
   */
  firstVoiceOf?: FirstVoiceOf;
  /** The Project's key plan, once read: whether its runs may have relaxed moderation. */
  keyPlan: KeyPlan | undefined;
}

/** One step of a proposal card's run, as `POST /canvas/runs` takes it. */
export type RunStep = CanvasRunCreateInput['steps'][number];

/** The canvas as the view models read it. */
interface Graph {
  nodes: ReadonlyArray<NodeRef>;
  edges: ReadonlyArray<CanvasEdge>;
}

/** Text a block separator puts between the lines of a lyrics box, as its editor is given it. */
const LYRICS_BLOCK_SEPARATOR = '\n';

/** For deriving which text nodes a node references, before what they say is read. */
const EMPTY_TEXT: ReadonlyMap<string, string> = new Map();

/** Starts every marker address; no stored address begins with it. */
const MARKER_PREFIX = 'breatic-run-step:';

/**
 * The image request for a node, from a view model built for the run.
 * @param target - The node.
 * @param fresh - Its view model, built with the prompt's mentions.
 * @param promptText - The prompt as the model reads it.
 * @returns The `POST /canvas/tasks` body.
 */
export function imageTaskRequest(target: NodeTarget, fresh: GeneratePanelViewModel, promptText: string): TaskCreateInput {
  return buildGenerateTaskPayload({
    ...target,
    model: fresh.model,
    params: fresh.params,
    outputCount: fresh.outputCount,
    generation: { mode: fresh.mode, declared: fresh.modelEntry?.params ?? {} },
    promptText,
    poolParams: poolParams(fresh.pool, fresh.referenceUrls),
  });
}

/**
 * The prompt a video run sends: none for a model taking none, the shots
 * written out on Multi-shot, else the main prompt.
 * @param fresh - The view model.
 * @param run - Multi-shot's part of the run.
 * @param mainPrompt - Reads the main prompt as the model reads it.
 * @returns The prompt.
 */
export function videoPromptText(fresh: VideoPanelViewModel, run: StoryboardRun, mainPrompt: () => string): string {
  if (!fresh.promptRequired) return '';
  return run.writtenPrompt ?? mainPrompt();
}

/**
 * The video request for a node, from a view model built for the run.
 * @param target - The node.
 * @param fresh - Its view model, built with the prompt's (or shots') mentions.
 * @param promptText - The prompt, as {@link videoPromptText} gives it.
 * @returns The `POST /canvas/tasks` body.
 */
export function videoTaskRequest(target: NodeTarget, fresh: VideoPanelViewModel, promptText: string): TaskCreateInput {
  return buildVideoTaskPayload({
    ...target,
    model: fresh.model,
    params: fresh.params,
    outputCount: fresh.outputCount,
    generation: { mode: fresh.mode, declared: fresh.modelEntry?.params ?? {} },
    promptText,
    // The payload's source fields are built FROM the drawn slots, so a pick
    // left behind by a mode or model switch has no way in.
    slots: fresh.slots,
    slotUrls: fresh.slotUrls,
    poolParams: poolParams(fresh.pool, fresh.referenceUrls),
  });
}

/** What an audio run sends besides its view model. */
export interface AudioRun {
  /** The mode the view model was built for. */
  mode: string;
  /** The mode's own slots, so a pick made for another mode cannot ride along. */
  slots: readonly AudioSlot[];
  /** The prompt as the model reads it. */
  promptText: string;
  /** The lyrics, only on a run that shows a lyrics box. */
  lyricsText: string | undefined;
}

/**
 * The audio request for a node.
 * @param target - The node.
 * @param modelEntry - The resolved model.
 * @param fresh - Its view model.
 * @param run - The mode, slots and words.
 * @returns The `POST /canvas/tasks` body.
 */
export function audioTaskRequest(
  target: NodeTarget,
  modelEntry: ModelEntry,
  fresh: AudioPanelViewModel,
  run: AudioRun,
): TaskCreateInput {
  return buildAudioTaskPayload({
    ...target,
    model: modelEntry,
    params: fresh.params,
    generation: { mode: run.mode, declared: modelEntry.params },
    outputCount: fresh.outputCount,
    promptText: run.promptText,
    slotUrls: fresh.slotUrls,
    slots: run.slots,
    ...(run.lyricsText !== undefined ? { lyricsText: run.lyricsText } : {}),
    poolParams: poolParams(fresh.pool, fresh.referenceUrls),
  });
}

/**
 * What the text nodes a node references say right now.
 * @param target - The node.
 * @param graph - The canvas.
 * @returns Body text per referenced text node.
 */
function referencedText(target: NodeTarget, graph: Graph): ReadonlyMap<string, string> {
  const ids = deriveReferences(target.nodeId, graph.nodes, graph.edges, EMPTY_TEXT)
    .filter((row) => row.sourceNodeType === 'text')
    .map((row) => row.sourceNodeId);
  return readTextBodies(target.projectId, target.spaceId, [...new Set(ids)]);
}

/**
 * An image node's request.
 * @param input - The node and catalog.
 * @param graph - The canvas.
 * @returns The request.
 */
function imageRequest(input: NodeTaskRequestInput, graph: Graph): TaskCreateInput {
  const { projectId, spaceId, nodeId } = input;
  const base = {
    nodeId,
    nodes: graph.nodes,
    edges: graph.edges,
    models: modelsForModality(input.catalog, 'image'),
    textById: referencedText(input, graph),
    keyPlan: input.keyPlan,
  };
  const rows = buildGeneratePanelViewModel(base);
  const fragment = getPromptFragment(projectId, spaceId, nodeId, rows.mode);
  const mentioned = fragment ? mentionedSourceIds(fragment, rows.references) : [];
  const fresh = buildGeneratePanelViewModel({ ...base, atMentionedSourceIds: new Set(mentioned) });
  const prompt = fresh.promptRequired && fragment
    ? serializePromptFragment(fragment, fresh.references, fresh.mentionTokens)
    : '';
  return imageTaskRequest(input, fresh, prompt);
}

/**
 * A video node's request.
 * @param input - The node and catalog.
 * @param graph - The canvas.
 * @returns The request.
 */
function videoRequest(input: NodeTaskRequestInput, graph: Graph): TaskCreateInput {
  const { projectId, spaceId, nodeId } = input;
  const models = modelsForModality(input.catalog, 'video');
  const mode = nodeVideoMode(graph.nodes, nodeId, filterAvailableModes(VIDEO_MODE_OPTIONS, models));
  const base = { nodeId, nodes: graph.nodes, edges: graph.edges, models, mode, textById: referencedText(input, graph), keyPlan: input.keyPlan };
  const probe = buildVideoPanelViewModel(base);
  const spec = shotsOn(probe);
  const shots = spec ? (readShots(projectId, spaceId, nodeId) ?? []) : [];
  const fragment = getPromptFragment(projectId, spaceId, nodeId, mode);
  // The main prompt's `@` off Multi-shot, every shot's on it.
  const mentioned = spec
    ? shots.flatMap((shot) => mentionedSourceIds(shot.prompt, probe.references))
    : fragment ? mentionedSourceIds(fragment, probe.references) : [];
  const fresh = buildVideoPanelViewModel({ ...base, atMentionedSourceIds: new Set(mentioned) });
  const run = storyboardRun(spec, shots, totalOf(spec, fresh.params), fresh.references, fresh.mentionTokens);
  const prompt = videoPromptText(fresh, run, () =>
    fragment ? serializePromptFragment(fragment, fresh.references, fresh.mentionTokens) : '',
  );
  return videoTaskRequest(input, fresh, prompt);
}

/**
 * An audio node's request.
 * @param input - The node and catalog.
 * @param graph - The canvas.
 * @returns The request.
 * @throws {Error} When the node's mode offers no model.
 */
function audioRequest(input: NodeTaskRequestInput, graph: Graph): TaskCreateInput {
  const { projectId, spaceId, nodeId } = input;
  const models = modelsForModality(input.catalog, 'audio');
  const stored = asContentView(graph.nodes.find((n) => n.id === nodeId)?.data)?.mode;
  const mode = resolveAvailableMode(stored, filterAvailableModes(AUDIO_MODE_OPTIONS, models)) ?? '';
  const references = deriveReferences(nodeId, graph.nodes, graph.edges, referencedText(input, graph));
  const fragment = getPromptFragment(projectId, spaceId, nodeId, mode);
  // The prompt's `@` picks what the audio pool sends, as on the panel; the lyrics box sends none.
  const mentioned = fragment ? mentionedSourceIds(fragment, references) : [];
  const built = buildAudioPanelViewModel({
    nodeId,
    nodes: graph.nodes,
    edges: graph.edges,
    models,
    mode,
    atMentionedSourceIds: new Set(mentioned),
  });
  const fresh = withListDefaultVoice(built, input.firstVoiceOf?.(built.model));
  const modelEntry = fresh.modelEntry;
  if (!modelEntry) throw new Error(`audio node ${nodeId} has no model in mode ${mode}`);
  let promptText = '';
  if (fresh.promptRequired && fragment) {
    promptText = fresh.dialogueNames === null
      ? serializePromptFragment(fragment, references, fresh.mentionTokens)
      : serializeDialogueFragment(fragment, references, fresh.dialogueNames, fresh.mentionTokens);
  }
  const lyricsFragment = modelTakesLyrics(modelEntry, mode, fresh.params) ? getLyricsFragment(projectId, spaceId, nodeId, mode) : undefined;
  const lyricsText = lyricsFragment === undefined
    ? undefined
    : lyricsFragment ? serializePromptFragment(lyricsFragment, references, NO_MENTION_TOKENS, LYRICS_BLOCK_SEPARATOR) : '';
  return audioTaskRequest(input, modelEntry, fresh, {
    mode,
    slots: audioSlotsForModel(modelEntry, mode, fresh.params),
    promptText,
    lyricsText,
  });
}

/**
 * A node's request off a given canvas.
 * @param input - The node and catalog.
 * @param graph - The canvas.
 * @returns The request.
 * @throws {Error} When the node is not an image, video or audio node, or an audio node has no model.
 */
function requestOn(input: NodeTaskRequestInput, graph: Graph): TaskCreateInput {
  const type = graph.nodes.find((n) => n.id === input.nodeId)?.type;
  if (type === 'image') return imageRequest(input, graph);
  if (type === 'video') return videoRequest(input, graph);
  if (type === 'audio') return audioRequest(input, graph);
  throw new Error(`node ${input.nodeId} is not a generation node`);
}

/**
 * The request the node's own panel sends when the user presses its generate
 * button: the image, video or audio panel by the node's type.
 * @param input - The node and the model catalog.
 * @param graph - The canvas to read it on; the canvas as it is now by default.
 * @returns The `POST /canvas/tasks` body.
 * @throws {Error} When the node is not an image, video or audio node, or an audio node has no model.
 */
export function taskRequestForNode(input: NodeTaskRequestInput, graph: Graph = readCanvasGraph(input.projectId, input.spaceId)): TaskCreateInput {
  return requestOn(input, graph);
}

/**
 * A slot's value with every copy of a step's old result swapped for that step's marker.
 * @param held - The slot's value: an address, `{url}`, or a list of them.
 * @param markerOfOld - Each step's old result, with its marker.
 * @returns The value, the same object when nothing in it was swapped.
 */
function swapOld(held: unknown, markerOfOld: ReadonlyMap<string, string>): unknown {
  if (typeof held === 'string') return markerOfOld.get(held) ?? held;
  if (Array.isArray(held)) {
    const next = held.map((one) => swapOld(one, markerOfOld));
    return next.some((one, i) => one !== held[i]) ? next : held;
  }
  if (typeof held === 'object' && held !== null && typeof (held as { url?: unknown }).url === 'string') {
    const marker = markerOfOld.get((held as { url: string }).url);
    return marker === undefined ? held : { url: marker };
  }
  return held;
}

/**
 * A node's stored address, when it holds one.
 * @param node - The node.
 * @returns Its content, or undefined.
 */
function addressOf(node: NodeRef | undefined): string | undefined {
  const content: unknown = (node?.data as { content?: unknown } | undefined)?.content;
  return typeof content === 'string' && content.length > 0 ? content : undefined;
}

/**
 * The canvas with every run step standing in under a marker address, its
 * result from before included, and every edge a proposal wires from a step into a slot
 * written into that slot, as a pick would leave it.
 *
 * Placement draws a step's pool edge as a canvas edge and a mention in the
 * prompt, so the step's content is where the view model reads its address
 * from. An edge into a slot is drawn as a plain canvas edge and nothing more
 * (`placeProposalAt` writes a slot only from material), so the slot is
 * written here from the proposal's own edge.
 * @param graph - The canvas.
 * @param proposal - The placed proposal.
 * @param nodeIds - The node at each proposal index.
 * @returns The canvas to build on, and which node each marker stands for.
 */
function withMarkers(
  graph: Graph,
  proposal: CanvasProposal,
  nodeIds: readonly string[],
): { graph: Graph; markers: Map<string, string> } {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const markers = new Map<string, string>();
  /**
   * The node a proposal index runs as a step.
   * @param index - The proposal index.
   * @returns Its node id, or undefined when that index does not generate.
   */
  const stepAt = (index: number): string | undefined => {
    const node = proposal.nodes[index];
    return node !== undefined && runsOnRun(node) ? nodeIds[index] || undefined : undefined;
  };
  const steps = proposal.nodes.flatMap((_, i) => stepAt(i) ?? []);
  // Every step waits for what it makes, a node already on the canvas run
  // again included: its old result is not what its downstream is to take (inner#2039).
  const markerOfOld = new Map<string, string>();
  for (const id of steps) {
    const node = byId.get(id);
    if (!node) continue;
    const marker = `${MARKER_PREFIX}${id}`;
    markers.set(marker, id);
    const old = addressOf(node);
    if (old !== undefined) markerOfOld.set(old, marker);
    byId.set(id, { ...node, data: { ...node.data, content: marker } } as NodeRef);
  }
  // A slot holds a copy of what was picked into it, which a pick keeps however its source changes. A copy of a
  // step's old result that an edge from that step brings takes the step's new one, as the marker in its content does.
  for (const id of steps) {
    const node = byId.get(id);
    if (!node || markerOfOld.size === 0) continue;
    const wiredFrom = new Set(graph.edges.flatMap((edge) => (edge.target === id ? [`${MARKER_PREFIX}${edge.source}`] : [])));
    const reached = new Map([...markerOfOld].filter(([, marker]) => wiredFrom.has(marker)));
    if (reached.size === 0) continue;
    const data = node.data as Record<string, unknown>;
    const swapped = Object.fromEntries(slotsFor(node.type, asContentView(node.data)?.mode ?? '').flatMap((spec) => {
      const held = data[spec.field];
      const next = swapOld(held, reached);
      return next === held ? [] : [[spec.field, next]];
    }));
    if (Object.keys(swapped).length > 0) byId.set(id, { ...node, data: { ...data, ...swapped } } as NodeRef);
  }
  for (const edge of proposal.edges) {
    const from = stepAt(edge.fromIndex);
    const to = nodeIds[edge.toIndex];
    const target = to ? byId.get(to) : undefined;
    if (from === undefined || !target || edge.into === undefined) continue;
    const spec = slotForParam(target.type, asContentView(target.data)?.mode ?? '', edge.into);
    const address = addressOf(byId.get(from));
    if (!spec || address === undefined) continue;
    const data = target.data as Record<string, unknown>;
    const value = spec.multiple
      ? [...usableUrls(data[spec.field]), address]
      : spec.storesCover ? { url: address } : address;
    byId.set(target.id, { ...target, data: { ...data, [spec.field]: value } } as NodeRef);
  }
  return { graph: { nodes: graph.nodes.map((node) => byId.get(node.id) ?? node), edges: graph.edges }, markers };
}

/**
 * Params with every marker address swapped for its placeholder.
 * @param params - The built params.
 * @param markers - Which node each marker stands for.
 * @returns The params.
 * @throws {Error} When a marker is left anywhere else, where no placeholder can stand.
 */
function swapMarkers(params: Record<string, unknown>, markers: ReadonlyMap<string, string>): Record<string, unknown> {
  /**
   * One value, swapped when it is a marker.
   * @param value - A param value or list item.
   * @returns The value, or its placeholder.
   */
  const swap = (value: unknown): unknown => {
    const id = typeof value === 'string' ? markers.get(value) : undefined;
    return id === undefined ? value : { [FROM_NODE_KEY]: id };
  };
  const swapped = mapParamValues(params, swap);
  if (JSON.stringify(swapped).includes(MARKER_PREFIX)) throw new Error('an upstream result landed where no address goes');
  return swapped;
}

/**
 * Every generation of a placed proposal as a step of one run: the request its
 * node's panel would send, with `{ $fromNode }` where a result of another step
 * that has none yet goes.
 * @param input - The canvas, the placed proposal and the catalog.
 * @param input.projectId - Project the canvas belongs to.
 * @param input.spaceId - The canvas the proposal was placed on.
 * @param input.proposal - The proposal.
 * @param input.nodeIds - The node at each proposal index, as placement returned them.
 * @param input.catalog - The model catalog.
 * @param input.firstVoiceOf - The voice an audio node with none picked runs.
 * @param input.keyPlan - The Project's key plan, once read.
 * @returns One step per generate node, in proposal order.
 * @throws {Error} When a step's node is not a generation node, or a result would land where no address goes.
 */
export function runStepsFor(input: {
  projectId: string;
  spaceId: string;
  proposal: CanvasProposal;
  nodeIds: readonly string[];
  catalog: ModelCatalog;
  firstVoiceOf?: FirstVoiceOf;
  keyPlan: KeyPlan | undefined;
}): RunStep[] {
  const { projectId, spaceId, proposal, nodeIds, catalog, firstVoiceOf, keyPlan } = input;
  const { graph, markers } = withMarkers(readCanvasGraph(projectId, spaceId), proposal, nodeIds);
  return proposal.nodes.flatMap((node, step) => {
    const nodeId = nodeIds[step];
    if (!runsOnRun(node) || !nodeId) return [];
    const request = requestOn({ projectId, spaceId, nodeId, catalog, firstVoiceOf, keyPlan }, graph);
    return [{ step, node_id: nodeId, request: { ...request, params: swapMarkers(request.params, markers) } }];
  });
}

/**
 * Whether a node a placed proposal runs is on a model that has left the catalog (inner#2478). Its request would name
 * the mode's first model, which nobody picked and whose prompt may be empty. Read off the canvas, so a node the user
 * has moved to another model is judged by that one.
 * @param input - The canvas, the placed proposal and the catalog.
 * @param input.projectId - Project the canvas belongs to.
 * @param input.spaceId - The canvas the proposal was placed on.
 * @param input.proposal - The proposal.
 * @param input.nodeIds - The node at each proposal index, as placement returned them.
 * @param input.catalog - The model catalog.
 * @returns True when one of them is.
 * @throws {never} Never.
 */
export function runsOnGoneModel(input: { projectId: string; spaceId: string; proposal: CanvasProposal; nodeIds: readonly string[]; catalog: ModelCatalog }): boolean {
  const { proposal, nodeIds, catalog } = input;
  const running = new Set(nodeIds.filter((_, step) => proposal.nodes[step] !== undefined && runsOnRun(proposal.nodes[step])));
  return readCanvasGraph(input.projectId, input.spaceId).nodes.some((node) => {
    const model = running.has(node.id) ? asContentView(node.data)?.model : undefined;
    return model !== undefined && catalogEntryOf(catalog, currentModelName(model)) === undefined;
  });
}
