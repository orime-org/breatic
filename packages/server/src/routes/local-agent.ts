// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a desktop client calls to run local Agents (inner#2487): it hears of
 * work on `GET /local-agent/events`, takes it, sends the reply's frames, and
 * borrows the server's tools. The page watching the conversation reads the
 * run where it reads any (`GET /chat/conversations/:id/stream`), and answers
 * what the program asks here.
 */

import { getAgentConfig, logger, validate } from "@breatic/core";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { guardAgentOutput } from "@server/agent/account-run-access.js";
import * as localRun from "@server/agent/local-run.js";
import { assertLent, callLent } from "@server/agent/local-tools.js";
import { requireAuth, type AuthVariables } from "@server/middleware/auth.js";
import { rateLimitFor } from "@server/middleware/rate-limit.js";
import {
  idParamSchema,
  localComputerBodySchema,
  localEventsQuerySchema,
  localRunAnswerSchema,
  localRunFinishSchema,
  localRunFramesSchema,
  localRunTakeSchema,
  localToolCallSchema,
} from "@server/routes/schemas.js";

const local = new Hono<{ Variables: AuthVariables }>();
local.use("*", requireAuth);

const toolParamSchema = idParamSchema.extend({ name: z.string().min(1).max(100) });

/**
 * `GET /local-agent/events` — what this computer's client is told, for as
 * long as it is connected; being connected is what makes the computer online.
 * @param c - Hono context with the computer and the runs it still works on.
 * @returns The SSE stream.
 */
local.get("/events", rateLimitFor("local-agent-events", "user"), validate("query", localEventsQuerySchema), async (c) => {
  const { computer_id: id, computer_name: name, run: runs } = c.req.valid("query");
  const stream = localRun.listenForWork({ userId: c.get("user").id, computer: { id, name }, runs, left: c.req.raw.signal });
  return sse(await guardAgentOutput(stream, c.get("accountIdentity")));
});

/**
 * An SSE answer.
 * @param stream - Its text.
 * @returns The response.
 * @throws {never} Never.
 */
export function sse(stream: ReadableStream<string>): Response {
  return new Response(stream.pipeThrough(new TextEncoderStream()), {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" },
  });
}

/**
 * `POST /local-agent/runs` — take an Agent's waiting work.
 * @param c - Hono context with the Agent and the computer.
 * @returns The run, or `running` or `idle`.
 */
local.post("/runs", rateLimitFor("local-agent-run", "user"), validate("json", localRunTakeSchema), async (c) =>
  c.json({ data: await localRun.takeWork(c.get("accountIdentity"), c.req.valid("json")) }));

/**
 * `POST /local-agent/runs/:id/frames` — a run's next frames; empty ones keep the run alive.
 * @param c - Hono context with the batch.
 * @returns What the client does next.
 */
local.post("/runs/:id/frames", rateLimitFor("local-agent-frames", "user"), validate("param", idParamSchema), validate("json", localRunFramesSchema), async (c) =>
  c.json({ data: await localRun.takeFrames(c.get("user").id, c.req.valid("param").id, c.req.valid("json")) }));

/**
 * `POST /local-agent/runs/:id/messages` — the messages sent since the run started.
 * @param c - Hono context.
 * @returns The messages.
 */
local.post("/runs/:id/messages", rateLimitFor("local-agent-run", "user"), validate("param", idParamSchema), async (c) =>
  c.json({ data: { messages: await localRun.takeMessages(c.get("user").id, c.req.valid("param").id) } }));

/**
 * `POST /local-agent/runs/:id/answers` — the user's answer to what the program asks, from any page.
 * @param c - Hono context with the ask and the answer.
 * @returns That it is taken.
 */
local.post("/runs/:id/answers", rateLimitFor("local-agent-run", "user"), validate("param", idParamSchema), validate("json", localRunAnswerSchema), async (c) => {
  const { ask_id: askId, option } = c.req.valid("json");
  await localRun.answer(c.get("user").id, c.req.valid("param").id, askId, option);
  return c.json({ data: { answered: true } });
});

/**
 * `POST /local-agent/runs/:id/finish` — how a run ended.
 * @param c - Hono context with the ending.
 * @returns That it is recorded.
 */
local.post("/runs/:id/finish", rateLimitFor("local-agent-run", "user"), validate("param", idParamSchema), validate("json", localRunFinishSchema), async (c) => {
  await localRun.finish(c.get("user").id, c.req.valid("param").id, c.req.valid("json"));
  return c.json({ data: { finished: true } });
});

/**
 * Answer JSON whose value takes minutes: spaces go ahead of it, which JSON
 * allows, so no proxy on the way takes the connection for dead.
 * @param c - Hono context.
 * @param value - The value; it never rejects.
 * @returns The response.
 * @throws {never} Never.
 */
function slowJson(c: Context, value: Promise<unknown>): Response {
  let beat: ReturnType<typeof setInterval>;
  const body = new ReadableStream<string>({
    start(controller) {
      beat = setInterval(() => controller.enqueue(" "), getAgentConfig().sse_heartbeat_interval_ms);
      void value.then((data) => {
        controller.enqueue(JSON.stringify({ data }));
        controller.close();
      }).catch((err: unknown) => logger.debug({ err }, "local_agent_tool_reader_gone")).finally(() => clearInterval(beat));
    },
    cancel() {
      clearInterval(beat);
    },
  });
  return c.body(body.pipeThrough(new TextEncoderStream()), 200, { "Content-Type": "application/json" });
}

/**
 * `POST /local-agent/runs/:id/tools/:name` — call one of the server's tools.
 * @param c - Hono context with the tool and its arguments.
 * @returns The tool's output, or why there is none, both as the program reads them.
 */
local.post("/runs/:id/tools/:name", rateLimitFor("local-agent-tool", "user"), validate("param", toolParamSchema), validate("json", localToolCallSchema), async (c) => {
  const { id, name } = c.req.valid("param");
  const run = await localRun.liveRun(c.get("user").id, id);
  assertLent(name);
  return slowJson(c, callLent(c.get("accountIdentity"), run, name, c.req.valid("json")).catch((err: unknown) => {
    logger.error({ err, userId: run.userId, runId: id, tool: name }, "local_agent_tool_failed");
    return { error: "This failed on our side. Trying once more may work." };
  }));
});

/**
 * `PUT /local-agent/conversations/:id/computer` — move an Agent to the computer in front of its user.
 * @param c - Hono context with the computer.
 * @returns That it is moved.
 */
local.put("/conversations/:id/computer", rateLimitFor("local-agent-run", "user"), validate("param", idParamSchema), validate("json", localComputerBodySchema), async (c) => {
  await localRun.moveTo(c.get("user").id, c.req.valid("param").id, c.req.valid("json").computer);
  return c.json({ data: { moved: true } });
});

export { local as localAgentRoute };
