// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Pure derivation of the video Generate panel's render inputs from a node's
 * live Yjs data + the model catalog (#1896). Kept out of the container so the
 * model narrowing, the default pick and param reconciliation are all testable
 * without React / Yjs / react-query.
 *
 * A sibling of the image panel's view model rather than a shared one: the two
 * panels offer different modes and different params (user 2026-08-08). What IS
 * shared sits one level down — the mode filter, the param reconciler and the
 * param value reader all serve both.
 */

import type { OutputCount } from '@breatic/shared';
import { outputCountOf } from '@web/spaces/canvas/generate/output-count';
import {
  applyForcesInMode,
  missingSources,
  effectiveShots,
  referenceKinds,
  referencePool,
  storyboardSpec,
  VIDEO_GENERATION_MODES,
  type ParamForce,
  type ReferencePool,
  type ShotsChoice,
  type StoryboardSpec,
} from '@breatic/shared';
import type { ModelEntry } from '@breatic/shared';

import type { KeyPlan } from '@web/data/api/byok';
import type { CanvasEdge } from '@web/data/yjs/canvas-space';
import {
  deriveReferences,
  type ReferenceRailItem,
} from '@web/spaces/canvas/generate/derive-references';
import {
  resolveAvailableMode,
  filterModelsByMode,
  pickModelForMode,
} from '@web/spaces/canvas/generate/mode-selection';
import { resolveModelSwitch } from '@web/spaces/canvas/generate/model-params';
import { withStyleImages } from '@web/spaces/canvas/generate/style-picks';
import { withGatewayParams } from '@web/spaces/canvas/generate/gateway-params';
import {
  mentionDurations,
  mentionTokens,
  mentionedReferenceUrls,
  NO_MENTION_TOKENS,
  NO_REFERENCE_URLS,
  type MentionTokens,
  type ReferenceUrls,
} from '@web/spaces/canvas/generate/reference-urls';
import {
  readSlotDurations,
  readSlotThumbnails,
  readSlotUrls,
  slotSourceDurations,
} from '@web/spaces/canvas/generate/slots';
import { VIDEO_SLOTS, videoSlotsForModel } from '@web/spaces/canvas/generate/video-slots';
import type {
  VideoSlot,
  VideoSlotUrls,
} from '@web/spaces/canvas/generate/video-slots';
import { asContentView, type NodeRef } from '@web/data/yjs/node-view';

/**
 * The generation modes the video panel offers — the six the user decided
 * belong here (2026-08-08); the other five video modes (extend / edit /
 * motion-control / upscale / interpolate) belong to the mini-tool system.
 * Derived from the shared list so the panel and the catalog classifier can
 * never disagree on what counts as generation.
 */
export type VideoGenMode = (typeof VIDEO_GENERATION_MODES)[number];

/**
 * The render inputs the video Generate panel needs, derived from live node
 * data. Only what the panel actually renders: the model list it shows comes
 * from `selectVideoModeModels`, memoized separately by the container so a
 * canvas mutation cannot rebuild it and defeat the pickers' memo.
 */
export interface VideoPanelViewModel {
  /** How many results the next run asks for (inner#2037). */
  outputCount: OutputCount;
  /** How many results one request of the model makes, for a model that makes several (inner#2370). */
  outputsPerRun: number | undefined;
  /** Effective model id (stored, else the first offered). Empty when the mode offers none. */
  model: string;
  /** Effective params, reconciled against the current model, with the model's forced values applied (inner#2410). */
  params: Record<string, unknown>;
  /** The params a locked forced value of the model holds, with the rule holding each; the panel takes no other value. */
  lockedBy: Readonly<Record<string, ParamForce>>;
  /** Whether the target node is still on the board — gates execute. */
  nodeExists: boolean;
  /**
   * The mode this view model was built for. Echoed back because the payload is
   * built from the mode, and the container must send the same one the slots
   * came from rather than reading the graph a second time.
   */
  mode: VideoGenMode;
  /**
   * The source slots the active mode collects, in the order the toolbar shows
   * them. This is what a mode sends upstream: the toolbar renders one control
   * per slot, execute checks these are filled, and the payload is built from
   * them (#1904). A mode that collects nothing gets an empty list.
   */
  slots: readonly VideoSlot[];
  /**
   * How many style images the model takes in this mode, or undefined when it
   * takes none and no style area is drawn (inner#828).
   */
  styleCap: number | undefined;
  /** Every style image the node holds, in pick order; at most `styleCap` are sent. */
  styleImages: readonly string[];
  /**
   * What is currently picked, by slot — for EVERY slot, not just the active
   * mode's. A pick survives a mode switch (user 2026-08-10, either frame can
   * be changed whenever), so the panel keeps reading it; what the mode
   * decides is which of these get built into the payload.
   */
  slotUrls: VideoSlotUrls;
  /**
   * What each slot SHOWS for its pick — the pick itself for an image slot,
   * the copied poster for one holding an asset an `<img>` cannot paint.
   * Separate from {@link VideoPanelViewModel.slotUrls} because only that one
   * travels upstream: a poster is ours, for the toolbar.
   */
  slotThumbnails: VideoSlotUrls;
  /**
   * Reference rail rows derived from incoming edges — everything connected,
   * whether or not the prompt mentions it.
   */
  references: ReferenceRailItem[];
  /**
   * The reference URLs this submit sends (#1927), by kind — the
   * `@`-mentioned ones only, in rail order, and only the kinds the model's
   * pool takes in this mode. What the PAYLOAD carries, which is a smaller
   * thing than what the rail shows: connecting a node offers it, mentioning
   * it uses it.
   */
  referenceUrls: ReferenceUrls;
  /**
   * How each mentioned picture, clip or track is written into the prompt the
   * model reads, by pool id (#2156, design §13.2) — numbered in the same lists
   * `referenceUrls` sends.
   */
  mentionTokens: MentionTokens;
  /**
   * How long the run's clips and tracks run, per param, where known (#2156,
   * design §14): the drawn slots' picks and the mentioned references.
   */
  sourceDurations: Record<string, number[]>;
  /**
   * Where the active model's pool takes each kind in this mode, and how many
   * (#2156). Read off the wire so the panel, the server rule and the worker
   * all count against the same figures.
   */
  pool: ReferencePool;
  /**
   * The resolved catalog entry, for the declarations the panel reads off it.
   *
   * Absent when the stored model has left the catalog, which is the one state
   * where nothing about its parameters can be asked.
   */
  modelEntry: ModelEntry | undefined;
  /** How the model takes shots in this mode; undefined when it takes none here and the Shots control is not drawn. */
  storyboard: StoryboardSpec | undefined;
  /** The Shots choice the node is on (inner#2192): its shot list is shown and sent only on `multi`. */
  shots: ShotsChoice;

  /**
   * Whether the active model takes a prompt at all — the model's own
   * `takes_prompt` (#1935, #1966). Read off the wire for the same reason as
   * {@link VideoPanelViewModel.maxReferences}: what a model accepts is
   * declared per model, so a demand belongs to the model rather than to the
   * mode that happens to select it.
   *
   * It used to be DERIVED, from whether the model declared a `prompt` under
   * `params`, and that is what #1966 replaced. The declaration was a
   * per-catalog writing habit rather than a statement about the model — not
   * one image model ever wrote it — so the image panel could not use the same
   * derivation and hardcoded `true` instead. Both panels now read this one
   * field the same way (`panel-view-model.ts` does the identical lookup), and
   * every `params.prompt` declaration is gone from the catalog. Omitting
   * `takes_prompt` is a load-time error, never a silent `false`
   * (`assertTakesPromptDeclared`).
   *
   * What this measures is the model's catalog entry, not the endpoint behind
   * it — the prompt travels as its own argument the whole way down and never
   * passes the param check, so nothing downstream would strip it from a model
   * that declares none. The panel is what stops it: since #1950 such a model
   * is sent an empty string.
   *
   * True when no model resolves, which after #1966 is one state and not the
   * three it used to cover. The catalog is never in flight here (the frame
   * holds the whole panel back until it lands), and a stored id the catalog
   * dropped never reaches this either — `pickModelForMode` re-picks from the
   * mode's own list, so it only ever yields a name that IS in that list, or
   * `''` when the list is empty. So the one surviving case is "this mode
   * offers no model at all", and there `evaluateExecute` answers `no-model`
   * first — the order matters, because answering `prompt-missing` instead would
   * un-grey the button for a mode that has nothing to run (#1949). True is
   * nevertheless the right value here: a demand nobody
   * can act on is visible, whereas dropping it would hide the editor and leave
   * the panel claiming a model needs no prompt when there is no model.
   */
  promptRequired: boolean;
}

/** Shared empty set for a prompt that mentions nothing (avoids a per-call allocation). */
const EMPTY_SOURCE_IDS: ReadonlySet<string> = new Set();

/**
 * Resolves a node's stored `mode` into one this deployment can serve.
 *
 * The node stores ONE `mode` field, shared with the image panel's own mode set
 * (a node can only ever be one modality, so they never collide in practice) —
 * but a value this panel does not offer must not be honoured. Since #1951 the
 * test is availability rather than legality: a stored mode whose models this
 * deployment does not have is resolved away too, so the panel never opens on a
 * mode its own picker will not list.
 * @param stored - The node's stored `mode`, if any.
 * @param availableModes - The video modes with at least one model, in display order.
 * @returns The stored mode when this deployment serves it, else the first one it does.
 */
function resolveVideoMode(
  stored: string | undefined,
  availableModes: readonly { value: string }[],
): VideoGenMode {
  const resolved = resolveAvailableMode(stored, availableModes);
  return VIDEO_GENERATION_MODES.includes(resolved as VideoGenMode)
    ? (resolved as VideoGenMode)
    : NO_AVAILABLE_MODE_FALLBACK;
}

/** Where a node lands when nothing it stored can be served (#1951). */
const NO_AVAILABLE_MODE_FALLBACK: VideoGenMode = 't2v';

/**
 * The mode the panel shows for one node, read off its live view.
 *
 * The panel reads this rather than storing a mode of its own: the switch is
 * collaborative (a mode a collaborator picks has to show up here), and every
 * write-callback re-reads it at click time so a switch that landed after the
 * last render cannot be built over.
 * @param nodes - Current canvas node views.
 * @param nodeId - The node whose panel is open.
 * @param availableModes - The video modes with at least one model, in display order.
 * @returns The mode this panel opens in — the first mode this deployment can
 *   serve for anything it does not offer, a node with no stored mode, a mode
 *   whose models this deployment lacks, or a node that is gone.
 */
export function nodeVideoMode(
  nodes: ReadonlyArray<NodeRef>,
  nodeId: string,
  availableModes: readonly { value: string }[],
): VideoGenMode {
  return resolveVideoMode(
    asContentView(nodes.find((n) => n.id === nodeId)?.data)?.mode,
    availableModes,
  );
}

/**
 * The video models the panel offers under one generation mode.
 *
 * `catalog.video` also ships the mini-tool entries — video upscaling, frame
 * interpolation, extension, editing, motion control — and offering one of
 * those here would put "Video Upscale Pro" in the text-to-video picker, where
 * a submit is then refused by the backend source gate. Narrowing to the mode
 * is by itself enough to keep them out: `mode` is one of the six generation
 * modes, and a mini-tool entry declares none of them. A separate
 * "is this generatable" pass would be dead weight — it can only remove models
 * the mode filter removes anyway (verified by exhausting every one- and
 * two-mode combination against every panel mode: 726 cases, zero differences).
 *
 * Exported so the container can memoize the SAME selection on [models, mode]
 * alone — the view model rebuilds on every canvas graph mutation, and a freshly
 * filtered array each time would defeat the React.memo on the pickers.
 * @param models - The sanitized catalog video models.
 * @param mode - The active generation mode.
 * @returns The models offered under that mode.
 */
export function selectVideoModeModels(
  models: ModelEntry[],
  mode: VideoGenMode,
): ModelEntry[] {
  return filterModelsByMode(models, mode);
}

/**
 * Derives the video Generate panel's render inputs from a node's live data.
 * @param input - The target node id, current nodes, catalog models and mode.
 * @param input.nodeId - The node whose panel is open.
 * @param input.nodes - Current canvas node views.
 * @param input.models - Catalog video models (the `video` bucket, unfiltered).
 * @param input.mode - The active generation mode. Passed in rather than read off
 *   the node: the panel owns which mode it is showing, and the node stores one
 *   `mode` field shared with the image panel's own mode set.
 * @param input.edges - Current canvas edges; the incoming ones are the references.
 * @param input.textById - What each referenced text node says, for the rail's previews.
 * @param input.atMentionedSourceIds - The sources the prompt `@`-mentions right
 *   now. Absent means none, which is what an untouched prompt has.
 * @param input.keyPlan - The Project's key plan, once read: whether its runs may have relaxed moderation.
 * @returns The derived view model.
 */
export function buildVideoPanelViewModel(input: {
  nodeId: string;
  nodes: ReadonlyArray<NodeRef>;
  models: ModelEntry[];
  mode: VideoGenMode;
  edges: ReadonlyArray<CanvasEdge>;
  textById: ReadonlyMap<string, string>;
  atMentionedSourceIds?: ReadonlySet<string>;
  keyPlan: KeyPlan | undefined;
}): VideoPanelViewModel {
  const { nodeId, nodes, mode } = input;
  const content = asContentView(nodes.find((n) => n.id === nodeId)?.data);

  const models = selectVideoModeModels(input.models, mode);

  // The stored model wins only while this mode still offers it. A stale pick
  // (another mode's, or one dropped from the catalog) falls back to what the
  // user chose under THIS mode, then to the first offered model — submitting a
  // model the mode does not offer would generate something else entirely, and
  // the backend catches only part of that (its source gate passes any model
  // with one source-less mode). The image panel resolves it the same way; this
  // side skipped the per-mode memory until #1948.
  const model = pickModelForMode(
    content?.model,
    mode,
    content?.modelByMode,
    models,
  );
  const current = models.find((m) => m.name === model);

  const slotUrls = readSlotUrls(VIDEO_SLOTS, content);
  const references = deriveReferences(nodeId, nodes, input.edges, input.textById);
  // Only the `@`-mentioned ones travel, and only under a mode that asked for
  // them (#1927). A reference survives a mode switch — that is deliberate, so
  // switching back finds it — which is exactly why the mode, not the rail,
  // decides whether anything is sent: otherwise the images someone connected
  // for reference-to-video would ride into a first-last-frame task.
  const atMentioned = input.atMentionedSourceIds ?? EMPTY_SOURCE_IDS;
  const pool = referencePool(current, mode);
  const sendsReferences = referenceKinds(pool).length > 0;
  const slots = videoSlotsForModel(current, mode);
  const referenceUrls = sendsReferences
    ? mentionedReferenceUrls({ references, atMentioned, nodes })
    : NO_REFERENCE_URLS;
  const mentionTokenMap = sendsReferences
    ? mentionTokens(pool, { references, atMentioned, nodes })
    : NO_MENTION_TOKENS;
  // Resolved from the model's OWN record, the same way a switch resolves it
  // (#1948). It matters here too: `model` above falls back to the first
  // offered one when the stored pick has left the catalog, and reconciling
  // the outgoing model's params against that fallback is the very leak this
  // slice closes. The records this returns are dropped — rendering reads,
  // it does not persist.
  const style = withStyleImages(
    current,
    mode,
    content?.styleImageUrls,
    current ? resolveModelSwitch(content, current).params : {},
  );

  const storyboard = current ? storyboardSpec(current.params, mode) : undefined;
  // The gateway's params as the run can have them first, so a draft the run cannot have forces nothing; then the
  // model's forced values, as the server and the worker apply them (a draft holds 480p).
  const forced = applyForcesInMode(
    current?.forces ?? [],
    withGatewayParams(current, style.params, input.keyPlan),
    current ? missingSources(current, mode, {}) : [],
  );

  return {
    outputCount: outputCountOf(nodes.find((n) => n.id === nodeId)?.data, current?.outputs_per_run),
    outputsPerRun: current?.outputs_per_run,
    model,
    params: forced.params,
    lockedBy: Object.fromEntries(Object.entries(forced.forcedBy).filter(([, force]) => force.lock)),
    nodeExists: content !== undefined,
    mode,
    slots,
    styleCap: style.styleCap,
    styleImages: style.styleImages,
    slotUrls,
    slotThumbnails: readSlotThumbnails(VIDEO_SLOTS, content),
    references,
    referenceUrls,
    mentionTokens: mentionTokenMap,
    sourceDurations: {
      ...slotSourceDurations(VIDEO_SLOTS, slots, readSlotDurations(VIDEO_SLOTS, content)),
      ...(sendsReferences
        ? mentionDurations(pool, { references, atMentioned, nodes })
        : {}),
    },
    // Through the shared rule, so these caps and the ones the server
    // re-checks before enqueue are the same arithmetic (#1928).
    pool,
    modelEntry: current,
    storyboard,
    shots: effectiveShots(storyboard, content?.multiShot),

    // The model states it (#1966). This used to be inferred from a `prompt`
    // entry under `params` — a per-catalog writing habit, not a rule. Four of
    // the six video model files wrote one (kling / seedance / veo / wan); the
    // two that did not, `omnihuman.yaml` and `post.yaml`, hold exactly the
    // three models that declare `takes_prompt: false`, which is why the
    // inference looked right on video. No image model ever wrote it, so the
    // same inference would have switched the requirement off for that whole
    // catalog. The fallback still applies
    // when no model resolves: an unrecognised model is not a licence to skip a
    // requirement every other mode has.
    promptRequired: current?.takes_prompt ?? true,
  };
}
