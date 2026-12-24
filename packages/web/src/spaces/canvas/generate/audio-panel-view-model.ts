// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the audio panel renders from, derived off the live canvas graph.
 *
 * Everything the panel shows about the node — which model, which params, which
 * voice, whether it may submit — is read here, in one pass, so the panel and
 * the submit cannot answer the same question differently.
 *
 * The voice is the one thing this panel has that the others do not, and it is
 * asked in two parts: whether the active model TAKES one (a param the catalog
 * marked `remote_source: voices`), and whether the node's record HOLDS one.
 * The second reads the record rather than the resolved value on purpose —
 * resolving falls back to the yaml default, and neither vendor's default is a
 * value every deployment accepts, so a resolved read would call a voice chosen
 * that the user never saw. The voice that stands in for an unpicked one is the
 * first of the model's own list instead, applied by {@link withListDefaultVoice}.
 */

import {
  dialogueSideOf,
  dialogueSpeakers,
  OUTPUT_COUNT_TASK_TYPES,
  promptTaken,
  referenceKinds,
  referencePool,
  type ModelEntry,
  type OutputCount,
  type ReferencePool,
} from '@breatic/shared';

import { outputCountOf } from '@web/spaces/canvas/generate/output-count';
import { AUDIO_SLOTS } from '@web/spaces/canvas/generate/audio-slots';
import type { AudioSlot, AudioSlotUrls } from '@web/spaces/canvas/generate/audio-slots';
import {
  filterModelsByMode,
  pickModelForMode,
} from '@web/spaces/canvas/generate/mode-selection';
import {
  readSlotThumbnails,
  readSlotDurations,
  readSlotUrls,
} from '@web/spaces/canvas/generate/slots';
import { resolveModelSwitch } from '@web/spaces/canvas/generate/model-params';
import {
  isVoiceChosen,
  voiceParamName,
} from '@web/spaces/canvas/generate/voice-param';
import { asContentView, type NodeRef } from '@web/data/yjs/node-view';
import type { CanvasEdge } from '@web/data/yjs/canvas-space';
import { deriveReferences } from '@web/spaces/canvas/generate/derive-references';
import {
  mentionTokens,
  mentionedReferenceUrls,
  NO_MENTION_TOKENS,
  NO_REFERENCE_URLS,
  type MentionTokens,
  type ReferenceUrls,
} from '@web/spaces/canvas/generate/reference-urls';
import {
  isStandInOn,
  speakersShort,
  standInOf,
} from '@web/spaces/canvas/generate/stand-in';

/** Everything the audio panel and its submit read off the node. */
export interface AudioPanelViewModel {
  /** Effective model id (stored, else the first offered). Empty when the mode offers none. */
  model: string;
  /**
   * The model entry itself. The submit needs it whole — the task type comes
   * off its modality — and the panel reads its rate from it.
   */
  modelEntry: ModelEntry | undefined;
  /** Effective params, resolved against the current model's own record. */
  params: Record<string, unknown>;
  /**
   * How many results the run asks for (inner#2037), on a music or sound-effect model; undefined on a speech model,
   * which makes one result and shows no count.
   */
  outputCount: OutputCount | undefined;
  /** How many results one request of the model makes, for a model that makes several (inner#2370). */
  outputsPerRun: number | undefined;
  /** Whether the target node is still on the board — gates execute. */
  nodeExists: boolean;
  /** Whether this run sends the prompt (`promptTaken`): the prompt box is asked for, read and drawn only then; with no lyrics box, a notice stands in its place. */
  promptRequired: boolean;
  /** Whether the active model takes a prompt at all, which the reference rail reads. */
  takesPrompt: boolean;
  /**
   * Whether the active model takes a voice for this run: false on a model with
   * none, and on the dialogue side of one whose speakers replace it.
   */
  voiceRequired: boolean;
  /** Whether a dialogue holds fewer complete speakers than the model takes. */
  speakersShort: boolean;
  /**
   * The speakers' names, from speaker 1, the prompt editor offers per line on
   * the dialogue side (inner#1825 design 8.5); null reading in one voice.
   */
  dialogueNames: string[] | null;
  /** Each speaker's voice id beside `dialogueNames`, empty for a speaker with none; null reading in one voice. */
  dialogueVoices: string[] | null;
  /** Whether a voice will be sent: the node's record holds one, or the list's first stands in ({@link withListDefaultVoice}). */
  voiceChosen: boolean;
  /** The held voice id, or null when none is held (or none is taken). */
  voiceSelectedId: string | null;
  /** What is picked, by slot; a slot missing from here renders empty. */
  slotUrls: AudioSlotUrls;
  /**
   * What to PAINT for each pick. A slot missing from here is not empty — with
   * nothing to paint the button keeps its own icon and label and lights its
   * border instead (#1946, user 2026-09-06). Fullness is
   * {@link AudioPanelViewModel.slotUrls}, never this.
   */
  slotThumbnails: AudioSlotUrls;
  /** How long each slot's track runs, where its pick recorded it (#2156). */
  slotDurations: Partial<Record<AudioSlot, number>>;
  /**
   * Where the active model's pool takes each kind in this mode, and how many
   * (inner#2082); empty for a model that declares no pool param.
   */
  pool: ReferencePool;
  /** The `@`-mentioned reference URLs, by kind, snapshotted for the execute payload. */
  referenceUrls: ReferenceUrls;
  /** How each mentioned picture or track is written into the prompt the model reads, by pool id. */
  mentionTokens: MentionTokens;
}

/** Shared empty set for a prompt that mentions nothing (avoids a per-call allocation). */
const EMPTY_SOURCE_IDS: ReadonlySet<string> = new Set();

/** Empty text map: the pool reads only which sources are wired, never what a text node says. */
const EMPTY_TEXT: ReadonlyMap<string, string> = new Map();

/**
 * The speakers' names the lines offer, one per speaker row the settings show
 * (as many as the model takes), a speaker not named yet as a blank name.
 * @param model - The active model.
 * @param params - Its params.
 * @returns The names, from speaker 1.
 */
function speakerNames(model: ModelEntry | undefined, params: Readonly<Record<string, unknown>>): string[] {
  const standIn = standInOf(model);
  if (!model || !standIn) return [];
  const size = model.params[standIn.name]?.max_items ?? standIn.min;
  const named = dialogueSpeakers(model, params).map((one) => one.speaker).slice(0, size);
  return [...named, ...Array.from({ length: size - named.length }, () => '')];
}

/**
 * Each speaker's voice, beside {@link speakerNames}: the field of an entry that
 * states its values, as the settings' speaker panel reads it.
 * @param model - The active model.
 * @param params - Its params.
 * @returns The voice ids, from speaker 1, empty where none is set.
 */
function speakerVoices(model: ModelEntry | undefined, params: Readonly<Record<string, unknown>>): string[] {
  const standIn = standInOf(model);
  if (!model || !standIn) return [];
  const field = Object.entries(model.params[standIn.name]?.fields ?? {}).find(([, f]) => (f.values ?? []).length > 0)?.[0];
  const entries = params[standIn.name];
  return speakerNames(model, params).map((_, at) => {
    const entry: unknown = Array.isArray(entries) ? entries[at] : undefined;
    const held = field === undefined || typeof entry !== 'object' || entry === null ? undefined : (entry as Record<string, unknown>)[field];
    return typeof held === 'string' ? held : '';
  });
}

/**
 * Derives what the audio panel renders from.
 * @param input - The node, the graph, the offered models and the active mode.
 * @param input.nodeId - The node the panel is open on.
 * @param input.nodes - Live canvas node views.
 * @param input.edges - Live canvas edges (incoming = references).
 * @param input.models - The models this panel offers.
 * @param input.mode - The active generation mode.
 * @param input.atMentionedSourceIds - Source node ids the prompt `@`-mentions; only these travel. Absent = none.
 * @returns The derived view model.
 */
export function buildAudioPanelViewModel(input: {
  nodeId: string;
  nodes: ReadonlyArray<NodeRef>;
  edges: ReadonlyArray<CanvasEdge>;
  models: ModelEntry[];
  mode: string;
  atMentionedSourceIds?: ReadonlySet<string>;
}): AudioPanelViewModel {
  const { nodeId, nodes, mode } = input;
  const content = asContentView(nodes.find((n) => n.id === nodeId)?.data);

  const models = filterModelsByMode(input.models, mode);
  const model = pickModelForMode(
    content?.model,
    mode,
    content?.modelByMode,
    models,
  );
  const current = models.find((m) => m.name === model);

  // Resolved from the model's OWN record, which is also what keeps one model's
  // voice from ever reaching another: the records share no path, so switching
  // models reads that model's own (or nothing), never the outgoing one's.
  const params = current ? resolveModelSwitch(content, current).params : {};

  const standIn = standInOf(current);
  const replacedVoice =
    standIn !== null && isStandInOn(params) ? standIn.replaces : null;
  const voiceParam = voiceParamName(current);
  const storedRecord = content?.paramsByModel?.[model];
  const voiceChosen =
    voiceParam !== null && isVoiceChosen(storedRecord, voiceParam);

  // The model's own pool says which kinds a run sends and under which param
  // (inner#2082), as on the image panel; a model declaring none sends none.
  const pool = referencePool(current, mode);
  const mention = {
    references: deriveReferences(nodeId, nodes, input.edges, EMPTY_TEXT),
    atMentioned: input.atMentionedSourceIds ?? EMPTY_SOURCE_IDS,
    nodes,
  };
  const sendsReferences = referenceKinds(pool).length > 0;

  return {
    model,
    modelEntry: current,
    params,
    outputCount: current !== undefined && OUTPUT_COUNT_TASK_TYPES.includes(current.modality) ? outputCountOf(content, current.outputs_per_run) : undefined,
    outputsPerRun: current?.outputs_per_run,
    nodeExists: content !== undefined,
    promptRequired: current ? promptTaken(current, mode, params) : true,
    takesPrompt: current?.takes_prompt ?? true,
    voiceRequired: voiceParam !== null && voiceParam !== replacedVoice,
    speakersShort: speakersShort(current, params),
    dialogueNames: dialogueSideOf(current, params) ? speakerNames(current, params) : null,
    dialogueVoices: dialogueSideOf(current, params) ? speakerVoices(current, params) : null,
    voiceChosen,
    voiceSelectedId: voiceChosen
      ? (storedRecord?.[voiceParam as string] as string)
      : null,
    slotUrls: readSlotUrls(AUDIO_SLOTS, content),
    slotThumbnails: readSlotThumbnails(AUDIO_SLOTS, content),
    slotDurations: readSlotDurations(AUDIO_SLOTS, content),
    pool,
    referenceUrls: sendsReferences ? mentionedReferenceUrls(mention) : NO_REFERENCE_URLS,
    mentionTokens: sendsReferences ? mentionTokens(pool, mention) : NO_MENTION_TOKENS,
  };
}

/**
 * The view model with the voice list's first entry standing in for a voice
 * nobody picked (user 2026-09-29: with no voice chosen, the voice is the first
 * one). The panel, the pill, the gate and the payload all read the result, so
 * the voice the user sees marked is the voice that is sent.
 *
 * Read, not written: the node's record keeps holding only what the user
 * chose, so a later reorder of the list moves the default with it rather than
 * leaving a stale id behind.
 * @param vm - The view model as the node alone gives it.
 * @param first - The first voice of the model's unfiltered list; undefined
 *   while it is being asked for, null when the list came back empty.
 * @returns The view model with the default applied, or `vm` itself when there
 *   is nothing to apply.
 */
export function withListDefaultVoice(
  vm: AudioPanelViewModel,
  first: { id: string } | null | undefined,
): AudioPanelViewModel {
  const name = voiceParamName(vm.modelEntry);
  if (!first || name === null || !vm.voiceRequired || vm.voiceChosen) return vm;
  return {
    ...vm,
    voiceChosen: true,
    voiceSelectedId: first.id,
    params: { ...vm.params, [name]: first.id },
  };
}
