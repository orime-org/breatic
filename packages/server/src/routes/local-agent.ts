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
import { acceptTransferBody } from "@server/middleware/transfer-body.js";
import {
  idParamSchema,
  localComputerBodySchema,
  localEventsQuerySchema,
  localPresenceSchema,
  localRunAnswerSchema,
  localRunFinishSchema,
  localRunFramesSchema,
  localRunMessagesSchema,
  localRunTakeSchema,
  localToolCallSchema,
} from "@server/routes/schemas.js";

const local = new Hono<{ Variables: AuthVariables }>();
local.use("*", requireAuth);

const toolParamSchema = idParamSchema.extend({ name: z.string().min(1).max(100) });

/**
 * `GET /local-agent/events` — what this computer's client is told, for as
 * long as it is connected.
 * @param c - Hono context with the computer and the runs it still works on.
 * @returns The SSE stream.
 */
local.get("/events", rateLimitFor("local-agent-events", "user"), validate("query", localEventsQuerySchema), async (c) => {
  const { computer_id: id, computer_name: name, connection, run: runs, mended } = c.req.valid("query");
  const stream = localRun.listenForWork({ userId: c.get("user").id, computer: { id, name }, connection, runs, mended, left: c.req.raw.signal });
  return sse(await guardAgentOutput(stream, c.get("accountIdentity")));
});

/**
 * `POST /local-agent/presence` — a client that listens says it is still there,
 * with every heartbeat; one that says nothing for a while is offline.
 * @param c - Hono context with the computer and the connection it listens on.
 * @returns That it is noted.
 */
local.post("/presence", rateLimitFor("local-agent-presence", "user"), validate("json", localPresenceSchema), async (c) => {
  const { computer_id: computerId, connection } = c.req.valid("json");
  await localRun.present(c.get("user").id, computerId, connection);
  return c.json({ data: { online: true } });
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
 * @param c - Hono context with the messages of the run the client has.
 * @returns Every other one.
 */
local.post("/runs/:id/messages", rateLimitFor("local-agent-run", "user"), validate("param", idParamSchema), validate("json", localRunMessagesSchema), async (c) =>
  c.json({ data: { messages: await localRun.takeMessages(c.get("user").id, c.req.valid("param").id, c.req.valid("json").have) } }));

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
 * @param work - Makes the value and never rejects; its signal says the reader left.
 * @returns The response.
 * @throws {never} Never.
 */
function slowJson(c: Context, work: (left: AbortSignal) => Promise<unknown>): Response {
  const left = new AbortController();
  const value = work(AbortSignal.any([left.signal, c.req.raw.signal]));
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
      left.abort();
    },
  });
  return c.body(body.pipeThrough(new TextEncoderStream()), 200, { "Content-Type": "application/json" });
}

/**
 * `POST /local-agent/runs/:id/tools/:name` — call one of the server's tools.
 * @param c - Hono context with the tool and its arguments.
 * @returns The tool's output, or why there is none, both as the program reads them.
 */
local.post("/runs/:id/tools/:name", rateLimitFor("local-agent-tool", "user"), validate("param", toolParamSchema), acceptTransferBody("local_tool_call"), validate("json", localToolCallSchema), async (c) => {
  const { id, name } = c.req.valid("param");
  const run = await localRun.liveRun(c.get("user").id, id);
  assertLent(name);
  return slowJson(c, (left) => callLent(c.get("accountIdentity"), run, name, c.req.valid("json"), left).catch((err: unknown) => {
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
