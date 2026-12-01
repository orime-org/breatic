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
import { z } from "zod";
import type { StreamingApi } from "hono/utils/stream";
import { streamUntilClientLeaves } from "@server/utils/sse-stream.js";
import { validate, ForbiddenError, NotFoundError, ValidationError, UnauthorizedError, AccountAccessError, logger } from "@breatic/core";
import { rateLimitFor } from "@server/middleware/rate-limit.js";
import { textToolSchema } from "@server/routes/schemas.js";
import { requireAuth } from "@server/middleware/auth.js";
import type { AuthVariables } from "@server/middleware/auth.js";
import { keyFailureFrame } from "@server/agent/key-failure-frame.js";
import { precheckCredits, projectService, textToolService, textToolRunService } from "@server/modules";
import { getModelForTool, getTextToolsConfig } from "@server/config/text-tools.js";
import { assertLlmServable } from "@server/modules/task/model-servable.js";
import { SMALLEST_CREDIT, resolveKeys } from "@breatic/domain";
import { t, TEXT_TOOL_INSTRUCTIONS_MAX } from "@breatic/shared";

const textTools = new Hono<{ Variables: AuthVariables }>();

textTools.use(requireAuth);

const uuid = z.string().uuid();
const cursor = z.string().max(1024).transform((value): unknown => {
  try { return JSON.parse(value) as unknown; } catch { return null; }
}).pipe(z.object({ id: uuid, createdAt: z.string().datetime({ offset: true }) }).strict());
const recordQuery = z.object({ project_id: uuid, space_id: uuid.optional(), cursor: cursor.optional() }).strict();

textTools.get("/runs", validate("query", recordQuery), async (c) => {
  const query = c.req.valid("query");
  return c.json({ data: await textToolRunService.listRecords(c.get("user").id, { projectId: query.project_id, ...(query.space_id === undefined ? {} : { spaceId: query.space_id }), ...(query.cursor === undefined ? {} : { cursor: query.cursor }) }) });
});
textTools.get("/runs/:id", validate("param", z.object({ id: uuid })), validate("query", z.object({ project_id: uuid }).strict()), async (c) => {
  return c.json({ data: await textToolRunService.readRecord(c.get("user").id, c.req.valid("query").project_id, c.req.valid("param").id) });
});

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
 * - `accepted` - `{ runId }`, the durably admitted computation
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
    const { tool, project_id: projectId, space_id: spaceId, ...params } = body;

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
     * Report consumer or result IO failures at the application boundary.
     * @param err - The original diagnostic cause.
     */
    const report = (err: unknown): void => { logger.error({ err, userId: user.id, projectId, tool, runId: operationKey }, "text_tool_consumer_failed"); };
    let accepted: textToolRunService.AdmittedTextRun;
    try {
      accepted = await textToolRunService.acceptTextRun({ id: operationKey, userId: user.id, projectId, spaceId, accessVersion: c.get("accountIdentity").accessVersion, tool, options: params }, report);
    } catch (err) {
      if (err instanceof AccountAccessError) throw new UnauthorizedError(t("server.auth.token_expired"));
      throw err;
    }
    const { control, consumer } = accepted;
    let ended = false;
    return streamUntilClientLeaves(c, async (s, stopped) => {
      /** Close only the protected output; the accepted producer has its own signal. */
      const closeOutput = (): void => { if (!s.closed) s.abort(); void consumer.release().catch(report); };
      /** Record a normal departure only if freeze has not already ended output. */
      const left = (): void => { control.stop("client_left_or_stop"); };
      stopped.addEventListener("abort", left, { once: true });
      control.outputSignal.addEventListener("abort", closeOutput, { once: true });
      if (stopped.aborted) left();
      if (control.outputSignal.aborted) closeOutput();
      try {
        if (consumer.isActive() && !control.outputSignal.aborted) {
          await writeEvent(s, "accepted", { runId: operationKey }).catch((err: unknown) => { control.stop("client_left_or_stop"); report(err); });
        }
        await textToolRunService.consumeAcceptedTextRun({
          id: operationKey, control,
          events: textToolService.executeTextTool(
            user.id,
            projectId,
            tool,
            params,
            control.producerSignal,
            operationKey,
            keys,
          ),
          finalize: textToolRunService.finalizeSavedRun,
          onDeliveryError: report,
          deliver: async (event): Promise<void> => {
            if (!consumer.isActive()) { control.stop("freeze"); return; }
            if (control.outputSignal.aborted) return;
            if (event.type === "text_delta") {
              await writeEvent(s, "text_delta", { text: event.text });
              return;
            }
            if (event.type === "item") {
              await writeEvent(s, "item", { item: event.item, section: event.section });
              return;
            }
            ended = true;
            if (event.type === "error") {
              // The cause stays in the log; the user is told the run failed, and whose key failed where and why when it
              // was the payer's own (inner#1953).
              await writeEvent(s, "error", { type: "error", message: t("server.text_tool.failed"), ...keyFailureFrame(event.err) });
              logger.error({ err: event.err, userId: user.id, projectId, tool }, "text_tool_error");
              return;
            }
            await writeEvent(s, event.type, event);
            logger.info(
              { userId: user.id, projectId, tool, tokens: event.tokens, creditsUsed: event.creditsUsed },
              event.type === "done" ? "text_tool_completed" : "text_tool_aborted",
            );
          },
        });
      } finally {
        stopped.removeEventListener("abort", left);
        control.outputSignal.removeEventListener("abort", closeOutput);
        await consumer.release().catch(report);
      }
    }, async (err, s) => {
      // A throw from the run itself bypasses the app's error handler: log it,
      // and end the stream with an error event so the client is not left
      // waiting for one.
      logger.error({ err, userId: user.id, projectId, tool }, "text_tool_stream_failed");
      if (!ended && !s.closed) {
        await writeEvent(s, "error", { type: "error", message: t("server.text_tool.failed"), ...keyFailureFrame(err) });
      }
    });
  },
);

export { textTools as textToolsRoute };
