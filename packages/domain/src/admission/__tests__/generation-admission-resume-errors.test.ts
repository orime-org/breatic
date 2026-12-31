// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A resume that cannot announce every waiting read still succeeds, and hands back the first failure so the caller can
 * log why (inner#2522).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ list: vi.fn(), publish: vi.fn() }));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  generationAdmissionRepo: {
    resume: async () => ({ paused: false, resumedAt: new Date(), resumedBy: "release-test", wasPaused: true }),
  },
  listChatAwaitingReads: h.list,
  publishChatAwaitingRead: h.publish,
}));

import { resume } from "@domain/admission/generation-admission-control.js";

const read = (conversationId: string): { userId: string; projectId: string; conversationId: string } =>
  ({ userId: "u", projectId: "p", conversationId });

beforeEach(() => { vi.clearAllMocks(); });

describe("resume when announcing waiting reads fails", () => {
  it("answers null unannounced reads and the listing's error when the reads cannot be listed", async () => {
    const broken = new Error("NOPERM");
    h.list.mockRejectedValue(broken);
    expect(await resume("release-test")).toMatchObject({ wasPaused: true, announcedReads: 0, unannouncedReads: null, announceError: broken });
  });

  it("counts what went out and hands back the first failed announcement", async () => {
    const broken = new Error("publish failed");
    h.list.mockResolvedValue([read("a"), read("b"), read("c")]);
    h.publish.mockResolvedValueOnce(undefined).mockRejectedValueOnce(broken).mockResolvedValueOnce(undefined);
    expect(await resume("release-test")).toMatchObject({ announcedReads: 2, unannouncedReads: 1, announceError: broken });
  });

  it("carries no error when every announcement went out", async () => {
    h.list.mockResolvedValue([read("a")]);
    h.publish.mockResolvedValue(undefined);
    const answer = await resume("release-test");
    expect(answer).toMatchObject({ announcedReads: 1, unannouncedReads: 0 });
    expect(answer).not.toHaveProperty("announceError");
  });
});
