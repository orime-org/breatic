// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A commenter writes annotations only (inner#2291 design §3): every entry that starts paid or compute work
 * refuses it with ForbiddenError, exactly like a viewer, before anything past the role check runs. Each
 * dependency read after the role check throws `PassedRoleCheck`, so a role that is let through shows up as
 * that error instead of a ForbiddenError.
 */

import { describe, expect, it, vi, beforeEach } from "vitest";
import { ForbiddenError } from "@breatic/core";
import type { CanvasRunCreateInput } from "@breatic/shared";
import type { MiniToolAnalysisRequest, MiniToolPlannedRequest } from "@breatic/shared/mini-tools";
import type * as CoreModule from "@breatic/core";
import type * as MiniToolsModule from "@breatic/shared/mini-tools";

class PassedRoleCheck extends Error {}

const h = vi.hoisted(() => ({ loadProjectRole: vi.fn() }));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof CoreModule>()),
  projectAuthService: { loadProjectRole: h.loadProjectRole },
  getNodeTaskConfig: () => {
    throw new PassedRoleCheck("getNodeTaskConfig");
  },
  getMiniToolsConfig: () => {
    throw new PassedRoleCheck("getMiniToolsConfig");
  },
}));
vi.mock("@breatic/shared/mini-tools", async (importOriginal) => {
  const actual = await importOriginal<typeof MiniToolsModule>();
  return { ...actual, miniToolPlannedRequestSchema: { parse: (value: unknown) => value } };
});
vi.mock("@domain/task/task.repo.js", () => ({
  getAnalysisTask: () => Promise.reject(new PassedRoleCheck("getAnalysisTask")),
  getMiniToolExecutionTask: () => Promise.reject(new PassedRoleCheck("getMiniToolExecutionTask")),
}));

const { startRun } = await import("@domain/task/run-step.service.js");
const { quoteMiniToolExecution, acceptMiniToolExecution } = await import("@domain/mini-tool/execution-admission.service.js");
const analysis = await import("@domain/mini-tool/analysis.service.js");

const PROJECT = "00000000-0000-4000-8000-000000000001";
const run = { project_id: PROJECT, steps: [] } as unknown as CanvasRunCreateInput;
const planned = { project_id: PROJECT, run_id: "r", space_id: "s", tool: "video.split", outputs: [], draft: {} } as unknown as MiniToolPlannedRequest;
const analysisBody = { projectId: PROJECT, analysisRunId: "a", kind: "tracked_mask" } as unknown as MiniToolAnalysisRequest;
const never = (): Promise<"pending"> => Promise.reject(new Error("start must not run"));
const NO_HOLD = (() => Promise.resolve()) as unknown as Parameters<typeof acceptMiniToolExecution>[3];

const entries: ReadonlyArray<readonly [string, () => Promise<unknown>]> = [
  ["startRun", () => startRun({ userId: "u", accessVersion: 0, run })],
  ["quoteMiniToolExecution", () => quoteMiniToolExecution(planned, "u")],
  ["acceptMiniToolExecution", () => acceptMiniToolExecution(planned, "u", never, NO_HOLD)],
  ["analysis quote", () => analysis.quote(analysisBody, "u")],
  ["analysis accept", () => analysis.accept(analysisBody, "u", never, NO_HOLD)],
];

beforeEach(() => {
  h.loadProjectRole.mockReset();
});

describe("compute admission by role", () => {
  it.each(entries)("%s refuses a viewer", async (_name, call) => {
    h.loadProjectRole.mockResolvedValue("viewer");
    await expect(call()).rejects.toBeInstanceOf(ForbiddenError);
  });

  it.each(entries)("%s refuses a commenter exactly like a viewer", async (_name, call) => {
    h.loadProjectRole.mockResolvedValue("commenter");
    await expect(call()).rejects.toBeInstanceOf(ForbiddenError);
  });

  it.each(entries)("%s lets an editor past the role check", async (_name, call) => {
    h.loadProjectRole.mockResolvedValue("editor");
    await expect(call()).rejects.toBeInstanceOf(PassedRoleCheck);
  });
});
