// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Relaxed moderation is refused to a press made in mainland China (inner#2429 design 3.2 to 3.4): with relaxed
 * moderation on, admission first asks for the enterprise agreement (`relaxed_moderation_not_allowed`) and then for the
 * presser's region (`relaxed_moderation_region`), both before any credit is held. A canvas request is judged by the
 * region of the request itself; a proposal card's step by the region stored on it when the card was pressed
 * (`pressedInMainland`), which never reaches the model; a Seedance 2.5 final by its draft's own relaxed moderation.
 * The collaborators that write are doubles, as in `generation-admission.test.ts`.
 */

import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  inMainland: vi.fn(),
  loadProjectRole: vi.fn(),
  findOwnerStudioId: vi.fn(),
  hasActiveAgreement: vi.fn(),
  queueAdd: vi.fn(),
  withActorAdmission: vi.fn(),
  catalog: { image: [] as Array<{ name: string; display_name: string }>, video: [] as Array<{ name: string; display_name: string }>, audio: [], tts: [], three_d: [], total: 0 },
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
  readRunStep: vi.fn(),
  failOpen: vi.fn(),
  admitRunStep: vi.fn(),
  failTask: vi.fn(),
  publishPlaces: vi.fn(),
  startWaiting: vi.fn(),
  listPlacesForTask: vi.fn(),
  recordActivity: vi.fn(),
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // The pause has its own integration tests (inner#2522); here nothing is paused.
  generationAdmissionRepo: { assertOpen: async () => {}, assertOpenNow: async () => {} },
  requestInMainlandChina: h.inMainland,
  withActorAdmission: h.withActorAdmission,
  projectAuthService: { loadProjectRole: h.loadProjectRole },
  projectsRepo: { findOwnerStudioId: h.findOwnerStudioId },
  hasActiveAgreement: h.hasActiveAgreement,
  createQueue: () => ({ add: h.queueAdd }),
  defaultJobOpts: () => ({ attempts: 3 }),
  getNodeTaskConfig: () => ({ default_budget_ms: 7_200_000, draft_valid_days: 14 }),
  getStreamRedis: () => ({}),
  getStorageAdapter: async () => ({ keyFromUrl: (url: string) => (url.startsWith("https://cdn.test/") ? url.slice("https://cdn.test/".length) : null) }),
  env: { CHARGING_ENABLED: true },
  // A run step's admission decides inside one transaction under the user's lock.
  db: { transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn({}) },
  lockActorAccess: async () => undefined,
  readAccountAccess: async () => ({ status: "active", accessVersion: 3 }),
  accountActivityRepo: { recordActivity: h.recordActivity },
}));
vi.mock("@domain/model-catalog/model-catalog.js", async (importOriginal) => ({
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
vi.mock("@domain/provider/provider-keys.js", () => ({ resolveKeys: h.resolveKeys, runCallsLlm: () => false }));
vi.mock("@domain/credit/creditHold.service.js", () => ({ reserveCredits: h.reserveCredits, releaseHold: h.releaseHold, judgeBalanceAdmission: vi.fn() }));
vi.mock("@domain/asset/storage-full.js", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), storageFullFor: h.storageFullFor }));
vi.mock("@domain/task/admit-generation.js", () => ({ admitGeneration: h.admitGeneration }));
vi.mock("@domain/task/task.service.js", () => ({ markFailed: h.markFailed, setJobId: h.setJobId, getByIdInternal: h.getTask }));
vi.mock("@domain/task/task.repo.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getTaskById: h.getTask,
  readRunStep: h.readRunStep,
  failOpen: h.failOpen,
  admitRunStep: h.admitRunStep,
}));
vi.mock("@domain/task/upstreamStep.repo.js", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), listSteps: h.listSteps }));
vi.mock("@domain/asset/asset.repo.js", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), findLiveByStorageKey: h.findLiveByStorageKey }));
vi.mock("@domain/task/running-slot.service.js", () => ({
  withPendingTask: async <T>(_taskId: string, callback: () => Promise<T>): Promise<T> => callback(),
  failTask: h.failTask,
  publishPlaces: h.publishPlaces,
}));
vi.mock("@domain/node-task/node-task.repo.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  startWaiting: h.startWaiting,
  listPlacesForTask: h.listPlacesForTask,
}));
vi.mock("@domain/node-task/node-task.service.js", () => ({ open: h.open, settle: h.settle }));
vi.mock("@domain/canvas-node/node-state-events.js", () => ({ emitNodeTaskCounts: h.emit }));

import type { TaskCreateInput } from "@breatic/shared";
import { admitGenerationRequest, admitGenerationRun } from "@domain/task/generation-admission.service.js";

const PID = "11111111-1111-4111-8111-111111111111";
const SID = "22222222-2222-4222-9222-222222222222";
const NODE = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";
const STEP = "55555555-5555-4555-8555-555555555555";
const COUNTS = { running: 1, waiting: 0, done: 0, failed: 0, expired: 0 };
const NOT_ALLOWED = "relaxed_moderation_not_allowed";
const REGION = "relaxed_moderation_region";

/**
 * What admission should come to for a run with relaxed moderation set to `relaxed`, a payer that has an agreement or
 * not, pressed in mainland China or not: the agreement is asked first, then the region.
 * @param relaxed - The run's relaxed_moderation value.
 * @param enterprise - Whether the payer has an enterprise agreement in force.
 * @param inMainland - Whether the press came from mainland China.
 * @returns The refusal's reason, or "admitted".
 */
function expected(relaxed: unknown, enterprise: boolean, inMainland: boolean): string {
  if (relaxed !== true) return "admitted";
  if (!enterprise) return NOT_ALLOWED;
  return inMainland ? REGION : "admitted";
}

/**
 * Admit a canvas request with these params, as the route does.
 * @param params - The request's params.
 * @param over - Other fields the case sets.
 * @returns What it came to.
 */
function admitRequest(params: Record<string, unknown>, over: Partial<TaskCreateInput> = {}): ReturnType<typeof admitGenerationRequest> {
  return admitGenerationRequest({
    userId: "user-1",
    accessVersion: 3,
    request: { project_id: PID, space_id: SID, task_type: "image", mode: "overwrite", target_node_id: NODE, params, model: "test-model", source: "task", ...over },
  });
}

/**
 * A proposal card's step, waiting on nothing, stored with these params.
 * @param params - Its stored params, as `startRun` wrote them.
 * @returns The step as the repository reads it.
 */
function stepRow(params: Record<string, unknown>): Record<string, unknown> {
  return {
    task: {
      id: STEP, userId: "user-1", projectId: PID, spaceId: SID, taskType: "image", mode: "overwrite", model: "test-model",
      status: "pending", source: "task", params, arqJobId: null,
    },
    waitsOn: [],
    admittedAccessVersion: 3,
  };
}

/**
 * Admit a stored step that waits on nothing.
 * @param params - Its stored params.
 * @returns What it came to.
 */
function admitStep(params: Record<string, unknown>): ReturnType<typeof admitGenerationRun> {
  h.readRunStep.mockResolvedValue(stepRow(params));
  return admitGenerationRun({ taskId: STEP, released: false });
}

/**
 * The reason a request or step was refused with, or "admitted".
 * @param outcome - What admission came to.
 * @returns It.
 */
function reasonOf(outcome: { outcome: string; refusal?: { reason: string } }): string {
  return outcome.outcome === "refused" ? (outcome.refusal?.reason ?? "?") : outcome.outcome;
}

/** Nothing was held and nothing queued. */
function expectNothingHeld(): void {
  expect(h.reserveCredits).not.toHaveBeenCalled();
  expect(h.queueAdd).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  h.catalog.image = [{ name: "test-model", display_name: "Test Model" }];
  h.catalog.video = [];
  h.inMainland.mockReturnValue(false);
  h.loadProjectRole.mockResolvedValue("editor");
  h.findOwnerStudioId.mockResolvedValue("s1");
  h.hasActiveAgreement.mockResolvedValue(true);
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
  h.reserveCredits.mockResolvedValue({ ok: true });
  h.storageFullFor.mockResolvedValue(null);
  h.admitGeneration.mockImplementation(async (...args: unknown[]) => ({ id: args[8] as string }));
  h.open.mockResolvedValue({ id: "row-1", counts: COUNTS });
  h.settle.mockResolvedValue({ applied: true, landed: true, counts: COUNTS });
  h.queueAdd.mockResolvedValue({ id: "job-1" });
  h.setJobId.mockResolvedValue(undefined);
  h.getTask.mockResolvedValue(null);
  h.listSteps.mockResolvedValue([]);
  h.findLiveByStorageKey.mockResolvedValue(null);
  h.failOpen.mockResolvedValue(true);
  h.admitRunStep.mockResolvedValue(undefined);
  h.failTask.mockResolvedValue({ failed: true, publishFailures: [] });
  h.publishPlaces.mockResolvedValue([]);
  h.startWaiting.mockResolvedValue([]);
  h.listPlacesForTask.mockResolvedValue([]);
  h.recordActivity.mockResolvedValue(undefined);
});

/** Every combination of relaxed moderation on or off, an agreement or none, in mainland China or not. */
const COMBOS: Array<[boolean, boolean, boolean]> = [true, false].flatMap((relaxed) =>
  [true, false].flatMap((enterprise) => [true, false].map((inMainland) => [relaxed, enterprise, inMainland] as [boolean, boolean, boolean])));

describe("a canvas request (POST /canvas/tasks)", () => {
  it.each(COMBOS)("relaxed %s, enterprise %s, in mainland China %s", async (relaxed, enterprise, inMainland) => {
    h.hasActiveAgreement.mockResolvedValue(enterprise);
    h.inMainland.mockReturnValue(inMainland);
    const admitted = await admitRequest({ prompt: "a fox", relaxed_moderation: relaxed });
    const want = expected(relaxed, enterprise, inMainland);
    expect(reasonOf(admitted)).toBe(want);
    if (want !== "admitted") expectNothingHeld();
  });

  it("refuses the region with a 403 and logs its reason", async () => {
    h.inMainland.mockReturnValue(true);
    const admitted = await admitRequest({ prompt: "a fox", relaxed_moderation: true });
    expect(admitted.outcome).toBe("refused");
    if (admitted.outcome !== "refused") return;
    expect(admitted.refusal.reason).toBe(REGION);
    expect((admitted.refusal.error as { statusCode?: number }).statusCode).toBe(403);
    expect(admitted.refusal.log).toEqual({ reason: REGION });
    expect(h.admitGeneration).not.toHaveBeenCalled();
    expect(h.open).not.toHaveBeenCalled();
  });

  it("asks the agreement before the region, so a payer without one is told the cause it always was", async () => {
    h.hasActiveAgreement.mockResolvedValue(false);
    h.inMainland.mockReturnValue(true);
    expect(reasonOf(await admitRequest({ prompt: "a fox", relaxed_moderation: true }))).toBe(NOT_ALLOWED);
  });

  it("judges the request's own region, whatever region its params claim", async () => {
    h.inMainland.mockReturnValue(true);
    const admitted = await admitRequest({ prompt: "a fox", relaxed_moderation: true, pressedInMainland: false });
    expect(reasonOf(admitted)).toBe(REGION);
    expectNothingHeld();
  });

  it("never holds credits for a run it refuses (property)", async () => {
    await fc.assert(fc.asyncProperty(
      fc.oneof(fc.constant(true), fc.constant(false), fc.constant(undefined), fc.constant("true"), fc.constant(1)),
      fc.boolean(),
      fc.boolean(),
      async (relaxed, enterprise, inMainland) => {
        h.reserveCredits.mockClear();
        h.queueAdd.mockClear();
        h.hasActiveAgreement.mockResolvedValue(enterprise);
        h.inMainland.mockReturnValue(inMainland);
        const admitted = await admitRequest({ prompt: "a fox", relaxed_moderation: relaxed });
        const want = expected(relaxed, enterprise, inMainland);
        expect(reasonOf(admitted)).toBe(want);
        if (admitted.outcome === "refused") expectNothingHeld();
      },
    ), { numRuns: 100 });
  });
});

describe("a proposal card's step (admitGenerationRun)", () => {
  it.each(COMBOS)("relaxed %s, enterprise %s, pressed in mainland China %s", async (relaxed, enterprise, pressedInMainland) => {
    h.hasActiveAgreement.mockResolvedValue(enterprise);
    const outcome = await admitStep({ prompt: "a fox", relaxed_moderation: relaxed, pressedInMainland });
    const want = expected(relaxed, enterprise, pressedInMainland);
    expect(reasonOf(outcome)).toBe(want);
    if (want !== "admitted") {
      expectNothingHeld();
      expect(h.admitRunStep).not.toHaveBeenCalled();
      // The cause is written on the step's node, as every refusal of a step is.
      expect(h.failOpen).toHaveBeenCalledWith(STEP, expect.stringContaining(want), expect.anything());
    }
  });

  it("is judged by the region stored when the card was pressed, not by the request that admits it", async () => {
    // A later step released by the worker, or a press from abroad admitted while some other request is in scope.
    h.inMainland.mockReturnValue(true);
    expect(reasonOf(await admitStep({ prompt: "a fox", relaxed_moderation: true, pressedInMainland: false }))).toBe("admitted");
    vi.clearAllMocks();
    h.inMainland.mockReturnValue(false);
    h.readRunStep.mockReset();
    expect(reasonOf(await admitStep({ prompt: "a fox", relaxed_moderation: true, pressedInMainland: true }))).toBe(REGION);
    expectNothingHeld();
  });

  it("judges a step released after waiting by its stored region too", async () => {
    h.readRunStep.mockResolvedValue({ ...stepRow({ prompt: "a fox", relaxed_moderation: true, pressedInMainland: true }), waitsOn: ["up-1"] });
    const outcome = await admitGenerationRun({ taskId: STEP, params: { prompt: "a fox", relaxed_moderation: true, pressedInMainland: true }, released: true });
    expect(reasonOf(outcome)).toBe(REGION);
    expectNothingHeld();
  });

  it.each([
    ["absent, on a step stored before this change", {}],
    ["a string", { pressedInMainland: "true" }],
    ["a number", { pressedInMainland: 1 }],
    ["null", { pressedInMainland: null }],
  ])("admits a step whose stored region is %s, as outside mainland China", async (_name, stored) => {
    h.inMainland.mockReturnValue(true);
    const outcome = await admitStep({ prompt: "a fox", relaxed_moderation: true, ...stored });
    expect(reasonOf(outcome)).toBe("admitted");
    const ran = h.admitRunStep.mock.calls[0]?.[1] as { params: Record<string, unknown> } | undefined;
    expect(ran?.params).not.toHaveProperty("pressedInMainland");
  });

  it("keeps the stored region out of what the step runs with and what its job carries", async () => {
    const outcome = await admitStep({ prompt: "a fox", relaxed_moderation: true, pressedInMainland: false });
    expect(outcome.outcome).toBe("admitted");
    const ran = h.admitRunStep.mock.calls[0]?.[1] as { params: Record<string, unknown> };
    expect(ran.params).not.toHaveProperty("pressedInMainland");
    const job = h.queueAdd.mock.calls[0]?.[1] as { params: Record<string, unknown> };
    expect(job.params).not.toHaveProperty("pressedInMainland");
    const estimated = h.estimateTaskCredits.mock.calls[0]?.[1] as { params: Record<string, unknown> };
    expect(estimated.params).not.toHaveProperty("pressedInMainland");
  });

  it("never holds credits for a step it refuses (property)", async () => {
    await fc.assert(fc.asyncProperty(
      fc.oneof(fc.constant(true), fc.constant(false), fc.constant(undefined)),
      fc.boolean(),
      fc.oneof(fc.boolean(), fc.constant(undefined), fc.constant("true"), fc.constant(null)),
      fc.boolean(),
      async (relaxed, enterprise, pressed, requestInMainland) => {
        h.reserveCredits.mockClear();
        h.queueAdd.mockClear();
        h.admitRunStep.mockClear();
        h.hasActiveAgreement.mockResolvedValue(enterprise);
        h.inMainland.mockReturnValue(requestInMainland);
        const stored: Record<string, unknown> = { prompt: "a fox", relaxed_moderation: relaxed };
        if (pressed !== undefined) stored.pressedInMainland = pressed;
        const outcome = await admitStep(stored);
        expect(reasonOf(outcome)).toBe(expected(relaxed, enterprise, pressed === true));
        if (outcome.outcome === "refused") {
          expectNothingHeld();
          expect(h.admitRunStep).not.toHaveBeenCalled();
        }
      },
    ), { numRuns: 100 });
  });
});

describe("the final of a Seedance 2.5 draft (inner#2410)", () => {
  const FINAL = "seedance-2.5-draft-final";
  const DRAFT_TASK = "33333333-3333-4333-8333-333333333333";
  const REF = "orf_0123456789abcdef0123456789abcdef";

  /**
   * A draft that finished two days ago, its relaxed moderation as given.
   * @param relaxed - Its params' relaxed_moderation, or undefined for none.
   * @returns Its task row.
   */
  const draftRow = (relaxed: boolean | undefined): Record<string, unknown> => {
    const finishedAt = new Date(Date.now() - 2 * 86_400_000);
    return {
      id: DRAFT_TASK, userId: "user-1", projectId: PID, spaceId: SID, taskType: "video", mode: "overwrite",
      model: "seedance-2.5-text-to-video", status: "completed", source: "task",
      params: { prompt: "a fox", draft: true, duration: 8, aspect_ratio: "9:16", resolution: "480p", ...(relaxed === undefined ? {} : { relaxed_moderation: relaxed }) },
      result: { outputs: [{ url: "https://cdn.test/draft.mp4" }], model: "seedance-2.5-text-to-video", draftRef: REF },
      createdAt: finishedAt, startedAt: finishedAt, completedAt: finishedAt, updatedAt: finishedAt,
      errorMessage: null, deletedAt: null, billedAt: finishedAt, billedCredits: 1, creditsUsed: 1, durationMs: 50_000,
      arqJobId: "job-0", providerResultUrl: null, providerTaskId: null,
    };
  };

  /**
   * Admit a final of the draft at 1080p.
   * @returns What it came to.
   */
  const admitFinal = (): ReturnType<typeof admitGenerationRequest> =>
    admitRequest({ draft_of: { taskId: DRAFT_TASK, resultIndex: 0 }, resolution: "1080p" }, { task_type: "video", model: FINAL });

  beforeEach(() => {
    h.catalog.video = [{ name: FINAL, display_name: "Seedance 2.5" }];
  });

  it.each(COMBOS)("draft relaxed %s, enterprise %s, in mainland China %s", async (relaxed, enterprise, inMainland) => {
    h.getTask.mockImplementation(async (id: string) => (id === DRAFT_TASK ? draftRow(relaxed) : null));
    h.hasActiveAgreement.mockResolvedValue(enterprise);
    h.inMainland.mockReturnValue(inMainland);
    const admitted = await admitFinal();
    const want = expected(relaxed, enterprise, inMainland);
    expect(reasonOf(admitted)).toBe(want);
    if (want !== "admitted") expectNothingHeld();
  });

  it("runs a relaxed draft's admitted final without relaxed moderation in its params", async () => {
    h.getTask.mockImplementation(async (id: string) => (id === DRAFT_TASK ? draftRow(true) : null));
    const admitted = await admitFinal();
    expect(admitted.outcome).toBe("admitted");
    // The agreement was asked for the draft's relaxed moderation, yet the final's model params carry none.
    expect(h.hasActiveAgreement).toHaveBeenCalledWith("s1");
    const job = h.queueAdd.mock.calls[0]?.[1] as { params: Record<string, unknown> };
    expect(job.params).not.toHaveProperty("relaxed_moderation");
  });

  it("admits a final of a draft without relaxed moderation in mainland China, asking nothing of the agreement", async () => {
    h.getTask.mockImplementation(async (id: string) => (id === DRAFT_TASK ? draftRow(undefined) : null));
    h.hasActiveAgreement.mockResolvedValue(false);
    h.inMainland.mockReturnValue(true);
    expect((await admitFinal()).outcome).toBe("admitted");
    expect(h.hasActiveAgreement).not.toHaveBeenCalled();
  });
});
