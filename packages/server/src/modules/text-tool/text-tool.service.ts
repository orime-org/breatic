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
  mergeExtractItems,
  mergeTarget,
  serializeCreditMicro,
  type MergeEntry,
  type CreditDecimal,
  type ExtractItem,
  type SettingKind,
  type TextToolLanguage,
} from "@breatic/shared";

import { Output, stepCountIs, type ModelMessage } from "ai";
import { noteFailedCall } from "@breatic/provider";
import { ModelStopped, provider, streamTextRetry, type ResolvedKeys } from "@breatic/domain";
import { getModelForTool, getPromptForTool, getTextToolsConfig } from "@server/config/text-tools.js";
import { highestScene, sectionContext, splitSections } from "@server/modules/text-tool/extract-sections.js";
import { logger } from "@breatic/core";
import { creditLotService, createUsageRecorder, watchModelCalls, type ModelCallWatch } from "@breatic/domain";
import type { UsageRecorder } from "@breatic/domain";

/** SSE event yielded during text tool execution. */
export type TextToolEvent =
  | { type: "text_delta"; text: string }
  | { type: "item"; item: ExtractItem; section: number }
  | { type: "done"; tokens: number; creditsUsed: CreditDecimal }
  | { type: "aborted"; tokens: number; creditsUsed: CreditDecimal }
  | { type: "error"; err: unknown };

/** What the extract request asks the model for, by kind, of the whole document or of one part of it. */
const EXTRACT_ASKS: Record<SettingKind, (part: boolean) => string> = {
  character: (part) => `Extract characters: every character who appears in ${part ? "this part of the document" : "the document"}.`,
  scene: (part) => `Extract scenes (locations): every location that appears in ${part ? "this part of the document" : "the document"}.`,
  prop: (part) => `Extract props: every prop that appears in ${part ? "this part of the document" : "the document"}.`,
  shot: (part) => `Extract shots: break ${part ? "this whole part of the document" : "the whole document"} into shots, in story order, one item per shot.`,
};

/** How the model is asked to name something that only shares a name with one already listed. */
const TELL_APART = "When it only shares a name with an entry above but is a different one, give it a name that tells them apart.";

/** What a follow-up asks of each kind once the model has answered on a section (inner#2142 design 17.6). */
const GLEAN_ASKS: Record<SettingKind, string> = {
  character: `List every character in this part that is not listed above. Do not list one above again. ${TELL_APART}`,
  scene: `List every scene (location) in this part that is not listed above. Do not list one above again. ${TELL_APART}`,
  prop: `List every prop in this part that is not listed above. Do not list one above again. ${TELL_APART}`,
  shot: "Go on breaking this part into shots from right after the last shot above to the end of this part, numbering them on.",
};

/** The yes-or-no question asked between two follow-ups on a section, as GraphRAG asks it. */
const STILL_MISSING: Record<SettingKind, string> = {
  character: `Are there still characters in this part that are not listed above? Count none listed above again. ${TELL_APART} Answer with a single letter, Y or N.`,
  scene: `Are there still scenes (locations) in this part that are not listed above? Count none listed above again. ${TELL_APART} Answer with a single letter, Y or N.`,
  prop: `Are there still props in this part that are not listed above? Count none listed above again. ${TELL_APART} Answer with a single letter, Y or N.`,
  shot: "Do the shots above stop short of the end of this part? Answer with a single letter, Y or N.",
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

    const call = {
      model: prepared.model,
      system: systemPrompt,
      stopWhen: stepCountIs(1),
      ...prepared.options,
      abortSignal: signal,
      onLanguageModelCallEnd: (event: Parameters<typeof watch.callEnded>[0]) => {
        totalTokens += event.usage.totalTokens ?? 0;
        watch.callEnded(event);
      },
    };

    if (tool === "extract") {
      yield* extractBySection(call, params.kind as SettingKind, (params.document as string | undefined) ?? "", signal);
    } else {
      const result = streamTextRetry({ ...call, messages: [{ role: "user" as const, content: buildUserMessage(tool, params) }] });
      for await (const part of result.fullStream) {
        if (signal.aborted) break;

        if (part.type === "text-delta") {
          yield { type: "text_delta", text: part.text };
        }
        // The SDK reports a call the provider refused or broke off as a part of
        // the stream, not by throwing; the catch below turns it into the error event.
        if (part.type === "error") throw part.error;
      }
      if (!signal.aborted) requireStop(await result.finishReason, `text tool ${tool}`);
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
      noteFailedCall(err, { model: modelString ?? undefined, upstream: calls?.served() });
      // The raw error rides the event so the application caller (the SSE
      // route) can log it with full request context.
      yield { type: "error", err };
    }
  }
}

/** What the extract run has found so far, for the next section's message. */
interface FoundSoFar {
  /** Characters, scenes or props, merged by name across calls. */
  entries: MergeEntry[];
  /** How many shots came out. */
  shots: number;
  /** The name of the last shot, the pattern the next section's names follow. */
  lastShot: string;
  /** The highest scene number any item named. */
  highestScene: number;
}

/**
 * The fields an item fills, as the next section's message lists them.
 * @param item - The item.
 * @returns One line: its name, scenes and filled fields.
 */
function describeFound(item: ExtractItem): string {
  const filled = Object.entries(item.fields as Record<string, string>).filter(([, value]) => value !== "");
  return `- ${item.name} (scenes: ${item.scenes})${filled.length > 0 ? `: ${filled.map(([field, value]) => `${field}: ${value}`).join("; ")}` : ""}`;
}

/**
 * The user message for one section of the document (inner#2142 design 17.6).
 * A document of one section is sent as a whole, as before; a later section
 * carries where it starts, how far the scenes went, how the previous section
 * ended, and the shot numbering or the entries found so far.
 * @param kind - The kind being extracted.
 * @param sections - The document's sections.
 * @param index - Which section.
 * @param found - What earlier sections found.
 * @returns The message.
 */
function extractMessage(kind: SettingKind, sections: readonly string[], index: number, found: FoundSoFar): string {
  const text = sections[index] ?? "";
  if (sections.length === 1) return `${EXTRACT_ASKS[kind](false)}\n\nThe document:\n---\n${text}\n---`;
  const parts = [
    EXTRACT_ASKS[kind](true),
    `This is part ${index + 1} of ${sections.length} of the document. Extract everything in this part, every scene of it, even where it reads like the end of the part before.`,
  ];
  if (index > 0) {
    const { headings, tail } = sectionContext(sections, index, getTextToolsConfig().extract_context_chars);
    if (headings.length > 0) parts.push(`The headings in effect where this part starts:\n${headings.join("\n")}`);
    const scene = found.highestScene;
    if (scene > 0) {
      parts.push(
        `The scenes found so far go up to scene ${scene}. The lines of this part before its first new scene heading belong to scene ${scene}; ` +
          `number the scenes after it on from ${scene + 1}. Where the document numbers its scenes itself, use the document's numbers.`,
      );
    }
    if (kind === "shot") {
      if (found.shots > 0) {
        parts.push(`Number the shots from ${found.shots + 1}, naming each the way the shots before were named; the last one was named "${found.lastShot}".`);
      }
    } else if (found.entries.length > 0) {
      parts.push(
        `Found in earlier parts:\n${found.entries.map((entry) => describeFound(entry.item)).join("\n")}\n` +
          `When something in this part is the same one as an entry above, use exactly the same name. ${TELL_APART}`,
      );
    }
    if (tail !== "") {
      parts.push(`The end of the previous part, for context only. These lines belong to the previous part and were extracted with it; extract nothing from them:\n---\n${tail}\n---`);
    }
  }
  parts.push(`This part of the document:\n---\n${text}\n---`);
  return parts.join("\n\n");
}

/**
 * Extract a document one section at a time, in order (inner#2142 design
 * 17.6). Within a section the first answer is followed up in the same
 * conversation `extract_max_gleanings` times, as GraphRAG's gleaning loop
 * does: every follow-up is sent whatever the one before returned, and
 * between two of them a yes-or-no question decides whether to go on. Each
 * item is yielded with the number of the call it came from, counted across
 * the whole run. The run stops once the user stops, and any call that fails
 * fails the whole run.
 * @param call - The model call, without its messages.
 * @param kind - The kind being extracted.
 * @param document - The whole document.
 * @param signal - Stops the run when the client leaves.
 * @yields Each item with its call.
 * @throws {Error} When a call failed, ended short, or returned an output that does not match the kind.
 */
async function* extractBySection(
  call: Omit<Parameters<typeof streamTextRetry>[0], "messages" | "prompt">,
  kind: SettingKind,
  document: string,
  signal: AbortSignal,
): AsyncGenerator<TextToolEvent> {
  const { extract_section_chars: sectionChars, extract_max_gleanings: gleanings } = getTextToolsConfig();
  const sections = splitSections(document, sectionChars);
  const found: FoundSoFar = { entries: [], shots: 0, lastShot: "", highestScene: 0 };
  let callNumber = 0;
  for (let section = 0; section < sections.length; section++) {
    const messages: ModelMessage[] = [{ role: "user", content: extractMessage(kind, sections, section, found) }];
    for (let pass = 0; ; pass++) {
      if (signal.aborted) return;
      const result = streamTextRetry({ ...call, messages, output: Output.array({ element: extractElementSchema(kind) }) });
      for await (const item of extractedItems(result, signal)) {
        noteFound(found, kind, item, callNumber);
        yield { type: "item", item, section: callNumber };
      }
      callNumber += 1;
      if (signal.aborted || pass >= gleanings) break;
      messages.push(...(await result.responseMessages));
      if (pass > 0) {
        messages.push({ role: "user", content: STILL_MISSING[kind] });
        const check = streamTextRetry({ ...call, messages });
        if (!(await answeredYes(check, signal))) break;
        messages.push(...(await check.responseMessages));
      }
      messages.push({ role: "user", content: GLEAN_ASKS[kind] });
    }
  }
}

/**
 * Add an arriving item to what the run has found so far.
 * @param found - What the run has found, updated in place.
 * @param kind - The kind being extracted.
 * @param item - The item.
 * @param callNumber - The call it came from.
 */
function noteFound(found: FoundSoFar, kind: SettingKind, item: ExtractItem, callNumber: number): void {
  found.highestScene = Math.max(found.highestScene, highestScene(item.scenes));
  if (kind === "shot") {
    found.shots += 1;
    found.lastShot = item.name;
    return;
  }
  const at = mergeTarget(found.entries, kind, item, callNumber);
  const entry = found.entries[at];
  if (entry === undefined) found.entries.push({ item, calls: [callNumber] });
  else found.entries[at] = { item: mergeExtractItems(entry.item, item), calls: [...entry.calls, callNumber] };
}

/** The parts of a model call that its finish check reads. */
interface FinishedCall {
  fullStream: AsyncIterable<{ type: string; error?: unknown }>;
  finishReason: PromiseLike<string>;
}

/**
 * The finish check every call of an extract run goes through (inner#2142
 * design 5.3 and 17.6): read the full stream to its end, raising the error
 * part the SDK reports a refused or broken-off call as, then require that the
 * call ended with stop.
 * @param result - The call.
 * @param signal - Stops the check when the client leaves.
 * @param what - Names the call in the error.
 * @returns False when the client left, true when the call ended whole.
 * @throws {Error} When the call failed or ended short.
 */
async function finishedWhole(result: FinishedCall, signal: AbortSignal, what: string): Promise<boolean> {
  for await (const part of result.fullStream) {
    if (part.type === "error") throw part.error;
  }
  if (signal.aborted) return false;
  requireStop(await result.finishReason, what);
  return true;
}

/**
 * Require that a call ended with its whole answer.
 * @param finishReason - Why it ended, in the AI SDK's words.
 * @param what - Names the call in the error.
 * @throws {ModelStopped} When it ended for any reason but stop.
 */
function requireStop(finishReason: string, what: string): void {
  if (finishReason !== "stop") throw new ModelStopped(finishReason, `${what} ended with finish reason ${finishReason}`);
}

/**
 * Whether the model answered the yes-or-no question with Y, as GraphRAG
 * reads it: anything but a bare Y ends the follow-ups.
 * @param result - The question's call.
 * @param signal - Stops reading when the client leaves.
 * @returns True when the answer is Y.
 * @throws {Error} When the call failed or ended short.
 */
async function answeredYes(result: FinishedCall & { text: PromiseLike<string> }, signal: AbortSignal): Promise<boolean> {
  return (await finishedWhole(result, signal, "extract follow-up question")) && (await result.text).trim() === "Y";
}

/**
 * The items of an extract call as each one completes (inner#2142 design 5.3).
 *
 * The items come from the element stream while the finish check reads the
 * full stream at the same time; its error is raised only after the items
 * that did arrive, and a call that ends short of a whole, valid output is a
 * failure too.
 * @param result - The extract call.
 * @param signal - Stops reading when the client leaves.
 * @yields Each item.
 * @throws {Error} When the call failed, ended short, or returned an output that does not match the kind.
 */
async function* extractedItems(
  result: FinishedCall & { elementStream: AsyncIterable<ExtractItem>; output: PromiseLike<unknown> },
  signal: AbortSignal,
): AsyncGenerator<ExtractItem> {
  const whole = finishedWhole(result, signal, "extract");
  // Awaited below, after the items; this only keeps an early rejection from being reported as unhandled.
  whole.catch(() => undefined);
  for await (const item of result.elementStream) {
    if (signal.aborted) break;
    yield item;
  }
  if (await whole) await result.output;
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
