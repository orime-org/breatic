// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Cancelling a web-animation execution tells the container at once (#1532
 * design 4.8 "网页动画取消", 5.5 F4; acceptance 2).
 *
 * `cancelWebAnimationJob` moves from the worker to `@breatic/domain`; the
 * server's `cancel()` calls it right after the row has been moved to
 * cancelling, and promotes the execution's sleeping `timeline` job (jobId =
 * executionId) so it handles the cancel now. The cancel is sent once (the
 * transport's three sends); a failure is logged at error level, nothing sends
 * it again and the container stops at its own deadline. A failed promote is
 * logged too. Either way the cancel stands.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as CoreModule from "@breatic/core";
import type * as DomainModule from "@breatic/domain";

const h = vi.hoisted(() => ({
  findById: vi.fn(),
  transition: vi.fn(),
  announce: vi.fn(),
  assertAccess: vi.fn(),
  cancelJob: vi.fn(),
  createQueue: vi.fn(),
  getJob: vi.fn(),
  promote: vi.fn(),
  getState: vi.fn(),
  /** Every queue name the service opened, across the file: it opens each once per process. */
  opened: [] as string[],
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof CoreModule>()),
  timelineExecutionRepo: { findById: h.findById, transition: h.transition },
  announceExecutionChange: h.announce,
  createQueue: h.createQueue,
  logger: h.log,
}));
vi.mock("@breatic/domain", async (importOriginal) => ({
  ...(await importOriginal<typeof DomainModule>()),
  cancelWebAnimationJob: h.cancelJob,
}));
vi.mock("@server/modules/project/project.service.js", () => ({ assertAccess: h.assertAccess }));

const { cancel } = await import("@server/modules/timeline/timeline-execution.service.js");
const { timelineOperationKey } = await import("@breatic/domain");

const EXECUTION_ID = "0198f0c2-1a2b-7c3d-8e4f-5a6b7c8d9e0f";
const DEADLINE = "2099-01-01T00:00:00.000Z";
const ROW = { id: EXECUTION_ID, projectId: "project-1", spaceId: "space-1", status: "running", deadlineAt: DEADLINE };

beforeEach(() => {
  vi.clearAllMocks();
  h.findById.mockResolvedValue(ROW);
  h.assertAccess.mockResolvedValue(undefined);
  h.transition.mockResolvedValue({ applied: true, row: { ...ROW, status: "cancelling" } });
  h.announce.mockResolvedValue(undefined);
  h.cancelJob.mockResolvedValue({ kind: "report", report: { state: "cancelling" } });
  h.getState.mockResolvedValue("delayed");
  h.promote.mockResolvedValue(undefined);
  h.getJob.mockResolvedValue({ id: EXECUTION_ID, getState: h.getState, promote: h.promote });
  h.createQueue.mockImplementation((name: string) => {
    h.opened.push(name);
    return { getJob: h.getJob, add: vi.fn() };
  });
});

describe("cancel() of a running web-animation execution", () => {
  it("asks the container to stop through domain's cancelWebAnimationJob, with the execution's job id and deadline", async () => {
    await cancel("user-1", EXECUTION_ID);

    expect(h.cancelJob).toHaveBeenCalledTimes(1);
    const [jobId, body] = h.cancelJob.mock.calls[0] as [string, unknown];
    expect(jobId).toBe(timelineOperationKey(EXECUTION_ID));
    expect(body).toEqual({ deadlineAt: Date.parse(DEADLINE) });
    expect(h.transition.mock.invocationCallOrder[0]).toBeLessThan(h.cancelJob.mock.invocationCallOrder[0] ?? 0);
  });

  it("promotes the execution's sleeping timeline job, whose id is the execution id", async () => {
    await cancel("user-1", EXECUTION_ID);

    expect(h.opened).toContain("timeline");
    expect(h.getJob).toHaveBeenCalledWith(EXECUTION_ID);
    expect(h.promote).toHaveBeenCalledTimes(1);
  });

  it("keeps the cancel, logs and sends nothing again when telling the container fails", async () => {
    h.cancelJob.mockRejectedValue(new Error("ingest answered 502"));

    const row = await cancel("user-1", EXECUTION_ID);

    expect(row).toMatchObject({ id: EXECUTION_ID, status: "cancelling" });
    expect(h.cancelJob).toHaveBeenCalledTimes(1);
    expect(h.log.error).toHaveBeenCalledWith(expect.objectContaining({ executionId: EXECUTION_ID }), "web_animation_cancel_send_failed");
    expect(h.promote).toHaveBeenCalledTimes(1);
  });

  it("keeps the cancel when the job cannot be promoted (it is running or gone)", async () => {
    h.promote.mockRejectedValue(new Error("Job is not in the delayed state"));

    const row = await cancel("user-1", EXECUTION_ID);

    expect(row).toMatchObject({ id: EXECUTION_ID, status: "cancelling" });
    expect(h.cancelJob).toHaveBeenCalledTimes(1);
  });
});

describe("where cancelWebAnimationJob lives", () => {
  it("is exported by @breatic/domain", async () => {
    const actual = await vi.importActual<Record<string, unknown>>("@breatic/domain");

    expect(typeof actual.cancelWebAnimationJob).toBe("function");
  });
});
