// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A video mini-tool's model step through provider (inner#1306 execution design §11.2, §11.4, with inner#2048 §12.3 and
 * §12.4): `advanceGenerate` runs the step's ticket with `runMedia` against the step row, and per answer:
 *
 * - running (`StillRunning`): rethrown, the step not ended;
 * - done: the step ends `returned` with the link and the costs, and the link is handed to an ft_ instance that pulls it
 *   into the derived key `stepObjectKey(stepKey, stepId)` (no grant, no registration); the step then waits for the ft_'s
 *   completion message (advance-generate-handover.test.ts holds the hand-over and its final check); a step found
 *   `returned` is only handed over, never sent again;
 * - `MediaRunFailed`: the step ends `failed` with its category, the error's costs and the task row code §12.3 maps it to,
 *   stored on the step; a later pickup reads that stored message back and maps nothing again;
 * - `SendNotAccepted`: counted on the step; under `job_attempts` the step comes back after `job_backoff_delay_ms × 2^n`,
 *   at the last the step ends `timeout`;
 * - any other throw (`NoAnswer`, `DeadlinePassed`): what `costsOf` hands over is appended to the step first, then the
 *   error is rethrown with the ticket and the send mark kept.
 *
 * A run is one whole (frames-split §7.19): no step of another run is ever reused, and with `open` false a pickup only
 * recovers tickets already stored and hands returned steps over, never appending or sending a new step. The payer's key is read
 * (`keysById` by the task's key row) only when this pickup calls `runMedia`; a step that already ended never reads it, so a
 * key deleted after the last model step does not fail the run (§12.4 worker pickup).
 *
 * `runMedia` and the domain's step functions are mocked; the hand-over is the mocked `startDerivedOutputFetch`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as coreModule from "@breatic/core";
import { logger } from "@breatic/core";
import type * as domainModule from "@breatic/domain";
import { AccountKeyFailure, SendNotAccepted, UpstreamRequestRejected, UpstreamTaskFailed, type KeySet } from "@breatic/provider";
import { DeadlinePassed, readTaskFailure } from "@breatic/shared";
import { UNOPENED } from "@worker/handlers/mini-tool/advance-plan-job.js";
import { advanceGenerate, type GenerateStep, type ModelStepRun } from "@worker/handlers/mini-tool/model-steps.js";
import { keyFailureStored, MediaRunFailed } from "@worker/handlers/media-run.js";
import { StillRunning } from "@worker/handlers/still-running.js";

const h = vi.hoisted(() => ({
  list: vi.fn(), ensure: vi.fn(), end: vi.fn(), delivered: vi.fn(), record: vi.fn(), transfer: vi.fn(), refused: vi.fn(), run: vi.fn(),
  keys: vi.fn(), owner: vi.fn(),
}));
vi.mock("@breatic/core", async (original) => {
  const actual = await original<typeof coreModule>();
  return { ...actual, logger: { ...actual.logger, error: vi.fn(), warn: vi.fn(), info: vi.fn() },
    getWorkerConfig: (): ReturnType<typeof actual.getWorkerConfig> => ({ ...actual.getWorkerConfig(), job_attempts: 3, job_backoff_delay_ms: 2000 }) };
});
vi.mock("@breatic/domain", async (original) => {
  const actual = await original<typeof domainModule>();
  return { ...actual, endMiniToolModelStep: h.end, appendMiniToolStepDeliveredCosts: h.delivered, recordMiniToolStepResult: h.record,
    recordStepSendNotAccepted: h.refused, keysById: h.keys, keyOwnerOf: h.owner,
    startDerivedOutputFetch: h.transfer,
    upstreamStepRepo: { ...actual.upstreamStepRepo, listSteps: h.list, ensureSteps: h.ensure, recordInline: vi.fn(async () => undefined) } };
});
vi.mock("@worker/handlers/media-run.js", async (original) => ({ ...await original<Record<string, unknown>>(), runMedia: h.run }));

const TASK = "50000000-0000-4000-8000-000000000002";
const STEP = "60000000-0000-4000-8000-000000000002";
const KEY_ROW = "70000000-0000-4000-8000-000000000002";
const OWNER = "80000000-0000-4000-8000-000000000002";
const DEADLINE = Date.now() + 3_600_000;
const LINK = "https://out.example/erased.mp4";
const KNOWN = { state: "known" as const, usd: 0.3, source: "billing" as const };
const MEDIA: KeySet = { owner: "account", keyOf: (upstream: string) => (upstream === "wavespeed" ? "acct-ws" : undefined) };
const OBJECT = `generate:0:${STEP}`;
const RUN: ModelStepRun = { taskId: TASK, projectId: "10000000-0000-4000-8000-000000000002", sourceKey: "video/source.mp4", log: "erase",
  tool: "video.erase", keyId: KEY_ROW,
  container: { containerClass: "MiniToolContainerStd4", limits: { probeStdoutBytes: 268435456, analysisStdoutBytes: 16777216, stderrTailBytes: 65536 }, chunkRetries: 1 } };
const PLANNED: GenerateStep = {
  model: "bria-video-eraser-mask", itemIndex: 0, stepKey: "generate:0", contentType: "video/mp4", rejection: { path: "code", equals: 1401 },
  route: { mode: "upstream", upstream: "wavespeed" },
  input: () => Promise.resolve({ prompt: "", params: { video: "https://cdn.example/v.mp4", mask_video: "https://cdn.example/m.mp4", copy_audio: false } }),
};

/**
 * The step row as `listSteps` reads it.
 * @param status - Its status.
 * @param output - Its output.
 * @returns The row.
 */
function row(status: string, output: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: STEP, taskId: TASK, position: 0, kind: "generate", endpoint: PLANNED.model, itemIndex: 0, status, predictionId: null, output };
}

/**
 * A step state recorded done with its derived object.
 * @returns The state.
 */
function doneState(): Record<string, unknown> {
  return { schemaVersion: 1, scope: { taskId: TASK, stepId: STEP, kind: "generate", endpoint: PLANNED.model, itemIndex: 0 },
    deadlineAt: null, requestBody: null, requestFingerprint: null, chargeTo: null, creditMultiplier: null, attempts: [],
    result: { outcome: "done", result: { stepKey: PLANNED.stepKey, object: OBJECT, providerURL: LINK }, error: null }, error: null, conflicts: [] };
}

/**
 * The key row the run held was deleted: reading it throws as `keysById` does.
 * @returns The error.
 */
function keyGone(): AccountKeyFailure {
  return new AccountKeyFailure("", "account_key_missing", { upstream: "wavespeed" });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.list.mockResolvedValue([row("submitted", { providerTicket: { version: 1 } })]);
  h.ensure.mockResolvedValue([row("pending")]);
  h.end.mockResolvedValue(undefined);
  h.delivered.mockResolvedValue(undefined);
  h.record.mockResolvedValue(undefined);
  h.transfer.mockResolvedValue(undefined);
  h.keys.mockResolvedValue({ keys: MEDIA });
  h.owner.mockResolvedValue(OWNER);
});

describe("a model step through its ticket", () => {
  it("G01 runs the step's ticket on the step row, on the frozen route, with the payer's keys read by the task's key row", async () => {
    h.run.mockRejectedValue(new StillRunning(Date.now() + 1000));
    await expect(advanceGenerate(RUN, PLANNED, "u", DEADLINE, true)).rejects.toBeInstanceOf(StillRunning);
    expect(h.keys).toHaveBeenCalledExactlyOnceWith(KEY_ROW);
    expect(h.run).toHaveBeenCalledWith(expect.objectContaining({ taskId: STEP, model: PLANNED.model, route: { mode: "upstream", upstream: "wavespeed" },
      deadlineAt: DEADLINE, keys: MEDIA, cloneOwner: KEY_ROW }), expect.anything());
    expect(h.end).not.toHaveBeenCalled();
  });

  it("G02 a run on our keys reads no key row and sends with no account keys", async () => {
    h.run.mockRejectedValue(new StillRunning(Date.now() + 1000));
    await expect(advanceGenerate({ ...RUN, keyId: null }, PLANNED, "u", DEADLINE, true)).rejects.toBeInstanceOf(StillRunning);
    expect(h.keys).not.toHaveBeenCalled();
    const sent = h.run.mock.calls[0]![0] as Record<string, unknown>;
    expect("keys" in sent).toBe(false);
    expect(sent.cloneOwner).toBe("deployment");
  });

  it("G03 ends the step returned with its link and costs before handing the link to the ft_ of its derived key, recording no result yet", async () => {
    const order: string[] = [];
    h.run.mockResolvedValue({ outputs: [{ kind: "url", url: LINK }], costs: [KNOWN], servedBy: "wavespeed", passedOverCosts: [] });
    h.end.mockImplementation(() => { order.push("end"); return Promise.resolve(); });
    h.transfer.mockImplementation(() => { order.push("hand over"); return Promise.resolve(); });
    await expect(advanceGenerate(RUN, PLANNED, "u", DEADLINE, true)).rejects.toBeInstanceOf(StillRunning);
    expect(order).toEqual(["end", "hand over"]);
    expect(h.end).toHaveBeenCalledWith({ taskId: TASK, stepId: STEP, end: { kind: "returned", link: LINK }, costs: [KNOWN], servedBy: "wavespeed" });
    // An intermediate object: pulled by an ft_ instance into the derived key, no grant and no registration (§12.4).
    expect(h.transfer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ storageKey: OBJECT, contentType: "video/mp4" }), LINK);
    // The result is the pull loop's to write once the ft_'s message arrives.
    expect(h.record).not.toHaveBeenCalled();
  });

  it("G05 ends a step whose done answer has no link as failed", async () => {
    h.run.mockResolvedValue({ outputs: [{ kind: "text", text: "no link" }], costs: [KNOWN], servedBy: "wavespeed", passedOverCosts: [] });
    expect(await advanceGenerate(RUN, PLANNED, "u", DEADLINE, true)).toEqual({ failed: "failed", message: "tool_failed" });
    expect(h.end).toHaveBeenCalledWith(expect.objectContaining({ end: { kind: "failed", category: "failed", error: { code: "failed", message: "tool_failed" } }, costs: [KNOWN] }));
    expect(h.transfer).not.toHaveBeenCalled();
  });
});

describe("the task row code a failed step stores (execution design §12.3)", () => {
  it.each([
    ["video.erase", "erase_rejected"], ["video.expand", "expand_rejected"], ["video.remove-bg", "media_refused"], ["tracked_mask", "tracking_rejected"],
  ] as const)("G06 a %s model refusal ends the step model_rejected with %s stored on it", async (tool, message) => {
    h.run.mockRejectedValue(new MediaRunFailed(new UpstreamRequestRejected(PLANNED.model, "wavespeed", "bad input", [], { status: 400 }), [KNOWN], "Bria Video Eraser"));
    expect(await advanceGenerate({ ...RUN, tool }, PLANNED, "u", DEADLINE, true)).toEqual({ failed: "model_rejected", message });
    expect(h.end).toHaveBeenCalledWith(expect.objectContaining({ end: { kind: "failed", category: "model_rejected", error: { code: "model_rejected", message } }, costs: [KNOWN] }));
  });

  it("G23 logs a step the upstream failed or never took as a warning, and our request refused as an error (inner#2417)", async () => {
    const run = (reason: Error): MediaRunFailed => new MediaRunFailed(reason, [], "Bria Video Eraser");
    h.refused.mockResolvedValue(3);
    for (const [thrown, level, cause, event] of [
      [run(new UpstreamTaskFailed("wavespeed", "Flagged", { code: 1200 }, "content_blocked")), "warn", "content_blocked", "mini_tool_erase_provider_failed"],
      [run(new UpstreamRequestRejected(PLANNED.model, "wavespeed", "bad input", [], { status: 400 })), "error", "request_rejected", "mini_tool_erase_provider_failed"],
      [new SendNotAccepted("wavespeed", new Error("busy")), "warn", "upstream_unavailable", "mini_tool_erase_send_not_accepted"],
    ] as const) {
      vi.mocked(logger.error).mockClear(); vi.mocked(logger.warn).mockClear();
      h.run.mockRejectedValue(thrown);
      await advanceGenerate(RUN, PLANNED, "u", DEADLINE, true);
      expect(logger[level]).toHaveBeenCalledWith(expect.objectContaining({ err: thrown, cause }), event);
      expect(logger[level === "warn" ? "error" : "warn"]).not.toHaveBeenCalled();
    }
  });

  it("G22 a failed step names the upstream of its frozen route with the costs it billed", async () => {
    h.run.mockRejectedValue(new MediaRunFailed(new UpstreamRequestRejected(PLANNED.model, "wavespeed", "bad input", [], { status: 400 }), [KNOWN], "Bria Video Eraser"));
    await advanceGenerate(RUN, PLANNED, "u", DEADLINE, true);
    expect(h.end).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ stepId: STEP, costs: [KNOWN], servedBy: "wavespeed" }));
  });

  it("G07 a step that failed on the payer's key stores the key's sentence: the model, the upstream, why and whose key", async () => {
    h.run.mockRejectedValue(new MediaRunFailed(new AccountKeyFailure(PLANNED.model, "account_key_failed", { upstream: "wavespeed", reason: "no_balance" }), [], "Bria Video Eraser"));
    const ended = await advanceGenerate(RUN, PLANNED, "u", DEADLINE, true);
    expect(h.owner).toHaveBeenCalledExactlyOnceWith(KEY_ROW);
    const message = (ended as { message: string }).message;
    expect(readTaskFailure(message)).toEqual({ reason: "account_key_failed", model: "Bria Video Eraser", upstream: "wavespeed", keyReason: "no_balance", keyOwner: OWNER });
    expect(h.end).toHaveBeenCalledWith(expect.objectContaining({ end: { kind: "failed", category: "failed", error: { code: "failed", message } } }));
  });

  it("G08 a later pickup of a failed step reads the stored message back: no key read, no send, no new mapping", async () => {
    const stored = keyFailureStored({ kind: "account_key_failed", upstream: "wavespeed", reason: "invalid", lasting: true }, { model: "Bria Video Eraser", keyOwner: OWNER });
    h.list.mockResolvedValue([row("failed", { modelStepError: { category: "failed", code: "failed", message: stored } })]);
    // The key row is gone by now; reading it would fail the run with another sentence.
    h.keys.mockRejectedValue(keyGone()); h.owner.mockResolvedValue("someone-else");
    expect(await advanceGenerate(RUN, PLANNED, "u", DEADLINE, true)).toEqual({ failed: "failed", message: stored });
    expect(readTaskFailure(stored).reason).toBe("account_key_failed");
    expect(h.keys).not.toHaveBeenCalled(); expect(h.run).not.toHaveBeenCalled(); expect(h.owner).not.toHaveBeenCalled(); expect(h.end).not.toHaveBeenCalled();
  });

  it("G09 a later pickup of a refused erase step reads erase_rejected back", async () => {
    h.list.mockResolvedValue([row("failed", { modelStepError: { category: "model_rejected", code: "model_rejected", message: "erase_rejected" } })]);
    expect(await advanceGenerate(RUN, PLANNED, "u", DEADLINE, true)).toEqual({ failed: "model_rejected", message: "erase_rejected" });
    expect(h.run).not.toHaveBeenCalled();
  });
});

describe("refused sends and cut calls", () => {
  it("G10 backs off a send the upstream did not take while attempts remain", async () => {
    h.run.mockRejectedValue(new SendNotAccepted("wavespeed", new Error("busy")));
    h.refused.mockResolvedValue(1);
    const before = Date.now();
    const thrown = await advanceGenerate(RUN, PLANNED, "u", DEADLINE, true).catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(StillRunning);
    expect((thrown as StillRunning).resumeAt).toBeGreaterThanOrEqual(before + 2000 * 2);
    expect(h.end).not.toHaveBeenCalled();
  });

  it("G11 ends the step timeout once the upstream refused every attempt", async () => {
    h.run.mockRejectedValue(new SendNotAccepted("wavespeed", new Error("busy")));
    h.refused.mockResolvedValue(3);
    expect(await advanceGenerate(RUN, PLANNED, "u", DEADLINE, true)).toEqual({ failed: "timeout", message: "tool_failed" });
    expect(h.end).toHaveBeenCalledWith(expect.objectContaining({ end: { kind: "failed", category: "timeout", error: { code: "timeout", message: "tool_failed" } }, costs: [] }));
  });

  it("G11b a lip-sync person's send the upstream refused every time ends the step naming the person (inner#2047 §13.6)", async () => {
    h.run.mockRejectedValue(new SendNotAccepted("wavespeed", new Error("busy")));
    h.refused.mockResolvedValue(3);
    const ended = await advanceGenerate({ ...RUN, tool: "video.lip-sync", log: "lip_sync" }, { ...PLANNED, failure: { step: "generate", person: 2 } }, "u", DEADLINE, true) as { failed: string; message: string };
    expect(ended.failed).toBe("timeout");
    expect(readTaskFailure(ended.message)).toEqual({ reason: "lipsync_model_failed", person: 2 });
    expect(h.end).toHaveBeenCalledWith(expect.objectContaining({ end: { kind: "failed", category: "timeout", error: { code: "timeout", message: ended.message } }, costs: [] }));
  });

  it("G11c a lip-sync person's run that answered no link ends the step naming the person, and another tool's is tool_failed", async () => {
    h.run.mockResolvedValue({ outputs: [], costs: [KNOWN], servedBy: "wavespeed", passedOverCosts: [] });
    const ended = await advanceGenerate({ ...RUN, tool: "video.lip-sync", log: "lip_sync" }, { ...PLANNED, failure: { step: "generate", person: 2 } }, "u", DEADLINE, true) as { failed: string; message: string };
    expect(readTaskFailure(ended.message)).toEqual({ reason: "lipsync_model_failed", person: 2 });
    expect(await advanceGenerate(RUN, PLANNED, "u", DEADLINE, true)).toEqual({ failed: "failed", message: "tool_failed" });
  });

  it("G11d a tracking send the upstream refused every time stays tool_failed, a lip-sync person's included", async () => {
    h.run.mockRejectedValue(new SendNotAccepted("wavespeed", new Error("busy")));
    h.refused.mockResolvedValue(3);
    expect(await advanceGenerate({ ...RUN, tool: "video.lip-sync", log: "lip_sync" }, { ...PLANNED, failure: { step: "track", person: 2 } }, "u", DEADLINE, true)).toEqual({ failed: "timeout", message: "tool_failed" });
    expect(await advanceGenerate({ ...RUN, tool: "tracked_mask" }, PLANNED, "u", DEADLINE, true)).toEqual({ failed: "timeout", message: "tool_failed" });
  });

  // inner#1953: provider tells a key's rate limit or an upstream that stays down only on the caller's last try.
  it.each([[undefined, false], [1, false], [2, true], [3, true]])("G11e with %s sends refused before of three, the send is the last try: %s", async (before, last) => {
    h.list.mockResolvedValue([row("submitted", { providerTicket: { version: 1 }, ...(before === undefined ? {} : { sendNotAccepted: before }) })]);
    h.run.mockRejectedValue(new StillRunning(Date.now() + 1000));
    await expect(advanceGenerate(RUN, PLANNED, "u", DEADLINE, true)).rejects.toBeInstanceOf(StillRunning);
    expect((h.run.mock.calls[0]![0] as { lastAttempt: boolean }).lastAttempt).toBe(last);
  });

  it.each(["video.lip-sync", "video.erase", "video.expand", "video.remove-bg"] as const)("G11f a %s step whose key is still rate limited on the last try names the key and its owner", async (tool) => {
    h.run.mockRejectedValue(new MediaRunFailed(new AccountKeyFailure("m", "account_key_failed", { upstream: "wavespeed", reason: "rate_limited" }), [], "Model"));
    const ended = await advanceGenerate({ ...RUN, tool }, { ...PLANNED, failure: { step: "generate", person: 2 } }, "u", DEADLINE, true) as { message: string };
    expect(readTaskFailure(ended.message)).toMatchObject({ reason: "account_key_failed", upstream: "wavespeed", keyReason: "rate_limited", keyOwner: OWNER });
  });

  it("G12 keeps the costs a cut call handed over, then rethrows with the ticket kept", async () => {
    const cut = new DeadlinePassed(Object.assign(new Error("cut"), { costs: [KNOWN] }));
    h.run.mockRejectedValue(cut);
    await expect(advanceGenerate(RUN, PLANNED, "u", DEADLINE, true)).rejects.toBe(cut);
    expect(h.delivered).toHaveBeenCalledWith(TASK, STEP, expect.any(Array));
    expect(h.end).not.toHaveBeenCalled();
  });
});

describe("the payer's key is read only when runMedia is called (execution design §12.4 worker pickup)", () => {
  it("G13 a key row deleted before the send ends the pickup with the key failure, nothing sent and the step not ended", async () => {
    const gone = keyGone(); h.keys.mockRejectedValue(gone);
    await expect(advanceGenerate(RUN, PLANNED, "u", DEADLINE, true)).rejects.toBe(gone);
    expect(h.run).not.toHaveBeenCalled(); expect(h.end).not.toHaveBeenCalled();
  });

  it("G14 a step found returned is only handed over: no key read, so a key deleted after the step returned does not fail the run", async () => {
    h.list.mockResolvedValue([row("submitted", { providerReturn: { link: LINK }, miniToolConsumption: {} })]);
    h.keys.mockRejectedValue(keyGone());
    await expect(advanceGenerate(RUN, PLANNED, "u", DEADLINE, true)).rejects.toBeInstanceOf(StillRunning);
    expect(h.run).not.toHaveBeenCalled(); expect(h.keys).not.toHaveBeenCalled();
    expect(h.transfer).toHaveBeenCalledWith(expect.objectContaining({ storageKey: OBJECT }), LINK);
  });

  it("G15 a step found done gives its object again: no key read, no send, no hand-over", async () => {
    h.list.mockResolvedValue([row("submitted", { providerReturn: { link: LINK }, miniToolStep: doneState() })]);
    h.keys.mockRejectedValue(keyGone());
    expect(await advanceGenerate(RUN, PLANNED, "u", DEADLINE, true)).toEqual({ key: OBJECT });
    expect(h.keys).not.toHaveBeenCalled(); expect(h.run).not.toHaveBeenCalled(); expect(h.transfer).not.toHaveBeenCalled();
  });
});

describe("after the run's first final failure no new step opens (frames-split §7.19; execution design §12.4)", () => {
  it("G16 with open false a step no row holds answers UNOPENED: nothing appended, no key read, nothing sent", async () => {
    h.list.mockResolvedValue([]);
    expect(await advanceGenerate(RUN, PLANNED, "u", DEADLINE, false)).toBe(UNOPENED);
    expect(h.ensure).not.toHaveBeenCalled(); expect(h.keys).not.toHaveBeenCalled(); expect(h.run).not.toHaveBeenCalled();
  });

  it("G17 with open false a stored ticket still unanswered is recovered, never left unread", async () => {
    h.run.mockResolvedValue({ outputs: [{ kind: "url", url: LINK }], costs: [KNOWN], servedBy: "wavespeed", passedOverCosts: [] });
    await expect(advanceGenerate(RUN, PLANNED, "u", DEADLINE, false)).rejects.toBeInstanceOf(StillRunning);
    expect(h.run).toHaveBeenCalledTimes(1); expect(h.ensure).not.toHaveBeenCalled();
    expect(h.transfer).toHaveBeenCalledTimes(1);
  });

  it("G19 with open true a step no row holds is appended and sent", async () => {
    h.list.mockResolvedValue([]);
    h.run.mockRejectedValue(new StillRunning(Date.now() + 1000));
    await expect(advanceGenerate(RUN, PLANNED, "u", DEADLINE, true)).rejects.toBeInstanceOf(StillRunning);
    expect(h.ensure).toHaveBeenCalledExactlyOnceWith(TASK, [{ kind: "generate", endpoint: PLANNED.model, itemIndex: 0 }]);
    expect(h.run).toHaveBeenCalledWith(expect.objectContaining({ taskId: STEP }), expect.anything());
  });

  it("G20 a step opened after the deadline is never appended or sent: it ends expired", async () => {
    h.list.mockResolvedValue([]);
    expect(await advanceGenerate(RUN, PLANNED, "u", Date.now() - 1, true)).toMatchObject({ failed: "timeout", expired: true });
    expect(h.ensure).not.toHaveBeenCalled(); expect(h.run).not.toHaveBeenCalled(); expect(h.keys).not.toHaveBeenCalled();
  });

  it("G21 a run never reads another run's steps: there is no reuse across runs", async () => {
    h.list.mockResolvedValue([]);
    h.run.mockRejectedValue(new StillRunning(Date.now() + 1000));
    await advanceGenerate(RUN, PLANNED, "u", DEADLINE, true).catch(() => undefined);
    expect(h.list.mock.calls.length).toBeGreaterThan(0);
    expect(h.list.mock.calls.every((call) => call[0] === TASK)).toBe(true);
  });
});
