// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Text mini-tool route - SSE streaming AI text operations.
 *
 * Unlike AIGC mini-tools (async Worker + Yjs), text tools stream
 * results directly to the requesting client via SSE. The user
 * sees a typewriter effect and can abort mid-stream.
 */

import { newId } from "@breatic/shared";
import { Hono } from "hono";
import type { StreamingApi } from "hono/utils/stream";
import { streamUntilClientLeaves } from "@server/utils/sse-stream.js";
import { ACCOUNT_CONSUMER_KIND, validate, ForbiddenError, GenerationPausedError, generationAdmissionRepo, NotFoundError, ValidationError, UnauthorizedError, AccountAccessError, logger, registerAccountConsumer, type AccountConsumer } from "@breatic/core";
import { rateLimitFor } from "@server/middleware/rate-limit.js";
import { textToolSchema } from "@server/routes/schemas.js";
import { requireAuth } from "@server/middleware/auth.js";
import type { AuthVariables } from "@server/middleware/auth.js";
import { trackRun } from "@server/agent/shutdown-flag.js";
import { failureFrame } from "@server/agent/failure-frame.js";
import { precheckCredits, projectService, textToolService } from "@server/modules";
import { getModelForTool, getTextToolsConfig } from "@server/config/text-tools.js";
import { assertLlmServable } from "@server/modules/task/model-servable.js";
import { gradeFailure, SMALLEST_CREDIT, resolveKeys } from "@breatic/domain";
import { t, TEXT_TOOL_INSTRUCTIONS_MAX } from "@breatic/shared";

const textTools = new Hono<{ Variables: AuthVariables }>();

textTools.use(requireAuth);

/** Fields that pick from a fixed list rather than carry words. */
const CHOICE_FIELDS = new Set(["language", "style", "kind"]);

/**
 * Every character a request asks the model to read, whichever free-text
 * fields hold them.
 * @param params - The request's fields.
 * @returns Their total length.
 */
function wordsIn(params: Record<string, unknown>): number {
  return Object.entries(params).reduce<number>((total, [field, value]) => {
    if (CHOICE_FIELDS.has(field)) return total;
    if (typeof value === "string") return total + value.length;
    if (Array.isArray(value)) return total + value.reduce<number>((sum, item) => sum + (typeof item === "string" ? item.length : 0), 0);
    return total;
  }, 0);
}

/**
 * Refuse a selection, a document, or a request as a whole longer than the
 * budgets in `config/text-tools.yaml`. The numbers live in the yaml alone, so
 * the check runs here rather than in the request schema (the same split as
 * chat's `assertSayable`). The whole request may hold no more than the two
 * budgets and the longest custom instruction together, whichever fields the
 * words are in: as much as the dialog can send, and no more.
 * @param params - The request's fields.
 * @throws {ValidationError} When anything is over its budget.
 */
function assertWithinBudgets(params: Record<string, unknown>): void {
  const { selection_max_chars, context_max_chars } = getTextToolsConfig();
  const selection = typeof params.selection === "string" ? params.selection : undefined;
  const document = typeof params.document === "string" ? params.document : undefined;
  if (selection !== undefined && selection.length > selection_max_chars) {
    throw new ValidationError(
      t("server.text_tool.selection_too_long", { limit: selection_max_chars, actual: selection.length }),
    );
  }
  if (document !== undefined && document.length > context_max_chars) {
    throw new ValidationError(
      t("server.text_tool.document_too_long", { limit: context_max_chars, actual: document.length }),
    );
  }
  const total = wordsIn(params);
  const most = selection_max_chars + context_max_chars + TEXT_TOOL_INSTRUCTIONS_MAX;
  if (total > most) {
    throw new ValidationError(t("server.text_tool.document_too_long", { limit: most, actual: total }));
  }
}

/**
 * Write one server-sent event.
 * @param s - The stream.
 * @param event - The event name.
 * @param data - Its payload, sent as JSON so newlines inside text survive the frame.
 * @returns When the frame is written.
 */
async function writeEvent(s: StreamingApi, event: string, data: unknown): Promise<void> {
  await s.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * `GET /mini-tools/text/config` - the budgets the browser windows its
 * request to and the pace it shows the answer at, from
 * `config/text-tools.yaml`.
 */
textTools.get("/config", (c) => {
  const { selection_max_chars, context_max_chars, reveal_chars_per_second } = getTextToolsConfig();
  return c.json({
    data: {
      selectionMaxChars: selection_max_chars,
      contextMaxChars: context_max_chars,
      revealCharsPerSecond: reveal_chars_per_second,
    },
  });
});

/**
 * `POST /mini-tools/text` - execute a text AI tool with streaming output.
 *
 * Returns an SSE stream with events:
 * - `text_delta` - `{ text }`, an incremental text chunk
 * - `item` - `{ item }`, one whole item of the extract tool
 * - `done` - generation complete, includes token count and credits used
 * - `aborted` - user cancelled, includes consumed tokens and credits
 * - `error` - tool execution failed
 */
textTools.post(
  "/",
  validate("json", textToolSchema),
  rateLimitFor("text-tool", "user"),
  async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    const { tool, project_id: projectId, ...params } = body;

    // Cross-tenant guard: the project in the body must be one this user may
    // write to, the same check chat makes before a turn.
    try {
      await projectService.assertAccess(projectId, user.id, "editor");
    } catch (err) {
      if (err instanceof NotFoundError || err instanceof ForbiddenError) {
        logger.warn({ userId: user.id, projectId, tool }, "text_tool_forbidden");
      }
      throw err;
    }
    try {
      assertWithinBudgets(params);
    } catch (err) {
      logger.warn({ userId: user.id, projectId, tool }, "text_tool_over_budget");
      throw err;
    }
    // The run goes out on the keys of whoever pays for the Studio (inner#1953): the payer's own OpenRouter key asks no
    // balance, and whether the tool's model can be served is judged on it.
    const keys = await resolveKeys({ projectId }, { kind: "llm" });
    if (keys.keyId === null) {
      await precheckCredits(projectId, user.id, SMALLEST_CREDIT);
      // A deployment with no upstream for the tool's model refuses before the stream opens, saying what it is missing.
      assertLlmServable(getModelForTool(tool), "call");
    } else {
      assertLlmServable(getModelForTool(tool), "call", undefined, keys.keys);
    }

    // The key a run is recorded and charged under is minted here for every
    // request. A key from the client would let the same key be sent again,
    // and the charge for a key already billed is skipped.
    const operationKey = newId();
    /**
     * Report a failure of the account's stop hook at the application boundary.
     * @param err - The original diagnostic cause.
     */
    const report = (err: unknown): void => { logger.error({ err, userId: user.id, projectId, tool }, "text_tool_consumer_failed"); };
    // A freeze, a shutdown or a lost lease closes the output, which stops the model run the same as a departure; the
    // account runtime acknowledges a freeze once the run has been read to its end and charged.
    const halt = new AbortController();
    let drained!: () => void;
    const done = new Promise<void>((resolve) => { drained = resolve; });
    // Refused before registering while a pause is open, so refused presses add nothing to a deployment's status.
    if (await generationAdmissionRepo.readPause() !== null) throw new GenerationPausedError();
    let consumer: AccountConsumer;
    try {
      consumer = await registerAccountConsumer({
        ...c.get("accountIdentity"), kind: ACCOUNT_CONSUMER_KIND.text, onError: report,
        stop: async (): Promise<void> => { halt.abort(); await done; },
      });
    } catch (err) {
      if (err instanceof AccountAccessError) throw new UnauthorizedError(t("server.auth.token_expired"));
      throw err;
    }
    // Registered first, so a deployment's status counts this run from before it reads whether new generation is
    // paused (inner#2522); refused, it lets the consumer go before the stream opens.
    try {
      await generationAdmissionRepo.assertOpenNow();
    } catch (err) {
      await consumer.release().catch(report);
      throw err;
    }
    const untrack = trackRun(halt);
    let ended = false;
    return streamUntilClientLeaves(c, async (s, stopped) => {
      /** Close the output, letting go of a write held by a page that stopped reading; this raises `stopped`. */
      const close = (): void => { if (!s.closed) s.abort(); };
      if (halt.signal.aborted) close();
      else halt.signal.addEventListener("abort", close, { once: true });
      /**
       * Send one frame unless the account consumer has stopped; the run is still read to its end, charged and logged.
       * @param name - The event name.
       * @param data - Its payload.
       * @returns When the frame is written or skipped.
       */
      const send = (name: string, data: unknown): Promise<void> => (consumer.isActive() ? writeEvent(s, name, data) : Promise.resolve());
      try {
        for await (const event of textToolService.executeTextTool(
          user.id,
          projectId,
          tool,
          params,
          stopped,
          operationKey,
          keys,
        )) {
          if (event.type === "text_delta") {
            await send("text_delta", { text: event.text });
            continue;
          }
          if (event.type === "item") {
            await send("item", { item: event.item, section: event.section });
            continue;
          }
          ended = true;
          if (event.type === "error") {
            // The cause stays in the log; the user is told the run failed, and whose key failed where and why when it
            // was the payer's own (inner#1953), or that the model refused the content, in its own words (inner#2417).
            await send("error", { type: "error", message: t("server.text_tool.failed"), ...failureFrame(event.err) });
            const { level, ...why } = gradeFailure(event.err);
            logger[level]({ err: event.err, ...why, userId: user.id, projectId, tool }, "text_tool_error");
            continue;
          }
          await send(event.type, event);
          logger.info(
            { userId: user.id, projectId, tool, tokens: event.tokens, creditsUsed: event.creditsUsed },
            event.type === "done" ? "text_tool_completed" : "text_tool_aborted",
          );
        }
      } finally {
        drained();
        untrack();
        await consumer.release().catch(report);
      }
    }, async (err, s) => {
      // A throw from the run itself bypasses the app's error handler: log it,
      // and end the stream with an error event so the client is not left
      // waiting for one.
      const { level, ...why } = gradeFailure(err);
      logger[level]({ err, ...why, userId: user.id, projectId, tool }, "text_tool_stream_failed");
      if (!ended && !s.closed) {
        await writeEvent(s, "error", { type: "error", message: t("server.text_tool.failed"), ...failureFrame(err) });
      }
    });
  },
);

export { textTools as textToolsRoute };
