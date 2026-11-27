// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Cancelling a web-animation execution tells the container at once (inner#2072 design 4.8 "网页动画取消", 5.5 F4;
 * acceptance 2).
 *
 * The server's `cancel()` calls `cancelWebAnimationJob` of `@breatic/domain` right after the row has been moved to
 * cancelling, on the container class the row's kind runs on, and promotes the execution's sleeping `timeline` job
 * (jobId = executionId) so it handles the cancel now. The cancel is sent once (the transport's three sends); a failure
 * is logged at error level, nothing sends it again and the container stops at its own deadline. A failed promote is
 * logged too. Either way the cancel stands.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as CoreModule from "@breatic/core";
import { getTimelineConfig } from "@breatic/core";

const h = vi.hoisted(() => ({
  findById: vi.fn(),
  findByIds: vi.fn(),
  transition: vi.fn(),
  announce: vi.fn(),
  assertAccess: vi.fn(),
  cancelJob: vi.fn(),
  getJob: vi.fn(),
  promote: vi.fn(),
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof CoreModule>()),
  announceExecutionChange: h.announce,
  logger: h.log,
}));
vi.mock("@breatic/domain", () => ({
  timelineExecutionRepo: { findById: h.findById, findByIds: h.findByIds, transition: h.transition },
  webAnimationSourceRepo: { findByIds: vi.fn(async () => []) },
  sumCreditsByOperationKeys: vi.fn(async () => new Map()),
  timelineOperationKey: (id: string) => `timeline:${id}`,
  cancelWebAnimationJob: h.cancelJob,
}));
vi.mock("@server/modules/project/project.service.js", () => ({ assertAccess: h.assertAccess }));
vi.mock("@server/modules/web-animation/web-animation-grants.repo.js", () => ({ findLiveExports: vi.fn(async () => []) }));
vi.mock("@server/modules/web-animation/timeline-queue.js", () => ({ timelineQueue: () => ({ getJob: h.getJob }) }));

const { cancel } = await import("@server/modules/web-animation/web-animation-execution.service.js");

const EXECUTION_ID = "0198f0c2-1a2b-7c3d-8e4f-5a6b7c8d9e0f";
const PROJECT_ID = "0198f0c2-1a2b-7c3d-8e4f-5a6b7c8d9e01";
const SPACE_ID = "0198f0c2-1a2b-7c3d-8e4f-5a6b7c8d9e02";
const DEADLINE = "2099-01-01T00:00:00.000Z";
const ROW = {
  id: EXECUTION_ID,
  projectId: PROJECT_ID,
  spaceId: SPACE_ID,
  actorUserId: "user-1",
  kind: "web_animation_create",
  status: "running",
  phase: null,
  progress: null,
  failureReason: null,
  resultSourceVersionId: null,
  resultAssetId: null,
  slotWaitSince: null,
  slotWaitLimit: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  deadlineAt: DEADLINE,
  input: { prompt: "A red square slides in", engine: "deepseek", aspect: "16:9", durationSeconds: 4, fps: { num: 24, den: 1 } },
};

beforeEach(() => {
  vi.clearAllMocks();
  h.findById.mockResolvedValue(ROW);
  h.findByIds.mockResolvedValue([]);
  h.assertAccess.mockResolvedValue(undefined);
  h.transition.mockResolvedValue({ applied: true, row: { ...ROW, status: "cancelling" } });
  h.announce.mockResolvedValue(undefined);
  h.cancelJob.mockResolvedValue(undefined);
  h.promote.mockResolvedValue(undefined);
  h.getJob.mockResolvedValue({ id: EXECUTION_ID, promote: h.promote });
});

describe("cancel() of a running web-animation execution", () => {
  it("asks the creation container to stop through domain's cancelWebAnimationJob, with the execution's job id and deadline", async () => {
    await cancel("user-1", EXECUTION_ID, PROJECT_ID);

    expect(h.cancelJob).toHaveBeenCalledTimes(1);
    const [jobId, body, , containerClass] = h.cancelJob.mock.calls[0] as [string, unknown, number, string];
    expect(jobId).toBe(`timeline:${EXECUTION_ID}`);
    expect(body).toEqual({ deadlineAt: Date.parse(DEADLINE) });
    expect(containerClass).toBe("WebAnimationContainer");
    expect(h.transition.mock.invocationCallOrder[0]).toBeLessThan(h.cancelJob.mock.invocationCallOrder[0] ?? 0);
  });

  it("asks an export's render container to stop", async () => {
    const exporting = { ...ROW, kind: "web_animation_export", input: { sourceVersionId: SPACE_ID, width: 1920, height: 1080, fps: { num: 24, den: 1 }, durationFrames: 96, videoKey: "video/x.mp4" } };
    h.findById.mockResolvedValue(exporting);
    h.transition.mockResolvedValue({ applied: true, row: { ...exporting, status: "cancelling" } });

    // The export's source is not resolvable here, so no row view is answered; the cancel was sent before that.
    await cancel("user-1", EXECUTION_ID, PROJECT_ID).catch(() => undefined);

    expect(h.cancelJob).toHaveBeenCalledTimes(1);
    expect((h.cancelJob.mock.calls[0] as unknown[])[3]).toBe("WebAnimationRenderContainer");
    // Bounded by the export's own end: its deadline plus the report grace, with no model-call drain (inner#2072 design 4.8).
    expect((h.cancelJob.mock.calls[0] as unknown[])[2]).toBe(Date.parse(DEADLINE) + getTimelineConfig().web_animation.report_grace_ms);
  });

  it("promotes the execution's sleeping timeline job, whose id is the execution id", async () => {
    await cancel("user-1", EXECUTION_ID, PROJECT_ID);

    expect(h.getJob).toHaveBeenCalledWith(EXECUTION_ID);
    expect(h.promote).toHaveBeenCalledTimes(1);
  });

  it("keeps the cancel, logs and sends nothing again when telling the container fails", async () => {
    h.cancelJob.mockRejectedValue(new Error("ingest answered 502"));

    const row = await cancel("user-1", EXECUTION_ID, PROJECT_ID);

    expect(row).toMatchObject({ id: EXECUTION_ID, status: "cancelling" });
    expect(h.cancelJob).toHaveBeenCalledTimes(1);
    expect(h.log.error).toHaveBeenCalledWith(expect.objectContaining({ executionId: EXECUTION_ID }), "web_animation_cancel_send_failed");
    expect(h.promote).toHaveBeenCalledTimes(1);
  });

  it("keeps the cancel when the job cannot be promoted (it is running or gone)", async () => {
    h.promote.mockRejectedValue(new Error("Job is not in the delayed state"));

    const row = await cancel("user-1", EXECUTION_ID, PROJECT_ID);

    expect(row).toMatchObject({ id: EXECUTION_ID, status: "cancelling" });
    expect(h.cancelJob).toHaveBeenCalledTimes(1);
  });

  it("sends nothing for a row the cancel did not move, so a second cancel is not sent again", async () => {
    h.transition.mockResolvedValue({ applied: false, row: { ...ROW, status: "cancelling" } });

    await cancel("user-1", EXECUTION_ID, PROJECT_ID);

    expect(h.cancelJob).not.toHaveBeenCalled();
    expect(h.promote).not.toHaveBeenCalled();
  });
});
