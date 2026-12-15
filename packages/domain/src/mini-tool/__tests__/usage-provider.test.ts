// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which cloud a video mini-tool's usage row and charge name (inner#2181
 * design 4.7.6 "用量行"; test spec CO-09, CO-10, CO-13 and X.1 #18).
 *
 * The usage row and the parent charge name the installed cloud the container
 * ran on; on Cloudflare both stay as today
 * (`cloudflare-container:<endpoint>`, `cloudflare`). The cloud is the
 * server's or worker's own `CLOUD_PROVIDER` (X.1 #18), read from core's
 * configuration.
 *
 * Every repository the two services call is replaced, so each case reads
 * only what the service hands the usage recorder and the charge request.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as coreModule from "@breatic/core";
import { miniToolConsumptionKey, type MiniToolConsumptionIdentity } from "@breatic/shared/mini-tools";

const h = vi.hoisted(() => ({
  cloud: { value: "cloudflare" },
  task: null as Record<string, unknown> | null,
  step: null as Record<string, unknown> | null,
  steps: [] as Record<string, unknown>[],
  serviceCalls: [] as Record<string, unknown>[],
  chargeRequests: [] as Record<string, unknown>[],
}));

vi.mock("@breatic/core", async (importOriginal) => {
  const actual = await importOriginal<typeof coreModule>();
  /** The deployment's configuration as these cases see it. */
  const config = (): Record<string, unknown> => ({ CLOUD_PROVIDER: h.cloud.value, CREDIT_MULTIPLIER: 1 });
  return {
    ...actual,
    db: { transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({}) },
    getConfig: config,
    env: new Proxy({}, { get: (_target, prop: string) => config()[prop] }),
  };
});

vi.mock("@domain/task/task.repo.js", () => ({
  lockMiniToolConsumptionTask: vi.fn(async () => h.task),
  hasMiniToolSettlementLease: vi.fn(async () => true),
  miniToolSettlementDatabaseNow: vi.fn(async () => "2026-11-29T00:00:00.000000Z"),
  storeMiniToolSettlement: vi.fn(async () => undefined),
  claimMiniToolCharge: vi.fn(async () => true),
}));

vi.mock("@domain/task/upstreamStep.repo.js", () => ({
  getStepForConsumption: vi.fn(async () => h.step),
  storeMiniToolConsumption: vi.fn(async () => undefined),
  listSteps: vi.fn(async () => h.steps),
}));

vi.mock("@domain/mini-tool/execution-usage.service.js", () => ({
  mirrorMiniToolExecutionConsumption: vi.fn(async () => undefined),
}));

vi.mock("@domain/credit/agentUsage.repo.js", () => ({ insertUsageRecord: vi.fn(async () => undefined) }));

vi.mock("@domain/credit/usage-recorder.js", () => ({
  createUsageRecorder: () => ({
    recordServiceCall: (call: Record<string, unknown>) => void h.serviceCalls.push(call),
    settle: async () => 0,
  }),
}));

vi.mock("@domain/credit/creditLot.service.js", () => ({
  requestCharge: vi.fn(async (input: Record<string, unknown>) => {
    h.chargeRequests.push(input);
    return "charge-request-1";
  }),
  settleCharge: vi.fn(async () => null),
}));

vi.mock("@domain/credit/creditHold.repo.js", () => ({ releaseHold: vi.fn(async () => undefined) }));

import { recordMiniToolConsumption } from "@domain/mini-tool/consumption.service.js";
import { settleMiniToolCharge } from "@domain/mini-tool/settlement.service.js";

const TASK_ID = "10000000-0000-4000-8000-000000000001";
const STEP_ID = "10000000-0000-4000-8000-000000000002";
const IDENTITY: MiniToolConsumptionIdentity = { kind: "container", containerClass: "MiniToolContainerStd1", jobId: `presentation-${TASK_ID}-0`, chunkIndex: 0 };
const SETTLEMENT = {
  version: 1, state: "idle", pendingConsumptionKeys: [], nextAttemptAt: null, leaseToken: null, leaseUntil: null,
  lastError: null, consumptionSetComplete: true,
};

/**
 * One container step's consumption fact.
 * @param state - Known (to record) or recorded (to settle).
 * @returns The fact.
 */
async function consumption(state: "known" | "recorded"): Promise<Record<string, unknown>> {
  return {
    schemaVersion: 1,
    consumptionKey: await miniToolConsumptionKey({ taskId: TASK_ID, stepId: STEP_ID, identity: IDENTITY }),
    identity: IDENTITY,
    state,
    creditMultiplier: 1,
    chargeTo: "user",
    costUsd: 0.01,
    costSource: "computed",
    raw: { wallMs: 1000, cpuUsec: null },
    credits: state === "recorded" ? 1 : null,
    containerPricing: {
      configVersion: "pricing-v1",
      size: { vcpu: 2, memory_gib: 4, disk_gb: 10 },
      prices: { vcpu_second_usd: 0.00002, memory_gib_second_usd: 0.0000025, disk_gb_second_usd: 0.00000007 },
    },
  };
}

/**
 * Arrange one terminal video mini-tool task with one container step.
 * @param state - The step's consumption state.
 * @returns Nothing.
 */
async function arrange(state: "known" | "recorded"): Promise<void> {
  h.task = {
    id: TASK_ID, source: "mini_tool", userId: "u-1", projectId: "p-1", status: "completed",
    billedAt: null, billedCredits: null, model: "video.cut", result: { settlement: SETTLEMENT },
  };
  h.step = { id: STEP_ID, kind: "container_job", endpoint: "presentation_prepare", output: { miniToolConsumption: await consumption(state) } };
  h.steps = [h.step];
}

beforeEach(() => {
  h.serviceCalls.length = 0;
  h.chargeRequests.length = 0;
});

describe("CO-09: the usage row a recorded container consumption writes", () => {
  it("CO-13: still names cloudflare and cloudflare-container:<endpoint> on a Cloudflare deployment", async () => {
    h.cloud.value = "cloudflare";
    await arrange("known");
    await recordMiniToolConsumption({ taskId: TASK_ID, stepId: STEP_ID, identity: IDENTITY });
    expect(h.serviceCalls).toEqual([expect.objectContaining({ service: "cloudflare-container:presentation_prepare", provider: "cloudflare" })]);
  });
});

describe("CO-10: the charge request a settled video mini-tool records", () => {
  it("CO-13: still names cloudflare on a Cloudflare deployment", async () => {
    h.cloud.value = "cloudflare";
    await arrange("recorded");
    await settleMiniToolCharge(TASK_ID);
    expect(h.chargeRequests).toEqual([expect.objectContaining({ provider: "cloudflare", referenceId: TASK_ID })]);
  });
});

describe("PS-14: a video mini-tool's container row and charge on Cloudflare, through the cloud plug point", () => {
  const MODEL_STEP_ID = "10000000-0000-4000-8000-000000000003";

  /**
   * A recorded model step's consumption, served by OpenRouter.
   * @returns The fact.
   */
  async function modelConsumption(): Promise<Record<string, unknown>> {
    const identity: MiniToolConsumptionIdentity = { kind: "provider", stepId: MODEL_STEP_ID };
    return {
      schemaVersion: 1,
      consumptionKey: await miniToolConsumptionKey({ taskId: TASK_ID, stepId: MODEL_STEP_ID, identity }),
      identity,
      state: "recorded",
      creditMultiplier: 1,
      chargeTo: "user",
      costUsd: 0.02,
      costSource: null,
      raw: null,
      credits: 2,
      containerPricing: null,
      servedBy: "openrouter",
      costs: [],
      waiting: [],
      known: 0,
      attempts: 0,
      windowEndsAt: 0,
      nextLookupAt: null,
    };
  }

  beforeEach(() => {
    h.cloud.value = "cloudflare";
  });

  it("PS-14 the container step's row names cloudflare-container:<endpoint> and cloudflare", async () => {
    await arrange("known");
    await recordMiniToolConsumption({ taskId: TASK_ID, stepId: STEP_ID, identity: IDENTITY });
    expect(h.serviceCalls).toHaveLength(1);
    expect(h.serviceCalls[0]!.service).toBe("cloudflare-container:presentation_prepare");
    expect(h.serviceCalls[0]!.provider).toBe("cloudflare");
  });

  it("PS-14 a run of container steps only is charged under cloudflare", async () => {
    await arrange("recorded");
    await settleMiniToolCharge(TASK_ID);
    expect(h.chargeRequests).toHaveLength(1);
    expect(h.chargeRequests[0]!.provider).toBe("cloudflare");
  });

  it("PS-14 a run that also has a model step served by openrouter is charged under mixed", async () => {
    await arrange("recorded");
    h.steps = [h.step!, { id: MODEL_STEP_ID, kind: "generate", endpoint: "some-model", output: { miniToolConsumption: await modelConsumption() } }];
    await settleMiniToolCharge(TASK_ID);
    expect(h.chargeRequests).toHaveLength(1);
    expect(h.chargeRequests[0]!.provider).toBe("mixed");
  });
});
