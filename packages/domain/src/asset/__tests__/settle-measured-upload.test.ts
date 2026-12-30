// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * `settleMeasuredUpload` (inner#2072 design 4.2): the part of finishing an
 * upload that comes after the bytes were measured, shared by every lane that
 * learns a measurement from a completion message or an instance's `output`.
 *
 * It checks the stored type against the grant's purpose, settles a transfer,
 * registers through `applyIngestReport`, voids the grant for a refusal under
 * its reason, and for a media-info message fills the asset row's numbers after
 * registering. It never asks the ingest Worker for anything: the measurement
 * is in hand.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type * as ingestReportModule from "@domain/asset/ingest-report.service.js";
import type * as grantRepoModule from "@domain/asset/upload-grant.repo.js";
import type * as assetRepoModule from "@domain/asset/asset.repo.js";
import type * as coreModule from "@breatic/core";

const KEY = "image/2026-11-19/1_00000000-0000-4000-8000-000000000001.png";

const h = vi.hoisted(() => ({
  applyIngestReport: vi.fn(),
  findGrantByKey: vi.fn(),
  completeUnfiledGrant: vi.fn(),
  findLiveById: vi.fn(),
  applyMediaRead: vi.fn(),
  emitNodeTaskCounts: vi.fn(),
  publishUploadEnded: vi.fn(),
}));

vi.mock("@domain/asset/ingest-report.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ingestReportModule>()),
  applyIngestReport: h.applyIngestReport,
}));
vi.mock("@domain/asset/upload-grant.repo.js", async (importOriginal) => ({
  ...(await importOriginal<typeof grantRepoModule>()),
  findGrantByKey: h.findGrantByKey,
  completeUnfiledGrant: h.completeUnfiledGrant,
}));
vi.mock("@domain/asset/asset.repo.js", async (importOriginal) => ({
  ...(await importOriginal<typeof assetRepoModule>()),
  findLiveById: h.findLiveById,
}));
vi.mock("@domain/asset/media-read-fill.service.js", () => ({ applyMediaRead: h.applyMediaRead }));
// The node's counts event goes out through this module; the stream client is
// never reached here.
vi.mock("@domain/canvas-node/node-state-events.js", () => ({
  emitNodeTaskCounts: h.emitNodeTaskCounts,
}));
vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof coreModule>()),
  getStreamRedis: () => ({ stream: true }),
  publishUploadEnded: h.publishUploadEnded,
}));

const { settleMeasuredUpload } = await import("@domain/asset/upload-finish.service.js");
const { TRANSFER_MEDIA_TYPE } = await import("@breatic/shared");

/** The storage report an `upload_finished` message carries. */
const REPORT = {
  storageKey: KEY,
  sha256: "a".repeat(64),
  sizeBytes: 1_000,
  contentType: "image/png",
  width: null,
  height: null,
};

/** The numbers an `upload_media` message carries. */
const MEDIA = { width: 640, height: 480, durationSeconds: null };

/**
 * A grant row for the upload.
 * @param over - Fields to change.
 * @returns The grant.
 */
function grant(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "grant-1",
    storageKey: KEY,
    declaredSize: 2_000,
    consumedAt: null,
    voidedAt: null,
    assetId: null,
    assetSource: null,
    ...over,
  };
}

/**
 * What registration answers for a row this upload wrote.
 * @param status - Registered now, or found registered.
 * @param ownRow - Whether the row is this upload's own.
 * @returns The outcome.
 */
function registered(status: "registered" | "already_registered", ownRow = true): Record<string, unknown> {
  return {
    status,
    assetId: "asset-1",
    fileUrl: "https://cdn.example/a.png",
    kind: "image",
    coverUrl: null,
    ownRow,
    width: null,
    height: null,
    durationSeconds: null,
    mimeType: "image/png",
    sizeBytes: 1_000,
  };
}

beforeEach(() => {
  h.applyIngestReport.mockReset();
  h.findGrantByKey.mockReset().mockResolvedValue(grant());
  h.completeUnfiledGrant.mockReset().mockResolvedValue(true);
  h.findLiveById.mockReset().mockResolvedValue({ id: "asset-1", storageKey: KEY });
  h.applyMediaRead.mockReset().mockResolvedValue(undefined);
  h.emitNodeTaskCounts.mockReset().mockResolvedValue(undefined);
  h.publishUploadEnded.mockReset().mockResolvedValue(undefined);
});

describe("settleMeasuredUpload registers what the Worker measured", () => {
  it("registers a done report as a completed upload", async () => {
    h.applyIngestReport.mockResolvedValue(registered("registered"));

    const result = await settleMeasuredUpload({ storageKey: KEY, status: "done", report: REPORT });

    expect(h.applyIngestReport).toHaveBeenCalledExactlyOnceWith({ ...REPORT, outcome: "completed" });
    expect(result).toEqual({ outcome: registered("registered") });
  });

  it("refuses an avatar whose stored bytes are not a picture before any row is written", async () => {
    h.findGrantByKey.mockResolvedValue(grant({ assetSource: "studio_avatar" }));
    h.applyIngestReport.mockResolvedValue({ status: "voided" });

    const result = await settleMeasuredUpload({
      storageKey: KEY,
      status: "done",
      report: { ...REPORT, contentType: "video/mp4" },
    });

    expect(h.applyIngestReport).toHaveBeenCalledExactlyOnceWith({
      storageKey: KEY,
      outcome: "aborted",
      reason: "unsupported_type",
    });
    expect(result.refused).toEqual({ reason: "unsupported_type", contentType: "video/mp4" });
  });

  it("settles a transfer upload without writing an asset row", async () => {
    h.findGrantByKey.mockResolvedValue(grant({ assetSource: "transfer", userId: "user-1" }));

    const result = await settleMeasuredUpload({
      storageKey: KEY,
      status: "done",
      report: { ...REPORT, contentType: TRANSFER_MEDIA_TYPE },
    });

    expect(h.completeUnfiledGrant).toHaveBeenCalledExactlyOnceWith(KEY);
    expect(h.applyIngestReport).not.toHaveBeenCalled();
    expect(h.publishUploadEnded).toHaveBeenCalledOnce();
    expect(h.publishUploadEnded.mock.calls[0]?.[0]).toBe("user-1");
    expect(result).toEqual({ outcome: { status: "transferred" } });
  });
});

// inner#1696: the first of a panorama's two pictures only feeds the second call, so it never becomes an asset.
describe("settleMeasuredUpload settles an intermediate picture", () => {
  const ROLLED = { ...REPORT, upright: { storageKey: KEY.replace(".png", "_upright.png"), sizeBytes: 900, width: 2688, height: 1344 } };

  it("completes its grant with no asset row and tells nobody", async () => {
    h.findGrantByKey.mockResolvedValue(grant({ assetSource: "intermediate", userId: "user-1" }));

    const result = await settleMeasuredUpload({ storageKey: KEY, status: "done", report: ROLLED, fromLink: true });

    expect(h.completeUnfiledGrant).toHaveBeenCalledExactlyOnceWith(KEY);
    expect(h.applyIngestReport).not.toHaveBeenCalled();
    expect(h.publishUploadEnded).not.toHaveBeenCalled();
    expect(result).toEqual({ outcome: { status: "transferred" } });
  });

  it.each([["none", undefined], ["null", null]])("refuses one whose report names no turned copy (%s), which would hand the next call an unturned picture", async (_label, upright) => {
    h.findGrantByKey.mockResolvedValue(grant({ assetSource: "intermediate" }));
    h.applyIngestReport.mockResolvedValue({ status: "voided" });

    const result = await settleMeasuredUpload({ storageKey: KEY, status: "done", report: { ...REPORT, ...(upright === null && { upright }) } });

    expect(h.completeUnfiledGrant).not.toHaveBeenCalled();
    expect(h.applyIngestReport).toHaveBeenCalledExactlyOnceWith({ storageKey: KEY, outcome: "aborted", reason: "upright_failed" });
    expect(result.refused).toEqual({ reason: "upright_failed" });
  });

  it("answers stale for one voided first, whose ending stands", async () => {
    h.findGrantByKey.mockResolvedValue(grant({ assetSource: "intermediate" }));
    h.completeUnfiledGrant.mockResolvedValue(false);

    expect(await settleMeasuredUpload({ storageKey: KEY, status: "done", report: ROLLED })).toEqual({ outcome: { status: "stale" } });
  });
});

describe("settleMeasuredUpload holds a pulled link to a type a node can hold", () => {
  it.each(["application/octet-stream", "text/html"])("refuses a link's done report of %s and registers nothing", async (contentType) => {
    h.applyIngestReport.mockResolvedValue({ status: "voided" });

    const result = await settleMeasuredUpload({
      storageKey: KEY,
      status: "done",
      report: { ...REPORT, contentType },
      fromLink: true,
    });

    expect(h.applyIngestReport).toHaveBeenCalledExactlyOnceWith({
      storageKey: KEY,
      outcome: "aborted",
      reason: "type_not_reported",
    });
    expect(result.refused).toEqual({ reason: "type_not_reported", contentType });
  });

  it("registers a link's other spelling of an uploadable type under its canonical name", async () => {
    h.applyIngestReport.mockResolvedValue(registered("registered"));

    await settleMeasuredUpload({
      storageKey: KEY,
      status: "done",
      report: { ...REPORT, contentType: "image/x-png" },
      fromLink: true,
    });

    expect(h.applyIngestReport).toHaveBeenCalledExactlyOnceWith({ ...REPORT, contentType: "image/png", outcome: "completed" });
  });
});

// inner#2072 design 4.7: a model run's link output is pulled by an ft_ instance whose ticket declares the output's type
// (OUTPUT_CONTENT_TYPES, a 3D model's `model/gltf-binary`) and does not take it off the source, so its
// `fetch_finished` message registers under that declared type, as main's `transferUrlToStorage` did; the user-link
// check `storedTypeOf` belongs to links nobody here has seen into.
describe("settleMeasuredUpload registers a model run's pulled output under the type its ticket declared", () => {
  it("registers an AI grant's fetched 3D model as reported, not refusing it as a type a user link may not be", async () => {
    const contentType = "model/gltf-binary";
    h.findGrantByKey.mockResolvedValue(grant({ assetSource: "ai", generationTaskId: "task-1" }));
    h.applyIngestReport.mockResolvedValue(registered("registered"));

    const result = await settleMeasuredUpload({
      storageKey: KEY,
      status: "done",
      report: { ...REPORT, contentType },
      // What `measuredFromMessage` marks every `fetch_finished` message with.
      fromLink: true,
    });

    expect(h.applyIngestReport).toHaveBeenCalledExactlyOnceWith({ ...REPORT, contentType, outcome: "completed" });
    expect(result.refused).toBeUndefined();
  });
});

describe("settleMeasuredUpload registers an upload under the type the Worker reported", () => {
  it.each(["model/gltf-binary", "application/octet-stream"])("registers an upload of %s as reported, refusing nothing", async (contentType) => {
    h.applyIngestReport.mockResolvedValue(registered("registered"));

    const result = await settleMeasuredUpload({ storageKey: KEY, status: "done", report: { ...REPORT, contentType } });

    expect(h.applyIngestReport).toHaveBeenCalledExactlyOnceWith({ ...REPORT, contentType, outcome: "completed" });
    expect(result.refused).toBeUndefined();
  });
});

describe("settleMeasuredUpload voids the grant for a refusal under its reason", () => {
  it.each([
    ["refused", "unsupported_type"],
    ["refused", "too_large"],
    ["failed", "assemble_failed"],
  ] as const)("a %s message with reason %s", async (status, reason) => {
    h.applyIngestReport.mockResolvedValue({ status: "voided" });

    const result = await settleMeasuredUpload({ storageKey: KEY, status, reason });

    expect(h.applyIngestReport).toHaveBeenCalledExactlyOnceWith({ storageKey: KEY, outcome: "aborted", reason });
    expect(result.refused?.reason).toBe(reason);
  });
});

describe("settleMeasuredUpload fills the media numbers a media-info message carries", () => {
  it("registers first, then applies the numbers to the row this upload wrote", async () => {
    h.findGrantByKey.mockResolvedValue(grant({ assetSource: "studio_avatar" }));
    h.applyIngestReport.mockResolvedValue(registered("registered"));

    await settleMeasuredUpload({ storageKey: KEY, status: "done", report: REPORT, media: MEDIA });

    expect(h.applyIngestReport).toHaveBeenCalledExactlyOnceWith({ ...REPORT, outcome: "completed" });
    expect(h.applyMediaRead).toHaveBeenCalledExactlyOnceWith({ storageKey: KEY, contentType: REPORT.contentType, media: MEDIA, cover: null });
    expect(h.applyIngestReport.mock.invocationCallOrder[0]!).toBeLessThan(
      h.applyMediaRead.mock.invocationCallOrder[0]!,
    );
  });

  it("fills the numbers when the upload-finished message registered the row earlier", async () => {
    h.findGrantByKey.mockResolvedValue(
      grant({ assetSource: "project_cover", consumedAt: new Date(), assetId: "asset-1" }),
    );
    h.applyIngestReport.mockResolvedValue(registered("already_registered"));

    await settleMeasuredUpload({ storageKey: KEY, status: "done", report: REPORT, media: MEDIA });

    expect(h.applyMediaRead).toHaveBeenCalledExactlyOnceWith({ storageKey: KEY, contentType: REPORT.contentType, media: MEDIA, cover: null });
  });

  it("applies them under the key of the row the studio already held the bytes as", async () => {
    h.findGrantByKey.mockResolvedValue(grant({ assetSource: "studio_avatar" }));
    h.applyIngestReport.mockResolvedValue(registered("registered", false));
    h.findLiveById.mockResolvedValue({ id: "asset-1", storageKey: "image/standing.png" });

    await settleMeasuredUpload({ storageKey: KEY, status: "done", report: REPORT, media: MEDIA });

    expect(h.applyMediaRead).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ storageKey: "image/standing.png", media: MEDIA }));
  });
});

// Registration exactly once (design 1 item 7, 6 item 7): duplicate and
// reordered upload-finished and media-info messages for one key, with a
// failure injected before or after the ledger write, leave one registration
// and one set of numbers on the row.
describe("settleMeasuredUpload under redelivery", () => {
  it("registers each upload once and fills its numbers once whatever order the messages come in", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            media: fc.boolean(),
            fail: fc.constantFrom("none", "before", "after"),
          }),
          { minLength: 1, maxLength: 12 },
        ),
        async (deliveries) => {
          // The ledger, as the real `applyIngestReport` keeps it per key.
          const ledger = { consumed: false, registrations: 0, numbers: null as unknown, fills: 0 };
          h.findGrantByKey.mockReset().mockImplementation(async () =>
            grant({
              assetSource: "studio_avatar",
              consumedAt: ledger.consumed ? new Date() : null,
              assetId: ledger.consumed ? "asset-1" : null,
            }),
          );
          let failNext: "none" | "before" | "after" = "none";
          h.applyIngestReport.mockReset().mockImplementation(async (report: { outcome: string }) => {
            if (failNext === "before") throw new Error("db down");
            if (report.outcome !== "completed") throw new Error("a duplicate must not void the grant");
            const status = ledger.consumed ? "already_registered" : "registered";
            if (!ledger.consumed) {
              ledger.consumed = true;
              ledger.registrations += 1;
            }
            if (failNext === "after") throw new Error("publish failed after commit");
            return registered(status);
          });
          h.applyMediaRead.mockReset().mockImplementation(async ({ media }: { media: unknown }) => {
            if (ledger.numbers !== null) return;
            ledger.numbers = media;
            ledger.fills += 1;
          });

          // A delivery that threw is delivered again until it is processed.
          const queue = deliveries.map((d) => ({ ...d }));
          const wantsMedia = deliveries.some((d) => d.media);
          let guard = 0;
          while (queue.length > 0 && guard++ < 100) {
            const next = queue.shift()!;
            failNext = next.fail;
            try {
              await settleMeasuredUpload({
                storageKey: KEY,
                status: "done",
                report: REPORT,
                ...(next.media && { media: MEDIA }),
              });
            } catch {
              queue.push({ ...next, fail: "none" });
            }
          }

          expect(ledger.registrations).toBe(1);
          expect(ledger.fills).toBe(wantsMedia ? 1 : 0);
          if (wantsMedia) expect(ledger.numbers).toEqual(MEDIA);
        },
      ),
      { numRuns: 100 },
    );
  });
});
