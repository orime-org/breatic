// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Registration exactly once through the pull loop's router (inner#2072
 * design 1 items 7 and 12, F1, F5).
 *
 * The outbox redelivers a message until it is acknowledged: a retried one at
 * once, an unacknowledged lease after it expires. Whatever order duplicated
 * upload-finished and media-info messages for several uploads arrive in, and
 * whichever registrations fail before or after the ledger commits, every
 * upload is registered exactly once, every media-info message's numbers reach
 * registration, and no message is acknowledged on a delivery whose
 * registration threw.
 */

import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";

const h = vi.hoisted(() => ({ settleMeasuredUpload: vi.fn() }));

vi.mock("@breatic/core", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  env: { INGEST_BASE_URL: "https://ingest.example", INGEST_SHARED_SECRET: "secret" },
  getWorkerConfig: () => ({
    poll_interval: 3_000,
    completion_pull: {
      wait_ms: 20_000,
      batch_size: 10,
      visibility_timeout_ms: 60_000,
      wake_retry_delay_ms: 1_000,
      error_backoff_ms: 5_000,
    },
  }),
}));
vi.mock("@breatic/domain", async () => ({
  // The real mapping, so a message reaches registration as production reads it.
  measuredFromMessage: (await import("@domain/asset/measured-message.js")).measuredFromMessage,
  uploadFinishService: { settleMeasuredUpload: h.settleMeasuredUpload },
  settleMeasuredUpload: h.settleMeasuredUpload,
  INGEST_SIDE_EFFECT_EVENTS: {},
  urlIngestFailureLevel: () => "info",
}));

const { routeCompletion } = await import("@worker/completions/route-completion.js");

const KEYS = [
  "image/2026-11-19/1_00000000-0000-4000-8000-000000000001.png",
  "image/2026-11-19/1_00000000-0000-4000-8000-000000000002.png",
  "audio/2026-11-19/1_00000000-0000-4000-8000-000000000003.mp3",
];
const MEDIA = { width: 640, height: 480, durationSeconds: null };

/**
 * The completion message one up_ instance writes.
 * @param key - The upload's storage key.
 * @param media - Whether it is the media-info message.
 * @returns The message body.
 */
function message(key: string, media: boolean): Record<string, unknown> {
  const report = { storageKey: key, sha256: "a".repeat(64), sizeBytes: 10, contentType: "image/png" };
  return {
    kind: media ? "upload_media" : "upload_finished",
    objectId: key,
    source: `up_${createHash("sha256").update(key, "utf8").digest("hex").slice(0, 40)}`,
    status: "done",
    report,
    ...(media && { media: MEDIA }),
  };
}

beforeEach(() => {
  h.settleMeasuredUpload.mockReset();
});

describe("routeCompletion under redelivery", () => {
  it("registers every upload once and never acknowledges a delivery whose registration threw", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            key: fc.constantFrom(...KEYS),
            media: fc.boolean(),
            copies: fc.integer({ min: 1, max: 3 }),
          }),
          { minLength: 1, maxLength: 8 },
        ),
        fc.array(fc.constantFrom("none", "before", "after"), { minLength: 0, maxLength: 30 }),
        fc.integer({ min: 0, max: 1_000 }),
        async (written, failures, seed) => {
          // The ledger as `applyIngestReport` keeps it: one registration per key.
          const registrations = new Map<string, number>();
          const mediaSeen = new Set<string>();
          let call = 0;
          const outcomes: ("ok" | "threw")[] = [];
          h.settleMeasuredUpload.mockReset().mockImplementation(async (input: {
            storageKey: string;
            media?: unknown;
          }) => {
            const fail = failures[call++] ?? "none";
            outcomes.push(fail === "none" ? "ok" : "threw");
            if (fail === "before") throw new Error("db down");
            if (!registrations.has(input.storageKey)) registrations.set(input.storageKey, 1);
            if (input.media !== undefined) mediaSeen.add(input.storageKey);
            if (fail === "after") throw new Error("publish failed after commit");
            return { outcome: { status: "registered" } };
          });

          // The outbox: every copy pending, delivered in a shuffled order.
          const pending: { body: Record<string, unknown>; acked: boolean }[] = [];
          for (const w of written) {
            for (let i = 0; i < w.copies; i++) pending.push({ body: message(w.key, w.media), acked: false });
          }
          let order = seed;
          let rounds = 0;
          while (pending.some((p) => !p.acked) && rounds++ < 200) {
            const open = pending.filter((p) => !p.acked);
            order = (order * 1_103_515_245 + 12_345) % 2_147_483_648;
            const next = open[order % open.length]!;
            const before = outcomes.length;
            const decision = await routeCompletion(next.body, { getJob: vi.fn(async () => undefined), enqueueSettlement: vi.fn() });
            const threw = outcomes.slice(before).includes("threw");
            if (threw) expect(decision).toEqual({ ack: false, delayMs: 5_000 });
            if (decision.ack) next.acked = true;
          }

          expect(pending.every((p) => p.acked)).toBe(true);
          for (const key of new Set(written.map((w) => w.key))) {
            expect(registrations.get(key)).toBe(1);
          }
          const wantMedia = new Set(written.filter((w) => w.media).map((w) => w.key));
          expect(mediaSeen).toEqual(wantMedia);
        },
      ),
      { numRuns: 100 },
    );
  });
});
