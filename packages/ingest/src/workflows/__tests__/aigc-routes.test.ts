// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The routes our worker service uses for ai_ instances (#1532 design 4.6,
 * 4.7, 4.8, F3), beside the up_/ft_ ones in workflow-routes.test.ts.
 *
 * - create `POST /workflows/ai` (secret): creates `ai_` + SHA-256(taskId)[0..40]
 *   on `AIGC_WORKFLOW` with the task's waiter, launch spec, sealed keys,
 *   ordered grants and deadline, plus the origin the request came in on (the
 *   callback address falls back to it when `PUBLIC_ORIGIN` is not set); 202,
 *   and 202 again on 10405, so a re-run task never starts a second paid
 *   generation; any other create failure is not 2xx, so the task waits locally.
 * - restart `POST /workflows/{ai_…}/restart`: an errored ai_ restarts from
 *   the step the provider declares (`AIGC_RESTART_STEP`); complete, running,
 *   waiting, queued and terminated answer 409 with no restart, so a finished
 *   paid generation is never run a second time.
 */

import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Env } from "@ingest/index.js";
import { AIGC_RESTART_STEP } from "@ingest/workflows/aigc-workflow.js";
import { alreadyExists, expectedInstanceId, rateLimited, type FakeStatus } from "./helpers/fake-workflow.js";
import { send, workflowEnv } from "./helpers/workflow-env.js";

const ORIGIN = "https://ingest.example.com";
const SECRET = { "x-ingest-secret": env.INGEST_SHARED_SECRET, "content-type": "application/json" };
const GRANTS = [
  { storageKey: "audio/2026-11-19/vocals.mp3", contentType: "audio/mpeg" },
  { storageKey: "audio/2026-11-19/backing.mp3", contentType: "audio/mpeg" },
];

/**
 * The body our worker service sends to create an ai_ instance.
 * @param taskId - The task.
 * @returns The body.
 */
function createBody(taskId: string): Record<string, unknown> {
  return {
    taskId,
    waiter: { queue: "tasks", jobId: "job-7" },
    spec: { plan: "audio-separate@fal" },
    sealedKeys: "c2VhbGVk",
    grants: GRANTS,
    deadlineAt: Date.now() + 7_200_000,
  };
}

/**
 * `POST /workflows/ai`.
 * @param e - The bindings.
 * @param body - The body.
 * @param headers - The headers.
 * @param origin - The origin the request comes in on.
 * @returns The answer.
 */
function create(e: Env, body: unknown, headers: Record<string, string> = SECRET, origin = ORIGIN): Promise<Response> {
  return send(e, new Request(`${origin}/workflows/ai`, { method: "POST", headers, body: JSON.stringify(body) }));
}

describe("creating an ai_ instance", () => {
  it("creates the instance under ai_ + SHA-256(taskId) with the task's params and the request's origin, answering 202", async () => {
    const wf = workflowEnv();
    const taskId = `task-${crypto.randomUUID()}`;
    const body = createBody(taskId);

    const response = await create(wf.env, body);

    const instanceId = await expectedInstanceId("ai", taskId);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ instanceId });
    expect(wf.aigc.created).toHaveLength(1);
    expect(wf.aigc.created[0]?.id).toBe(instanceId);
    expect(wf.aigc.created[0]?.params).toEqual({ ...body, requestOrigin: ORIGIN });
  });

  it("answers 202 when the instance already exists, creating nothing more", async () => {
    const wf = workflowEnv();
    const taskId = `task-${crypto.randomUUID()}`;
    await create(wf.env, createBody(taskId));

    const again = await create(wf.env, createBody(taskId));

    expect(again.status).toBe(202);
    expect(wf.aigc.instances.size).toBe(1);
  });

  it("does not answer 2xx when the platform refuses the create for another reason", async () => {
    const wf = workflowEnv();
    wf.aigc.failNextCreate = rateLimited();

    const response = await create(wf.env, createBody(`task-${crypto.randomUUID()}`));

    expect(response.ok).toBe(false);
    expect([429, 503]).toContain(response.status);
  });

  it("treats the platform's 10405 refusal as created", async () => {
    const wf = workflowEnv();
    wf.aigc.failNextCreate = alreadyExists();

    const response = await create(wf.env, createBody(`task-${crypto.randomUUID()}`));

    expect(response.status).toBe(202);
  });

  it("answers 401 without the shared secret and creates nothing", async () => {
    const wf = workflowEnv();

    const response = await create(wf.env, createBody(`task-${crypto.randomUUID()}`), { "content-type": "application/json" });

    expect(response.status).toBe(401);
    expect(wf.aigc.created).toEqual([]);
  });

  it("answers 400 for a body without a waiter and creates nothing", async () => {
    const wf = workflowEnv();
    const { waiter: _waiter, ...withoutWaiter } = createBody(`task-${crypto.randomUUID()}`);

    const response = await create(wf.env, withoutWaiter);

    expect(response.status).toBe(400);
    expect(wf.aigc.created).toEqual([]);
  });
});

describe("restarting an ai_ instance", () => {
  it.each<FakeStatus>(["errored"])(
    "restarts a %s ai_ instance from the provider's declared step",
    async (state) => {
      const wf = workflowEnv();
      const id = await expectedInstanceId("ai", `task-${crypto.randomUUID()}`);
      const instance = wf.aigc.seed(id, { status: state });

      const response = await send(wf.env, new Request(`${ORIGIN}/workflows/${id}/restart`, { method: "POST", headers: SECRET }));

      expect(response.status).toBe(200);
      expect(instance.restart).toHaveBeenCalledExactlyOnceWith({ from: { name: AIGC_RESTART_STEP } });
    },
  );

  it.each<FakeStatus>(["complete", "running", "waiting", "queued", "terminated"])(
    "answers 409 and does not restart an ai_ instance that is %s",
    async (state) => {
      const wf = workflowEnv();
      const id = await expectedInstanceId("ai", `task-${crypto.randomUUID()}`);
      const instance = wf.aigc.seed(id, { status: state });

      const response = await send(wf.env, new Request(`${ORIGIN}/workflows/${id}/restart`, { method: "POST", headers: SECRET }));

      expect(response.status).toBe(409);
      expect(instance.restart).not.toHaveBeenCalled();
    },
  );

  it("names a restart step that is not announce: ai_ restarts inside the provider's steps", () => {
    expect(typeof AIGC_RESTART_STEP).toBe("string");
    expect(AIGC_RESTART_STEP.length).toBeGreaterThan(0);
    expect(AIGC_RESTART_STEP).not.toBe("announce");
  });
});
