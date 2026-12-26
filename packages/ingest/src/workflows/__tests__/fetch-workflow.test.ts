// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The ft_ instance's body (inner#2072 design 4.6, 4.11, F10).
 *
 * `fetch` is today's `fetchIntoUpload` without its request: pull the named
 * source into R2 under the key the verified ticket names. It is not retried
 * (url-ingest ran with `attempts: 1`), and its timeout is the time left to the
 * task's deadline. What the `/fetch` route answered as 413, 415 and 502 for
 * the source becomes a `NonRetryableError` whose reason is the refusal code
 * (`over_cap`, `unsupported_type`, `source_unreachable`), and the instance ends
 * with a `refused` fetch_finished message naming it. A source that landed goes
 * through `finish`, then `announce`, keyed on instance id and kind; both have
 * one retry layer of three tries in all (`STEP_RETRIES`). The waiter the
 * creator gave (an Agent's inbox) travels back unchanged. Audio starts pk_.
 *
 * The source is answered by a stand-in for `globalThis.fetch`.
 */

import { env } from "cloudflare:test";
import { NonRetryableError } from "cloudflare:workflows";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { UploadTicketPayload } from "@breatic/shared";
import { runFetch, type FetchParams } from "@ingest/workflows/fetch-workflow.js";
import { STEP_RETRIES } from "@ingest/workflows/steps.js";
import { announce } from "@ingest/workflows/announce.js";
import { SOURCE_USER_AGENT } from "@ingest/source-request.js";
import { head } from "../../__tests__/helpers/encoder-heads.js";
import { containerAnswering, containerFailingFirst } from "../../__tests__/helpers/stand-in-container.js";
import { FakeStep, eventFor } from "./helpers/fake-step.js";
import { expectedInstanceId } from "./helpers/fake-workflow.js";
import { PART_SIZE, storedHash, workflowEnv } from "./helpers/workflow-env.js";

vi.mock("@ingest/workflows/announce.js", () => ({ announce: vi.fn() }));

const announced = vi.mocked(announce);

const SOURCE = "https://provider.test.example/results/out.png";
const INBOX = "0198f0c2-1a2b-4c3d-8e4f-5a6b7c8d9e0f";
const WAITER = { inbox: INBOX, key: "turn-1:save-1" };

let seq = 0;

/** What `announce` was handed, in order. */
function messages(): { dedupeKey: string; body: Record<string, unknown> }[] {
  return announced.mock.calls.map((call) => call[1] as { dedupeKey: string; body: Record<string, unknown> });
}

/**
 * Serve `bytes` for every fetch, under these headers.
 * @param status - What the source answers.
 * @param bytes - What it serves.
 * @param headers - Its response headers.
 * @returns The spy.
 */
function serve(status: number, bytes: Uint8Array, headers: Record<string, string> = {}): MockInstance<typeof fetch> {
  return vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(() => Promise.resolve(new Response(status === 204 ? null : bytes, { status, headers })));
}

/**
 * The ft_ params for a fresh key.
 * @param over - Ticket fields to override.
 * @param extra - Params beyond the ticket.
 * @returns The params and the key.
 */
function paramsFor(
  over: Partial<UploadTicketPayload> = {},
  extra: Partial<FetchParams> = {},
): { params: FetchParams; storageKey: string } {
  const storageKey = over.storageKey ?? `wf/2026-11-19/${seq++}_${crypto.randomUUID()}_pulled.png`;
  const upload: UploadTicketPayload = {
    storageKey,
    studioId: "studio-1",
    userId: "user-1",
    totalParts: 4,
    partSize: PART_SIZE,
    contentType: "image/png",
    expiresAt: Date.now() + 300_000,
    deadlineAt: Date.now() + 7_200_000,
    ...over,
  };
  const params = {
    upload,
    url: SOURCE,
    deadlineAt: Date.now() + 7_200_000,
    budgetMs: 7_200_000,
    limits: null,
    ...extra,
  };
  return { params, storageKey };
}

beforeEach(() => {
  announced.mockReset();
  announced.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a link that is pulled and stored", () => {
  it("runs fetch, finish, measure, announce, with fetch never retried and the others tried three times in all", async () => {
    serve(200, head("png"));
    const wf = workflowEnv();
    const { params, storageKey } = paramsFor();
    const step = new FakeStep();

    await runFetch(wf.env, eventFor(params, await expectedInstanceId("ft", storageKey)), step as never);

    expect(step.names()).toEqual(["fetch", "finish", "measure", "announce"]);
    expect(step.call("fetch")?.config?.retries?.limit).toBe(0);
    expect(step.call("finish")?.config?.retries).toEqual(STEP_RETRIES);
    expect(step.call("announce")?.config?.retries).toEqual(STEP_RETRIES);
  });

  it("bounds the fetch step by the time left to the task's deadline", async () => {
    serve(200, head("png"));
    const wf = workflowEnv();
    const started = Date.now();
    const deadlineAt = started + 600_000;
    const { params, storageKey } = paramsFor({}, { deadlineAt });
    const step = new FakeStep();

    await runFetch(wf.env, eventFor(params, await expectedInstanceId("ft", storageKey)), step as never);

    const timeout = step.call("fetch")?.config?.timeout;
    expect(typeof timeout).toBe("number");
    expect(timeout as number).toBeGreaterThan(0);
    expect(timeout as number).toBeLessThanOrEqual(deadlineAt - started);
  });

  it("writes a fetch_finished done message with the storage report and the creator's waiter", async () => {
    serve(200, head("png"));
    const wf = workflowEnv();
    const { params, storageKey } = paramsFor({}, { waiter: WAITER });
    const instanceId = await expectedInstanceId("ft", storageKey);
    const step = new FakeStep();

    const output = await runFetch(wf.env, eventFor(params, instanceId), step as never);

    expect(messages()).toHaveLength(1);
    expect(messages()[0]?.body).toMatchObject({
      kind: "fetch_finished",
      waiter: WAITER,
      objectId: storageKey,
      source: instanceId,
      status: "done",
      report: { storageKey, sha256: await storedHash(storageKey), contentType: "image/png" },
    });
    expect(messages()[0]?.dedupeKey).toBe(`${instanceId}:fetch_finished`);
    expect(output).toEqual(messages()[0]?.body);
  });

  it("names itself to the source with the source User-Agent", async () => {
    const spy = serve(200, head("png"));
    const wf = workflowEnv();
    const { params, storageKey } = paramsFor();

    await runFetch(wf.env, eventFor(params, await expectedInstanceId("ft", storageKey)), new FakeStep() as never);

    const init = spy.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get("user-agent")).toBe(SOURCE_USER_AGENT);
  });

  it("starts a pk_ instance for a pulled audio file", async () => {
    serve(200, head("mp3"), { "content-type": "audio/mpeg" });
    const wf = workflowEnv();
    const { params, storageKey } = paramsFor({
      storageKey: `wf/2026-11-19/${seq++}_${crypto.randomUUID()}_pulled.mp3`,
      contentType: "audio/mpeg",
    });
    const step = new FakeStep();

    await runFetch(wf.env, eventFor(params, await expectedInstanceId("ft", storageKey)), step as never);

    expect(step.names()).toContain("start-peaks");
    expect(step.call("start-peaks")?.config?.retries).toEqual(STEP_RETRIES);
    expect(wf.peaks.created.map((c) => c.id)).toEqual([await expectedInstanceId("pk", storageKey)]);
    expect(wf.peaks.created[0]?.params).toMatchObject({ storageKey, budgetMs: 7_200_000 });
  });
});

// inner#2379: a pasted link's or a generation's picture gets the same retries an upload's does.
describe("a media read that goes wrong after a pull", () => {
  /** A 1200x800 still picture as ffprobe reports it. */
  const STILL = {
    durationSeconds: null,
    streams: [{ index: 0, codecType: "video" as const, codecName: "png", width: 1200, height: 800, attachedPic: false }],
  };

  it.each([
    [2, { width: 1200, height: 800, mediaRead: "read" }],
    [Infinity, { width: null, height: null, mediaRead: "failed" }],
  ])("after %s containers that did not start reports %o", async (times, expected) => {
    serve(200, head("png"));
    const run = containerFailingFirst(times, containerAnswering(STILL, null));
    const wf = workflowEnv({ MEDIA: run.media });
    const { params, storageKey } = paramsFor();
    const step = new FakeStep();

    await runFetch(wf.env, eventFor(params, await expectedInstanceId("ft", storageKey)), step as never);

    expect(step.call("finish")?.attempts).toBe(1);
    expect(run.asks).toBe(3);
    expect(announced.mock.calls.map((call) => call[1])).toMatchObject([{ body: { status: "done", report: expected } }]);
  });
});

// inner#2048 (ingest completion design 4.15, F15): a pull for a planned tool's model step carries the step it lands on;
// the instance writes it into its message unchanged, a refusal included, so the pull loop knows which step to write.
describe("a pull for a model step writes the step it lands on into its message", () => {
  const STEP_OUTPUT = { kind: "derived", taskId: "0198f0c2-aaaa-7c3d-8e4f-5a6b7c8d9e01", stepId: "0198f0c2-bbbb-7c3d-8e4f-5a6b7c8d9e02" } as const;
  const QUEUE_WAITER = { queue: "tasks", jobId: STEP_OUTPUT.taskId };

  it("writes stepOutput unchanged beside the waiter on the done message and the instance output", async () => {
    serve(200, head("png"));
    const wf = workflowEnv();
    const { params, storageKey } = paramsFor({}, { waiter: QUEUE_WAITER, stepOutput: STEP_OUTPUT });

    const output = await runFetch(wf.env, eventFor(params, await expectedInstanceId("ft", storageKey)), new FakeStep() as never);

    expect(messages()[0]?.body).toMatchObject({ kind: "fetch_finished", status: "done", waiter: QUEUE_WAITER, stepOutput: STEP_OUTPUT });
    expect(output).toEqual(messages()[0]?.body);
  });

  it("writes stepOutput on a refused message too, so the step can be failed", async () => {
    serve(404, new Uint8Array());
    const wf = workflowEnv();
    const { params, storageKey } = paramsFor({}, { waiter: QUEUE_WAITER, stepOutput: { ...STEP_OUTPUT, kind: "staged" } });

    const output = await runFetch(wf.env, eventFor(params, await expectedInstanceId("ft", storageKey)), new FakeStep() as never);

    expect(output).toMatchObject({ status: "refused", reason: "source_unreachable", stepOutput: { ...STEP_OUTPUT, kind: "staged" } });
  });

  it("writes no stepOutput for a pull that names none", async () => {
    serve(200, head("png"));
    const wf = workflowEnv();
    const { params, storageKey } = paramsFor({}, { waiter: WAITER });

    await runFetch(wf.env, eventFor(params, await expectedInstanceId("ft", storageKey)), new FakeStep() as never);

    expect(messages()[0]?.body).not.toHaveProperty("stepOutput");
  });

  it("asks for the picture rolled when the pull does, and fails when it was not", async () => {
    serve(200, head("png"));
    const wf = workflowEnv();
    const { params, storageKey } = paramsFor({}, { waiter: QUEUE_WAITER, stepOutput: STEP_OUTPUT, limits: { uprightJpegQuality: 90, uprightMaxBytes: 1024 }, rollHalfWidth: true });

    const output = await runFetch(wf.env, eventFor(params, await expectedInstanceId("ft", storageKey)), new FakeStep() as never);

    expect(output).toMatchObject({ status: "failed", reason: "upright_failed", stepOutput: STEP_OUTPUT });
  });

  it("runs the same steps for a model step's pull, with no pk_ for the video it stores", async () => {
    serve(200, head("png"));
    const wf = workflowEnv();
    const { params, storageKey } = paramsFor({}, { waiter: QUEUE_WAITER, stepOutput: STEP_OUTPUT });
    const step = new FakeStep();

    await runFetch(wf.env, eventFor(params, await expectedInstanceId("ft", storageKey)), step as never);

    expect(step.names()).toEqual(["fetch", "finish", "measure", "announce"]);
  });
});

describe("a link that cannot be stored is refused with the reason the route used to answer", () => {
  it("ends refused, source_unreachable, when the source answers an error (was 502)", async () => {
    serve(404, new Uint8Array());
    const wf = workflowEnv();
    const { params, storageKey } = paramsFor({}, { waiter: WAITER });
    const step = new FakeStep();

    const output = await runFetch(wf.env, eventFor(params, await expectedInstanceId("ft", storageKey)), step as never);

    expect(step.call("fetch")?.thrown[0]).toBeInstanceOf(NonRetryableError);
    expect(step.call("fetch")?.attempts).toBe(1);
    expect(messages().map((m) => m.body)).toEqual([output]);
    expect(output).toMatchObject({
      kind: "fetch_finished",
      waiter: WAITER,
      status: "refused",
      reason: "source_unreachable",
    });
    expect(await env.BUCKET.head(storageKey)).toBeNull();
  });

  it("ends refused, source_unreachable, when the source cannot be reached", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Network connection lost"));
    const wf = workflowEnv();
    const { params, storageKey } = paramsFor();

    const output = await runFetch(wf.env, eventFor(params, await expectedInstanceId("ft", storageKey)), new FakeStep() as never);

    expect(output).toMatchObject({ status: "refused", reason: "source_unreachable" });
  });

  it("ends refused, unsupported_type, for a source of a kind we do not take (was 415)", async () => {
    serve(200, head("png"), { "content-type": "text/html" });
    const wf = workflowEnv();
    const { params, storageKey } = paramsFor({ contentType: "application/octet-stream", typeFromSource: true });
    const step = new FakeStep();

    const output = await runFetch(wf.env, eventFor(params, await expectedInstanceId("ft", storageKey)), step as never);

    expect(step.call("fetch")?.thrown[0]).toBeInstanceOf(NonRetryableError);
    expect(output).toMatchObject({ kind: "fetch_finished", status: "refused", reason: "unsupported_type" });
  });

  it("ends refused, over_cap, for a source past what the ticket allows (was 413)", async () => {
    const big = new Uint8Array(PART_SIZE * 2 + 16);
    big.set(head("png"), 0);
    serve(200, big);
    const wf = workflowEnv();
    const { params, storageKey } = paramsFor({ totalParts: 2 });
    const step = new FakeStep();

    const output = await runFetch(wf.env, eventFor(params, await expectedInstanceId("ft", storageKey)), step as never);

    expect(step.call("fetch")?.thrown[0]).toBeInstanceOf(NonRetryableError);
    expect(output).toMatchObject({ kind: "fetch_finished", status: "refused", reason: "over_cap" });
    expect(await env.BUCKET.head(storageKey)).toBeNull();
  });

  it("does not run finish or start pk_ after a refusal", async () => {
    serve(404, new Uint8Array());
    const wf = workflowEnv();
    const { params, storageKey } = paramsFor();
    const step = new FakeStep();

    await runFetch(wf.env, eventFor(params, await expectedInstanceId("ft", storageKey)), step as never);

    expect(step.names()).toEqual(["fetch", "announce"]);
    expect(wf.peaks.created).toEqual([]);
  });
});
