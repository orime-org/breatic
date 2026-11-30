// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which modes a generation node can currently be set to, and what each is for.
 */
import {
  appliesInMode,
  canConnect,
  gateHolds,
  gateParams,
  GENERATION_NODE_BUCKETS,
  GENERATION_NODE_MODES,
  missingSources,
  modesOf,
  THREE_D_GENERATION_MODES,
  modelLabel,
  PANEL_EDITOR_PARAM,
  paramValues,
  storyboardSpec,
  type GenerationNodeType,
  type MissingSource,
  type ModelEntry,
  type ParamBound,
  type ParamDescriptor,
  type ParamForce,
  type ParamGate,
  type ReferenceKind,
  type StoryboardSpec,
} from "@breatic/shared";

import { materialCount } from "@domain/model-catalog/material-count.js";
import { getModeConfig } from "@domain/model-catalog/mode-config.js";
import { getModelCatalog } from "@domain/model-catalog/model-catalog.js";
import { provider } from "@domain/provider/instance.js";
import type { InputLimit } from "@breatic/provider";

/** What one mode is called and what it does, as the agent reads it. */
export interface ModeInfo {
  /** The mode code, which is what a node stores and a proposal names. */
  mode: string;
  /** The product's name for it, as the picker shows it. */
  label: string;
  /** What it does, on one line. */
  what: string;
}

/** One generation node and the modes it can currently be set to. */
export interface NodeCapability {
  /** The kind of node these modes belong to. */
  nodeType: GenerationNodeType;
  /** What it can be set to, in the order its picker shows them. */
  modes: ModeInfo[];
}

/**
 * The modes each generation node can currently be set to.
 *
 * A list rather than a record keyed by node type, because the node type the
 * first tool reports is the one the second tool's enum accepts, and reading
 * it back out of a record's keys widens it to a plain string.
 */
export type CanvasCapabilities = NodeCapability[];

/** One catalog entry, reduced to the part that answers "which modes". */
interface ModeSource {
  /** A single mode code, or several when one model serves more than one. */
  mode: string | string[];
}

/**
 * One parameter of one model, as the agent needs it to fill the field in.
 *
 * Every field of `ParamDescriptor` that narrows what may be set is carried
 * here. The test of what belongs is not what an agent seems to need but
 * whether the catalog states a fact that changes the answer: a range stated
 * only in yaml is a range the user is told nothing about, and the panel
 * builds its control out of exactly these.
 */
export interface ParamInfo {
  /** The value type the field takes. */
  type?: string;
  /**
   * The values the node's picker lists for it.
   *
   * A fixed set is listed as declared, and a range is walked the way a picker
   * walks it, so a user is not offered a value no control can reach. The
   * image and video panels read this through the same function; the audio one
   * resolves its own controls in `audio-params.ts`, stating the same
   * precedence in its own words.
   */
  options?: unknown[];
  /** The low end, for a field whose domain is a range. */
  min?: number;
  /** The high end of that range. */
  max?: number;
  /** The distance between two settable values in that range. */
  step?: number;
  /** How many entries it takes, for a field that takes a list. */
  maxItems?: number;
  /** The fewest characters it takes once cleaned, for a text field that declares it. */
  minLength?: number;
  /**
   * Where its values come from, for a field whose domain lives upstream.
   *
   * The two voice params are the case: their values are served by
   * `GET /models/:name/voices` rather than declared in yaml, so a field
   * presented without this reads as free text and gets guessed at.
   */
  valuesFrom?: string;
  /**
   * Whether the canvas fills this from the node wired into the generation
   * node, rather than the asker choosing it.
   *
   * A source slot renders like any other parameter otherwise, and an agent
   * told it may set the parameters it is shown will put a URL in it.
   */
  filledBySource?: boolean;
  /**
   * The kind of node this place takes, for a place material goes.
   *
   * The catalog requires it of every such place (`assertParamDeclarations`),
   * and it is what says a talking head's two places are a portrait and a
   * voice rather than two of either. Carried because the modes table speaks
   * in kinds and says nothing about how many places hold each.
   */
  accepts?: string;
  /**
   * Whether that source is the reference pool, which takes a second gesture.
   *
   * An edge makes an image available; an `@`-mention in the prompt picks it
   * for this run. A user who only wires the edge submits a run with no
   * source, and the gate refuses it.
   */
  fromReferencePool?: true;
  /**
   * Filled from the node's shots: a proposal reaches it through its `shots`,
   * never through `params`.
   */
  fromStoryboard?: true;
  /**
   * Whether this node's panel draws no control for it.
   *
   * The panel draws the controls it has, not one per declared parameter. A
   * parameter it cannot draw runs at whatever the upstream defaults to, and
   * presented as a field to fill it has the user looking for a control that
   * is not there.
   */
  noControl?: true;
  /**
   * What has to hold before setting this counts for anything.
   *
   * Carried rather than flattened to a boolean, because a user who satisfies
   * it gets the control: "not yet" and "not ever" ask different things of
   * them, and {@link ParamInfo.noControl} already says the second.
   */
  gate?: ParamGate;
  /**
   * Ranges that replace {@link ParamInfo.min} and {@link ParamInfo.max} while
   * their condition holds: the first that holds wins, and an end it leaves
   * out is the param's own (inner#1691).
   */
  bounds?: readonly ParamBound[];
  /** What it is set to when nobody chooses. */
  default: unknown;
  /** What it does, on one line. */
  what: string;
}

/** One model, as the agent needs it to decide whether to propose it. */
export interface ModelInfo {
  /** The name a node stores and a proposal names. */
  name: string;
  /**
   * The environment variables this deployment would need for any upstream of the model, present only when it has
   * none of them: a run of it is refused here until one is set.
   */
  missingKeys?: string[];
  /**
   * The kind of generation node it runs on, which decides what the canvas lets
   * wire into it; `3d` for a model the 3D Space generates with (inner#1691).
   */
  nodeType: GenerationNodeType | "3d";
  /**
   * The name the picker puts on screen.
   *
   * The picker renders this and never the id, so an answer carrying only the
   * id asks the user to map a hyphenated lowercase id onto the spaced,
   * capitalised name in front of them.
   */
  displayName: string;
  /** What it is good at, on one line. */
  what: string;
  /** Roughly how long one call takes. */
  seconds: number;
  /**
   * The most prompt text one call takes, for a model that states a cap.
   *
   * The panel refuses the submit past it, so two models that differ only
   * here are indistinguishable to a user choosing on script length.
   */
  maxInputChars?: number;
  /** The limits its vendor puts on a run, held on every upstream that serves it. */
  inputLimits?: InputLimit[];
  /**
   * Whether it consumes the text the user writes.
   *
   * A model that takes none has no prompt editor in its panel, so an answer
   * that does not say so has the agent telling the user to write one.
   */
  takesPrompt: boolean;
  /**
   * What has to hold for a model that takes a prompt to draw its box: Mureka
   * V9.5 Song composing from a melody takes none.
   */
  promptWhen?: ParamGate;
  /**
   * The bracketed camera commands it reads out of its prompt,
   * for a model that declares them.
   */
  cameraCommands?: string[];
  /**
   * The node's other modes this entry serves, when it serves more than one.
   *
   * {@link ModelInfo.what} is written once for the whole entry, so an entry
   * serving two modes says things about the other one -- the image-to-video
   * models mention end-frame guidance, which is the first-last-frame mode.
   * Reading that sentence against a parameter list that has no end frame, a
   * user takes the list for incomplete; naming the mode places it.
   */
  alsoServes?: string[];
  /** Its parameters, keyed by the name the node stores them under. */
  params: Record<string, ParamInfo>;
  /**
   * The shots it takes in this mode, for a model that declares them here:
   * how many, how long each may be written, and what their seconds add up
   * to. Absent in a mode where it takes none.
   */
  storyboard?: StoryboardSpec;
  /**
   * What a run in this mode needs before it can start: each requirement is
   * the params any one of which holding a node meets it, read off the same
   * declarations the panel and the server's gate read.
   */
  needs: MissingSource[];
  /**
   * Values the model forces while their conditions hold, in the order they
   * apply (inner#1691): a value given against one is refused.
   */
  forces?: readonly ParamForce[];
}

/** What one node can do in one mode: the models, or why there are none. */
export type ModelsForMode<M extends ModelInfo = ModelInfo> =
  | { available: true; models: M[] }
  | { available: false; offered: string[] };

/**
 * The limits a model's vendor puts on a run that are in force now, on every upstream that serves it: a reseller's own
 * differ by upstream and are told when a run breaks them.
 * @param model - The model.
 * @returns `{ inputLimits }`, or nothing when the vendor states none.
 * @throws {never} Never.
 */
function vendorLimitsOf(model: string): { inputLimits?: InputLimit[] } {
  const limits = (provider().pricingRules(model).rejects ?? [])
    .filter((reject) => reject.from === undefined || Date.parse(reject.from) <= Date.now())
    .flatMap((reject) => (reject.limit === undefined ? [] : [reject.limit]));
  return limits.length === 0 ? {} : { inputLimits: limits };
}

/**
 * How many pieces of material one model in one mode asks the user for.
 *
 * Both layers answer and neither alone is the count: the model says which of
 * its parameters are slots and which may be left empty, and the mode says
 * whether every slot has to hold something or any one of them is enough.
 * @param nodeType - The node the run is on, for the buckets it draws from.
 * @param mode - The mode it is set to.
 * @param model - The model it names.
 * @returns How many separate pieces the user has to point at; zero for a
 * model this node cannot reach.
 */
export function materialNeeded(
  nodeType: GenerationNodeType,
  mode: string,
  model: string,
): number {
  const catalog = getModelCatalog();
  for (const bucket of GENERATION_NODE_BUCKETS[nodeType]) {
    const entry = (catalog[bucket] ?? []).find((e) => e.name === model);
    if (entry) return materialCount(entry, mode);
  }
  return 0;
}


/**
 * The modes a picker offers that the catalog can currently back.
 *
 * Both halves are load-bearing and neither can stand in for the other. The
 * panel lists are product decisions written down rather than rules to derive
 * (`VIDEO_GENERATION_MODES` says so in as many words), so a mode with models
 * behind it that no picker offers is a mini-tool operation, not something a
 * generation node can be set to. A mode the picker offers with nothing behind
 * it is the other half: declared, unbuilt, and not worth telling anyone about.
 * @param panelModes - The modes this node's picker offers, in display order.
 * @param entries - The catalog entries that could back them.
 * @returns The offered modes at least one entry declares, in the panel's order.
 */
export function usableModes(
  panelModes: readonly string[],
  entries: readonly ModeSource[],
): string[] {
  const backed = new Set<string>();
  for (const entry of entries) for (const mode of modesOf(entry)) backed.add(mode);
  return panelModes.filter((mode) => backed.has(mode));
}

/**
 * One mode's definition from the yaml, looked up across the node's buckets.
 * @param nodeType - The node whose buckets to search.
 * @param mode - The mode code to describe.
 * @returns Its label and description, or undefined when the yaml omits it.
 */
function describeMode(
  nodeType: GenerationNodeType,
  mode: string,
): { label: string; what: string } {
  const config = getModeConfig();
  for (const bucket of GENERATION_NODE_BUCKETS[nodeType]) {
    const declared = config[bucket]?.modes[mode];
    if (!declared) continue;
    return {
      // The picker's word for it, which the declaration holds: the mode code
      // is nowhere on screen, so the label is the only thing a user can
      // match this answer against.
      label: declared.label,
      // One line: the yaml folds these across several, and the agent reads the
      // whole answer as a list.
      what: oneLine(declared.description),
    };
  }
  // A mode the yaml does not declare is still a mode the picker offers and the
  // catalog backs. Dropping it here would have the two tools disagree: this
  // one would never name it while the other answers for it. The catalog
  // refuses to load in that state, so this is the shape of an answer rather
  // than a case anything reaches.
  return { label: mode, what: "" };
}

/**
 * Every mode each generation node can currently be set to.
 *
 * A node with nothing left after filtering is absent rather than empty --
 * naming a node with no modes tells the model something is there.
 * @returns The modes per node type, in each picker's display order.
 */
export function getCanvasCapabilities(): CanvasCapabilities {
  const capabilities: CanvasCapabilities = [];
  for (const nodeType of Object.keys(GENERATION_NODE_MODES) as GenerationNodeType[]) {
    const entries = entriesForNode(nodeType);
    const modes = usableModes(GENERATION_NODE_MODES[nodeType], entries).map(
      (mode) => ({ mode, ...describeMode(nodeType, mode) }),
    );
    if (modes.length > 0) capabilities.push({ nodeType, modes });
  }
  return capabilities;
}

/**
 * Every catalog entry a generation node can draw on.
 *
 * Exported so a guard can hold the prose these entries carry to the same
 * reachability this answer uses: a claim only matters where a user meets it.
 * @param nodeType - The node asking.
 * @returns The reachable models from each of that node's buckets.
 */
export function entriesForNode(nodeType: GenerationNodeType): ModelEntry[] {
  const catalog = getModelCatalog();
  return GENERATION_NODE_BUCKETS[nodeType].flatMap((bucket) => catalog[bucket] ?? []);
}

/**
 * How one parameter of one model is reached, in the mode being asked about.
 *
 * Three answers, and they decide what the user is told to do with it: point
 * at another node, set it in the panel, or leave it be because this panel
 * draws nothing for it. A carrier field belonging to some other mode of the
 * same model is reached by nobody here, which is why the caller drops it.
 * @param spec - What the catalog declares about it.
 * @param mode - The mode it is asking about.
 * @returns What fills it, or "elsewhere" when this mode does not use it.
 */
function reachedBy(
  spec: ParamDescriptor,
  mode: string,
): "canvas" | "panel" | "nothing" | "elsewhere" {
  // `modes` says which of the model's modes this parameter applies to; absent
  // means all of them.
  const here = appliesInMode(spec, mode);
  if (spec.fill === "canvas" || spec.fill === "pool") {
    // A carrier belonging to another mode of the same model: nothing here
    // fills it, and the caller drops it rather than offering it to be set.
    return here ? "canvas" : "elsewhere";
  }
  if (!here) return "nothing";
  // A switch is on the panel either way, so a flag gate leaves it reachable.
  if (spec.fill === "panel" || spec.fill === "remote" || spec.fill === "editor") return "panel";
  return "nothing";
}

/**
 * One parameter of one model, as the agent needs it.
 * @param name - The parameter name.
 * @param spec - What the catalog declares about it.
 * @param by - How {@link reachedBy} says it is filled.
 * @param entry - The model declaring it, for the picker's own value list.
 * @returns Everything the catalog states about it that changes the answer.
 */
function projectParam(
  name: string,
  spec: ParamDescriptor,
  by: "canvas" | "panel" | "nothing",
  entry: ModelEntry,
): ParamInfo {
  // The picker's own list, so the user is offered what the control offers.
  // A stepped range is a slider: its bounds and step say more than walking it.
  const options = spec.step === undefined ? paramValues(entry, name) : [];
  // A control and a slot can both wait on another setting: Mureka V9.5 Song
  // draws its melody slot only while it composes from a melody. The name a
  // clause gives is a param of this same model, which
  // `assertParamDeclarations` refuses at load time otherwise.
  const gate = by === "panel" || by === "canvas" ? spec.when : undefined;
  return {
    ...(spec.type !== undefined ? { type: spec.type } : {}),
    ...(options.length > 0 ? { options } : {}),
    ...(spec.min !== undefined ? { min: spec.min } : {}),
    ...(spec.max !== undefined ? { max: spec.max } : {}),
    ...(spec.step !== undefined ? { step: spec.step } : {}),
    ...(spec.max_items !== undefined ? { maxItems: spec.max_items } : {}),
    ...(spec.min_length !== undefined ? { minLength: spec.min_length } : {}),
    ...(spec.remote_source !== undefined ? { valuesFrom: spec.remote_source } : {}),
    ...(by === "canvas" ? { filledBySource: true as const } : {}),
    ...(by === "canvas" && spec.accepts !== undefined ? { accepts: spec.accepts } : {}),
    // Both fills reach the answer as "canvas", because both are material off
    // the canvas; the two gestures that put it there differ, and that is what
    // this says. It comes off `fill` rather than the name the pool travels
    // under, so the answer holds for a model spelling its pool differently.
    ...(by === "canvas" && spec.fill === "pool" ? { fromReferencePool: true as const } : {}),
    ...(by === "nothing" ? { noControl: true as const } : {}),
    ...(spec.fill === "storyboard" ? { fromStoryboard: true as const } : {}),
    ...(gate !== undefined ? { gate } : {}),
    ...(spec.bounds !== undefined
      ? {
          bounds: spec.bounds,
        }
      : {}),
    default: spec.default,
    what: oneLine(spec.description ?? ""),
  };
}

/**
 * Whether a declared `accepts` names a kind a pool carries.
 * @param accepts - What the param says it takes.
 * @returns True for a picture, clip or track.
 * @throws {never} Never.
 */
function isReferenceKind(accepts: string | undefined): accepts is ReferenceKind {
  return accepts === "image" || accepts === "video" || accepts === "audio";
}

/**
 * How a node going one way in is used: the prompt mentions it with a ref,
 * the user picks it into a slot as a note asks, or landing mentions it in
 * a box of its own (the lyrics box) with nothing asked of the prompt.
 */
export type WayMark = "ref" | "note" | "placed";

/** One way a node reaches a generation, as the model declares it. */
export interface WayIn {
  /** "pool", a slot's parameter name, or the lyrics box; an edge names it where the node is wired in. */
  into: string;
  /** How many nodes this way takes. */
  room: number;
  /**
   * What the prompt carries for each node going this way: a ref that
   * mentions it from the pool, a note saying which slot to pick it into, or
   * nothing for the lyrics box, which landing mentions it in. A required slot gets a note too:
   * the panel says the slot is empty, not which node goes there.
   */
  mark: WayMark;
}

/** The kinds of node a way in is listed for: the three a pool carries, and words. */
export type WayKind = ReferenceKind | "text";

/**
 * What a place waits on: the pool on the prompt box it is mentioned in, a slot
 * or box on its own gate (Mureka V9.5 Song draws its melody slot and its style
 * box on its compose-from setting).
 * @param chosen - The model, as the catalog projects it.
 * @param into - The place.
 * @returns Its gate, or undefined for a place always drawn.
 * @throws {never} Never.
 */
export function placeGate(chosen: ModelInfo, into: string): ParamGate | undefined {
  return into === "pool" ? chosen.promptWhen : chosen.params[into]?.gate;
}

/**
 * Whether a gate holds on what a proposal fills in, every other param at its default.
 * @param chosen - The model, as the catalog projects it.
 * @param params - What the proposal fills in.
 * @param gate - The gate.
 * @returns True when the gate holds.
 * @throws {never} Never.
 */
export function gateHoldsOn(chosen: ModelInfo, params: Readonly<Record<string, unknown>>, gate: ParamGate): boolean {
  const defaults = Object.fromEntries(Object.entries(chosen.params).map(([name, declared]) => [name, declared.default]));
  const given = Object.entries(params).filter(([, value]) => value !== null && value !== undefined);
  return gateHolds(gate, { ...defaults, ...Object.fromEntries(given) });
}

/**
 * Every way a model takes each kind of node reaching it (design 5.7 table
 * A): its pool, mentioned in the prompt box by a ref; each slot, which the
 * user picks into in the panel; and for words, the prompt box, mentioned by
 * a ref, and the lyrics box, which landing mentions them in.
 *
 * Given a generation's params, only the places its panel draws for them: the
 * listing reads every way with its gate, a proposal's node the ones it has.
 * @param chosen - The model, as the catalog projects it.
 * @param params - The generation's params, for the places it draws.
 * @returns Per kind, its ways in declaration order.
 * @throws {never} Never.
 */
export function waysIn(chosen: ModelInfo, params?: Readonly<Record<string, unknown>>): Map<WayKind, WayIn[]> {
  const ways = new Map<WayKind, WayIn[]>();
  /**
   * List one more way for a kind.
   * @param kind - The kind of node.
   * @param way - The way.
   */
  const add = (kind: WayKind, way: WayIn): void => {
    // A pool is read through mentions of wired nodes, so a kind no edge can
    // carry has no pool way at all. A slot is picked in the panel and needs no edge.
    if (way.into === "pool" && !canConnect(kind, chosen.nodeType)) return;
    const gate = params === undefined ? undefined : placeGate(chosen, way.into);
    if (gate !== undefined && params !== undefined && !gateHoldsOn(chosen, params, gate)) return;
    ways.set(kind, [...(ways.get(kind) ?? []), way]);
  };
  for (const [name, info] of Object.entries(chosen.params)) {
    if (info.filledBySource !== true || !isReferenceKind(info.accepts)) continue;
    if (info.fromReferencePool === true) {
      if (chosen.takesPrompt) add(info.accepts, { into: "pool", room: info.maxItems ?? Number.POSITIVE_INFINITY, mark: "ref" });
    } else {
      add(info.accepts, { into: name, room: info.maxItems ?? 1, mark: "note" });
    }
  }
  if (chosen.takesPrompt) add("text", { into: "pool", room: Number.POSITIVE_INFINITY, mark: "ref" });
  // The lyrics box is drawn only in the modes its param applies in; out of
  // them the projection marks it as nothing to set.
  const lyrics = chosen.params[PANEL_EDITOR_PARAM];
  if (lyrics !== undefined && lyrics.noControl !== true) {
    add("text", { into: PANEL_EDITOR_PARAM, room: Number.POSITIVE_INFINITY, mark: "placed" });
  }
  return ways;
}

/**
 * The models one generation node can use in one mode.
 *
 * A mode the node cannot be set to is answered as such rather than with an
 * empty list: "this node does not do that, here is what it does" and "this is
 * configured with nothing" are different answers, and an empty array reads as
 * the second whichever one is true.
 * @param nodeType - The node asking.
 * @param mode - The mode it is asking about.
 * @returns The models, or the modes it could ask about instead.
 */
export function modelsForMode(
  nodeType: GenerationNodeType,
  mode: string,
): ModelsForMode {
  return modelsIn(nodeType, GENERATION_NODE_MODES[nodeType], entriesForNode(nodeType), mode);
}

/**
 * The models the 3D Space can generate with in one mode (inner#1691).
 *
 * The 3D Space has no node: its dialog offers the two modes of
 * `THREE_D_GENERATION_MODES` and draws from the `three_d` catalog bucket.
 * @param mode - `t23d` or `i23d`.
 * @returns The models, or the modes it could ask about instead.
 */
export function sceneModelsForMode(mode: string): ModelsForMode {
  return modelsIn("3d", THREE_D_GENERATION_MODES, getModelCatalog().three_d, mode);
}

/**
 * The models one picker offers in one mode, as the agent reads them.
 * @param nodeType - What the picker belongs to.
 * @param panelModes - The modes it offers, in display order.
 * @param entries - The catalog entries it draws on.
 * @param mode - The mode asked about.
 * @returns The models, or the modes it could ask about instead.
 */
function modelsIn(
  nodeType: ModelInfo["nodeType"],
  panelModes: readonly string[],
  entries: readonly ModelEntry[],
  mode: string,
): ModelsForMode {
  const usable = usableModes(panelModes, entries);
  if (!usable.includes(mode)) return { available: false, offered: usable };
  const inMode = entries.filter((entry) => modesOf(entry).includes(mode));
  const models = inMode
    .map((entry) => {
      // Only this node's modes: an entry also serving a mini-tool operation
      // names one the picker never offers, which is a mode to nobody here.
      const others = modesOf(entry).filter(
        (other) => other !== mode && panelModes.includes(other),
      );
      const reached = Object.entries(entry.params).map(
        ([name, spec]) => [name, spec, reachedBy(spec, mode)] as const,
      );
      const storyboard = storyboardSpec(entry.params, mode);
      const configured = entry.availability.upstreams.some((u) => u.configured);
      return {
      name: entry.name,
      ...(configured ? {} : { missingKeys: entry.availability.upstreams.map((u) => u.envVar) }),
      nodeType,
      // The name this mode's picker shows, so the agent and the user say the same one.
      displayName: modelLabel(entry, inMode),
      // The guide is written for a model to read and says what the thing is
      // good at; the description is written for a person and says what it is.
      // Either answers "should I propose this one", so take whichever exists.
      what: oneLine(entry.guide || entry.description || ""),
      seconds: entry.generation_time,
      ...(entry.max_input_chars !== undefined
        ? { maxInputChars: entry.max_input_chars }
        : {}),
      ...vendorLimitsOf(entry.name),
      takesPrompt: entry.takes_prompt,
      // A condition on a setting this mode does not have never holds back the
      // prompt here (`promptTaken` reads the mode's own params).
      ...(entry.prompt_when !== undefined && gateParams(entry.prompt_when).every((name) => appliesInMode(entry.params?.[name] ?? {}, mode))
        ? { promptWhen: entry.prompt_when }
        : {}),
      ...(entry.camera_commands !== undefined
        ? { cameraCommands: entry.camera_commands.map((command) => command.name) }
        : {}),
      ...(others.length > 0 ? { alsoServes: others } : {}),
      ...(storyboard ? { storyboard } : {}),
      needs: missingSources(entry, mode, {}),
      ...(entry.forces !== undefined
        ? {
            forces: entry.forces,
          }
        : {}),
      params: Object.fromEntries(
        reached
          // A carrier field this mode does not use belongs to another mode of
          // the same model: nothing here fills it and nothing may set it.
          .filter(([, , by]) => by !== "elsewhere")
          .map(([name, spec, by]) => [
            name,
            projectParam(name, spec, by as "canvas" | "panel" | "nothing", entry),
          ]),
      ),
      };
    });
  return { available: true, models };
}

/**
 * One line of text, with the yaml's folding undone.
 * @param text - The declared text, which the yaml may have folded.
 * @returns The same words on one line.
 */
function oneLine(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}
