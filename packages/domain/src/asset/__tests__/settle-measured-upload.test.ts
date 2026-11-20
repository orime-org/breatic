// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `settleMeasuredUpload` (breatic#1532 design 4.2): the part of finishing an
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
  completeTransferGrant: vi.fn(),
  fillMediaNumbers: vi.fn(),
  emitNodeFocusImage: vi.fn(),
  emitNodeTaskCounts: vi.fn(),
}));

vi.mock("@domain/asset/ingest-report.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ingestReportModule>()),
  applyIngestReport: h.applyIngestReport,
}));
vi.mock("@domain/asset/upload-grant.repo.js", async (importOriginal) => ({
  ...(await importOriginal<typeof grantRepoModule>()),
  findGrantByKey: h.findGrantByKey,
  completeTransferGrant: h.completeTransferGrant,
}));
vi.mock("@domain/asset/asset.repo.js", async (importOriginal) => ({
  ...(await importOriginal<typeof assetRepoModule>()),
  fillMediaNumbers: h.fillMediaNumbers,
}));
// The focus crop's event (breatic#1532 design 4.6a) goes out beside the counts
// event, through the same module; the stream client is never reached here.
vi.mock("@domain/canvas-node/node-state-events.js", () => ({
  emitNodeTaskCounts: h.emitNodeTaskCounts,
  emitNodeFocusImage: h.emitNodeFocusImage,
}));
vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof coreModule>()),
  getStreamRedis: () => ({ stream: true }),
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
  h.completeTransferGrant.mockReset().mockResolvedValue(true);
  h.fillMediaNumbers.mockReset().mockResolvedValue(true);
  h.emitNodeFocusImage.mockReset().mockResolvedValue(undefined);
  h.emitNodeTaskCounts.mockReset().mockResolvedValue(undefined);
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
    h.findGrantByKey.mockResolvedValue(grant({ assetSource: "transfer" }));

    const result = await settleMeasuredUpload({
      storageKey: KEY,
      status: "done",
      report: { ...REPORT, contentType: TRANSFER_MEDIA_TYPE },
    });

    expect(h.completeTransferGrant).toHaveBeenCalledExactlyOnceWith(KEY);
    expect(h.applyIngestReport).not.toHaveBeenCalled();
    expect(result).toEqual({ outcome: { status: "transferred" } });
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
  it("registers first, then writes the numbers onto the row this upload wrote", async () => {
    h.findGrantByKey.mockResolvedValue(grant({ assetSource: "studio_avatar" }));
    h.applyIngestReport.mockResolvedValue(registered("registered"));

    await settleMeasuredUpload({ storageKey: KEY, status: "done", report: REPORT, media: MEDIA });

    expect(h.applyIngestReport).toHaveBeenCalledExactlyOnceWith({ ...REPORT, outcome: "completed" });
    expect(h.fillMediaNumbers).toHaveBeenCalledExactlyOnceWith("asset-1", MEDIA);
    expect(h.applyIngestReport.mock.invocationCallOrder[0]!).toBeLessThan(
      h.fillMediaNumbers.mock.invocationCallOrder[0]!,
    );
  });

  it("fills the numbers when the upload-finished message registered the row earlier", async () => {
    h.findGrantByKey.mockResolvedValue(
      grant({ assetSource: "project_cover", consumedAt: new Date(), assetId: "asset-1" }),
    );
    h.applyIngestReport.mockResolvedValue(registered("already_registered"));

    await settleMeasuredUpload({ storageKey: KEY, status: "done", report: REPORT, media: MEDIA });

    expect(h.fillMediaNumbers).toHaveBeenCalledExactlyOnceWith("asset-1", MEDIA);
  });

  it("leaves a row the studio already held alone", async () => {
    h.findGrantByKey.mockResolvedValue(grant({ assetSource: "studio_avatar" }));
    h.applyIngestReport.mockResolvedValue(registered("registered", false));

    await settleMeasuredUpload({ storageKey: KEY, status: "done", report: REPORT, media: MEDIA });

    expect(h.fillMediaNumbers).not.toHaveBeenCalled();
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
          h.fillMediaNumbers.mockReset().mockImplementation(async (_id: string, numbers: unknown) => {
            if (ledger.numbers !== null) return false;
            ledger.numbers = numbers;
            ledger.fills += 1;
            return true;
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

// breatic#1532 design 4.6a, F12: a focus crop's grant carries where the crop
// lands; once the grant is registered (first time, replayed, or deduplicated
// at finish) the crop is published for collab to append to its node's pool.
describe("settleMeasuredUpload publishes a registered focus crop", () => {
  const PROJECT = "11111111-1111-4111-8111-111111111111";
  const SPACE = "44444444-4444-4444-8444-444444444444";
  const NODE = "33333333-3333-4333-8333-333333333333";
  const FOCUS = "55555555-5555-4555-8555-555555555555";
  const DOC = `project-${PROJECT}/canvas-${SPACE}`;

  /** Where the crop lands, as the ticket stored it on the grant. */
  const LANDING = { kind: "focus_crop", nodeId: NODE, focusId: FOCUS, name: "Image Node 26", width: 640, height: 360 };

  /** The crop as collab appends it: the landing, pointed at the registered row. */
  const IMAGE = { id: FOCUS, url: "https://cdn.example/a.png", name: "Image Node 26", width: 640, height: 360 };

  /**
   * A focus crop's grant: in a project's canvas Space, on no node.
   * @param over - Fields to change.
   * @returns The grant.
   */
  function focusGrant(over: Record<string, unknown> = {}): Record<string, unknown> {
    return grant({ projectId: PROJECT, spaceId: SPACE, nodeId: null, derived: true, landing: LANDING, ...over });
  }

  it.each([
    ["the first registration", registered("registered")],
    ["a replay of a registered upload", registered("already_registered")],
    ["a finish that found the studio already held the bytes", registered("registered", false)],
  ])("publishes the crop to its node on %s", async (_case, outcome) => {
    h.findGrantByKey.mockResolvedValue(focusGrant());
    h.applyIngestReport.mockResolvedValue(outcome);

    await settleMeasuredUpload({ storageKey: KEY, status: "done", report: REPORT });

    expect(h.emitNodeFocusImage).toHaveBeenCalledExactlyOnceWith(expect.anything(), DOC, NODE, IMAGE);
    expect(h.applyIngestReport.mock.invocationCallOrder[0]!).toBeLessThan(
      h.emitNodeFocusImage.mock.invocationCallOrder[0]!,
    );
  });

  it("publishes the crop with the registered row's address, not one built from the ticket's key", async () => {
    h.findGrantByKey.mockResolvedValue(focusGrant());
    h.applyIngestReport.mockResolvedValue({ ...registered("registered", false), fileUrl: "https://cdn.example/held.png" });

    await settleMeasuredUpload({ storageKey: KEY, status: "done", report: REPORT });

    expect(h.emitNodeFocusImage).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      DOC,
      NODE,
      { ...IMAGE, url: "https://cdn.example/held.png" },
    );
  });

  it("publishes nothing for a crop whose grant was voided", async () => {
    h.findGrantByKey.mockResolvedValue(focusGrant());
    h.applyIngestReport.mockResolvedValue({ status: "voided" });

    await settleMeasuredUpload({ storageKey: KEY, status: "refused", reason: "too_large" });

    expect(h.emitNodeFocusImage).not.toHaveBeenCalled();
  });

  it("publishes nothing for a crop whose stored bytes registration turned down", async () => {
    h.findGrantByKey.mockResolvedValue(focusGrant());
    h.applyIngestReport.mockResolvedValue({ status: "rejected", reason: "empty" });

    await settleMeasuredUpload({ storageKey: KEY, status: "done", report: { ...REPORT, sizeBytes: 0 } });

    expect(h.emitNodeFocusImage).not.toHaveBeenCalled();
  });

  it.each([
    ["an ordinary upload", grant({ landing: null })],
    ["a project cover", grant({ assetSource: "project_cover", landing: { kind: "project_cover", projectId: PROJECT, userId: "u-1" } })],
  ])("publishes no crop for %s", async (_case, g) => {
    h.findGrantByKey.mockResolvedValue(g);
    h.applyIngestReport.mockResolvedValue(registered("registered"));

    await settleMeasuredUpload({ storageKey: KEY, status: "done", report: REPORT });

    expect(h.emitNodeFocusImage).not.toHaveBeenCalled();
  });

  it("fails the message when the crop cannot be published, so the pull loop delivers it again", async () => {
    h.findGrantByKey.mockResolvedValue(focusGrant());
    h.applyIngestReport.mockResolvedValue(registered("registered"));
    h.emitNodeFocusImage.mockRejectedValueOnce(new Error("stream down"));

    await expect(settleMeasuredUpload({ storageKey: KEY, status: "done", report: REPORT })).rejects.toThrow("stream down");
  });

  it("publishes the crop on every delivery until one is acknowledged, each the same event", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }), async (failures) => {
        let consumed = false;
        h.findGrantByKey.mockReset().mockResolvedValue(focusGrant());
        h.applyIngestReport.mockReset().mockImplementation(async () => {
          const status = consumed ? "already_registered" : "registered";
          consumed = true;
          return registered(status);
        });
        h.emitNodeFocusImage.mockReset();
        for (const fail of failures) {
          if (fail) h.emitNodeFocusImage.mockRejectedValueOnce(new Error("stream down"));
          else h.emitNodeFocusImage.mockResolvedValueOnce(undefined);
        }

        let acknowledged = false;
        for (let i = 0; i < failures.length && !acknowledged; i++) {
          acknowledged = await settleMeasuredUpload({ storageKey: KEY, status: "done", report: REPORT }).then(
            () => true,
            () => false,
          );
        }

        for (const call of h.emitNodeFocusImage.mock.calls) {
          expect(call.slice(1)).toEqual([DOC, NODE, IMAGE]);
        }
        expect(acknowledged).toBe(failures.includes(false));
      }),
      { numRuns: 50 },
    );
  });
});
