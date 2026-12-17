// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The worker half of an address someone handed us (task #207, design §7.6).
 *
 * The route opened a grant and a task row and stopped; everything that moves
 * bytes happens here, in a job. The job creates an ft_ instance on the ingest
 * Worker and sleeps; the instance's `fetch_finished` message, routed by the
 * worker's pull loop, registers what landed (inner#2072 design 4.6). What this
 * pins is the two ends of that job — what it asks the ingest Worker for, and
 * what the node is left showing.
 *
 * The failures are the larger half. Four of them answer the same status at the
 * edge and one never reaches it at all, so the row a person opens has to say
 * which of them happened rather than blaming the source for all five.
 */

import { describe, it, expect, beforeAll, afterAll, inject, vi } from "vitest";

/** The canvas routes reach the agent stack on import; this keeps it inert. */
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  generateText: async () => ({ text: "", steps: [], usage: { totalTokens: 0 } }),
  streamText: () => ({
    fullStream: (async function* () {})(),
    text: Promise.resolve(""),
    usage: Promise.resolve({ totalTokens: 0 }),
  }),
  stepCountIs: (_n: number) => () => false,
  tool: (config: Record<string, unknown>) => config,
}));

/**
 * What the job logs, at each level. Core's logger answers through a proxy
 * that a spy cannot see into, so the job is handed this one instead.
 */
const logged = vi.hoisted(() => {
  const record = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), fatal: vi.fn(), trace: vi.fn() };
  return { ...record, child: () => record };
});
vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logger: logged,
}));

import crypto from "node:crypto";
import postgres from "postgres";
import {
  initCore,
  getRedis,
  setSession,
  sessionCookieName,
  loadLocales,
  coverKeyFor,
  createQueue,
} from "@breatic/core";
import {
  verifyUploadTicket,
  workflowInstanceId,
  type UploadTicketPayload,
} from "@breatic/shared";
import { assetService } from "@breatic/domain";
import { DelayedError, type Job } from "bullmq";
import { routeCompletion } from "@worker/completions/route-completion.js";
import type { createApp } from "@server/app.js";
import {
  runUrlIngest,
  type UrlIngestJobData,
} from "@worker/handlers/url-ingest.js";

try {
  initCore(process.env);
} catch {
  // already initialised by a sibling suite in this worker — fine.
}
loadLocales();

const SOURCE = "https://cdn.test.invalid/clip.mp4";
const INGEST_SECRET = process.env.INGEST_SHARED_SECRET ?? "test-secret";

let sql: ReturnType<typeof postgres>;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  sql = postgres(inject("DATABASE_URL"), {
    max: 2,
    prepare: false,
    connection: { application_name: "url-ingest-worker-test-driver" },
  });
  const { createApp } = await import("@server/app.js");
  app = createApp();
});

const urlIngestQueue = createQueue("url-ingest");

afterAll(async () => {
  vi.unstubAllGlobals();
  await urlIngestQueue.close();
  await sql?.end({ timeout: 1 });
});

let seq = 0;

/** A fresh user, their personal studio, a project in it, and a session. */
async function seedEditor(): Promise<{
  userId: string;
  studioId: string;
  projectId: string;
  cookie: string;
}> {
  const users = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified)
    VALUES (${`uiw-${seq++}@example.com`}, true) RETURNING id
  `;
  const userId = users[0]!.id;
  const studios = await sql<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name)
    VALUES (${userId}, ${`uiw-s-${seq++}`}, 'personal', 'Personal') RETURNING id
  `;
  const studioId = studios[0]!.id;
  await sql`
    INSERT INTO studio_members (studio_id, user_id, role)
    VALUES (${studioId}, ${userId}, 'admin')
  `;
  const slug = `uiw-proj-${seq++}`;
  const projects = await sql<{ id: string }[]>`
    INSERT INTO projects (studio_id, created_by_user_id, name, slug)
    VALUES (${studioId}, ${userId}, ${`P ${slug}`}, ${slug})
    RETURNING id
  `;
  const projectId = projects[0]!.id;
  await sql`
    INSERT INTO project_members (project_id, user_id, role, added_by)
    VALUES (${projectId}, ${userId}, 'owner', null)
  `;

  const token = crypto.randomBytes(24).toString("hex");
  await setSession(getRedis(), token, userId);
  return {
    userId,
    studioId,
    projectId,
    cookie: `${sessionCookieName()}=${token}`,
  };
}

/**
 * Submit an address through the route, so the rows this job runs against are
 * the ones production opens rather than ones a test invented.
 * @returns Everything the queued job carries.
 */
async function submitted(): Promise<UrlIngestJobData & { nodeId: string }> {
  const seed = await seedEditor();
  const nodeId = crypto.randomUUID();
  const spaceId = crypto.randomUUID();

  const res = await app.request("/api/v1/canvas/ingest-url", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: seed.cookie },
    body: JSON.stringify({
      url: SOURCE,
      project_id: seed.projectId,
      space_id: spaceId,
      node_id: nodeId,
    }),
  });
  expect(res.status).toBe(201);

  const grants = await sql<{ storage_key: string }[]>`
    SELECT storage_key FROM upload_grants WHERE project_id = ${seed.projectId}
  `;
  // The job the route queued, keyed by the storage key; this suite runs it.
  const queued = await urlIngestQueue.getJob(grants[0]!.storage_key);
  if (queued === undefined) throw new Error("the route queued no url ingest");
  await queued.remove();
  return { ...(queued.data as UrlIngestJobData), nodeId };
}

/**
 * Drive one pickup of the job the route queued, then route the message its
 * ft_ instance wrote, as the pull loop does.
 * @param data - The queued job's data.
 */
async function run(data: UrlIngestJobData): Promise<void> {
  const job = { data, moveToDelayed: async () => undefined } as unknown as Job<UrlIngestJobData>;
  await runUrlIngest(job).catch((err: unknown) => {
    if (!(err instanceof DelayedError)) throw err;
  });
  const message = written;
  written = undefined;
  if (message !== undefined) await routeCompletion(message, { getJob: async () => undefined, enqueueSettlement: async () => undefined });
}

/** How the ft_ instance ends: the report of what landed, or why nothing did. */
type Pulled = { status: "done"; report: Record<string, unknown> } | { status: "refused" | "failed"; reason: string };

/** The message the last ft_ instance created wrote, until it is routed. */
let written: Record<string, unknown> | undefined;

/** What the Worker answered, and what it was asked. */
let asked: { url: string; ticket: string; body: Record<string, unknown> } = {
  url: "",
  ticket: "",
  body: {},
};
let presentationAsked: { url: string; body: Record<string, unknown> }[] = [];

/**
 * Answer the call that creates the ft_ instance: created, with the message
 * `answer` says the instance writes; or the create's own answer, or a failure
 * to reach the Worker at all. The presentation a landed video admits is
 * observed apart from the transfer.
 * @param answer - How the instance ends, the create's refusal, or no answer.
 */
function workerAnswers(answer: Pulled | Response | Error): void {
  asked = { url: "", ticket: "", body: {} };
  written = undefined;
  presentationAsked = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      const call = {
        url: String(url),
        ticket: headers.get("x-upload-ticket") ?? "",
        body: JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>,
      };
      const pathname = new URL(call.url).pathname;
      if (pathname === '/video-presentation') {
        presentationAsked.push({ url: call.url, body: call.body });
        return Response.json({ presentation: null, attempt: {
          jobId: call.body.jobId, deadlineAt: call.body.deadlineAt, status: 'accepted', usage: null,
        } });
      }
      if (pathname === "/workflows/ft") asked = call;
      if (answer instanceof Error) throw answer;
      if (answer instanceof Response) return answer.clone();
      const read = await verifyUploadTicket(asked.ticket, INGEST_SECRET, Date.now());
      if (!read.ok) return new Response("bad ticket", { status: 401 });
      const objectId = read.payload.storageKey;
      written = {
        kind: "fetch_finished",
        objectId,
        source: await workflowInstanceId("ft", objectId),
        ...(answer.status === "done" ? { status: "done", report: { ...answer.report, storageKey: objectId } } : answer),
      };
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }),
  );
}

/** An ft_ instance whose object landed. */
function landed(over: Record<string, unknown> = {}): Pulled {
  return {
    status: "done",
    report: {
      sha256: crypto.randomBytes(32).toString("hex"),
      sizeBytes: 2048,
      contentType: "video/mp4",
      cover: null,
      ...over,
    },
  };
}

/** An ft_ instance that ended `status` for `code`. */
function refusal(status: "refused" | "failed", code: string): Pulled {
  return { status, reason: code };
}

/** The task row on this node. */
async function taskOn(
  nodeId: string,
): Promise<{ status: string; error_message: string | null }> {
  const rows = await sql<{ status: string; error_message: string | null }[]>`
    SELECT status, error_message FROM node_tasks WHERE node_id = ${nodeId}
  `;
  return rows[0]!;
}

/** The grant's two settlement columns. */
async function grantOn(
  storageKey: string,
): Promise<{ consumed_at: Date | null; voided_at: Date | null }> {
  const rows = await sql<{ consumed_at: Date | null; voided_at: Date | null }[]>`
    SELECT consumed_at, voided_at FROM upload_grants
    WHERE storage_key = ${storageKey}
  `;
  return rows[0]!;
}

describe("the url ingest job — what it asks the Worker for", () => {
  it("asks the one endpoint that fetches an address, with the job's own url", async () => {
    const job = await submitted();
    workerAnswers(landed());

    await run(job);

    expect(asked.body.url).toBe(job.url);
    expect(asked.url).toMatch(/\/workflows\/ft$/);
    expect(presentationAsked).toHaveLength(1);
    expect(presentationAsked[0]!.body).toMatchObject({ action: "accept", storageKey: job.storageKey });
  });

  it("signs a ticket that tells the Worker to take the source's own type", async () => {
    // The type cannot be signed here: nobody has seen a byte of what is behind
    // that address. What the ticket carries is a placeholder, and the flag is
    // what stops it being written to R2 as the truth.
    const job = await submitted();
    workerAnswers(landed());

    await run(job);

    const read = await verifyUploadTicket(asked.ticket, INGEST_SECRET, Date.now());
    expect(read.ok).toBe(true);
    const payload = (read as { ok: true; payload: UploadTicketPayload }).payload;
    expect(payload.typeFromSource).toBe(true);
    expect(payload.storageKey).toBe(job.storageKey);
    expect(payload.studioId).toBe(job.studioId);
  });

  it("holds the transfer to the end of the row the route opened, and nothing shorter", async () => {
    // The Worker reads no configuration of its own, so the deadline travels
    // on the body; it is the task row's, the one the node is judged by
    // (inner#1367).
    const job = await submitted();
    workerAnswers(landed());

    await run(job);

    const rows = await sql<{ ends: string }[]>`
      SELECT (floor(extract(epoch FROM started_at) * 1000) + budget_ms)::bigint AS ends
      FROM node_tasks WHERE storage_key = ${job.storageKey}
    `;
    expect(asked.body.deadlineAt).toBe(Number(rows[0]!.ends));
    expect(asked.body).not.toHaveProperty("callBudgetMs");
    // What a tagged picture is turned upright under travels the same way.
    expect(asked.body.limits).toEqual(assetService.mediaLimits());
  });

  it("names a place for a cover on every call, whatever the source turns out to be", async () => {
    // The browser's lane asks for one only on video, because it holds the file
    // and knows. Here the type arrives with the bytes, so the key travels
    // unconditionally and the Worker drops it for media with no frame.
    const job = await submitted();
    workerAnswers(landed());

    await run(job);

    expect(asked.body.coverKey).toBe(coverKeyFor(job.storageKey));
  });
});

describe("the url ingest job — when the transfer lands", () => {
  it("registers the asset under the type the source served", async () => {
    const job = await submitted();
    workerAnswers(landed({ contentType: "video/mp4", sizeBytes: 2048 }));

    await run(job);

    const rows = await sql<{ mime_type: string; kind: string; source: string }[]>`
      SELECT mime_type, kind, source FROM studio_assets
      WHERE storage_key = ${job.storageKey}
    `;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      mime_type: "video/mp4",
      kind: "video",
      source: "upload",
    });
  });

  it("settles the node's task as done and consumes the grant", async () => {
    const job = await submitted();
    workerAnswers(landed());

    await run(job);

    expect((await taskOn(job.nodeId)).status).toBe("done");
    const grant = await grantOn(job.storageKey);
    expect(grant.consumed_at).not.toBeNull();
    expect(grant.voided_at).toBeNull();
  });
});

describe("the url ingest job — when it does not", () => {
  /** Every refusal the Worker names, and what the node is left showing. */
  const NAMED: ["refused" | "failed", string][] = [
    ["refused", "source_unreachable"],
    ["refused", "unsupported_type"],
    ["refused", "over_cap"],
    ["failed", "store_failed"],
    ["failed", "assemble_failed"],
  ];

  it.each(NAMED)(
    "shows a pull %s as the reason the Worker named: %s",
    async (status, code) => {
      const job = await submitted();
      workerAnswers(refusal(status, code));

      await run(job);

      expect(await taskOn(job.nodeId)).toMatchObject({
        status: "failed",
        error_message: code,
      });
      expect((await grantOn(job.storageKey)).voided_at).not.toBeNull();
    },
  );

  // A create the Worker refuses for good without naming why is not the
  // source's doing, and reading a missing name as "no answer arrived" points
  // the user at a third party.
  it("says the Worker refused when it answered without naming a reason", async () => {
    const job = await submitted();
    workerAnswers(new Response("no", { status: 400 }));

    await run(job);

    expect(await taskOn(job.nodeId)).toMatchObject({
      status: "failed",
      error_message: "ingest_refused",
    });
  });

  it("refuses a Worker that answered with the placeholder it was handed", async () => {
    // The ticket asked for the source's type. An answer carrying the
    // placeholder back means that Worker never read one, and registering it
    // would put a type on the node that nothing ever measured.
    const job = await submitted();
    workerAnswers(landed({ contentType: "application/octet-stream" }));

    await run(job);

    expect(await taskOn(job.nodeId)).toMatchObject({
      status: "failed",
      error_message: "type_not_reported",
    });
    const rows = await sql<{ n: string }[]>`
      SELECT count(*)::text AS n FROM studio_assets
      WHERE storage_key = ${job.storageKey}
    `;
    expect(rows[0]!.n).toBe("0");
  });

  it("refuses a type outside the three kinds a node can hold", async () => {
    const job = await submitted();
    workerAnswers(landed({ contentType: "text/html" }));

    await run(job);

    expect(await taskOn(job.nodeId)).toMatchObject({
      status: "failed",
      error_message: "type_not_reported",
    });
  });
});
