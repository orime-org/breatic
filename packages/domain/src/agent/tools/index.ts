// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Tool registry — maps tool names to AI SDK tool definitions.
 */
import type { Tool } from "ai";
import { withRedactedErrors } from "@domain/agent/tools/redacted-errors.js";
import { UNDERSTAND_MODEL, type AgentRunsOn } from "@breatic/shared";
import type { KeySet } from "@breatic/provider";
import type { KeyHolder } from "@domain/agent/tools/failure.js";
import { provider } from "@domain/provider/instance.js";

import { makeAskUserTool, type AskUserContext } from "@domain/agent/tools/ask-user.js";
import { makeRequestSpaceContentTool, type RequestSpaceContentContext } from "@domain/agent/tools/request-space-content.js";
import { makeSaveImageTool } from "@domain/agent/tools/save-image.js";
import { recordTools, makeReadNodeHistoryTool } from "@domain/agent/tools/record-tools.js";
import { memoryTools } from "@domain/agent/tools/memory-tools.js";
import type { ToolPictureContext } from "@domain/agent/prepare-agent-pictures.js";
import type { PageUrlFor } from "@domain/agent/tools/web-fetch.js";
import {
  ASK_USER,
  REQUEST_SPACE_CONTENT,
  GET_CANVAS_CAPABILITIES,
  GET_GENERATION_TEMPLATE,
  GET_SKILL,
  GET_PRODUCT_GUIDE,
  GET_MODEL_USAGE,
  JUDGE_LIKELIHOOD,
  LIST_GENERATION_MODELS,
  LIST_PROJECT_ACTIVITY,
  PROPOSE_CANVAS_ACTION,
  PROPOSE_DOCUMENT_EDIT,
  PROPOSE_SCENE_GENERATION,
  READ_CONVERSATION,
  READ_NODE_HISTORY,
  RECORD_TOOL_NAMES,
  MEMORY_TOOL_NAMES,
  SAVE_MEMORY,
  DELETE_MEMORY,
  READ_MEMORY,
  SAVE_IMAGE,
  UNDERSTAND_MEDIA,
  SEARCH_CONVERSATIONS,
  WEB_FETCH,
} from "@domain/agent/tools/tool-names.js";
import { searchRoute } from "@domain/agent/tools/brave.js";
import { imageSearch, makeImageSearchTool } from "@domain/agent/tools/image-search.js";
import { makeSearchTools } from "@domain/agent/tools/web-search.js";
import { makeWebTools } from "@domain/agent/tools/web-tools.js";
import { makeUnderstandMediaTool } from "@domain/agent/tools/understand-media.js";
import { canvasCapabilities } from "@domain/agent/tools/canvas-capabilities.js";
import { generationModels } from "@domain/agent/tools/generation-models.js";
import { modelUsageTool } from "@domain/agent/tools/model-usage.js";
import { getGenerationTemplate } from "@domain/agent/tools/get-generation-template.js";
import { makeGetSkill } from "@domain/agent/tools/get-skill.js";
import { productGuide } from "@domain/agent/tools/product-guide.js";
import { proposeCanvasAction, putOnCanvas } from "@domain/agent/tools/propose-canvas-action.js";
import { makeProposeDocumentEdit } from "@domain/agent/tools/propose-document-edit.js";
import { makeProposeSceneGeneration } from "@domain/agent/tools/propose-scene-generation.js";
import { makeJudgeLikelihood } from "@domain/agent/tools/judge-likelihood.js";

/** The document proposal tool; it holds nothing between calls. */
const proposeDocumentEdit = makeProposeDocumentEdit();

/** The same, for a local Agent (inner#2487). */
const editDocument = makeProposeDocumentEdit("local");

/** The 3D generation proposal tool; it holds nothing between calls. */
const proposeSceneGeneration = makeProposeSceneGeneration();

/** The same, for a local Agent (inner#2488). */
const generateSceneModel = makeProposeSceneGeneration("local");

/**
 * What a turn knows that a tool needs when it is built.
 *
 * Optional at every build site: a tool built without it (a test, a probe)
 * gets `NO_TOOL_CONTEXT`, which vouches for no media address at all.
 */
export type ToolContext = AskUserContext & ToolPictureContext & RequestSpaceContentContext & {
  /**
   * The spelling the conversation recorded for a link, or undefined when it
   * does not hold it; `web_fetch` reads only those, in that spelling
   * (inner#1664). It answers asynchronously, so a turn can read what it
   * looks in only when a link first needs it.
   */
  pageUrlFor?: PageUrlFor;
  /**
   * The key set the turn runs on (inner#1953): the payer's when it brought an OpenRouter key. Whether a model-calling
   * tool is offered is judged on it, and every call the tool makes goes out on it; the deployment's when absent.
   */
  keys?: KeySet;
  /** Where the Agent runs; a local one's proposals land without a card (inner#2487). Online when absent. */
  runsOn?: AgentRunsOn;
  /** Whose key `keys` is to the user the turn answers (inner#1953), so a tool's key failure says whose key it was. */
  keyHolder?: KeyHolder;
};

/** The context a tool gets when its caller has none: no media is vouched for. */
export const NO_TOOL_CONTEXT: ToolContext = { mediaUrlAllowed: () => false, pageUrlFor: async () => undefined };

/**
 * Complete mapping of tool name to tool instance.
 *
 * Exported so a guard can hold every registered tool to the same rules. It is
 * this map that `buildToolSet` reads, and a tool reaches a turn by being in it
 * — the re-export block at the foot of this file is a convenience for
 * importers and nothing consults it, so a guard standing on that list would
 * miss any tool registered here without also being re-exported.
 */
export const TOOL_MAP: Readonly<Record<string, (context?: ToolContext) => Tool>> = {
  // How to build each tool for one turn. A tool that carries state for the
  // length of a turn -- the search tools share one space of citation numbers
  // -- gets a fresh one per turn from here. Tools may also bind per-turn
  // capabilities; context-independent tools can reuse one object.
  // The two web tools share one run of citation numbers, so `buildToolSet`
  // builds them together; built one at a time, each starts its own run.
  web_search: (context = NO_TOOL_CONTEXT) => makeWebTools(context).web_search,
  [WEB_FETCH]: (context = NO_TOOL_CONTEXT) => makeWebTools(context).web_fetch,
  [UNDERSTAND_MEDIA]: (context = NO_TOOL_CONTEXT) => makeUnderstandMediaTool({
    seesPictures: context.seesPictures === true,
    ...(context.runsOn === undefined ? {} : { runsOn: context.runsOn }),
    ...(context.keys === undefined ? {} : { keys: context.keys }),
    ...(context.keyHolder === undefined ? {} : { keyHolder: context.keyHolder }),
  }),
  // The name a tool answers to is this key, and it is the constant rather
  // than the string: the lists below and the turn's own test for whether to
  // wait for an answer read the same one, so there is no second spelling of
  // it to keep in step.
  [ASK_USER]: (context = NO_TOOL_CONTEXT) => makeAskUserTool(context),
  [REQUEST_SPACE_CONTENT]: (context = NO_TOOL_CONTEXT) => makeRequestSpaceContentTool(context),
  // Searches for pictures and answers with the row the panel draws. It does
  // work of its own, so it is not one of the interaction tools below, even
  // though the panel is what draws its answer.
  search_images: (context = NO_TOOL_CONTEXT) => makeImageSearchTool(context),
  // Read the catalog and hand back a value, so one object serves every turn.
  [GET_CANVAS_CAPABILITIES]: () => canvasCapabilities,
  [LIST_GENERATION_MODELS]: () => generationModels,
  [GET_PRODUCT_GUIDE]: () => productGuide,
  [GET_MODEL_USAGE]: () => modelUsageTool,
  // Renders a template in the turn's language when called, so one object
  // serves every turn.
  [GET_GENERATION_TEMPLATE]: () => getGenerationTemplate,
  // Built each turn from the skills loadSkills read once and keeps; a skills/ that does not load fails the turn's tool set.
  [GET_SKILL]: () => makeGetSkill(),
  // Holds nothing between calls, so one object serves every turn.
  [PROPOSE_CANVAS_ACTION]: (context = NO_TOOL_CONTEXT) => context.runsOn === "local" ? putOnCanvas : proposeCanvasAction,
  // Holds nothing between calls, so one object serves every turn.
  [PROPOSE_DOCUMENT_EDIT]: (context = NO_TOOL_CONTEXT) => context.runsOn === "local" ? editDocument : proposeDocumentEdit,
  // Holds nothing between calls, so one object serves every turn.
  [PROPOSE_SCENE_GENERATION]: (context = NO_TOOL_CONTEXT) => context.runsOn === "local" ? generateSceneModel : proposeSceneGeneration,
  // Built per turn: it holds whether a save is running, so one turn saves one
  // picture at a time.
  [SAVE_IMAGE]: () => makeSaveImageTool(),
  // Built per turn: it asks on the turn's key set.
  [JUDGE_LIKELIHOOD]: (context = NO_TOOL_CONTEXT) => makeJudgeLikelihood(context.keys, context.keyHolder),
  // Record reads use the turn's execution context. Three reuse stateless
  // objects; node history binds this turn's picture capability and preparer.
  [SEARCH_CONVERSATIONS]: () => recordTools[SEARCH_CONVERSATIONS],
  [READ_CONVERSATION]: () => recordTools[READ_CONVERSATION],
  [READ_NODE_HISTORY]: (context = NO_TOOL_CONTEXT) => makeReadNodeHistoryTool(context),
  [LIST_PROJECT_ACTIVITY]: () => recordTools[LIST_PROJECT_ACTIVITY],
  // The Agent's own memory, through the turn's execution context. Stateless,
  // so one object serves every turn.
  [SAVE_MEMORY]: () => memoryTools[SAVE_MEMORY],
  [DELETE_MEMORY]: () => memoryTools[DELETE_MEMORY],
  [READ_MEMORY]: () => memoryTools[READ_MEMORY],
} as const;

/**
 * The tools that do work on their own, in a stable order.
 *
 * Narrower than `TOOL_MAP`: the canvas tools below are about the spaces in
 * front of the user, so they are kept apart.
 */
export const BASELINE_TOOLS: readonly string[] = [
  "web_search",
  WEB_FETCH,
  "search_images",
  UNDERSTAND_MEDIA,
  ASK_USER,
  REQUEST_SPACE_CONTENT,
  // A way of working, read before planning a whole piece or a kind of step;
  // about the work, not the Space in front of the user.
  GET_SKILL,
  // JUDGE_LIKELIHOOD stays registered in TOOL_MAP but is not offered until
  // the product decides whether and how the Agent uses it (inner#2178).
  // The user's own records: about the project, not the Space in front of
  // them, so offered whatever is open.
  ...RECORD_TOOL_NAMES,
  // The Agent's own memory: about the user and the Project, offered on every
  // turn.
  ...MEMORY_TOOL_NAMES,
];

/**
 * The tools that describe the spaces the user is looking at.
 *
 * What makes a tool belong here is that its answer is about the product in
 * front of someone, which is why the search tools are not in it even though
 * they too are drawn by the panel alone.
 */
export const CANVAS_TOOLS: readonly string[] = [
  GET_CANVAS_CAPABILITIES,
  LIST_GENERATION_MODELS,
  GET_MODEL_USAGE,
  GET_PRODUCT_GUIDE,
  GET_GENERATION_TEMPLATE,
  PROPOSE_CANVAS_ACTION,
  PROPOSE_DOCUMENT_EDIT,
  PROPOSE_SCENE_GENERATION,
  SAVE_IMAGE,
];

export { makeRequestSpaceContentTool };

export {
  ASK_USER,
  AWAITS_USER,
  REQUEST_SPACE_CONTENT,
  GET_CANVAS_CAPABILITIES,
  GET_GENERATION_TEMPLATE,
  GET_PRODUCT_GUIDE,
  GET_MODEL_USAGE,
  GET_SKILL,
  JUDGE_LIKELIHOOD,
  LIST_GENERATION_MODELS,
  PROPOSE_CANVAS_ACTION,
  PROPOSE_DOCUMENT_EDIT,
  PROPOSE_SCENE_GENERATION,
  RECORD_TOOL_NAMES,
  MEMORY_TOOL_NAMES,
  SAVE_IMAGE,
  UNDERSTAND_MEDIA,
  WEB_FETCH,
} from "@domain/agent/tools/tool-names.js";

/**
 * What each tool needs configured before it can do anything.
 *
 * A tool missing its configuration is left out rather than offered and
 * allowed to fail. Not offering it is the better answer even now that a
 * failed call says so plainly: a tool that cannot work on this deployment is
 * not a thing that went wrong, it is a thing that is not here, and every turn
 * that offers it spends part of the model's attention on an option it cannot
 * take. A smoke run on a deployment without a search key — back when the tool
 * answered with the string "Error: Brave Search API key not configured. Set
 * BRAVE_SEARCH_API_KEY in your .env file.", which the model read as a result
 * — had it call web_search over and over until the step ceiling stopped it,
 * and reply nothing at all.
 *
 * Only genuinely required configuration goes here. Something a tool merely
 * prefers would silently remove the tool on a deployment that works fine.
 */
const TOOL_REQUIREMENTS: Readonly<Record<string, (keys?: KeySet) => boolean>> = {
  // A route to the gateway or to Brave (inner#2460); Brave's key works on its
  // image endpoint too (measured 2026-09-11).
  web_search: () => searchRoute() !== null,
  search_images: () => searchRoute() !== null,
  // Model calls are reachable when provider has an upstream for them with a key in the turn's key set.
  [UNDERSTAND_MEDIA]: (keys) => provider().llm.availability(UNDERSTAND_MODEL.id, "understand", keys).upstreams.some((u) => u.configured),
  [JUDGE_LIKELIHOOD]: (keys) => provider().llm.judgeAvailability(keys).upstreams.some((u) => u.configured),
};

/**
 * Whether a tool has what it needs to run.
 * @param name - The tool name to check.
 * @param keys - The key set the turn runs on; the deployment's when absent.
 * @returns True when the tool needs no configuration, or has it.
 */
function isConfigured(name: string, keys: KeySet | undefined): boolean {
  return TOOL_REQUIREMENTS[name]?.(keys) ?? true;
}

/**
 * Build a tool set for the AI SDK from a list of tool names.
 *
 * Unknown names are skipped, and so are tools whose required configuration is
 * missing — see `TOOL_REQUIREMENTS`.
 * @param toolNames - Array of tool name strings to include.
 * @param context - What the turn knows that a tool needs when it is built.
 * @returns A `Record<string, Tool>` suitable for the AI SDK `tools` option.
 * @example
 * ```ts
 * import { buildToolSet, BASELINE_TOOLS } from "@domain/agent/tools/index.js";
 * const tools = buildToolSet(BASELINE_TOOLS);
 * ```
 */
export function buildToolSet(
  toolNames: readonly string[],
  context: ToolContext = NO_TOOL_CONTEXT,
): Record<string, Tool> {
  const result: Record<string, Tool> = {};
  // One pair of web tools for the whole set, so their citation numbers never collide.
  let web: ReturnType<typeof makeWebTools> | undefined;
  for (const name of toolNames) {
    const build = TOOL_MAP[name];
    if (!build || !isConfigured(name, context.keys)) continue;
    if (name === "web_search" || name === WEB_FETCH) {
      web ??= makeWebTools(context);
      result[name] = withRedactedErrors(web[name]);
    } else {
      result[name] = withRedactedErrors(build(context));
    }
  }
  return result;
}

export {
  makeAskUserTool,
  imageSearch,
  makeSearchTools,
  makeWebTools,
  canvasCapabilities,
  generationModels,
  makeProposeDocumentEdit,
};

// The proposal's own shape is not re-exported here: it lives in
// `@breatic/shared`, because the card that draws it and the canvas that places
// it are both in the browser. Only the check stays on this side, where the
// model catalog it reads can be reached.
export { checkProposal } from "@domain/agent/tools/propose-canvas-action.js";

// The sentinels, forwarded from the tools that write them. A service running
// the agent loop needs them to recognise what a tool just returned, and each
// string stays declared in exactly one file — its own tool.
