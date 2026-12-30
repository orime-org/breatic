// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Tasks route tests — list, get, canvas task creation.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { serializeCreditMicro } from "@breatic/shared";
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  tool: (c: Record<string, unknown>) => c,
  streamText: vi.fn(), generateText: vi.fn(), stepCountIs: vi.fn(),
}));

vi.mock("@breatic/core", async (importOriginal) => {
  const { coreMock } = await import("../helpers/mock-core.js");
  return coreMock(importOriginal);
});

vi.mock("@breatic/domain", async () => {
  const { domainMock } = await import("../helpers/mock-core.js");
  return domainMock();
});

vi.mock("@server/modules", async (importOriginal) => {
  const { serverModulesMock } = await import("../helpers/mock-core.js");
  return serverModulesMock(importOriginal);
});

import { createApp } from "../../app.js";
// The real constant, from the source rather than the barrel: this file
// mocks `@breatic/domain`, and a value typed out here again would be a
// second copy of the very thing the assertions are checking against.
import { UNDERSTAND_PINS } from "../../../../domain/src/understand/types.js";

import { AppError, ForbiddenError, HoldRefused, ValidationError } from "@breatic/core";

/** An account out of storage, as the storage gate judges it. */
const FULL_STORAGE = { studioId: "studio-1", adminUserId: "admin-1", storageBytes: 100, usedBytes: 100, enterprise: false };
import { mocks, mockQueueAdd } from "../helpers/mock-core.js";

// The run-once routes need a key per press; the Redis double in mock-core
// answers every claim as a first press, so one key serves the whole file.
const AUTH = {
  Cookie: "breatic_session=valid-token",
  "Content-Type": "application/json",
  "Idempotency-Key": "test-press",
};

describe("Tasks routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projectService.assertAccess.mockResolvedValue(undefined);
    mocks.taskService.create.mockResolvedValue({ id: "task-1", taskType: "image" });
    mocks.creditHoldService.reserveCredits.mockResolvedValue({ ok: true });
  });

  describe("GET /tasks — list", () => {
    it("returns task list", async () => {
      mocks.taskService.list.mockResolvedValue([
        { id: "task-1", taskType: "image", status: "completed" },
      ]);

      const app = createApp();
      const res = await app.request("/api/v1/tasks?limit=10&offset=0", { headers: AUTH });

      expect(res.status).toBe(200);
    });
  });

  describe("GET /tasks/:id — get", () => {
    it("returns a single task", async () => {
      mocks.taskService.get.mockResolvedValue({
        id: "task-1", taskType: "image", status: "completed", userId: "user-1",
      });

      const app = createApp();
      const res = await app.request("/api/v1/tasks/task-1", { headers: AUTH });

      expect(res.status).toBe(200);
    });
  });

  // v10: every canvas task is project + Space scoped (worker writes
  // back to `project-{pid}/canvas-{spaceId}`). Both UUIDs are required.
  const PID = "11111111-1111-4111-8111-111111111111";
  const SID = "22222222-2222-4222-9222-222222222222";

  describe("POST /canvas/tasks — create canvas task", () => {
    // The admission itself (gates and their order, the hold under the task's id, the storage gate after it, the rows
    // and the job, and what every way out leaves) is domain's and pinned by its own suite
    // (packages/domain/src/task/__tests__/generation-admission.test.ts); this route only parses and answers.
    const BODY = {
      task_type: "image",
      params: { prompt: "a cat" },
      model: "test-model",
      source: "task",
      project_id: PID,
      space_id: SID,
      mode: "overwrite",
      target_node_id: "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11",
    };

    /**
     * Send a run.
     * @param body - What it asks for.
     * @param headers - The headers it carries.
     * @returns The response.
     */
    async function send(body: Record<string, unknown> = BODY, headers: Record<string, string> = AUTH): Promise<Response> {
      return createApp().request("/api/v1/canvas/tasks", { method: "POST", headers, body: JSON.stringify(body) });
    }

    beforeEach(() => {
      mocks.admitGenerationRequest.mockResolvedValue({ outcome: "admitted", taskId: "task-1", failures: [] });
    });

    it("admits the run the request describes, as the caller, and answers 201 with its task", async () => {
      const res = await send();

      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({ data: { task_id: "task-1", status: "pending" } });
      expect(mocks.admitGenerationRequest).toHaveBeenCalledWith({
        userId: "user-1",
        accessVersion: 0,
        request: expect.objectContaining({ ...BODY, params: { prompt: "a cat" } }),
      });
    });

    it("rejects without auth, admitting nothing", async () => {
      const res = await send(BODY, { "Content-Type": "application/json", "Idempotency-Key": "test-press" });

      expect(res.status).toBe(401);
      expect(mocks.admitGenerationRequest).not.toHaveBeenCalled();
    });

    it("refuses a body that names no Space before admitting anything", async () => {
      const res = await send({ ...BODY, space_id: undefined });

      expect(res.status).toBe(422);
      expect(mocks.admitGenerationRequest).not.toHaveBeenCalled();
    });

    it("answers a gate refusal with its own status and sentence, and logs the lines domain names for it", async () => {
      const refusal = { reason: "missing_source", error: new ValidationError("needs a source"), log: { reason: "missing_source" } };
      mocks.admitGenerationRequest.mockResolvedValue({ outcome: "refused", refusal, failures: [] });
      mocks.reportRefusal.mockResolvedValueOnce([{ level: "warn", event: "execute_gate_rejected", fields: { reason: "missing_source" } }]);
      const res = await send();

      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: { message: string } }).error.message).toBe("needs a source");
      expect(mocks.reportRefusal).toHaveBeenCalledWith(refusal, "generate");
      expect(mocks.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ userId: "user-1", projectId: PID, model: "test-model", reason: "missing_source" }), "execute_gate_rejected");
    });

    it("answers a refusal with its own status", async () => {
      mocks.admitGenerationRequest.mockResolvedValue({
        outcome: "refused",
        refusal: { reason: "no_access", error: new ForbiddenError("forbidden") },
        failures: [],
      });
      const res = await send();

      expect(res.status).toBe(403);
    });

    it("explains a balance refusal as the 402 sentence every run's admission answers with", async () => {
      mocks.admitGenerationRequest.mockResolvedValue({
        outcome: "refused",
        refusal: { reason: "no_credits", error: new HoldRefused("user-1", 5, { studioId: "s1", spendable: serializeCreditMicro(0n), held: serializeCreditMicro(0n), available: serializeCreditMicro(0n) }) },
        failures: [],
      });
      const res = await send();

      expect(res.status).toBe(402);
      expect(((await res.json()) as { error: { message: string } }).error.message).toBe("server.credit.none");
    });

    it("answers a failure after the hold with its own error, logging it and what did not go out", async () => {
      const lost = new Error("stream down");
      mocks.admitGenerationRequest.mockResolvedValue({
        outcome: "failed", error: new Error("redis down"), failures: [{ level: "error", event: "node_task_counts_publish_failed", fields: { err: lost } }],
      });
      const res = await send();

      expect(res.status).toBe(500);
      expect(mocks.logger.error).toHaveBeenCalledWith(expect.objectContaining({ userId: "user-1", projectId: PID, err: lost }), "node_task_counts_publish_failed");
    });

    it("accepts a second overwrite onto a node that already has one running (#186)", async () => {
      // A node carries several tasks at once; whichever result the user keeps is decided on its task list.
      const first = await send();
      const second = await send(BODY, { ...AUTH, "Idempotency-Key": "second-press" });

      expect([first.status, second.status]).toEqual([201, 201]);
      expect(mocks.admitGenerationRequest).toHaveBeenCalledTimes(2);
    });

    it("hands a storage refusal to domain, which tells the Studio's admin, and answers 507", async () => {
      const refusal = { reason: "storage_full", error: new AppError(507, "full"), full: FULL_STORAGE };
      mocks.admitGenerationRequest.mockResolvedValue({ outcome: "refused", refusal, failures: [] });
      mocks.reportRefusal.mockResolvedValueOnce([{ level: "info", event: "storage_quota_exceeded", fields: { studioId: "studio-1", purpose: "generate" } }]);
      const res = await send();

      expect(res.status).toBe(507);
      expect(mocks.reportRefusal).toHaveBeenCalledWith(refusal, "generate");
      expect(mocks.logger.info).toHaveBeenCalledWith(expect.objectContaining({ studioId: "studio-1", purpose: "generate" }), "storage_quota_exceeded");
    });
  });

  describe("POST /canvas/runs — run a proposal card's group", () => {
    const NODE = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";
    const RUN = {
      project_id: PID,
      space_id: SID,
      steps: [{
        step: 0,
        node_id: NODE,
        request: { task_type: "image", params: { prompt: "a cat" }, model: "test-model", source: "task", project_id: PID, space_id: SID, mode: "overwrite", target_node_id: NODE },
      }],
    };

    it("hands each refused step to domain and logs its lines with the step, and still answers 201 with every step", async () => {
      const refusal = { reason: "storage_full", error: new AppError(507, "full"), full: FULL_STORAGE };
      const lost = new Error("stream down");
      mocks.runStepService.startRun.mockResolvedValue({
        steps: [{ node_id: NODE, task_id: "task-1" }],
        refused: [{ taskId: "task-1", refusal }],
        failures: [{ level: "error", event: "run_step_release_failed", fields: { err: lost } }],
      });
      mocks.reportRefusal.mockResolvedValueOnce([{ level: "info", event: "storage_quota_exceeded", fields: { studioId: "studio-1", purpose: "generate" } }]);
      const res = await createApp().request("/api/v1/canvas/runs", { method: "POST", headers: AUTH, body: JSON.stringify(RUN) });

      expect(res.status).toBe(201);
      expect(mocks.reportRefusal).toHaveBeenCalledWith(refusal, "generate");
      expect(mocks.logger.info).toHaveBeenCalledWith(expect.objectContaining({ taskId: "task-1", studioId: "studio-1" }), "storage_quota_exceeded");
      expect(mocks.logger.error).toHaveBeenCalledWith(expect.objectContaining({ projectId: PID, err: lost }), "run_step_release_failed");
    });
  });

  describe("POST /canvas/node-history/snapshot", () => {
    // A text node's words live in the canvas document, and a history row is
    // the only copy of them that survives the next edit. This is the browser's
    // one way to write one, so the endpoint validates what it is handed and
    // asks the same question every write to a project asks.
    it("records what the node holds right now", async () => {
      mocks.nodeHistoryService.recordSnapshot.mockResolvedValue({ id: "h-9" });
      const app = createApp();
      const res = await app.request("/api/v1/canvas/node-history/snapshot", {
        method: "POST",
        headers: AUTH,
        // The row is written against a project and a node. Nothing here reads
        // a Space, and `node_history` has no column for one.
        body: JSON.stringify({
          project_id: PID,
          node_id: "11111111-1111-4111-8111-111111111111",
          text: "A red bicycle against a brick wall.",
        }),
      });

      expect(res.status).toBe(201);
      expect(mocks.projectService.assertAccess).toHaveBeenCalledWith(
        PID,
        expect.any(String),
        "editor",
      );
      expect(mocks.nodeHistoryService.recordSnapshot).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: PID,
          nodeId: "11111111-1111-4111-8111-111111111111",
          content: "A red bicycle against a brick wall.",
        }),
      );
    });

    // A snapshot of nothing is not one: the row would show the user a
    // blank line they cannot tell apart from any other. The browser greys
    // the item out on a node saying nothing; this is the same rule where it
    // is authoritative.
    it("refuses a snapshot of nothing", async () => {
      const app = createApp();
      const res = await app.request("/api/v1/canvas/node-history/snapshot", {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify({
          project_id: PID,
          node_id: "11111111-1111-4111-8111-111111111111",
          text: "",
        }),
      });

      expect(res.status).toBe(422);
      expect(mocks.nodeHistoryService.recordSnapshot).not.toHaveBeenCalled();
    });

    it("refuses a node id that is not one", async () => {
      const app = createApp();
      const res = await app.request("/api/v1/canvas/node-history/snapshot", {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify({
          project_id: PID,
          node_id: "not-a-uuid",
          text: "x",
        }),
      });

      expect(res.status).toBe(422);
    });
  });

  // The node a reading writes to, which the browser built and named before
  // asking. It is an id of ours, the way every node on a canvas is.
  const READ_INTO = "33333333-3333-4333-8333-333333333333";

  describe("POST /canvas/understand — what a refusal leaves behind", () => {
    // The credits are held before the task row and the node's row are
    // written (inner#1968 design 3.10 U9), so a refusal leaves neither: the
    // browser is answered 402 and shows the sentence, and no task is left
    // `pending` for no worker to touch.
    it("writes no task when the balance is short", async () => {
      mocks.creditHoldService.reserveCredits.mockResolvedValue({ ok: false, studioId: "s1", spendable: "0.000000", held: "0.000000", available: "0.000000" });
      const app = createApp();
      const res = await app.request("/api/v1/canvas/understand", {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify({
          project_id: PID,
          space_id: SID,
          source_type: "image",
          source_url: "https://assets.invalid/image/a.png",
          node_ids: ["11111111-1111-4111-8111-111111111111"],
        }),
      });

      expect(res.status).toBe(402);
      expect(mocks.taskService.create).not.toHaveBeenCalled();
      expect(mocks.taskService.markFailed).not.toHaveBeenCalled();
    });
  });

  // The user's language is known at one end only — the browser — and the
  // sentence it decides is written at the other, by the model. This route
  // carries it between them without reading it.
  it.each([
    ["a page of this release", { user_locale: "ja", reader_locale: "ja" }],
    ["a page from before #1378", { reader_locale: "ja" }],
    ["a request naming only the new field", { user_locale: "ja" }],
  ])("carries the user's locale through to the job under both names, from %s", async (_from, locale) => {
    const app = createApp();
    await app.request("/api/v1/canvas/understand", {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({
        project_id: PID,
        space_id: SID,
        source_type: "image",
        source_url: "https://cdn/x.png",
        node_ids: [READ_INTO],
        ...locale,
      }),
    });

    // Both names until the follow-up to #1378: a worker of the previous
    // release still running during the deploy reads only reader_locale.
    expect(mockQueueAdd).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        params: expect.objectContaining({ user_locale: "ja", reader_locale: "ja" }),
      }),
      expect.anything(),
    );
  });

  it("carries what the user asked through to the job (inner#2234)", async () => {
    await createApp().request("/api/v1/canvas/understand", {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({
        project_id: PID,
        space_id: SID,
        source_type: "image",
        source_url: "https://cdn/x.png",
        node_ids: [READ_INTO],
        prompt: "Which brands are visible?",
      }),
    });

    expect(mockQueueAdd).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ params: expect.objectContaining({ prompt: "Which brands are visible?" }) }),
      expect.anything(),
    );
  });

  // The label is what the user sees naming this run in the node's task
  // list, and the two other writers of that column put the model or the tool
  // there — a proper noun, the same in every language. A reading is a model
  // call like any other, so it names the model it pins.
  it("names the row after the model the reading pins", async () => {
    const app = createApp();
    await app.request("/api/v1/canvas/understand", {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({
        project_id: PID,
        space_id: SID,
        source_type: "image",
        source_url: "https://cdn/x.png",
        node_ids: [READ_INTO],
      }),
    });

    expect(mocks.nodeTaskService.open).toHaveBeenCalledWith(
      expect.objectContaining({ label: UNDERSTAND_PINS.model }),
    );
  });

  // The same fact, one step further on: the history row this run writes
  // carries the model it ran on, the way every other modality's row does.
  it("sends the pinned model to the worker", async () => {
    const app = createApp();
    await app.request("/api/v1/canvas/understand", {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({
        project_id: PID,
        space_id: SID,
        source_type: "image",
        source_url: "https://cdn/x.png",
        node_ids: [READ_INTO],
      }),
    });

    expect(mockQueueAdd).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ model: UNDERSTAND_PINS.model }),
      expect.anything(),
    );
  });

  // A reading answers with one piece of text, so it writes to the one node the
  // press built. Naming more opens a row per name — each an insert, a count
  // and a publish — after the credit hold, for nodes no answer is coming to.
  it("refuses a call naming more nodes than a reading writes to", async () => {
    const app = createApp();
    const res = await app.request("/api/v1/canvas/understand", {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({
        project_id: PID,
        space_id: SID,
        source_type: "image",
        source_url: "https://cdn/x.png",
        node_ids: [READ_INTO, "44444444-4444-4444-8444-444444444444"],
      }),
    });

    expect(res.status).toBe(422);
    expect(mocks.nodeTaskService.open).not.toHaveBeenCalled();
  });

  // A throttle that never refuses in a test is a throttle nobody has watched
  // work: this is the refusal itself, and what it leaves behind — nothing.
  it("opens no row for a press the throttle refused", async () => {
    mocks.checkRateLimit.mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 60 });
    const app = createApp();
    const res = await app.request("/api/v1/canvas/understand", {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({
        project_id: PID,
        space_id: SID,
        source_type: "image",
        source_url: "https://cdn/x.png",
        node_ids: [READ_INTO],
      }),
    });

    expect(res.status).toBe(429);
    expect(mocks.taskService.create).not.toHaveBeenCalled();
    expect(mocks.nodeTaskService.open).not.toHaveBeenCalled();
  });

  // One call opens a row per node named and puts a model call behind it, after
  // its credits are held (inner#1968). That is what makes the throttle this
  // route's own: both of its neighbours that write on a press carry one.
  it("asks the throttle before it writes anything", async () => {
    const app = createApp();
    await app.request("/api/v1/canvas/understand", {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({
        project_id: PID,
        space_id: SID,
        source_type: "image",
        source_url: "https://cdn/x.png",
        node_ids: [READ_INTO],
      }),
    });

    expect(mocks.checkRateLimit).toHaveBeenCalledWith(expect.anything(), [
      { key: expect.stringContaining("understand:"), max: expect.any(Number), windowSeconds: expect.any(Number) },
    ]);
  });

  // What one press leaves on the new node while the reading runs: a single
  // task, counted and published to the canvas so the node shows it beside
  // the words it is about to hold. It lands on the node the browser built
  // and on no other — that node is the whole of what this run is about.
  it("counts one running task on the node the browser built", async () => {
    const app = createApp();
    await app.request("/api/v1/canvas/understand", {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({
        project_id: PID,
        space_id: SID,
        source_type: "image",
        source_url: "https://cdn/x.png",
        node_ids: [READ_INTO],
      }),
    });

    expect(mocks.emitNodeTaskCounts).toHaveBeenCalledTimes(1);
    expect(mocks.emitNodeTaskCounts).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining(SID),
      READ_INTO,
      { running: 1, done: 0, failed: 0, expired: 0 },
      undefined,
    );
  });

  // `tasks.source` is one column with one vocabulary, and every lane that
  // opens a task names itself in it. A lane that names nothing falls to the
  // column's own default, which is a word from before that vocabulary
  // existed — so the rows this lane writes would be the only ones the
  // vocabulary cannot account for.
  it("names this lane in the column every lane names itself in", async () => {
    const app = createApp();
    await app.request("/api/v1/canvas/understand", {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({
        project_id: PID,
        space_id: SID,
        source_type: "image",
        source_url: "https://cdn/x.png",
        node_ids: [READ_INTO],
      }),
    });

    expect(mocks.taskService.create).toHaveBeenCalledWith(
      expect.anything(),
      PID,
      SID,
      "understand",
      "append",
      expect.anything(),
      expect.anything(),
      "understand",
      // The id the run's credits were held under (inner#1968 design 3.10 U9).
      expect.any(String),
      mocks.activityTransaction,
      { keyId: null, llmKeyId: null },
      0,
    );
  });

  // inner#856: a transcription is a reading with its own action, question
  // and switch; it lands in the same lane and on the same row machinery.
  describe("POST /canvas/transcribe", () => {
    const TRANSCRIBE = {
      project_id: PID,
      space_id: SID,
      source_type: "audio",
      source_url: "https://cdn/x.m4a",
      node_ids: [READ_INTO],
      keep_fillers: false,
      user_locale: "zh-TW",
      reader_locale: "zh-TW",
    };

    /**
     * Send one transcription press.
     * @param body - The request body.
     * @returns The response.
     */
    const press = async (body: Record<string, unknown>): Promise<Response> =>
      await createApp().request("/api/v1/canvas/transcribe", {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify(body),
      });

    it("opens a transcription row named after the pinned model", async () => {
      const res = await press(TRANSCRIBE);
      expect(res.status).toBe(201);
      expect(mocks.nodeTaskService.open).toHaveBeenCalledWith(
        expect.objectContaining({ action: "transcribe", label: UNDERSTAND_PINS.model }),
      );
    });

    it("queues a reading that asks for a transcription", async () => {
      await press(TRANSCRIBE);
      expect(mockQueueAdd).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          taskType: "understand",
          source: "understand",
          params: expect.objectContaining({
            reading: "transcribe",
            keep_fillers: false,
            user_locale: "zh-TW",
            reader_locale: "zh-TW",
            source_type: "audio",
          }),
        }),
        expect.anything(),
      );
      expect(mocks.taskService.create).toHaveBeenCalledWith(
        expect.anything(),
        PID,
        SID,
        "understand",
        "append",
        expect.objectContaining({ reading: "transcribe" }),
        UNDERSTAND_PINS.model,
        "understand",
        // The id the run's credits were held under (inner#1968 design 3.10 U9).
        expect.any(String),
        mocks.activityTransaction,
        { keyId: null, llmKeyId: null },
        0,
      );
    });

    it("asks its own throttle", async () => {
      await press(TRANSCRIBE);
      expect(mocks.checkRateLimit).toHaveBeenCalledWith(expect.anything(), [
        { key: expect.stringContaining("transcribe:"), max: expect.any(Number), windowSeconds: expect.any(Number) },
      ]);
    });

    it.each([
      ["a picture", { ...TRANSCRIBE, source_type: "image" }],
      ["no filler switch", { ...TRANSCRIBE, keep_fillers: undefined }],
      ["two nodes", { ...TRANSCRIBE, node_ids: [READ_INTO, READ_INTO] }],
    ])("refuses %s", async (_name, body) => {
      const res = await press(body);
      expect(res.status).toBe(422);
      expect(mockQueueAdd).not.toHaveBeenCalled();
    });
  });

  describe("POST /canvas/understand — a refused run opens no row", () => {
    // The credits are held before the task row and the node's row are written
    // (inner#1968 design 3.10 U9), so a refusal opens no row: the browser is
    // answered 402 and shows the sentence.
    it("opens no row when the balance is short (inner#1968 design 3.10 U9)", async () => {
      mocks.creditHoldService.reserveCredits.mockResolvedValue({ ok: false, studioId: "s1", spendable: "0.000000", held: "0.000000", available: "0.000000" });
      const app = createApp();
      const res = await app.request("/api/v1/canvas/understand", {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify({
          source_type: "image",
          source_url: "https://cdn/x.png",
          node_ids: [READ_INTO],
          project_id: PID,
          space_id: SID,
        }),
      });

      expect(res.status).toBe(402);
      expect(mocks.nodeTaskService.open).not.toHaveBeenCalled();
      expect(mocks.nodeTaskService.settle).not.toHaveBeenCalled();
      expect(mockQueueAdd).not.toHaveBeenCalled();
    });

    // Queueing is the point of no return: past it a worker will pick the job
    // up, read the media and bill for it. The job's id is recorded for
    // whoever has to find that job by hand — no code reads it — so a run
    // whose id went unrecorded still runs, and marking it failed would put
    // "failed" on a node the user
    // then watches produce a reading, and bill them for it.
    it("leaves a queued run running when its job id cannot be recorded", async () => {
      mocks.taskService.setJobId.mockRejectedValueOnce(new Error("db down"));
      const app = createApp();
      const res = await app.request("/api/v1/canvas/understand", {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify({
          project_id: PID,
          space_id: SID,
          source_type: "image",
          source_url: "https://cdn/x.png",
          node_ids: [READ_INTO],
        }),
      });

      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({
        data: { task_id: expect.any(String), status: "pending" },
      });
      expect(mocks.taskService.markFailed).not.toHaveBeenCalled();
      expect(mocks.nodeTaskService.settle).not.toHaveBeenCalled();
    });

    it("holds the estimate under the task's id and releases it when the job cannot be queued (inner#1611)", async () => {
      mockQueueAdd.mockRejectedValueOnce(new Error("redis down"));
      // The row takes the id its credits were held under (inner#1968 design 3.10 U9).
      mocks.taskService.create.mockImplementationOnce(async (...args: unknown[]) => ({ id: args[8] as string, taskType: "understand" }));
      const app = createApp();
      await app.request("/api/v1/canvas/understand", {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify({
          project_id: PID,
          space_id: SID,
          source_type: "image",
          source_url: "https://cdn/x.png",
          node_ids: [READ_INTO],
        }),
      });

      const held = mocks.creditHoldService.reserveCredits.mock.calls[0]?.[0] as { referenceId: string } | undefined;
      expect(held?.referenceId).toEqual(expect.any(String));
      expect(mocks.creditHoldService.releaseHold).toHaveBeenCalledWith(held?.referenceId);
      expect(mocks.taskService.markFailed).toHaveBeenCalledWith(held?.referenceId, "internal");
    });

    // A row on the node is the only thing that carries a cause back to the
    // canvas, so a run that names no node is refused before anything is
    // created: it would bill and answer into nowhere while the user
    // watches a node that never changes.
    it("refuses a run that named no node", async () => {
      const app = createApp();
      const res = await app.request("/api/v1/canvas/understand", {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify({
          source_type: "image",
          source_url: "https://cdn/x.png",
          project_id: PID,
          space_id: SID,
        }),
      });

      expect(res.status).toBe(422);
      expect(mocks.taskService.create).not.toHaveBeenCalled();
      expect(mocks.nodeTaskService.open).not.toHaveBeenCalled();
    });

    // The task row is written before the node's row is opened, so opening
    // that row is one more way out that has to end the first: a task left
    // `pending` is one no worker will pick up and no sweep will end, and the
    // user is told by the rejection, there being no row to hold the cause.
    it("does not leave the task pending when the node's row cannot be opened", async () => {
      mocks.nodeTaskService.open.mockRejectedValueOnce(new Error("collab down"));
      const app = createApp();
      const res = await app.request("/api/v1/canvas/understand", {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify({
          source_type: "image",
          source_url: "https://cdn/x.png",
          node_ids: [READ_INTO],
          project_id: PID,
          space_id: SID,
        }),
      });

      expect(res.status).toBe(503);
      expect(mocks.taskService.markFailed).toHaveBeenCalledWith(
        expect.any(String),
        "internal",
      );
      expect(mockQueueAdd).not.toHaveBeenCalled();
    });
  });

  describe("GET /canvas/nodes/:nodeId/history", () => {
    it("returns node history as { data: { entries, total } } (#1619 envelope)", async () => {
      const entry = { id: "h-1", entryType: "generation", status: "success" };
      // Mock the SERVICE's real shape ({ entries, total }); the route reads
      // result.entries, so a stale { data, total } mock would silently make
      // entries undefined and still pass a status-only assertion.
      mocks.nodeHistoryService.listByNode.mockResolvedValue({
        entries: [entry],
        total: 1,
      });

      const app = createApp();
      const res = await app.request(
        "/api/v1/canvas/nodes/b0000000-0000-4000-8000-000000000002/history?project_id=a0000000-0000-4000-8000-000000000001&limit=10&offset=0",
        { headers: AUTH },
      );

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toEqual({ data: { entries: [entry], total: 1 } });
    });

    it("422 for a non-uuid nodeId (canvas node ids are uuids)", async () => {
      const app = createApp();
      const res = await app.request(
        "/api/v1/canvas/nodes/not-a-uuid/history?project_id=a0000000-0000-4000-8000-000000000001",
        { headers: AUTH },
      );
      expect(res.status).toBe(422);
    });
  });
});
