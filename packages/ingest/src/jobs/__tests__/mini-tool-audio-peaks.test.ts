// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A mini-tool's audio output gets its waveform (inner#2072 design 4.5 mini-tool
 * row, 4.6 pk_ row, acceptance 16).
 *
 * When the container writes an output through `r2.local`, the class's
 * `jobObjects` handler stores it, measures the stored bytes and hands the
 * measurement to the job object. Once an audio output is finished that way,
 * a pk_ instance (`pk_` + SHA-256(storage key)[0..40]) is created for it on
 * `PEAKS_WORKFLOW`. Creating pk_ is best effort: a failure is logged at error
 * level and nothing else changes, so the write is still acknowledged and the
 * job object still records the output, and the job ends done.
 *
 * The job object's class cannot be constructed in this pool (containers are
 * not enabled), so its namespace is a stand-in that records `noteWritten`;
 * the handler itself is the class's registered one, and the bytes land in
 * real R2.
 */

import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MiniToolContainerStd1 } from "@ingest/jobs/mini-tool-container.js";
import { mediaObjectUrl } from "@ingest/media-object-route.js";
import { head } from "../../__tests__/helpers/encoder-heads.js";
import { expectedInstanceId, fakeWorkflow, type FakeWorkflow } from "../../workflows/__tests__/helpers/fake-workflow.js";

/** The handler signature `@cloudflare/containers` calls. */
type Handler = (request: Request, env: unknown, ctx: { params: unknown; className: string; containerId: string }) => Promise<Response>;

const CONTAINER_ID = "mini-tool-object-1";
const SOURCE = "audio/2026-11-19/source.mp3";

let seq = 0;

/** What reached the stand-in job object. */
interface JobObjectSeen {
  namespace: unknown;
  noted: { key: string; written: Record<string, unknown> }[];
}

/**
 * A stand-in for the `MINI_TOOL_STD1` namespace.
 * @returns It and what reached its object.
 */
function jobObjects(): JobObjectSeen {
  const seen: JobObjectSeen = { namespace: null, noted: [] };
  seen.namespace = {
    idFromString: (id: string): string => id,
    get: () => ({
      noteWritten: (key: string, written: Record<string, unknown>): Promise<void> => {
        seen.noted.push({ key, written });
        return Promise.resolve();
      },
    }),
  };
  return seen;
}

/**
 * Write one output through the class's own `jobObjects` handler.
 * @param key - The output's key.
 * @param contentType - The type the job opened it for.
 * @param bytes - What the container writes.
 * @param peaks - The stand-in PEAKS_WORKFLOW.
 * @param job - The stand-in job object namespace.
 * @returns The handler's answer.
 */
async function write(
  key: string,
  contentType: string,
  bytes: Uint8Array,
  peaks: FakeWorkflow,
  job: JobObjectSeen,
): Promise<Response> {
  const handlers = (MiniToolContainerStd1 as unknown as { outboundHandlers: Record<string, Handler> }).outboundHandlers;
  const handler = handlers.jobObjects;
  if (handler === undefined) throw new Error("no jobObjects handler registered");
  return handler(
    new Request(mediaObjectUrl(key), { method: "PUT", body: bytes }),
    { ...env, MINI_TOOL_STD1: job.namespace, PEAKS_WORKFLOW: peaks.binding },
    { params: { reads: [SOURCE], writes: { [key]: contentType }, budgetMs: 7_200_000 }, className: "MiniToolContainerStd1", containerId: CONTAINER_ID },
  );
}

/**
 * An output key nothing else uses.
 * @param ext - Its extension.
 * @returns The key.
 */
function outputKey(ext: string): string {
  return `audio/2026-11-19/${seq++}_${crypto.randomUUID()}_out.${ext}`;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a mini-tool audio output", () => {
  it("creates pk_ for the output once it is stored", async () => {
    const peaks = fakeWorkflow();
    const job = jobObjects();
    const key = outputKey("mp3");

    const response = await write(key, "audio/mpeg", head("mp3"), peaks, job);

    expect(response.status).toBe(200);
    expect(peaks.created.map((c) => c.id)).toEqual([await expectedInstanceId("pk", key)]);
    expect(peaks.created[0]?.params).toMatchObject({ storageKey: key, budgetMs: 7_200_000 });
  });

  it("logs a pk_ that cannot be created at error level, and still acknowledges the write and records the output", async () => {
    const peaks = fakeWorkflow();
    const binding = peaks.binding as { create: unknown; createBatch: unknown };
    binding.create = () => Promise.reject(new Error("Workflows unavailable"));
    binding.createBatch = () => Promise.reject(new Error("Workflows unavailable"));
    const job = jobObjects();
    const key = outputKey("mp3");
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await write(key, "audio/mpeg", head("mp3"), peaks, job);

    expect(response.status).toBe(200);
    expect(job.noted.map((n) => n.key)).toEqual([key]);
    const aboutPeaks = logged.mock.calls.filter((call) => /peak/i.test(JSON.stringify(call)) && JSON.stringify(call).includes(key));
    expect(aboutPeaks.length).toBeGreaterThan(0);
  });

  it("treats a pk_ that already exists as created and logs nothing about it", async () => {
    const peaks = fakeWorkflow();
    const job = jobObjects();
    const key = outputKey("mp3");
    peaks.seed(await expectedInstanceId("pk", key), { status: "complete" });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await write(key, "audio/mpeg", head("mp3"), peaks, job);

    expect(response.status).toBe(200);
    expect(peaks.created.map((c) => c.id)).toEqual([await expectedInstanceId("pk", key)]);
    expect(logged.mock.calls.filter((call) => /peak/i.test(JSON.stringify(call)))).toEqual([]);
  });
});
