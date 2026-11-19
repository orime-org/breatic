// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `registerMeasured` logs a refusal at the level of whose fault it is: the
 * sender's own refusal is a warning, a failure on our side an error.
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
