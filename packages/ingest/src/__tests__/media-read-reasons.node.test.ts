// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Why a media read was refused (inner#2379 design 5, acceptance 6).
 *
 * `@cloudflare/containers` (0.3.7, `container.js:874-975`) answers in the
 * container's place with fixed texts when it could not start one, had none to
 * give or lost it; our own container answers 500 with the error's text. Each
 * reaches the log and Sentry under its own reason, with the answer's text.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { reportFailuresTo } from "@ingest/error-monitoring.js";
import { readMediaAtEdge, type MediaEnv } from "@ingest/media-read.js";

const KEY = "video/2026-12-22/1_reasons.mp4";

/**
 * Read once through a container that gives this answer.
 * @param answer - The answer.
 * @returns What the read answered and what was logged.
 */
async function readAnswered(answer: () => Response): Promise<{ missed: string | undefined; answered: boolean; logged: unknown[][] }> {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const read = await readMediaAtEdge(
    {
      BUCKET: undefined as unknown as R2Bucket,
      COMPLETIONS: undefined as unknown as MediaEnv["COMPLETIONS"],
      MEDIA: {
        idFromName: (name: string) => name,
        get: () => ({ setOutboundByHost: () => Promise.resolve(), fetch: () => Promise.resolve(answer()) }),
      } as unknown as MediaEnv["MEDIA"],
    },
    { storageKey: KEY, contentType: "video/mp4", wantCover: false, deadlineAt: Date.now() + 60_000 },
  );
  return { missed: read.missed, answered: read.answered, logged: errors.mock.calls };
}

afterEach(() => vi.restoreAllMocks());

describe("a refused media read names its reason", () => {
  it.each([
    ["not_started", 500, "Failed to start container: The container is not running"],
    ["no_instance", 503, "There is no Container instance available at this time."],
    ["no_instance", 429, "Too many container starts"],
    ["disconnected", 500, "Container suddenly disconnected, try again"],
    ["disconnected", 500, "Error proxying request to container: The operation was aborted"],
    ["container_error", 500, "The stream read failed: the source stopped at 512 of 2048 bytes"],
    ["other", 400, ""],
  ])("%s for %i %s", async (reason, status, detail) => {
    const { missed, answered, logged } = await readAnswered(() => new Response(detail, { status }));

    expect(answered).toBe(false);
    expect(missed).toBe("refused");
    expect(logged).toEqual([["ingest_media_read_refused", expect.objectContaining({ storageKey: KEY, status, reason, detail })]]);
  });

  it("reaches Sentry as an issue of its own for each reason, and an event each time", async () => {
    const sent: Array<{ message: string; fingerprint: string[] | undefined }> = [];
    reportFailuresTo({
      captureException: () => {},
      captureMessage: (message: string, hint: { fingerprint?: string[] }) => { sent.push({ message, fingerprint: hint.fingerprint }); },
    });

    await readAnswered(() => new Response("There is no Container instance available at this time.", { status: 503 }));
    await readAnswered(() => new Response("Container suddenly disconnected, try again", { status: 500 }));

    expect(sent).toEqual([
      { message: `ingest_media_read_refused no_instance ${KEY}`, fingerprint: ["ingest_media_read_refused", "no_instance"] },
      { message: `ingest_media_read_refused disconnected ${KEY}`, fingerprint: ["ingest_media_read_refused", "disconnected"] },
    ]);
  });

  it("keeps the first 500 characters of a long answer", async () => {
    const { logged } = await readAnswered(() => new Response("x".repeat(2_000), { status: 500 }));
    expect(logged[0]?.[1]).toMatchObject({ detail: "x".repeat(500) });
  });

  it("counts an answer cut off in the middle as a container that disconnected", async () => {
    const { missed, answered, logged } = await readAnswered(
      () => new Response("--b\r\nContent-Dispos", { status: 200, headers: { "content-type": "multipart/form-data; boundary=b" } }),
    );

    expect(answered).toBe(false);
    expect(missed).toBe("refused");
    expect(logged).toEqual([["ingest_media_read_refused", expect.objectContaining({ status: 200, reason: "disconnected" })]]);
  });
});
