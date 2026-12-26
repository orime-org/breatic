// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * `POST /uploads/{uploadId}/complete` creates the up_ instance and answers 202
 * (inner#2072 design 4.6, F9).
 *
 * The path and its authentication stay. What changes is the answer: instead of
 * assembling, hashing and measuring while our worker holds the connection, the
 * route checks the part list against the session (the existing
 * `partListRefusal` and part count), creates `up_` + SHA-256(storage key)[0..40]
 * with the finish parameters our upload-finish task sent, and answers 202. The
 * object is assembled later, by the instance; the result comes back as a
 * completion message.
 */

import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Env } from "@ingest/index.js";
import { expectedInstanceId, rateLimited } from "./helpers/fake-workflow.js";
import { send, sendParts, workflowEnv, type HeldPart, type SentUpload } from "./helpers/workflow-env.js";

const DEADLINE_AT = Date.now() + 7_200_000;
const LIMITS = { uprightJpegQuality: 85, uprightMaxBytes: 20 * 1024 * 1024 };

/**
 * Ask the Worker to finish an upload as our upload-finish task does.
 * @param e - The bindings.
 * @param held - What the browser holds.
 * @param parts - The part list to hand back; the held one by default.
 * @param body - Finish parameters beyond the parts.
 * @returns The answer.
 */
async function complete(
  e: Env,
  held: SentUpload,
  parts: HeldPart[] = held.parts,
  body: Record<string, unknown> = {},
): Promise<Response> {
  return send(
    e,
    new Request(`https://ingest.example.com/uploads/${held.uploadId}/complete`, {
      method: "POST",
      headers: {
        "x-upload-token": held.token,
        "x-ingest-secret": env.INGEST_SHARED_SECRET,
        "content-type": "application/json",
      },
      body: JSON.stringify({ parts, budgetMs: 7_200_000, ...body }),
    }),
  );
}

describe("finishing an upload creates an up_ instance", () => {
  it("answers 202 with the instance id derived from the storage key", async () => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "png", contentType: "image/png", ext: "png" });

    const response = await complete(wf.env, held, held.parts, { deadlineAt: DEADLINE_AT });

    expect(response.status).toBe(202);
    const instanceId = await expectedInstanceId("up", held.storageKey);
    expect(await response.json()).toEqual({ instanceId });
    expect(wf.upload.created.map((c) => c.id)).toEqual([instanceId]);
  });

  it("does not assemble the object itself: nothing stands at the key when it answers", async () => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "png", contentType: "image/png", ext: "png" });

    const response = await complete(wf.env, held, held.parts, { deadlineAt: DEADLINE_AT });

    expect(response.status).toBe(202);
    expect(await env.BUCKET.head(held.storageKey)).toBeNull();
  });

  it("passes the session's upload and every finish parameter the task sent as instance params", async () => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "mp4", contentType: "video/mp4", ext: "mp4" });
    const coverKey = `${held.storageKey}.cover.jpg`;

    await complete(wf.env, held, held.parts, {
      coverKey,
      deadlineAt: DEADLINE_AT,
      limits: LIMITS,
      deferMediaRead: true,
    });

    expect(wf.upload.created).toHaveLength(1);
    expect(wf.upload.created[0]?.params).toEqual({
      storageKey: held.storageKey,
      uploadId: held.uploadId,
      contentType: "video/mp4",
      parts: held.parts,
      coverKey,
      deadlineAt: DEADLINE_AT,
      budgetMs: 7_200_000,
      limits: LIMITS,
      deferMediaRead: true,
    });
  });

  // Design 4.7: a model run's inline output names the generation job its messages wake.
  it("passes the waiter a model run's output names, and refuses one that does not read as a waiter", async () => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "png", contentType: "image/png", ext: "png" });
    const waiter = { queue: "tasks", jobId: "job-1" };

    expect((await complete(wf.env, held, held.parts, { deadlineAt: DEADLINE_AT, waiter: { queue: 7 } })).status).toBe(400);
    await complete(wf.env, held, held.parts, { deadlineAt: DEADLINE_AT, waiter });

    expect(wf.upload.created).toHaveLength(1);
    expect(wf.upload.created[0]?.params).toMatchObject({ waiter });
  });

  // inner#1696: our service refuses an answer without `rollHalfWidth`, which a Worker that cannot roll gives.
  it.each([[true], [{ repairOf: "image/1_upright.png" }]])("passes on that the picture is to be rolled as %j, and says it will roll it", async (rollHalfWidth) => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "png", contentType: "image/png", ext: "png" });

    const response = await complete(wf.env, held, held.parts, { deadlineAt: DEADLINE_AT, rollHalfWidth });

    expect(await response.json()).toEqual({ instanceId: await expectedInstanceId("up", held.storageKey), rollHalfWidth: true });
    expect(wf.upload.created).toHaveLength(1);
    expect(wf.upload.created[0]?.params).toMatchObject({ rollHalfWidth });
  });

  it("refuses a roll it cannot read with 400", async () => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "png", contentType: "image/png", ext: "png" });

    const response = await complete(wf.env, held, held.parts, { deadlineAt: DEADLINE_AT, rollHalfWidth: "yes" });

    expect(response.status).toBe(400);
    expect(wf.upload.created).toEqual([]);
  });

  it("treats an id that already exists (10405) as created and still answers 202", async () => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "png", contentType: "image/png", ext: "png" });
    const instanceId = await expectedInstanceId("up", held.storageKey);
    wf.upload.seed(instanceId, { status: "running" });

    const response = await complete(wf.env, held, held.parts, { deadlineAt: DEADLINE_AT });

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ instanceId });
  });

  it("refuses a finish that names no task budget with 400 and creates nothing", async () => {
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "png", contentType: "image/png", ext: "png" });

    const response = await complete(wf.env, held, held.parts, { deadlineAt: DEADLINE_AT, budgetMs: null });

    expect(response.status).toBe(400);
    expect(wf.upload.created).toEqual([]);
  });
});

describe("a creation the platform turns down", () => {
  it("answers a retryable status, never the 400/409 that void the grant", async () => {
    // 4.4: a create that fails other than 10405 (429, a transient Workflows
    // error) is a failed call to the upload-finish task, which voids the grant
    // as unanswered. 400 and 409 are what it settles as refused, so this must
    // be neither.
    const wf = workflowEnv();
    const held = await sendParts(wf.env, { sample: "png", contentType: "image/png", ext: "png" });
    wf.upload.failNextCreate = rateLimited();

    const response = await complete(wf.env, held, held.parts, { deadlineAt: DEADLINE_AT });

    expect([429, 503]).toContain(response.status);
  });
});
