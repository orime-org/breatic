// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * `registerMeasured` logs a refusal at the level of whose fault it is: the
 * sender's own refusal is a warning, a failure on our side an error. A cover
 * that registered for a project archived before it landed is written down at
 * info level (`upload_cover_not_landed_archived`, breatic#1532 design 4.6a):
 * the upload stands, the project keeps its old cover, and this line is the
 * only account of why.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  settleMeasuredUpload: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@breatic/core", () => ({
  logger: { info: h.info, warn: h.warn, error: h.error, debug: vi.fn() },
}));
vi.mock("@breatic/domain", async () => ({
  settleMeasuredUpload: h.settleMeasuredUpload,
  // The real judgement of whose fault a reason is.
  urlIngestFailureLevel: (await import("@domain/asset/user-source.js")).urlIngestFailureLevel,
}));
vi.mock("@worker/handlers/side-effects.js", () => ({ noteSideEffects: vi.fn() }));

const { registerMeasured } = await import("@worker/completions/register-measured.js");

const KEY = "image/2026-11-19/1_00000000-0000-4000-8000-000000000001.png";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("registerMeasured logs a refusal", () => {
  it.each([
    ["source_unreachable", "warn"],
    ["store_failed", "error"],
  ] as const)("with reason %s at %s", async (reason, level) => {
    h.settleMeasuredUpload.mockResolvedValue({ outcome: { status: "voided" }, refused: { reason } });

    await registerMeasured({ storageKey: KEY, status: "refused", reason }, { instanceId: "ft_1" });

    expect(h[level]).toHaveBeenCalledExactlyOnceWith(
      { key: KEY, instanceId: "ft_1", reason, contentType: undefined },
      "upload_refused",
    );
    expect(h.info).not.toHaveBeenCalled();
    expect(h[level === "warn" ? "error" : "warn"]).not.toHaveBeenCalled();
  });
});

describe("registerMeasured logs a cover that did not land", () => {
  it("at info, when its project was archived before it registered", async () => {
    h.settleMeasuredUpload.mockResolvedValue({ outcome: { status: "registered", pictureNotLanded: "archived" } });

    await registerMeasured({ storageKey: KEY, status: "done" }, { instanceId: "up_1" });

    expect(h.info).toHaveBeenCalledWith(expect.objectContaining({ key: KEY, instanceId: "up_1" }), "upload_cover_not_landed_archived");
    expect(h.warn).not.toHaveBeenCalled();
    expect(h.error).not.toHaveBeenCalled();
  });

  it("not at all, when the cover landed", async () => {
    h.settleMeasuredUpload.mockResolvedValue({ outcome: { status: "registered" } });

    await registerMeasured({ storageKey: KEY, status: "done" }, { instanceId: "up_1" });

    expect(h.info).not.toHaveBeenCalledWith(expect.anything(), "upload_cover_not_landed_archived");
  });
});
