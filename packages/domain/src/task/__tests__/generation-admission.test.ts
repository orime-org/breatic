// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The admission of a generation request (`POST /canvas/tasks`, inner#2193 design 4.5.1): the gates in their order,
 * the hold under the id the task row is then created with (inner#1611), the storage gate after the hold and before
 * anything is written (#89), and every way out after the hold releasing it and settling what was written
 * (inner#1968 design 3.10 L5). The collaborators that write are doubles; their own behaviour is pinned where they live.
 */

import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  loadProjectRole: vi.fn(),
  findOwnerStudioId: vi.fn(),
  hasActiveAgreement: vi.fn(),
  queueAdd: vi.fn(),
  withActorAdmission: vi.fn(),
  catalog: { image: [] as Array<{ name: string; display_name: string }>, video: [] as Array<{ name: string; display_name: string }>, audio: [] as Array<{ name: string; display_name: string; outputs_per_run?: number }>, tts: [], three_d: [], total: 0 },
  estimateTaskCredits: vi.fn(),
  inputRefusalFor: vi.fn(),
  sendsUntakenPrompt: vi.fn(),
  servability: vi.fn(),
  violatesReferenceCountForModel: vi.fn(),
  violatesSourceRequirementForModel: vi.fn(),
  violatesTextLengthForModel: vi.fn(),
  resolveKeys: vi.fn(),
  reserveCredits: vi.fn(),
  releaseHold: vi.fn(),
  judgeBalanceAdmission: vi.fn(),
  storageFullFor: vi.fn(),
  admitGeneration: vi.fn(),
  markFailed: vi.fn(),
  setJobId: vi.fn(),
  open: vi.fn(),
  settle: vi.fn(),
  emit: vi.fn(),
  getTask: vi.fn(),
  listSteps: vi.fn(),
  findLiveByStorageKey: vi.fn(),
  order: [] as string[],
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // The pause has its own integration tests (inner#2522); here nothing is paused.
  generationAdmissionRepo: { assertOpen: async () => {}, assertOpenNow: async () => {} },
  withActorAdmission: h.withActorAdmission,
  projectAuthService: { loadProjectRole: h.loadProjectRole },
  projectsRepo: { findOwnerStudioId: h.findOwnerStudioId },
  hasActiveAgreement: h.hasActiveAgreement,
  createQueue: () => ({ add: h.queueAdd }),
  defaultJobOpts: () => ({ attempts: 3 }),
  getNodeTaskConfig: () => ({ default_budget_ms: 7_200_000, draft_valid_days: 14 }),
  getStreamRedis: () => ({}),
  // A draft's source clip is measured by its stored asset (inner#2410); only our CDN's URLs map to a key.
  getStorageAdapter: async () => ({ keyFromUrl: (url: string) => (url.startsWith("https://cdn.test/") ? url.slice("https://cdn.test/".length) : null) }),
  // Holds are written only where credits are charged; every case here holds.
  env: { CHARGING_ENABLED: true },
}));
vi.mock("@domain/model-catalog/model-catalog.js", async (importOriginal) => ({
  // A draft's estimate reads the real catalog's declarations (the final's duration and video_seconds max).
  getFullModelConfig: (await importOriginal<{ getFullModelConfig: unknown }>()).getFullModelConfig,
  getModelCatalog: () => h.catalog,
  estimateTaskCredits: h.estimateTaskCredits,
  inputRefusalFor: h.inputRefusalFor,
  sendsUntakenPrompt: h.sendsUntakenPrompt,
  servability: h.servability,
  violatesReferenceCountForModel: h.violatesReferenceCountForModel,
  violatesSourceRequirementForModel: h.violatesSourceRequirementForModel,
  violatesTextLengthForModel: h.violatesTextLengthForModel,
}));
vi.mock("@domain/provider/provider-keys.js", () => ({
  resolveKeys: h.resolveKeys,
  runCallsLlm: () => false,
}));
vi.mock("@domain/credit/creditHold.service.js", () => ({
  reserveCredits: h.reserveCredits,
  releaseHold: h.releaseHold,
  judgeBalanceAdmission: h.judgeBalanceAdmission,
}));
vi.mock("@domain/asset/storage-full.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  storageFullFor: h.storageFullFor,
}));
vi.mock("@domain/task/admit-generation.js", () => ({ admitGeneration: h.admitGeneration }));
vi.mock("@domain/task/task.service.js", () => ({ markFailed: h.markFailed, setJobId: h.setJobId, getByIdInternal: h.getTask }));
// A Seedance 2.5 final reads its draft's task row and, for a draft of several results, its result steps (inner#2410).
vi.mock("@domain/task/task.repo.js", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), getTaskById: h.getTask }));
vi.mock("@domain/task/upstreamStep.repo.js", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), listSteps: h.listSteps }));
vi.mock("@domain/asset/asset.repo.js", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), findLiveByStorageKey: h.findLiveByStorageKey }));
vi.mock("@domain/task/running-slot.service.js", () => ({
  withPendingTask: async <T>(_taskId: string, callback: () => Promise<T>): Promise<T> => callback(),
  failTask: vi.fn(),
}));
vi.mock("@domain/node-task/node-task.service.js", () => ({ open: h.open, settle: h.settle }));
vi.mock("@domain/canvas-node/node-state-events.js", () => ({ emitNodeTaskCounts: h.emit }));

import { HoldRefused, SpendCapReachedError, ValidationError } from "@breatic/core";
import type { TaskCreateInput } from "@breatic/shared";
import { admitGenerationRequest } from "@domain/task/generation-admission.service.js";

const PID = "11111111-1111-4111-8111-111111111111";
const SID = "22222222-2222-4222-9222-222222222222";
const NODE = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";
const COUNTS = { running: 1, waiting: 0, done: 0, failed: 0, expired: 0 };
const FULL = { studioId: "s1", adminUserId: "admin", enterprise: false, storageBytes: 10, usedBytes: 10 };
const SHORT = { ok: false, studioId: "s1", spendable: "0.000000", held: "0.000000", available: "0.000000" };

/**
 * A request, with what a case changes.
 * @param over - The fields the case sets.
 * @returns The request.
 */
function request(over: Partial<TaskCreateInput> = {}): TaskCreateInput {
  return {
    project_id: PID, space_id: SID, task_type: "image", mode: "overwrite", target_node_id: NODE,
    params: { prompt: "<p>a slow pan</p>", duration: 10 }, model: "test-model", source: "task", ...over,
  };
}

/**
 * Admit a request as the route does.
 * @param over - The fields the case sets.
 * @returns What it came to.
 */
function admit(over: Partial<TaskCreateInput> = {}): ReturnType<typeof admitGenerationRequest> {
  return admitGenerationRequest({ userId: "user-1", accessVersion: 3, request: request(over) });
}

/**
 * The key the admission held under.
 * @returns It.
 */
function heldKey(): string {
  const call = h.reserveCredits.mock.calls[0]?.[0] as { referenceId: string } | undefined;
  if (call === undefined) throw new Error("nothing was held");
  return call.referenceId;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.order.length = 0;
  h.catalog.image = [{ name: "test-model", display_name: "Test Model" }];
  h.loadProjectRole.mockResolvedValue("editor");
  h.findOwnerStudioId.mockResolvedValue("s1");
  h.hasActiveAgreement.mockResolvedValue(false);
  h.withActorAdmission.mockImplementation(async (userId: string, callback: (tx: unknown, identity: unknown) => Promise<unknown>, version = 0) =>
    callback({}, { userId, accessVersion: version }));
  h.estimateTaskCredits.mockResolvedValue(12);
  h.inputRefusalFor.mockResolvedValue(null);
  h.sendsUntakenPrompt.mockReturnValue(false);
  h.servability.mockReturnValue({ servable: true });
  h.violatesReferenceCountForModel.mockReturnValue(null);
  h.violatesSourceRequirementForModel.mockReturnValue(false);
  h.violatesTextLengthForModel.mockReturnValue(null);
  h.resolveKeys.mockResolvedValue({ keys: { owner: "deployment", keyOf: () => undefined }, route: { mode: "default" }, keyId: null });
  h.reserveCredits.mockImplementation(async () => { h.order.push("hold"); return { ok: true }; });
  h.storageFullFor.mockImplementation(async () => { h.order.push("storage"); return null; });
  h.admitGeneration.mockImplementation(async (...args: unknown[]) => { h.order.push("task"); return { id: args[8] as string }; });
  h.open.mockImplementation(async () => { h.order.push("row"); return { id: "row-1", counts: COUNTS }; });
  h.settle.mockResolvedValue({ applied: true, landed: true, counts: COUNTS });
  h.queueAdd.mockImplementation(async () => { h.order.push("queue"); return { id: "job-1" }; });
  h.setJobId.mockResolvedValue(undefined);
  h.getTask.mockResolvedValue(null);
  h.listSteps.mockResolvedValue([]);
  h.findLiveByStorageKey.mockResolvedValue(null);
});

describe("admitting a generation request", () => {
  it("holds, checks storage, writes the task under the held id, opens the node's row, then queues", async () => {
    const admitted = await admit();
    expect(admitted).toEqual({ outcome: "admitted", taskId: heldKey(), failures: [] });
    expect(h.order).toEqual(["hold", "storage", "task", "row", "queue"]);
    expect(h.reserveCredits.mock.calls[0]?.[0]).toMatchObject({ projectId: PID, actorUserId: "user-1", amount: 12, ttlMs: 7_200_000 });
    // The task row takes the held id, the run's params and the request's access epoch.
    expect(h.admitGeneration).toHaveBeenCalledWith("user-1", PID, SID, "image", "overwrite", request().params, "test-model", "task", heldKey(), { keyId: null, llmKeyId: null }, 3);
    expect(h.open).toHaveBeenCalledWith(expect.objectContaining({ projectId: PID, nodeId: NODE, taskId: heldKey(), kind: "generation", action: "generate", label: "test-model" }));
    expect(h.setJobId).toHaveBeenCalledWith(heldKey(), "job-1");
    expect(h.releaseHold).not.toHaveBeenCalled();
  });

  it("prices the run the request describes, its prompt stripped, on the weights when no route is asked", async () => {
    await admit();
    // A request naming no count makes one result, and the estimate carries that count (inner#2037).
    expect(h.estimateTaskCredits).toHaveBeenCalledWith("test-model", { params: request().params, prompt: "a slow pan", outputCount: 1 }, undefined);
  });

  it("prices the results a request asks for and hands the count to the worker in the run's params (inner#2037)", async () => {
    await admit({ output_count: 2 });
    expect(h.estimateTaskCredits).toHaveBeenCalledWith("test-model", expect.objectContaining({ outputCount: 2 }), undefined);
    expect(h.queueAdd).toHaveBeenCalledWith("execute-task", expect.objectContaining({ params: { ...request().params, output_count: 2 } }), { attempts: 3 });
  });

  describe("on a model whose one request makes two results (inner#2370)", () => {
    const song = { task_type: "audio" as const, model: "suno-generate-song" };
    beforeEach(() => {
      h.catalog.audio = [{ name: "suno-generate-song", display_name: "Suno", outputs_per_run: 2 }];
    });

    it("runs a request naming no count at one request's two results, priced and queued at two", async () => {
      await admit(song);
      expect(h.estimateTaskCredits).toHaveBeenCalledWith("suno-generate-song", expect.objectContaining({ outputCount: 2 }), undefined);
      expect(h.queueAdd).toHaveBeenCalledWith("execute-task", expect.objectContaining({ params: { ...request().params, output_count: 2 } }), { attempts: 3 });
    });

    it("takes four, two requests' worth", async () => {
      await admit({ ...song, output_count: 4 });
      expect(h.estimateTaskCredits).toHaveBeenCalledWith("suno-generate-song", expect.objectContaining({ outputCount: 4 }), undefined);
    });

    it("refuses one, a count the model does not offer, before anything is held", async () => {
      const refused = await admit({ ...song, output_count: 1 });
      expect(refused).toMatchObject({ outcome: "refused", refusal: { reason: "input_refused", detail: { model: "Suno" } } });
      expect(h.reserveCredits).not.toHaveBeenCalled();
      expect(h.queueAdd).not.toHaveBeenCalled();
    });
  });

  it("hands the worker the route the run was checked, priced and held on", async () => {
    const route = { mode: "upstream" as const, upstream: "openrouter" };
    await admit({ route });
    expect(h.estimateTaskCredits).toHaveBeenCalledWith("test-model", expect.anything(), route);
    expect(h.queueAdd).toHaveBeenCalledWith("execute-task", expect.objectContaining({ params: { ...request().params, route }, targetNodeIds: [NODE], mode: "overwrite" }), { attempts: 3 });
  });

  it("opens no row for an append run, whose result lands on a node the browser creates", async () => {
    await admit({ mode: "append", target_node_id: undefined });
    expect(h.open).not.toHaveBeenCalled();
    expect(h.queueAdd).toHaveBeenCalledWith("execute-task", expect.objectContaining({ targetNodeIds: [] }), expect.anything());
  });

  describe("refusals, each before anything is held or written", () => {
    const gates: Array<[string, () => void, number, string]> = [
      ["no role on the Project", () => h.loadProjectRole.mockResolvedValue(null), 404, "no_access"],
      ["a viewer", () => h.loadProjectRole.mockResolvedValue("viewer"), 403, "no_access"],
      ["a model needing a source given none (#1675)", () => h.violatesSourceRequirementForModel.mockReturnValue(true), 422, "missing_source"],
      ["a prompt the model takes none of (breatic#1393)", () => h.sendsUntakenPrompt.mockReturnValue(true), 422, "prompt_not_taken"],
      ["too many references (#1735)", () => h.violatesReferenceCountForModel.mockReturnValue({ field: "images", limit: 14, actual: 15 }), 422, "too_many_inputs"],
      ["a model no upstream here has a key for", () => h.servability.mockReturnValue({ servable: false, reason: "unconfigured", envVars: ["FAL_KEY"] }), 503, "model_not_configured"],
      ["a route through an upstream the model is not on", () => h.servability.mockReturnValue({ servable: false, reason: "unbound", upstream: "fal" }), 422, "input_refused"],
      ["a setting emptied below its least length (inner#1825)", () => h.violatesTextLengthForModel.mockReturnValue({ param: "voice_description", min: 1 }), 422, "param_too_short"],
      ["a run no upstream takes (#1521)", () => h.inputRefusalFor.mockResolvedValue({ reason: "too long", limit: { field: "prompt", measure: "characters", max: 8000 } }), 422, "input_refused"],
    ];

    for (const [name, arm, status, reason] of gates) {
      it(`refuses ${name}`, async () => {
        arm();
        const admitted = await admit();
        expect(admitted.outcome).toBe("refused");
        if (admitted.outcome !== "refused") return;
        expect(admitted.refusal.reason).toBe(reason);
        expect((admitted.refusal.error as { statusCode?: number }).statusCode).toBe(status);
        expect(h.reserveCredits).not.toHaveBeenCalled();
        expect(h.admitGeneration).not.toHaveBeenCalled();
        expect(h.queueAdd).not.toHaveBeenCalled();
      });
    }

    it("asks the gates in order: access, source, prompt, references, servability, text length, input", async () => {
      // Arm every gate; each case below lifts the earliest, and the next one must answer.
      h.loadProjectRole.mockResolvedValue("viewer");
      h.violatesSourceRequirementForModel.mockReturnValue(true);
      h.sendsUntakenPrompt.mockReturnValue(true);
      h.violatesReferenceCountForModel.mockReturnValue({ field: "images", limit: 1, actual: 2 });
      h.servability.mockReturnValue({ servable: false, reason: "unconfigured", envVars: ["FAL_KEY"] });
      h.violatesTextLengthForModel.mockReturnValue({ param: "voice_description", min: 1 });
      h.inputRefusalFor.mockResolvedValue({ reason: "too long" });
      const lifts = [
        () => h.loadProjectRole.mockResolvedValue("editor"),
        () => h.violatesSourceRequirementForModel.mockReturnValue(false),
        () => h.sendsUntakenPrompt.mockReturnValue(false),
        () => h.violatesReferenceCountForModel.mockReturnValue(null),
        () => h.servability.mockReturnValue({ servable: true }),
        () => h.violatesTextLengthForModel.mockReturnValue(null),
      ];
      const seen: string[] = [];
      for (const lift of [() => undefined, ...lifts]) {
        lift();
        const admitted = await admit();
        seen.push(admitted.outcome === "refused" ? `${admitted.refusal.reason}:${(admitted.refusal.error as { statusCode?: number }).statusCode}` : admitted.outcome);
      }
      expect(seen).toEqual(["no_access:403", "missing_source:422", "prompt_not_taken:422", "too_many_inputs:422", "model_not_configured:503", "param_too_short:422", "input_refused:422"]);
    });

    it("says what the run's model is known as when no upstream takes it", async () => {
      h.inputRefusalFor.mockResolvedValue({ reason: "too long", limit: { field: "prompt", measure: "characters", max: 8000 } });
      const admitted = await admit();
      expect(admitted.outcome === "refused" && admitted.refusal.detail).toEqual({ model: "Test Model", limit: { field: "prompt", measure: "characters", max: 8000 } });
      expect(admitted.outcome === "refused" && admitted.refusal.log).toEqual(expect.objectContaining({ reason: "input_refused" }));
    });

    it("keeps the setting relaxed moderation does not take (inner#2496)", async () => {
      h.inputRefusalFor.mockResolvedValue({ reason: "1080p and below", relaxed: "resolution" });
      const admitted = await admit();
      expect(admitted.outcome === "refused" && admitted.refusal.detail).toEqual({ model: "Test Model", relaxed: "resolution" });
    });
  });

  describe("relaxed moderation (inner#2376)", () => {
    const relaxed = (value: unknown): Partial<TaskCreateInput> => ({ params: { prompt: "a slow pan", relaxed_moderation: value } });

    it("refuses it when the account that pays for the Studio has no enterprise agreement in force", async () => {
      const admitted = await admit(relaxed(true));
      expect(admitted.outcome).toBe("refused");
      if (admitted.outcome !== "refused") return;
      expect(admitted.refusal.reason).toBe("relaxed_moderation_not_allowed");
      expect((admitted.refusal.error as { statusCode?: number }).statusCode).toBe(403);
      expect(admitted.refusal.log).toEqual({ reason: "relaxed_moderation_not_allowed" });
      expect(h.hasActiveAgreement).toHaveBeenCalledWith("s1");
      expect(h.reserveCredits).not.toHaveBeenCalled();
      expect(h.queueAdd).not.toHaveBeenCalled();
    });

    it("refuses it on a Project whose Studio is gone", async () => {
      h.findOwnerStudioId.mockResolvedValue(undefined);
      const admitted = await admit(relaxed(true));
      expect(admitted.outcome === "refused" && admitted.refusal.reason).toBe("relaxed_moderation_not_allowed");
    });

    it("runs it, with the setting on its job, when that account has one", async () => {
      h.hasActiveAgreement.mockResolvedValue(true);
      expect((await admit(relaxed(true))).outcome).toBe("admitted");
      expect(h.queueAdd).toHaveBeenCalledWith("execute-task", expect.objectContaining({ params: expect.objectContaining({ relaxed_moderation: true }) }), expect.anything());
    });

    it("is never let through without an agreement, whatever else the run sets (property)", async () => {
      await fc.assert(fc.asyncProperty(fc.boolean(), fc.option(fc.boolean(), { nil: undefined }), fc.dictionary(fc.string(), fc.jsonValue()), async (active, value, rest) => {
        h.hasActiveAgreement.mockResolvedValue(active);
        const admitted = await admit({ params: { ...rest, prompt: "a slow pan", relaxed_moderation: value } });
        expect(admitted.outcome).toBe(value === true && !active ? "refused" : "admitted");
      }), { numRuns: 50 });
    });

    it.each([false, undefined])("asks nothing about the account when it is %s", async (value) => {
      expect((await admit(relaxed(value))).outcome).toBe("admitted");
      expect(h.hasActiveAgreement).not.toHaveBeenCalled();
    });
  });

  describe("the credit hold (inner#1611)", () => {
    it("writes nothing when the balance does not cover the estimate, and hands back the figures to explain", async () => {
      h.reserveCredits.mockResolvedValue(SHORT);
      const admitted = await admit();
      expect(admitted.outcome === "refused" && admitted.refusal.error).toBeInstanceOf(HoldRefused);
      expect(admitted.outcome === "refused" && admitted.refusal.reason).toBe("no_credits");
      expect(h.storageFullFor).not.toHaveBeenCalled();
      expect(h.admitGeneration).not.toHaveBeenCalled();
      expect(h.releaseHold).not.toHaveBeenCalled();
    });

    it("refuses a run past a monthly spend limit with the limit's own refusal", async () => {
      h.reserveCredits.mockResolvedValue({ ok: false, cap: { scope: "studio", limit: "100", resetsAt: "2027-01-01T00:00:00.000Z" } });
      const admitted = await admit();
      expect(admitted.outcome === "refused" && admitted.refusal.error).toBeInstanceOf(SpendCapReachedError);
      expect(h.admitGeneration).not.toHaveBeenCalled();
    });

    it("holds under the request's account admission, at its access epoch", async () => {
      await admit();
      expect(h.withActorAdmission).toHaveBeenCalledWith("user-1", expect.any(Function), 3);
    });
  });

  describe("the storage gate (#89)", () => {
    it("refuses after the hold, tells the application who is full, and releases what was held", async () => {
      h.storageFullFor.mockResolvedValue(FULL);
      const admitted = await admit();
      expect(admitted.outcome === "refused" && admitted.refusal.reason).toBe("storage_full");
      expect(admitted.outcome === "refused" && (admitted.refusal.error as { statusCode?: number }).statusCode).toBe(507);
      // Who is full rides on the refusal, for the application to tell the Studio's admin.
      expect(admitted.outcome === "refused" && admitted.refusal.full).toEqual(FULL);
      expect(h.releaseHold).toHaveBeenCalledWith(heldKey());
      expect(h.admitGeneration).not.toHaveBeenCalled();
      expect(h.queueAdd).not.toHaveBeenCalled();
    });

    it("is not asked when the hold is refused", async () => {
      h.reserveCredits.mockResolvedValue(SHORT);
      const admitted = await admit();
      expect(h.storageFullFor).not.toHaveBeenCalled();
      expect(admitted.outcome === "refused" && admitted.refusal.full).toBeUndefined();
    });
  });

  describe("a failure after the hold settles what it left (inner#1968 design 3.10 L5)", () => {
    it("releases the hold and fails the task when the node's row cannot be opened, queueing nothing", async () => {
      h.open.mockRejectedValueOnce(new Error("collab down"));
      const admitted = await admit();
      expect(admitted.outcome).toBe("failed");
      expect(admitted.outcome === "failed" && (admitted.error as { statusCode?: number }).statusCode).toBe(503);
      expect(h.releaseHold).toHaveBeenCalledWith(heldKey());
      expect(h.markFailed).toHaveBeenCalledWith(heldKey(), "internal");
      expect(h.queueAdd).not.toHaveBeenCalled();
    });

    it("names a node row that could not be opened, with its node, as the canvas route always did", async () => {
      const down = new Error("collab down");
      h.open.mockRejectedValueOnce(down);
      const admitted = await admit();
      expect(admitted.failures).toContainEqual({ level: "error", event: "node_task_open_failed", fields: { err: down, nodeId: expect.any(String) } });
    });

    it("releases the hold, fails the task and its row when the job cannot be queued", async () => {
      h.queueAdd.mockRejectedValueOnce(new Error("redis down"));
      const admitted = await admit();
      expect(admitted.outcome === "failed" && (admitted.error as Error).message).toBe("redis down");
      expect(h.releaseHold).toHaveBeenCalledWith(heldKey());
      expect(h.markFailed).toHaveBeenCalledWith(heldKey(), "internal");
      expect(h.settle).toHaveBeenCalledWith({ taskId: "row-1", outcome: "failed", errorMessage: "internal" });
    });

    it("releases the hold when the task row cannot be written", async () => {
      h.admitGeneration.mockRejectedValueOnce(new Error("db down"));
      const admitted = await admit();
      expect(admitted.outcome).toBe("failed");
      expect(h.releaseHold).toHaveBeenCalledWith(heldKey());
      expect(h.open).not.toHaveBeenCalled();
    });

    it("names a hold that could not be released, as the run's own settle failing, not as node counts", async () => {
      const stuck = new Error("db down");
      h.queueAdd.mockRejectedValueOnce(new Error("redis down"));
      h.releaseHold.mockRejectedValueOnce(stuck);
      const admitted = await admit();
      expect(admitted.failures).toContainEqual({ level: "error", event: "canvas_task_run_settle_failed", fields: { err: stuck } });
    });

    it("names counts that did not reach the canvas after a failed admission as node counts, not as the run's settle", async () => {
      const lost = new Error("stream down");
      h.queueAdd.mockRejectedValueOnce(new Error("redis down"));
      // The open publishes the counts once, then the failure's settle publishes them again: only that one is lost.
      h.emit.mockResolvedValueOnce(undefined).mockRejectedValueOnce(lost);
      const admitted = await admit();
      expect(admitted.failures).toContainEqual({ level: "error", event: "node_task_counts_publish_failed", fields: { err: lost } });
      expect(admitted.failures.filter((line) => line.event === "canvas_task_run_settle_failed")).toEqual([]);
    });

    it("keeps the hold of a queued run whose job id cannot be recorded, and hands the failure back under its own name", async () => {
      const lost = new Error("db down");
      h.setJobId.mockRejectedValueOnce(lost);
      const admitted = await admit();
      expect(admitted).toEqual({ outcome: "admitted", taskId: heldKey(), failures: [{ level: "error", event: "canvas_task_job_id_not_recorded", fields: { err: lost } }] });
      expect(h.releaseHold).not.toHaveBeenCalled();
    });
  });

  describe("the final of a Kling 4.5 draft, and which final a draft takes (inner#2425)", () => {
    const KLING_FINAL = "kling-v4.5-preview-draft-final";
    const SEEDANCE_FINAL = "seedance-2.5-draft-final";
    const DRAFT_TASK = "55555555-5555-4555-8555-555555555555";
    const REF = "orf_fedcba9876543210fedcba9876543210";

    /**
     * A single-result draft of `model` that finished two days ago.
     * @param model - The model that made the draft.
     * @param params - The draft's params.
     * @returns The row.
     */
    const draftRow = (model: string, params: Record<string, unknown>): Record<string, unknown> => {
      const finishedAt = new Date(Date.now() - 2 * 86_400_000);
      return {
        id: DRAFT_TASK, userId: "user-2", projectId: PID, spaceId: SID, taskType: "video", mode: "overwrite",
        model, status: "completed", source: "task", params,
        result: { outputs: [{ url: "https://cdn.test/draft.mp4" }], model, draftRef: REF },
        createdAt: new Date(finishedAt.getTime() - 60_000), startedAt: new Date(finishedAt.getTime() - 50_000), completedAt: finishedAt, updatedAt: finishedAt,
        errorMessage: null, deletedAt: null, billedAt: finishedAt, billedCredits: 1, creditsUsed: 1, durationMs: 50_000,
        arqJobId: "job-0", providerResultUrl: null, providerTaskId: null,
      };
    };

    /**
     * Ask for the final `model` of the draft.
     * @param model - The final model asked for.
     * @returns The admission.
     */
    const finalOf = (model: string): ReturnType<typeof admit> =>
      admit({ task_type: "video", model, params: { draft_of: { taskId: DRAFT_TASK, resultIndex: 0 }, resolution: "1080p", aspect_ratio: "1:1", video_seconds: 9 } });

    beforeEach(() => {
      h.catalog.video = [{ name: KLING_FINAL, display_name: "Kling 4.5 Preview" }, { name: SEEDANCE_FINAL, display_name: "Seedance 2.5" }];
      h.loadProjectRole.mockImplementation(async (_userId: string, projectId: string) => (projectId === PID ? "editor" : "viewer"));
    });

    it("runs a Kling 4.5 final with the resolution and the draft's length alone, the params its final model declares", async () => {
      h.getTask.mockImplementation(async (id: string) => (id === DRAFT_TASK ? draftRow("kling-v4.5-preview-text-to-video", { prompt: "a fox", draft: true, duration: 12, aspect_ratio: "4:3", resolution: "480p" }) : null));
      const admitted = await finalOf(KLING_FINAL);
      expect(admitted.outcome).toBe("admitted");
      const exact = { draft_of: { taskId: DRAFT_TASK, resultIndex: 0 }, resolution: "1080p", duration: 12 };
      expect(h.queueAdd).toHaveBeenCalledWith("execute-task", expect.objectContaining({ model: KLING_FINAL, params: exact }), expect.anything());
    });

    it("refuses a Seedance final of a Kling draft, and a Kling final of a Seedance draft, as a result that is not a draft it can finish", async () => {
      h.getTask.mockImplementation(async (id: string) => (id === DRAFT_TASK ? draftRow("kling-v4.5-preview-image-to-video", { prompt: "a fox", draft: true, duration: 5, resolution: "480p" }) : null));
      const seedanceOfKling = await finalOf(SEEDANCE_FINAL);
      expect(seedanceOfKling.outcome === "refused" && seedanceOfKling.refusal.reason).toBe("draft_unusable");
      h.getTask.mockImplementation(async (id: string) => (id === DRAFT_TASK ? draftRow("seedance-2.5-text-to-video", { prompt: "a fox", draft: true, duration: 8, resolution: "480p" }) : null));
      const klingOfSeedance = await finalOf(KLING_FINAL);
      expect(klingOfSeedance.outcome === "refused" && klingOfSeedance.refusal.reason).toBe("draft_unusable");
      expect(h.queueAdd).not.toHaveBeenCalled();
    });
  });

  describe("the final of a Seedance 2.5 draft (inner#2410 design 5.3)", () => {
    const FINAL = "seedance-2.5-draft-final";
    const DRAFT_TASK = "33333333-3333-4333-8333-333333333333";
    const OTHER_PID = "44444444-4444-4444-8444-444444444444";
    const REF = "orf_0123456789abcdef0123456789abcdef";
    const DAY = 86_400_000;
    /** What the draft's run resolved to, which the final is estimated with. */
    const FROM_DRAFT = { duration: 8, aspect_ratio: "9:16", video_seconds: 0 };

    /**
     * The draft's task row: a single-result Seedance 2.5 draft that finished `days` ago, with what a case changes.
     * @param days - How long ago it finished.
     * @param over - The fields the case sets.
     * @returns The row.
     */
    const draftRow = (days: number, over: Record<string, unknown> = {}): Record<string, unknown> => {
      const finishedAt = new Date(Date.now() - days * DAY);
      return {
        id: DRAFT_TASK, userId: "user-2", projectId: PID, spaceId: SID, taskType: "video", mode: "overwrite",
        model: "seedance-2.5-text-to-video", status: "completed", source: "task",
        params: { prompt: "a fox", draft: true, duration: 8, aspect_ratio: "9:16", resolution: "480p" },
        result: { outputs: [{ url: "https://cdn.test/draft.mp4" }], model: "seedance-2.5-text-to-video", draftRef: REF },
        createdAt: new Date(finishedAt.getTime() - 60_000), startedAt: new Date(finishedAt.getTime() - 50_000), completedAt: finishedAt, updatedAt: finishedAt,
        errorMessage: null, deletedAt: null, billedAt: finishedAt, billedCredits: 1, creditsUsed: 1, durationMs: 50_000,
        arqJobId: "job-0", providerResultUrl: null, providerTaskId: null,
        ...over,
      };
    };

    /**
     * A final of the draft's result `resultIndex` at 1080p.
     * @param resultIndex - The draft's result.
     * @returns The request's fields.
     */
    const final = (resultIndex = 0): Partial<TaskCreateInput> => ({
      task_type: "video",
      model: FINAL,
      params: { draft_of: { taskId: DRAFT_TASK, resultIndex }, resolution: "1080p" },
    });

    /**
     * Admit a final and read why it was refused.
     * @param resultIndex - The draft's result.
     * @returns The refusal's reason and status.
     */
    async function refusedFinal(resultIndex = 0): Promise<{ reason: string; status: number | undefined }> {
      const admitted = await admit(final(resultIndex));
      expect(admitted.outcome).toBe("refused");
      if (admitted.outcome !== "refused") throw new Error("admitted");
      expect(h.reserveCredits).not.toHaveBeenCalled();
      expect(h.admitGeneration).not.toHaveBeenCalled();
      expect(h.queueAdd).not.toHaveBeenCalled();
      return { reason: admitted.refusal.reason, status: (admitted.refusal.error as { statusCode?: number }).statusCode };
    }

    beforeEach(() => {
      h.catalog.video = [{ name: FINAL, display_name: "Seedance 2.5" }];
      h.getTask.mockImplementation(async (id: string) => (id === DRAFT_TASK ? draftRow(2) : null));
      h.loadProjectRole.mockImplementation(async (_userId: string, projectId: string) => (projectId === PID ? "editor" : "viewer"));
    });

    it("fills the duration, ratio and input video seconds in from the draft, estimates and queues with them, and puts no reference on the job", async () => {
      const admitted = await admit(final());
      expect(admitted.outcome).toBe("admitted");
      const params = { draft_of: { taskId: DRAFT_TASK, resultIndex: 0 }, resolution: "1080p", ...FROM_DRAFT };
      expect(h.estimateTaskCredits).toHaveBeenCalledWith(FINAL, expect.objectContaining({ params: expect.objectContaining(params) }), undefined);
      expect(h.queueAdd).toHaveBeenCalledWith("execute-task", expect.objectContaining({ model: FINAL, params: expect.objectContaining(params) }), expect.anything());
      expect(JSON.stringify(h.queueAdd.mock.calls)).not.toContain("orf_");
      expect(JSON.stringify(h.admitGeneration.mock.calls)).not.toContain("orf_");
    });

    it("admits a final of the second result of a draft of several, whose reference is on that result's step", async () => {
      h.getTask.mockImplementation(async (id: string) => (id === DRAFT_TASK ? draftRow(2, { params: { prompt: "a fox", draft: true, duration: 8, aspect_ratio: "9:16", output_count: 2 }, result: { cells: [{ index: 0, status: "failed" }, { index: 1, status: "done" }] } }) : null));
      h.listSteps.mockImplementation(async (taskId: string) => (taskId === DRAFT_TASK
        ? [
            { id: "s0", taskId, position: 0, kind: "generate", itemIndex: null, status: "failed", predictionId: null, output: { type: "generationResult", error: "nsfw" } },
            { id: "s1", taskId, position: 1, kind: "generate", itemIndex: null, status: "done", predictionId: null, output: { type: "generationResult", draftRef: REF } },
          ]
        : []));
      expect((await admit(final(1))).outcome).toBe("admitted");
      vi.clearAllMocks();
      // Its first result failed and holds no reference.
      expect((await refusedFinal(0)).status).toBe(422);
    });

    it("refuses a draft task that does not exist, one that failed, one this user cannot edit and one past its 14 days, each with 422 and its own reason", async () => {
      const seen: Record<string, { reason: string; status: number | undefined }> = {};
      h.getTask.mockResolvedValue(null);
      seen.missing = await refusedFinal();
      vi.clearAllMocks();
      h.getTask.mockResolvedValue(draftRow(2, { status: "failed", errorMessage: "internal", result: { settledAt: new Date().toISOString() } }));
      seen.failed = await refusedFinal();
      vi.clearAllMocks();
      h.getTask.mockResolvedValue(draftRow(2, { projectId: OTHER_PID }));
      seen.noEdit = await refusedFinal();
      vi.clearAllMocks();
      h.getTask.mockResolvedValue(draftRow(15));
      seen.expired = await refusedFinal();
      expect(Object.values(seen).map((s) => s.status)).toEqual([422, 422, 422, 422]);
      expect(new Set(Object.values(seen).map((s) => s.reason)).size).toBe(4);
    });

    it("refuses a finished run that holds no reference, as a result it cannot finish", async () => {
      h.getTask.mockResolvedValue(draftRow(2, { params: { prompt: "a fox", draft: false }, result: { outputs: [{ url: "https://cdn.test/plain.mp4" }] } }));
      const refless = await refusedFinal();
      h.getTask.mockResolvedValue(null);
      vi.clearAllMocks();
      const missing = await refusedFinal();
      expect(refless.status).toBe(422);
      expect(refless.reason).not.toBe(missing.reason);
    });

    it("refuses a draft on a Project the user has no role on, as it refuses one they only view", async () => {
      h.loadProjectRole.mockImplementation(async (_userId: string, projectId: string) => (projectId === PID ? "editor" : null));
      h.getTask.mockResolvedValue(draftRow(2, { projectId: OTHER_PID }));
      const none = await refusedFinal();
      vi.clearAllMocks();
      h.loadProjectRole.mockImplementation(async (_userId: string, projectId: string) => (projectId === PID ? "editor" : "viewer"));
      h.getTask.mockResolvedValue(draftRow(2, { projectId: OTHER_PID }));
      const viewer = await refusedFinal();
      expect(none).toEqual(viewer);
      expect(none.status).toBe(422);
    });

    it("refuses draft_of on any model other than the final with a 422, before anything is held", async () => {
      h.catalog.video = [{ name: FINAL, display_name: "Seedance 2.5" }, { name: "seedance-2.5-text-to-video", display_name: "Seedance 2.5" }];
      for (const over of [
        { task_type: "image" as const, model: "test-model", params: { prompt: "<p>a fox</p>", draft_of: { taskId: DRAFT_TASK, resultIndex: 0 } } },
        { task_type: "video" as const, model: "seedance-2.5-text-to-video", params: { prompt: "<p>a fox</p>", draft: true, draft_of: { taskId: DRAFT_TASK, resultIndex: 0 } } },
      ]) {
        vi.clearAllMocks();
        const admitted = await admit(over);
        expect(admitted.outcome, over.model).toBe("refused");
        if (admitted.outcome !== "refused") throw new Error("admitted");
        expect(admitted.refusal.error).toBeInstanceOf(ValidationError);
        expect((admitted.refusal.error as { statusCode?: number }).statusCode).toBe(422);
        expect(h.reserveCredits).not.toHaveBeenCalled();
        expect(h.admitGeneration).not.toHaveBeenCalled();
        expect(h.queueAdd).not.toHaveBeenCalled();
      }
    });

    it("runs a final with exactly the draft's own fields, whatever else the request sent", async () => {
      // An image-to-video draft: the first frame decided its ratio, so it names none.
      h.getTask.mockResolvedValue(draftRow(2, {
        model: "seedance-2.5-image-to-video",
        params: { prompt: "a fox", draft: true, duration: 8, image: "https://cdn.test/first.png", resolution: "480p" },
      }));
      const admitted = await admit({
        task_type: "video",
        model: FINAL,
        params: { draft_of: { taskId: DRAFT_TASK, resultIndex: 0 }, resolution: "1080p", aspect_ratio: "1:1", generate_audio: true, mystery: 7 },
      });
      expect(admitted.outcome).toBe("admitted");
      const exact = { draft_of: { taskId: DRAFT_TASK, resultIndex: 0 }, resolution: "1080p", duration: 8, video_seconds: 0 };
      expect((h.estimateTaskCredits.mock.calls[0]?.[1] as { params: Record<string, unknown> }).params).toEqual(exact);
      expect((h.queueAdd.mock.calls[0]?.[1] as { params: Record<string, unknown> }).params).toEqual(exact);
    });

    it("keeps the draft's own ratio over one the request sent", async () => {
      const admitted = await admit({
        task_type: "video",
        model: FINAL,
        params: { draft_of: { taskId: DRAFT_TASK, resultIndex: 0 }, resolution: "1080p", aspect_ratio: "1:1", generate_audio: false },
      });
      expect(admitted.outcome).toBe("admitted");
      const exact = { draft_of: { taskId: DRAFT_TASK, resultIndex: 0 }, resolution: "1080p", ...FROM_DRAFT };
      expect((h.queueAdd.mock.calls[0]?.[1] as { params: Record<string, unknown> }).params).toEqual(exact);
    });

    it.each([
      ["failed", { status: "failed", errorMessage: "internal", completedAt: null }],
      ["still running", { status: "running", completedAt: null, result: null }],
    ])("refuses a draft task that %s in a Project the user cannot edit as draft_no_access", async (_name, over) => {
      for (const role of ["viewer", null]) {
        vi.clearAllMocks();
        h.loadProjectRole.mockImplementation(async (_userId: string, projectId: string) => (projectId === PID ? "editor" : role));
        h.getTask.mockResolvedValue(draftRow(2, { projectId: OTHER_PID, ...over }));
        const refused = await refusedFinal();
        expect(refused.reason, `role ${String(role)}`).toBe("draft_no_access");
        expect(refused.status).toBe(422);
      }
    });

    it("admits a final exactly when the draft has a reference, the user edits its Project and it is younger than 14 days (property)", async () => {
      await fc.assert(fc.asyncProperty(
        fc.double({ min: 0, max: 30, noNaN: true }),
        fc.constantFrom("owner", "editor", "commenter", "viewer", null),
        fc.boolean(),
        async (days, role, referenced) => {
          vi.clearAllMocks();
          h.reserveCredits.mockResolvedValue({ ok: true });
          h.storageFullFor.mockResolvedValue(null);
          h.admitGeneration.mockImplementation(async (...args: unknown[]) => ({ id: args[8] as string }));
          h.open.mockResolvedValue({ id: "row-1", counts: COUNTS });
          h.queueAdd.mockResolvedValue({ id: "job-1" });
          h.loadProjectRole.mockImplementation(async (_userId: string, projectId: string) => (projectId === PID ? "editor" : role));
          const row = draftRow(days, { projectId: OTHER_PID });
          if (!referenced) row.result = { outputs: [{ url: "https://cdn.test/plain.mp4" }] };
          h.getTask.mockResolvedValue(row);
          const admitted = await admit(final());
          const editable = role === "owner" || role === "editor";
          expect(admitted.outcome).toBe(referenced && editable && days < 14 ? "admitted" : "refused");
        },
      ), { numRuns: 100 });
    });
  });
});
