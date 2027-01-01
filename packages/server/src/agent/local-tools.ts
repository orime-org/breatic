// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The server's tools a local Agent is lent (inner#2487): the ones that know
 * Breatic, its models and this user's records, and the one that watches video
 * and listens to sound. Searching and reading the web and keeping a picture
 * are not among them: the program does those itself, at no cost in credits.
 */

import crypto from "node:crypto";
import { AppError, getStorageAdapter, logger, NotFoundError, type AccountIdentity } from "@breatic/core";
import {
  assetService,
  buildToolSet,
  createUsageRecorder,
  creditLotService,
  GET_CANVAS_CAPABILITIES,
  GET_GENERATION_TEMPLATE,
  GET_MODEL_USAGE,
  GET_PRODUCT_GUIDE,
  GET_SKILL,
  LIST_GENERATION_MODELS,
  MEMORY_TOOL_NAMES,
  PROPOSE_CANVAS_ACTION,
  PROPOSE_DOCUMENT_EDIT,
  PROPOSE_SCENE_GENERATION,
  RECORD_TOOL_NAMES,
  UNDERSTAND_MEDIA,
} from "@breatic/domain";
import { parseCreditDecimal, t, type LocalLentTool, type localToolCallSchema } from "@breatic/shared";
import { asSchema, InvalidToolInputError } from "ai";
import type { z } from "zod";
import { agentMemoryFor } from "@server/agent/agent-memory.js";
import type { LocalRun } from "@server/agent/local-run-store.js";
import { projectRecordsFor } from "@server/agent/project-records.js";
import { readPagesFor } from "@server/agent/read-pages.js";
import { saveToStorageFor } from "@server/agent/save-to-storage.js";
import { endingOf, logToolFailure } from "@server/agent/tool-ending.js";
import { turnKeysOf, type TurnKeys } from "@server/agent/turn-keys.js";
import { turnToolsContext } from "@server/agent/turn-tools-context.js";
import { precheckAgentTurn, projectService } from "@server/modules";
import { getCompletionInbox } from "@server/modules/completion-inbox/completion-inbox.js";

/** The ones that change a Space or generate in it: checked here, carried out by the page on the user's computer. */
const LANDED_BY_PAGE: ReadonlySet<string> = new Set([PROPOSE_CANVAS_ACTION, PROPOSE_DOCUMENT_EDIT, PROPOSE_SCENE_GENERATION]);

/** The tools a local Agent may call here. */
const LENT: ReadonlySet<string> = new Set([
  GET_CANVAS_CAPABILITIES,
  LIST_GENERATION_MODELS,
  GET_MODEL_USAGE,
  GET_PRODUCT_GUIDE,
  GET_GENERATION_TEMPLATE,
  GET_SKILL,
  UNDERSTAND_MEDIA,
  ...LANDED_BY_PAGE,
  ...RECORD_TOOL_NAMES,
  ...MEMORY_TOOL_NAMES,
]);

/**
 * What a call answers: the tool's output as the program reads it, or why
 * there is none. A change that passed its check comes with it as `proposal`;
 * the output says it is there, so the page hands that on once it has landed it.
 * `credits` is what the call was charged, when anything.
 */
export type LocalToolAnswer = ({ output: unknown; proposal?: unknown } | { error: string }) & { credits?: number };

/**
 * Build tools a local Agent is lent.
 * @param names - Their names.
 * @param userId - Whose Agent it is.
 * @param held - The keys of the Project's payer, which a tool that calls a model runs on.
 * @returns The tools this deployment can run.
 */
async function build(names: string[], userId: string, held: TurnKeys): Promise<ReturnType<typeof buildToolSet>> {
  const storage = await getStorageAdapter();
  const { keyOwner } = held;
  return buildToolSet(names, {
    runsOn: "local",
    mediaUrlAllowed: (url) => storage.keyFromUrl(url) !== null,
    pageUrlFor: async () => undefined,
    ...("failed" in held || held.keys === undefined ? {} : { keys: held.keys }),
    ...(keyOwner === undefined ? {} : { keyHolder: keyOwner === userId ? "self" : "admin" }),
  });
}

/**
 * What a program is told of the tools it is lent.
 * @param run - Its run.
 * @param run.userId - The user it works for.
 * @param run.projectId - The Project.
 * @param run.conversationId - The Agent.
 * @returns Each tool this deployment can run.
 */
export async function lentTools({ userId, projectId, conversationId }: LocalRun): Promise<LocalLentTool[]> {
  const held = await turnKeysOf(projectId);
  // Only the tool that needs them fails, when it is called.
  if ("failed" in held) logger.warn({ err: held.failed, userId, conversationId }, "chat_turn_keys_unreadable");
  return Promise.all(Object.entries(await build([...LENT], userId, held)).map(async ([name, tool]) => ({
    name,
    description: tool.description as string,
    inputSchema: await asSchema(tool.inputSchema).jsonSchema,
  })));
}

/**
 * Refuse a tool a local Agent is not lent.
 * @param name - The tool.
 * @throws {NotFoundError} When it is not lent.
 */
export function assertLent(name: string): void {
  if (!LENT.has(name)) throw new NotFoundError(t("server.error.not_found"));
}

/**
 * Charge what a call spent.
 * @param run - The run that made it.
 * @param usage - What the call recorded.
 * @returns The credits it came to.
 */
async function charge(run: LocalRun, usage: ReturnType<typeof createUsageRecorder>): Promise<number> {
  const { userId, projectId, runId } = run;
  const { writeFailures, credits } = await usage.settleForCharge();
  for (const err of writeFailures) logger.error({ err, userId, projectId, runId }, "agent_usage_record_failed");
  if (credits === 0) return 0;
  const outcome = await creditLotService.chargeOnce("operation", usage.operation.operationKey, {
    projectId,
    actorUserId: userId,
    amount: credits,
    description: "Agent chat",
  });
  if (outcome && parseCreditDecimal(outcome.shortfall) > 0n) {
    logger.error(
      { userId, projectId, runId, studioId: outcome.studioId, charged: outcome.charged, shortfall: outcome.shortfall },
      "CREDIT_SHORTFALL_AFTER_COMPLETION — manual reconciliation required",
    );
  }
  return credits;
}

/** One call of a lent tool: its id, what records its cost, and the signal that it is given up. */
interface LentCall {
  toolCallId: string;
  usage: ReturnType<typeof createUsageRecorder>;
  left: AbortSignal;
}

/**
 * Run a lent tool. Whether the user may still edit the Project is asked each
 * time: a run goes on for hours, and what it calls spends the Studio's credits.
 * @param identity - The signed-in user.
 * @param run - Their run.
 * @param name - The tool.
 * @param call - The arguments and the reads.
 * @param about - The call.
 * @param about.toolCallId - Its id.
 * @param about.usage - Records its cost.
 * @param about.left - Raised once it is given up.
 * @returns What it answers.
 * @throws {AppError} When the user may not edit the Project or has no credits left.
 * @throws {Error} What the tool throws, and the SDK's refusal of arguments that do not fit.
 */
async function runLent(
  identity: AccountIdentity,
  run: LocalRun,
  name: string,
  call: z.infer<typeof localToolCallSchema>,
  { toolCallId, usage, left }: LentCall,
): Promise<LocalToolAnswer> {
  const { input } = call;
  const { userId, projectId, conversationId, turnIndex, spaces } = run;
  await projectService.assertAccess(projectId, userId, "editor");
  const held = await turnKeysOf(projectId);
  if (name === UNDERSTAND_MEDIA) {
    if ("failed" in held) throw held.failed;
    await precheckAgentTurn(projectId, userId, held.keyOwner);
  }
  const tools = await build([name], userId, held);
  const tool = tools[name];
  // Left out of the set where the deployment has nothing to run it on.
  if (tool === undefined) return { error: "This deployment is not set up for this tool. Do without it." };
  const checked = await asSchema(tool.inputSchema).validate!(input);
  if (!checked.success) throw new InvalidToolInputError({ toolName: name, toolInput: JSON.stringify(input), cause: checked.error });
  const waits = getCompletionInbox();
  const context = turnToolsContext(tools, usage, {
    saveToStorage: saveToStorageFor({ projectId, userId, waits, accountIdentity: identity }),
    studioId: await assetService.resolveOwnerStudioId(projectId),
    projectId,
    actorUserId: userId,
    readDocuments: call.read_documents,
    readCanvases: call.read_canvases,
    records: projectRecordsFor({ userId, projectId, conversationId, turnIndex, spaces }),
    memory: agentMemoryFor({ userId, projectId, conversationId }),
    readPages: readPagesFor({ userId, waits }),
    completionWaits: waits,
  })[name]!;
  const output: unknown = await tool.execute!(checked.value, { toolCallId, messages: [], context, abortSignal: left });
  const forModel = await tool.toModelOutput?.({ toolCallId, input: checked.value, output });
  const lands = LANDED_BY_PAGE.has(name) && (output as { placed: boolean }).placed;
  return { output: forModel !== undefined && "value" in forModel ? forModel.value : output, ...(lands ? { proposal: output } : {}) };
}

/**
 * Run a lent tool for a local Agent, and charge what it spent.
 * @param identity - The signed-in user.
 * @param run - Their run.
 * @param name - The tool, one that is lent.
 * @param call - The arguments the program wrote, and what it has read of the Spaces it proposes on.
 * @param left - Raised once the call is given up.
 * @returns What the program reads; a refusal and a failure say why in words it can act on.
 */
export async function callLent(
  identity: AccountIdentity,
  run: LocalRun,
  name: string,
  call: z.infer<typeof localToolCallSchema>,
  left: AbortSignal,
): Promise<LocalToolAnswer> {
  const { userId, projectId, conversationId, runId } = run;
  const toolCallId = crypto.randomUUID();
  const usage = createUsageRecorder({
    operationKey: `local:${runId}:${toolCallId}`,
    feature: "chat_turn",
    actorUserId: userId,
    projectId,
    onMissingCost: (row) => logger.error({ row, userId, conversationId }, "agent_usage_cost_missing"),
  });
  const details = { userId, projectId, conversationId, runId, toolName: name, toolCallId };
  const answer = await runLent(identity, run, name, call, { toolCallId, usage, left }).catch((err: unknown): LocalToolAnswer => {
    // A refusal of ours, such as no credits left, is in the user's own words already.
    if (err instanceof AppError) return { error: err.message };
    const ending = endingOf(err);
    logToolFailure(err, ending, details);
    return { error: ending.forModel };
  });
  const credits = await charge(run, usage).catch((err: unknown) => {
    logger.error({ err, ...details }, "local_agent_tool_charge_failed");
    return 0;
  });
  return credits === 0 ? answer : { ...answer, credits };
}
