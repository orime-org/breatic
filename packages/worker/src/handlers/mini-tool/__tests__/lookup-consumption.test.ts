// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as sharedModule from "@breatic/shared";
import type * as coreModule from "@breatic/core";
import type * as domainModule from "@breatic/domain";
import type { MiniToolConsumptionRecord } from "@breatic/domain";
import type { MiniToolPlanJobRequest } from "@breatic/shared";
import { AccountKeyFailure, type Cost, type KeySet } from "@breatic/provider";

const { send, read, submit, costLookup, keysById, warn } = vi.hoisted(() => ({ send: vi.fn(), read: vi.fn(), submit: vi.fn(), costLookup: vi.fn(),
  keysById: vi.fn(), warn: vi.fn() }));
vi.mock("@breatic/shared", async (original) => ({
  ...await original<typeof sharedModule>(), httpRequest: send, readMiniToolPlanJob: read, submitMiniToolPlanJob: submit,
}));
vi.mock("@breatic/domain", async (original) => ({
  ...await original<typeof domainModule>(), provider: () => ({ cost: { lookup: costLookup } }), keysById,
}));
vi.mock("@breatic/core", async (original) => ({
  ...await original<typeof coreModule>(), logger: { ...(await original<typeof coreModule>()).logger, warn, error: vi.fn() },
  env: { INGEST_BASE_URL: "https://ingest.test.invalid", INGEST_SHARED_SECRET: "test-secret", CLOUD_PROVIDER: "cloudflare" },
  // Prices are frozen with the consumption, never read live.
  getMiniToolsConfig: () => ({ report_grace_ms: 10_000,
    get prices(): never { throw new Error("Lookup must use frozen prices"); }, get classes(): never { throw new Error("Lookup must use frozen prices"); } }),
}));

import { containerCostUsd } from "@breatic/domain";
import { KEY_GONE } from "@worker/handlers/cost-wait.js";
import { lookupMiniToolConsumption } from "../lookup-consumption.js";
import { planReportingEnd } from "../advance-plan-job.js";
import { resumeAtFor } from "../../final-check.js";

const bound = { signal: new AbortController().signal, timeoutMs: 1234 };
const inputId = "20000000-0000-4000-8000-000000000001";
// §93 D5 (frames-split design §7.17 frame row 「不得把presentation ordinal当原解码n」, 「唯一写点：worker的配方构造」): a job frame recipe names a grid frame of its tool source and its PNG target (§7.16).
const plan: MiniToolPlanJobRequest = {
  schemaVersion: 2, jobId: "task:T/chunk:1", containerClass: "MediaContainer", deadlineAt: 1792920000000, waiter: { queue: "tasks", jobId: "T" },
  limits: { probeStdoutBytes: 268435456, analysisStdoutBytes: 16777216, stderrTailBytes: 65536 },
  inputs: [{ inputId, storageKey: "source/video.mp4" }],
  outputs: [{ outputIndex: 8, storageKey: "result/frame-8.png", contentType: "image/png", recipe: { kind: "frame", inputId, grid: { fps: { numerator: 25, denominator: 1 }, gridStart: { numerator: 0, denominator: 1 }, frameCount: 96, realFrameCount: 96 }, source: { kind: "original", keyframes: { earliestKeyframeTime: 0, maxKeyframeInterval: 1.92, allKeyframes: false } }, frameIndex: 42, target: { width: 32, height: 18, colorMatrix: "bt709", toneMap: "none", pngBitDepth: 8, alpha: "none" } } }],
};
const container: MiniToolConsumptionRecord = {
  schemaVersion: 1, consumptionKey: "1".repeat(64), identity: { kind: "container", containerClass: plan.containerClass, jobId: plan.jobId, chunkIndex: 1 },
  state: "pending", creditMultiplier: 2, chargeTo: "user", costUsd: null, costSource: null, raw: null, credits: null,
  containerPricing: { configVersion: "first-policy", size: { vcpu: 8, memory_gib: 2, disk_gb: 4 },
    prices: { vcpu_second_usd: 0.001, memory_gib_second_usd: 0.002, disk_gb_second_usd: 0.003 } },
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("original mini-tool expense lookup", () => {
  it.each(["known", "recorded"] as const)("does not query an already %s fact", async (state) => {
    const consumption = { ...container, state, costUsd: 0.25, costSource: "computed" as const, raw: { original: true }, credits: state === "recorded" ? 50 : null };
    expect(await lookupMiniToolConsumption({ consumption, plan }, bound)).toEqual({ state: "known", costUsd: 0.25, costSource: "computed", raw: { original: true } });
    expect(send).not.toHaveBeenCalled(); expect(read).not.toHaveBeenCalled();
  });

  it.each([null, { schemaVersion: 2, state: "starting" }, { schemaVersion: 2, state: "running" },
  ])("keeps an unfinished original container report pending: %j", async (report) => {
    // The last instant of the job's reporting window (its deadline plus report_grace_ms).
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(planReportingEnd(plan.deadlineAt) - 1);
    try {
      read.mockResolvedValue(report);
      expect(await lookupMiniToolConsumption({ consumption: container, plan }, bound)).toMatchObject({ state: "pending", reason: expect.any(String) });
      expect(read).toHaveBeenCalledExactlyOnceWith("https://ingest.test.invalid", "test-secret", plan, bound);
      expect(send).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("settles a job ingest never received at zero once its reporting window has closed: the attempt never ran", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(planReportingEnd(plan.deadlineAt));
    try {
      read.mockResolvedValue(null);
      expect(await lookupMiniToolConsumption({ consumption: container, plan }, bound)).toEqual({ state: "known", costUsd: 0, costSource: "computed", raw: null });
      expect(submit).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it.each([{ schemaVersion: 2, state: "starting" }, { schemaVersion: 2, state: "running" }])("records a report still %j after the reporting window as known zero, naming the closed window", async (report) => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(planReportingEnd(plan.deadlineAt));
    try {
      read.mockResolvedValue(report);
      expect(await lookupMiniToolConsumption({ consumption: container, plan }, bound)).toMatchObject({
        state: "known", costUsd: 0, costSource: "computed", raw: { reason: "report_window_closed" },
      });
    } finally { vi.useRealTimers(); }
  });

  it.each([{ schemaVersion: 2, state: "starting" }, { schemaVersion: 2, state: "running" }])("names the attempt's final check when a %j report is read inside the window", async (report) => {
    const now = plan.deadlineAt - 60_000;
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now);
    try {
      read.mockResolvedValue(report);
      expect(await lookupMiniToolConsumption({ consumption: container, plan }, bound)).toMatchObject({
        state: "pending", resumeAt: resumeAtFor(planReportingEnd(plan.deadlineAt), now),
      });
    } finally { vi.useRealTimers(); }
  });

  it("records an ended attempt whose amount is not a finite cost as known zero, naming the invalid amount", async () => {
    const huge = { ...container, containerPricing: { ...container.containerPricing!,
      prices: { vcpu_second_usd: Number.MAX_VALUE, memory_gib_second_usd: 0, disk_gb_second_usd: 0 } } };
    read.mockResolvedValue({ schemaVersion: 2, state: "done", outputs: [], usage: { wallMs: 10_000, cpuUsec: 10_000_000 } });
    expect(await lookupMiniToolConsumption({ consumption: huge, plan }, bound)).toMatchObject({
      state: "known", costUsd: 0, costSource: "computed", raw: { reason: "amount_invalid" },
    });
  });

  it("settles an ended attempt whose usage is unknown at zero: its container never started or vanished unmeasured", async () => {
    const report = { schemaVersion: 2, state: "failed", outputs: [], reason: "internal", usage: null };
    read.mockResolvedValue(report);
    expect(await lookupMiniToolConsumption({ consumption: container, plan }, bound)).toEqual({ state: "known", costUsd: 0, costSource: "computed", raw: report });
    expect(submit).not.toHaveBeenCalled();
  });

  it.each(["done", "failed"])("charges an ended %s attempt without CPU time at its provisioned vCPU over its wall time", async (state) => {
    const usage = { wallMs: 1000, cpuUsec: null };
    read.mockResolvedValue({ schemaVersion: 2, state, outputs: [], ...(state === "failed" ? { reason: "internal" } : {}), usage });
    const policy = container.containerPricing!;
    expect(await lookupMiniToolConsumption({ consumption: container, plan }, bound)).toMatchObject({
      state: "known", costUsd: containerCostUsd(usage, policy.size, policy.prices), costSource: "computed",
    });
  });

  it.each(["done", "failed"])("uses frozen pricing for measured %s usage after the old task deadline", async (state) => {
    read.mockResolvedValue({ schemaVersion: 2, state, outputs: [], ...(state === "failed" ? { reason: "internal" } : {}), usage: { wallMs: 2000, cpuUsec: 500000 } });
    expect(await lookupMiniToolConsumption({ consumption: container, plan }, bound)).toMatchObject({ state: "known", costUsd: 0.0325, costSource: "computed" });
    expect(read).toHaveBeenCalledExactlyOnceWith("https://ingest.test.invalid", "test-secret", plan, bound);
    expect(submit).not.toHaveBeenCalled(); expect(plan.deadlineAt).toBe(1792920000000);
  });

  it.each([undefined, { ...plan, jobId: "another-job" }, { ...plan, containerClass: "AnotherContainer" }])("rejects missing or mismatched container authority before IO", async (request) => {
    await expect(lookupMiniToolConsumption({ consumption: container, plan: request }, bound)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled();
  });

});

// inner#1306 execution design §11.4 lookup row, as inner#2048 §12.4 "费用续查" reads it: a model step's waiting costs are
// asked of provider, each once and in order, as `cost-wait.ts`'s `lookUpOne` asks them: whoever paid a cost (`payerOf`) is
// whose keys ask about it; a cost the payer's own key paid is asked with the task's key row read by `liveKeys`, and once that
// row is replaced or deleted (or the lookup itself says `account_key_missing`) it is recorded as `KEY_GONE` (missing, 0
// credits), never asked with ours and never deferred: a deferral is not counted, so it would repeat forever.
describe("a model step's cost lookup (execution design §11.4, §12.4)", () => {
  const KEY_ROW = "70000000-0000-4000-8000-000000000031";
  const LOOKUP_A = { upstream: "wavespeed", predictionId: "p-a" };
  const LOOKUP_B = { upstream: "wavespeed", predictionId: "p-b" };
  const MEDIA: KeySet = { owner: "account", keyOf: (upstream: string) => (upstream === "wavespeed" ? "acct-ws" : undefined) };
  const pending = (lookup: typeof LOOKUP_A, payer: "deployment" | "account"): Cost => ({ state: "pending", lookup, payer });

  /**
   * A model step's pending consumption waiting on the given costs.
   * @param waiting - Its waiting costs.
   * @returns The consumption.
   */
  function step(waiting: { lookup: typeof LOOKUP_A; cost?: Cost }[]): MiniToolConsumptionRecord {
    return {
      schemaVersion: 1, consumptionKey: "2".repeat(64), identity: { kind: "provider", stepId: "30000000-0000-4000-8000-000000000031" },
      state: "pending", creditMultiplier: 2, chargeTo: "user", costUsd: null, costSource: null, raw: null, credits: null, containerPricing: null,
      servedBy: "wavespeed", costs: [], waiting, known: 0, attempts: 1, windowEndsAt: 1792920000000, nextLookupAt: 1792910000000,
    } as unknown as MiniToolConsumptionRecord;
  }

  beforeEach(() => {
    keysById.mockResolvedValue({ keys: MEDIA });
  });

  it("LC01 asks provider about each waiting cost our keys paid once, in order, with no account keys", async () => {
    costLookup.mockResolvedValueOnce({ state: "known", usd: 0.2, source: "billing", payer: "deployment" }).mockResolvedValueOnce(pending(LOOKUP_B, "deployment"));
    const consumption = step([{ lookup: LOOKUP_A, cost: pending(LOOKUP_A, "deployment") }, { lookup: LOOKUP_B, cost: pending(LOOKUP_B, "deployment") }]);
    expect(await lookupMiniToolConsumption({ consumption, lastAttempt: false, keyId: KEY_ROW }, bound)).toEqual({ state: "looked_up",
      costs: [{ state: "known", usd: 0.2, source: "billing", payer: "deployment" }, pending(LOOKUP_B, "deployment")] });
    expect(costLookup.mock.calls).toEqual([[LOOKUP_A, { lastAttempt: false }], [LOOKUP_B, { lastAttempt: false }]]);
    expect(keysById).not.toHaveBeenCalled(); expect(send).not.toHaveBeenCalled();
  });

  it("LC02 asks about a cost the payer's key paid with that key, read by the task's key row", async () => {
    costLookup.mockResolvedValue({ state: "known", usd: 0.4, source: "billing", payer: "account" });
    const consumption = step([{ lookup: LOOKUP_A, cost: pending(LOOKUP_A, "account") }]);
    expect(await lookupMiniToolConsumption({ consumption, lastAttempt: false, keyId: KEY_ROW }, bound)).toEqual({ state: "looked_up",
      costs: [{ state: "known", usd: 0.4, source: "billing", payer: "account" }] });
    expect(keysById).toHaveBeenCalledWith(KEY_ROW);
    expect(costLookup).toHaveBeenCalledExactlyOnceWith(LOOKUP_A, { lastAttempt: false, keys: MEDIA });
  });

  it("LC03 records a cost as KEY_GONE once the key row that paid it was replaced or deleted, never asking with ours", async () => {
    keysById.mockRejectedValue(new AccountKeyFailure("", "account_key_missing", { upstream: "wavespeed" }));
    const consumption = step([{ lookup: LOOKUP_A, cost: pending(LOOKUP_A, "account") }]);
    expect(await lookupMiniToolConsumption({ consumption, lastAttempt: false, keyId: KEY_ROW }, bound)).toEqual({ state: "looked_up", costs: [KEY_GONE] });
    expect(costLookup).not.toHaveBeenCalled();
  });

  it("LC04 records KEY_GONE when the lookup on the payer's key answers account_key_missing", async () => {
    costLookup.mockRejectedValue(Object.assign(new Error("gone"), { kind: "account_key_missing" }));
    const consumption = step([{ lookup: LOOKUP_A, cost: pending(LOOKUP_A, "account") }]);
    expect(await lookupMiniToolConsumption({ consumption, lastAttempt: false, keyId: KEY_ROW }, bound)).toEqual({ state: "looked_up", costs: [KEY_GONE] });
  });

  it("LC05 a cost the payer's key paid on a task that holds no key row is KEY_GONE", async () => {
    const consumption = step([{ lookup: LOOKUP_A, cost: pending(LOOKUP_A, "account") }]);
    expect(await lookupMiniToolConsumption({ consumption, lastAttempt: false, keyId: null }, bound)).toEqual({ state: "looked_up", costs: [KEY_GONE] });
    expect(costLookup).not.toHaveBeenCalled();
  });

  it("LC06 reads whose keys paid from the lookup when no cost is held yet", async () => {
    costLookup.mockResolvedValue({ state: "known", usd: 0.1, source: "billing", payer: "account" });
    const lookup = { ...LOOKUP_A, payer: "account" };
    await lookupMiniToolConsumption({ consumption: step([{ lookup }]), lastAttempt: false, keyId: KEY_ROW }, bound);
    expect(costLookup).toHaveBeenCalledExactlyOnceWith(lookup, { lastAttempt: false, keys: MEDIA });
  });

  it("LC07 a mixed step: ours asked without keys, the payer's with its key, a gone key's as KEY_GONE, in order", async () => {
    costLookup.mockResolvedValue({ state: "known", usd: 0.1, source: "billing", payer: "deployment" });
    keysById.mockRejectedValue(new AccountKeyFailure("", "account_key_missing", {}));
    const consumption = step([{ lookup: LOOKUP_A, cost: pending(LOOKUP_A, "deployment") }, { lookup: LOOKUP_B, cost: pending(LOOKUP_B, "account") }]);
    expect(await lookupMiniToolConsumption({ consumption, lastAttempt: false, keyId: KEY_ROW }, bound)).toEqual({ state: "looked_up",
      costs: [{ state: "known", usd: 0.1, source: "billing", payer: "deployment" }, KEY_GONE] });
    expect(costLookup).toHaveBeenCalledExactlyOnceWith(LOOKUP_A, { lastAttempt: false });
  });

  it("LC08 asks with lastAttempt on the last lookup and logs a cost no upstream can name", async () => {
    costLookup.mockResolvedValue({ state: "missing", reason: "never billed", payer: "deployment" });
    await lookupMiniToolConsumption({ consumption: step([{ lookup: LOOKUP_A, cost: pending(LOOKUP_A, "deployment") }]), lastAttempt: true, keyId: null }, bound);
    expect(costLookup).toHaveBeenCalledWith(LOOKUP_A, { lastAttempt: true });
    expect(warn).toHaveBeenCalledWith(expect.anything(), "cost_unavailable");
  });

  it("LC09 does not ask again about a waiting cost an earlier lookup answered", async () => {
    costLookup.mockResolvedValue({ state: "known", usd: 0.1, source: "billing", payer: "deployment" });
    const answered = { state: "known" as const, usd: 0.3, source: "billing" as const, payer: "account" as const };
    const consumption = step([{ lookup: LOOKUP_A, cost: answered }, { lookup: LOOKUP_B, cost: pending(LOOKUP_B, "deployment") }]);
    expect(await lookupMiniToolConsumption({ consumption, lastAttempt: false, keyId: KEY_ROW }, bound)).toEqual({ state: "looked_up",
      costs: [answered, { state: "known", usd: 0.1, source: "billing", payer: "deployment" }] });
    expect(costLookup).toHaveBeenCalledTimes(1); expect(keysById).not.toHaveBeenCalled();
  });

  it("LC10 keeps a failed lookup on our keys for the settlement's retry", async () => {
    const error = new Error("network down");
    costLookup.mockRejectedValue(error);
    await expect(lookupMiniToolConsumption({ consumption: step([{ lookup: LOOKUP_A, cost: pending(LOOKUP_A, "deployment") }]), lastAttempt: false, keyId: null }, bound)).rejects.toBe(error);
  });
});

describe("PS-18: the lookup prices a report by the Cloudflare rule of the domain cloud plug point", () => {
  it("PS-18 a done 10 s report with 2 s of CPU on Std1 at main's prices costs what PS-16's rule gives", async () => {
    const prices = { vcpu_second_usd: 0.00002, memory_gib_second_usd: 0.0000025, disk_gb_second_usd: 0.00000007 };
    const size = { vcpu: 0.5, memory_gib: 4, disk_gb: 8 };
    const usage = { wallMs: 10_000, cpuUsec: 2_000_000 };
    const consumption = { ...container, containerPricing: { configVersion: "main", size, prices } };
    read.mockResolvedValue({ schemaVersion: 2, state: "done", outputs: [], usage });

    const found = await lookupMiniToolConsumption({ consumption, plan }, bound) as { state: string; costUsd: number };

    // Main's containerCostUsd (domain/src/credit/container-cost.ts:35-42), in its order of operations.
    const wallSeconds = usage.wallMs / 1000;
    const cpuSeconds = usage.cpuUsec / 1_000_000;
    const main = wallSeconds * (size.memory_gib * prices.memory_gib_second_usd + size.disk_gb * prices.disk_gb_second_usd) +
      cpuSeconds * prices.vcpu_second_usd;
    expect(found.state).toBe("known");
    expect(found.costUsd).toBeCloseTo(0.0001456, 15);
    expect(Object.is(found.costUsd, main)).toBe(true);
  });
});
