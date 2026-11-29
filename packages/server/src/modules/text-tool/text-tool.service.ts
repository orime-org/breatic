// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Text mini-tool service — streaming AI text operations.
 *
 * Unlike AIGC tools (Worker + Yjs), text tools run directly in the
 * API process and stream results via SSE. The user decides whether
 * to accept or reject the result. The model call is recorded as its
 * response arrives, and the run is charged what the record adds up to.
 */

import { accountActivityRepo } from "@breatic/core";
import {
  extractElementSchema,
  serializeCreditMicro,
  type CreditDecimal,
  type ExtractItem,
  type SettingKind,
  type TextToolLanguage,
} from "@breatic/shared";

import { Output, stepCountIs } from "ai";
import { provider, streamTextRetry, type ResolvedKeys } from "@breatic/domain";
import { getModelForTool, getPromptForTool, getTextToolsConfig } from "@server/config/text-tools.js";
import { logger } from "@breatic/core";
import { creditLotService, createUsageRecorder, watchModelCalls, type ModelCallWatch } from "@breatic/domain";
import type { UsageRecorder } from "@breatic/domain";

/** SSE event yielded during text tool execution. */
export type TextToolEvent =
  | { type: "text_delta"; text: string }
  | { type: "item"; item: ExtractItem }
  | { type: "done"; tokens: number; creditsUsed: CreditDecimal }
  | { type: "aborted"; tokens: number; creditsUsed: CreditDecimal }
  | { type: "error"; err: unknown };

/** The rule each kind of setting follows, as the extract request tells the model. */
const EXTRACT_RULES: Record<SettingKind, string> = {
  character:
    "Extract characters. Rule: a character who appears in 2 or more scenes; when the document has no scenes, in 2 or more paragraphs.",
  scene:
    "Extract scenes (locations). Rule: a location that appears in 2 or more scenes; when the document has no scenes, in 2 or more paragraphs.",
  prop:
    "Extract props. Rule: a prop that appears in 2 or more scenes and moves the story forward; when the document has no scenes, in 2 or more paragraphs.",
};

/** The UI locales a selection can be translated into, as the model reads them. */
const TRANSLATE_TARGET_NAMES: Record<TextToolLanguage, string> = {
  en: "English",
  "zh-CN": "Simplified Chinese",
  "zh-TW": "Traditional Chinese",
  ja: "Japanese",
  ko: "Korean",
};

/**
 * Build the user message from tool params.
 *
 * For operation tools: the document around the selection, then the selection itself.
 * For generation tools: includes instructions + tool-specific params.
 * @param tool - Tool name selecting the prompt shape (e.g. "translate", "character", "script").
 * @param params - Raw tool params such as `document`, `selection`, `instructions`, and tool-specific extras.
 * @returns The assembled user message passed to the model.
 */
function buildUserMessage(tool: string, params: Record<string, unknown>): string {
  const document = params.document as string | undefined;
  const selection = params.selection as string | undefined;
  const instructions = params.instructions as string | undefined;

  // Operation tools: document + selection context
  if (selection && document) {
    let msg = `Here is the full document:\n---\n${document}\n---\n\n`;
    msg += `The user selected this text:\n---\n${selection}\n---\n`;
    if (instructions) msg += `\nAdditional instructions: ${instructions}`;

    // Tool-specific extras
    if (tool === "translate" && typeof params.language === "string") {
      msg += `\nTranslate into: ${TRANSLATE_TARGET_NAMES[params.language as TextToolLanguage]}`;
    }
    if (tool === "rewrite" && params.style) {
      msg += `\nTarget style: ${params.style as string}`;
    }

    return msg;
  }

  // Generation tools: instructions + params
  switch (tool) {
    case "generate":
      return instructions ?? "Generate text.";
    case "character": {
      let msg = `Create a character named "${params.name as string}".`;
      if (params.traits) msg += `\nTraits: ${params.traits as string}`;
      if (params.context) msg += `\nContext: ${params.context as string}`;
      if (document) msg += `\n\nReference document:\n---\n${document}\n---`;
      return msg;
    }
    case "extract": {
      const existing = params.existing as string[];
      let msg = EXTRACT_RULES[params.kind as SettingKind];
      // JSON keeps a name that holds a comma one name.
      if (existing.length > 0) msg += `\nExisting names (JSON): ${JSON.stringify(existing)}`;
      return `${msg}\n\nThe document:\n---\n${document ?? ""}\n---`;
    }
    case "script": {
      let msg = `Scene: ${params.scene_description as string}`;
      const chars = params.characters as string[] | undefined;
      if (chars?.length) msg += `\nCharacters: ${chars.join(", ")}`;
      if (document) msg += `\n\nReference document:\n---\n${document}\n---`;
      return msg;
    }
    default:
      return instructions ?? document ?? "Help me with this text.";
  }
}

/**
 * Execute a text mini-tool with streaming output.
 * @param userId - Authenticated user ID
 * @param projectId - The project whose studio pays for the run.
 * @param tool - Tool name (e.g. "polish", "generate")
 * @param params - Tool parameters (document, selection, etc.).
 * @param signal - AbortSignal for cancellation on client disconnect
 * @param operationKey - The key the run is recorded and charged under, minted
 *   by the route for every request.
 * @param resolved - The keys the route settled for the run: those of whoever pays for the project's Studio (inner#1953).
 * @yields TextToolEvent stream
 */
export async function* executeTextTool(
  userId: string,
  projectId: string,
  tool: string,
  params: Record<string, unknown>,
  signal: AbortSignal,
  operationKey: string,
  resolved: ResolvedKeys,
): AsyncGenerator<TextToolEvent> {
  let totalTokens = 0;
  // Declared out here so both exits reach them. The model call is recorded
  // when its response arrives. A call cut off before that is handed over by
  // provider's pending costs: looked up later when its upstream can say what
  // it billed, recorded as missing when it cannot. A run that died after the
  // response is charged the same as the success path; that is reached when
  // the consumer throws while taking an event: the throw comes back out of the
  // suspended `yield`, by which point the model has already billed us.
  let modelString: string | null = null;
  const usage = createUsageRecorder({
    operationKey: `texttool:${operationKey}`,
    feature: "text_tool",
    actorUserId: userId,
    projectId,
    onMissingCost: (row) => logger.error({ row, userId, tool }, "agent_usage_cost_missing"),
    ...(resolved.keyId === null ? {} : { keyId: resolved.keyId }),
  });
  // Set once the model is known; records the run's model calls.
  let calls: ModelCallWatch | undefined;

  try {
    const model = getModelForTool(tool);
    await accountActivityRepo.recordActivity({ userId, projectId: null, kind: "agent_started" });
    modelString = model;
    // No temperature: Gemini 3.8 deprecates the sampling parameters.
    const wants = { thinking: true, thinkingLevel: getTextToolsConfig().thinking_level, cache: false } as const;
    const prepared = provider().llm.prepare(model, wants, undefined, resolved.keys);
    const watch = watchModelCalls(usage, { model, description: `Text tool: ${tool}`, keyId: resolved.keyId }, prepared.pendingCosts, provider().llm);
    calls = watch;
    const systemPrompt = getPromptForTool(tool);
    const userMessage = buildUserMessage(tool, params);

    const call = {
      model: prepared.model,
      system: systemPrompt,
      messages: [{ role: "user" as const, content: userMessage }],
      stopWhen: stepCountIs(1),
      ...prepared.options,
      abortSignal: signal,
      onLanguageModelCallEnd: (event: Parameters<typeof watch.callEnded>[0]) => {
        totalTokens += event.usage.totalTokens ?? 0;
        watch.callEnded(event);
      },
    };

    if (tool === "extract") {
      const result = streamTextRetry({ ...call, output: Output.array({ element: extractElementSchema(params.kind as SettingKind) }) });
      yield* extractedItems(result, signal);
    } else {
      const result = streamTextRetry(call);
      for await (const part of result.fullStream) {
        if (signal.aborted) break;

        if (part.type === "text-delta") {
          yield { type: "text_delta", text: part.text };
        }
        // The SDK reports a call the provider refused or broke off as a part of
        // the stream, not by throwing; the catch below turns it into the error event.
        if (part.type === "error") throw part.error;
      }
    }

    const creditsUsed = await chargeRecorded(
      userId,
      projectId,
      usage,
      calls,
      tool,
      modelString,
      totalTokens,
    );

    if (signal.aborted) {
      yield { type: "aborted", tokens: totalTokens, creditsUsed };
    } else {
      yield { type: "done", tokens: totalTokens, creditsUsed };
    }
    // Caller (server SSE route) logs `text_tool_completed` audit
    // line from the consumed `done` / `aborted` event.
  } catch (err) {
    // Charge what the recorder holds even on error. Charged under the same
    // operation key as the success path, so the catch branch can't
    // double-charge if somehow both run for the same request.
    const creditsUsed = await chargeRecorded(
      userId,
      projectId,
      usage,
      calls,
      tool,
      modelString,
      totalTokens,
    );

    if (signal.aborted) {
      yield { type: "aborted", tokens: totalTokens, creditsUsed };
    } else {
      // The raw error rides the event so the application caller (the SSE
      // route) can log it with full request context.
      yield { type: "error", err };
    }
  }
}

/** The streams of an extract call that the run reads. */
interface ExtractCall {
  fullStream: AsyncIterable<{ type: string; error?: unknown }>;
  elementStream: AsyncIterable<ExtractItem>;
  finishReason: PromiseLike<string>;
  output: PromiseLike<unknown>;
}

/**
 * The items of an extract call as each one completes (inner#2142 design 5.3).
 *
 * The items come from the element stream, while the full stream is read at
 * the same time for the error part the SDK reports a refused or broken-off
 * call as. That error is raised only after the items that did arrive, and a
 * call that ends short of a whole, valid output is a failure too.
 * @param result - The extract call.
 * @param signal - Stops reading when the client leaves.
 * @yields Each item.
 * @throws {Error} When the call failed, ended short, or returned an output that does not match the kind.
 */
async function* extractedItems(result: ExtractCall, signal: AbortSignal): AsyncGenerator<TextToolEvent> {
  const failure = (async (): Promise<void> => {
    for await (const part of result.fullStream) {
      if (part.type === "error") throw part.error;
    }
  })();
  // Awaited below, after the items; this only keeps an early rejection from being reported as unhandled.
  failure.catch(() => undefined);
  for await (const item of result.elementStream) {
    if (signal.aborted) break;
    yield { type: "item", item };
  }
  await failure;
  if (signal.aborted) return;
  const finishReason = await result.finishReason;
  if (finishReason !== "stop") throw new Error(`extract ended with finish reason ${finishReason}`);
  await result.output;
}

/**
 * Charge a text-tool run what its recorder adds up to.
 *
 * The project the run belongs to decides which studio's pool pays. The
 * operation key is minted per request by the route, so every run is charged
 * once under a key of its own.
 * @param userId - Authenticated user ID the usage is recorded against.
 * @param projectId - The project whose studio pays.
 * @param usage - The run's recorder.
 * @param calls - The run's model-call watch, once the model was known.
 * @param tool - Tool name recorded on the ledger row.
 * @param modelString - The model that produced the text, `null` when the run
 *   failed before one was resolved.
 * @param tokens - Tokens the run used, for the log line alone.
 * @returns Credits actually charged.
 */
async function chargeRecorded(
  userId: string,
  projectId: string,
  usage: UsageRecorder,
  calls: ModelCallWatch | undefined,
  tool: string,
  modelString: string | null,
  tokens: number,
): Promise<CreditDecimal> {
  // A call whose cost is not in hand is looked up and charged later, under a
  // key of its own.
  await calls?.handOff().catch((err: unknown) =>
    logger.error({ err, userId, tool }, "usage_lookup_enqueue_failed"),
  );
  let credits = 0;
  try {
    const settled = await usage.settleForCharge();
    credits = settled.credits;
    const { writeFailures } = settled;
    for (const err of writeFailures) {
      logger.error({ err, userId, tool }, "agent_usage_record_failed");
    }
    if (credits <= 0) return serializeCreditMicro(0n);
    const outcome = await creditLotService.chargeOnce(
      "operation",
      usage.operation.operationKey,
      {
        projectId,
        actorUserId: userId,
        amount: credits,
        model: modelString ?? undefined,
        provider: calls?.served(),
        description: `Text tool: ${tool}`,
      },
    );
    return outcome?.charged ?? serializeCreditMicro(0n);
  } catch (err) {
    // The text is already generated and already streamed. A request that was
    // recorded waits pending for the sweep, which settles it.
    logger.error(
      { err, userId, tool, tokens, refKey: usage.operation.operationKey, amount: credits },
      "credit_charge_settle_failed",
    );
    return serializeCreditMicro(0n);
  }
}
