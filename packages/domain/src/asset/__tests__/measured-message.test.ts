// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * `measuredFromMessage` (inner#2072 design 4.2): a completion message, as the
 * message schema parsed it, read as an upload's conclusion.
 */

import { describe, expect, it } from "vitest";
import { completionMessageSchema } from "@breatic/shared";

import { measuredFromMessage } from "@domain/asset/measured-message.js";

const KEY = "image/2026-11-19/1_00000000-0000-4000-8000-000000000001.png";

const REPORT = { storageKey: KEY, sha256: "a".repeat(64), sizeBytes: 1_000, contentType: "image/png" };

const MESSAGE = { kind: "fetch_finished", objectId: KEY, source: "ft_1", status: "done", report: REPORT };

describe("measuredFromMessage", () => {
  it("registers the numbers the schema read, so ones the ledger cannot hold read as none", () => {
    const message = completionMessageSchema.parse({
      ...MESSAGE,
      report: { ...REPORT, width: -5, height: "abc", durationSeconds: 1e12 },
    });

    const measured = measuredFromMessage(message);

    expect(measured.status).toBe("done");
    expect(measured.storageKey).toBe(KEY);
    expect(measured.fromLink).toBe(true);
    expect(measured.report).toMatchObject({ ...REPORT, width: null, height: null, durationSeconds: null });
  });

  it("reads a link's refusal as its reason, with no report", () => {
    const message = completionMessageSchema.parse({
      kind: "fetch_finished",
      objectId: KEY,
      source: "ft_1",
      status: "refused",
      reason: "source_unreachable",
    });

    expect(measuredFromMessage(message)).toStrictEqual({
      storageKey: KEY,
      status: "refused",
      reason: "source_unreachable",
      fromLink: true,
    });
  });

  it("carries the numbers of a media-info message", () => {
    const media = { width: 640, height: 480, durationSeconds: null };
    const message = completionMessageSchema.parse({ ...MESSAGE, kind: "upload_media", source: "up_1", media });

    const measured = measuredFromMessage(message);

    expect(measured.media).toEqual(media);
    expect(measured).not.toHaveProperty("fromLink");
  });

  it("does not mark an upload's message as a link", () => {
    const message = completionMessageSchema.parse({ ...MESSAGE, kind: "upload_finished", source: "up_1" });

    const measured = measuredFromMessage(message);

    expect(measured.status).toBe("done");
    expect(measured).not.toHaveProperty("fromLink");
  });
});
