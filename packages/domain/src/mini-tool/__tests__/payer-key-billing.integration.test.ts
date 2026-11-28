// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 execution design §12.4 "账号自己的 key" row, recording and charging: every `Cost` of a planned video run's
 * model step is judged by its payer. What the payer's key paid is recorded as usage at 0 credits under the task's key row
 * (as `dispatch.ts:1077-1079` records a canvas generation), what our keys paid at its credits with no key row, and
 * `settleMiniToolCharge` sums only our part: the container work and the model steps the deployment paid. A lookup of an
 * account-paid cost whose key has since gone answers `KEY_GONE` (missing, payer account): the consumption still turns
 * recorded, at 0 credits, and the run's container part is charged as usual.
 *
 * Real PostgreSQL with the seeded execution of execution-lifecycle-fixtures.ts; no upstream is called.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createPgClient, initCore, loadLocales } from "@breatic/core";
import type { Cost } from "@breatic/provider";
import {
  completeMiniToolConsumptionSet, recordMiniToolConsumption, settleMiniToolCharge,
} from "@domain/index.js";
import { recordMiniToolConsumptionLookup } from "@domain/mini-tool/model-step.service.js";
import { executionSnapshot, seedExecution, type ExecutionFixture } from "./execution-lifecycle-fixtures.js";
import { claimExecutionSettlement, confirmExecutionCost, executionIdentity, terminalExecution } from "./execution-step-fixtures.js";
import { endedModelStep } from "./model-step-fixtures.js";

/** What a lookup records once the account key row that paid the call is gone (worker cost-wait.ts `KEY_GONE`). */
const KEY_GONE: Cost = { state: "missing", reason: "the account key that paid it was replaced or deleted", payer: "account" };
const ACCOUNT_PAID: Cost = { state: "known", usd: 0.25, source: "billing", payer: "account" };
const OURS_PAID: Cost = { state: "known", usd: 0.25, source: "billing" };

interface UsageRow { operation_key: string; source: string; provider: string; key_id: string | null; cost_source: string; credits: string }

let pg: ReturnType<typeof createPgClient>;
beforeAll(() => {
  initCore({ ...process.env, PAYMENT_ENABLED: "false", CREDIT_MULTIPLIER: "1" }); loadLocales();
  pg = createPgClient(inject("DATABASE_URL"), { name: "payer-key-billing", max: 6 });
});
afterAll(async () => { await pg.end(); initCore(process.env); });

/**
 * A running execution submitted on its payer's key row.
 * @returns The run and the key row.
 * @throws {Error} On a fixture SQL failure.
 */
async function onPayersKey(): Promise<{ f: ExecutionFixture; keyId: string }> {
  const f = await seedExecution(pg, "running");
  const keyId = randomUUID();
  await pg`INSERT INTO account_provider_keys (id,user_id,upstream,ciphertext,display_hint) VALUES (${keyId},${f.userId},'wavespeed','sealed-fixture','ws…1234')`;
  await pg`UPDATE tasks SET key_id=${keyId} WHERE id=${f.taskId}`;
  return { f, keyId };
}

/**
 * The run's usage rows.
 * @param keys - The consumption keys of its steps.
 * @returns Each row, by its key.
 * @throws {Error} On a fixture SQL failure.
 */
async function usageOf(keys: readonly string[]): Promise<UsageRow[]> {
  return pg<UsageRow[]>`SELECT operation_key,source,provider,key_id,cost_source,credits::text FROM agent_usage_records WHERE operation_key IN ${pg(keys)} ORDER BY operation_key,id`;
}

/**
 * Record the container job at 0.3 USD (30 credits at multiplier 1) under a claim, as a looked-up report does.
 * @param f - The run.
 * @param container - Its container job.
 * @param container.stepId - The job's step.
 * @param container.identity - The job's consumption identity.
 * @throws {Error} When the claim or a write fails.
 */
async function recordContainer(f: ExecutionFixture, container: Awaited<ReturnType<typeof executionIdentity>>): Promise<void> {
  const c = await claimExecutionSettlement(pg, f);
  await confirmExecutionCost(f, container, c.claim, 0.3);
  await recordMiniToolConsumption({ taskId: f.taskId, stepId: container.stepId, identity: container.identity, claim: c.claim });
}

describe("account-paid model steps are recorded at 0 credits under the key row (§12.4)", () => {
  it("records the payer's cost under its key row at 0 credits and charges only the container part", async () => {
    const { f, keyId } = await onPayersKey();
    const container = await executionIdentity(f);
    const model = await endedModelStep(pg, f, [ACCOUNT_PAID]);
    await recordMiniToolConsumption({ taskId: f.taskId, stepId: model.stepId, identity: model.identity });
    await recordContainer(f, container);
    await terminalExecution(pg, f); await completeMiniToolConsumptionSet(f.taskId);
    expect(await settleMiniToolCharge(f.taskId)).toMatchObject({ state: "settled", credits: 30, first: true });
    expect(await usageOf([model.key])).toEqual([{ operation_key: model.key, source: "model", provider: "wavespeed", key_id: keyId, cost_source: "generation_lookup", credits: "0.000000" }]);
    expect(await usageOf([container.key])).toEqual([{ operation_key: container.key, source: "container", provider: "cloudflare", key_id: null, cost_source: "computed", credits: "30.000000" }]);
    const [step] = await pg<{ output: { miniToolConsumption: { state: string; credits: number } } }[]>`SELECT output FROM task_upstream_steps WHERE id=${model.stepId}`;
    expect(step!.output.miniToolConsumption).toMatchObject({ state: "recorded", credits: 0 });
    expect((await executionSnapshot(pg, f)).billed_credits).toBe("30");
  });

  it("charges a deployment-paid model step at its credits beside the container part", async () => {
    const f = await seedExecution(pg, "running");
    const container = await executionIdentity(f);
    const model = await endedModelStep(pg, f, [OURS_PAID]);
    await recordMiniToolConsumption({ taskId: f.taskId, stepId: model.stepId, identity: model.identity });
    await recordContainer(f, container);
    await terminalExecution(pg, f); await completeMiniToolConsumptionSet(f.taskId);
    expect(await settleMiniToolCharge(f.taskId)).toMatchObject({ state: "settled", credits: 55, first: true });
    expect(await usageOf([model.key])).toEqual([{ operation_key: model.key, source: "model", provider: "wavespeed", key_id: null, cost_source: "generation_lookup", credits: "25.000000" }]);
  });

  it("names the payer's key row only on the account-paid costs of a step whose costs mix payers", async () => {
    const { f, keyId } = await onPayersKey();
    const container = await executionIdentity(f);
    const model = await endedModelStep(pg, f, [ACCOUNT_PAID, { ...OURS_PAID, usd: 0.1, payer: "deployment" }]);
    await recordMiniToolConsumption({ taskId: f.taskId, stepId: model.stepId, identity: model.identity });
    await recordContainer(f, container);
    await terminalExecution(pg, f); await completeMiniToolConsumptionSet(f.taskId);
    expect(await settleMiniToolCharge(f.taskId)).toMatchObject({ state: "settled", credits: 40 });
    const rows = await usageOf([model.key]);
    expect(rows.map((row) => ({ key_id: row.key_id, credits: row.credits })).sort((a, b) => a.credits.localeCompare(b.credits)))
      .toEqual([{ key_id: keyId, credits: "0.000000" }, { key_id: null, credits: "10.000000" }]);
  });
});

describe("a lookup after the payer's key is gone (§12.4 费用续查)", () => {
  it("records KEY_GONE as a missing cost at 0 credits, turns the consumption recorded and still charges the container part", async () => {
    const { f, keyId } = await onPayersKey();
    const container = await executionIdentity(f);
    const lookup = { upstream: "wavespeed", predictionId: "account-prediction", payer: "account" };
    const model = await endedModelStep(pg, f, [{ state: "pending", lookup, payer: "account" }]);
    await pg`UPDATE account_provider_keys SET ciphertext=NULL,deleted_at=clock_timestamp() WHERE id=${keyId}`;
    await pg`UPDATE task_upstream_steps SET output=jsonb_set(output,'{miniToolConsumption,nextLookupAt}',to_jsonb((extract(epoch from clock_timestamp())*1000)::bigint - 1000)) WHERE id=${model.stepId}`;
    const claimed = await claimExecutionSettlement(pg, f);
    const answered = await recordMiniToolConsumptionLookup({ taskId: f.taskId, stepId: model.stepId, claim: claimed.claim, costs: [KEY_GONE] });
    expect(answered).toMatchObject({ state: "known", known: 0, attempts: 1 });
    await recordMiniToolConsumption({ taskId: f.taskId, stepId: model.stepId, identity: model.identity, claim: claimed.claim });
    await recordContainer(f, container);
    await terminalExecution(pg, f); await completeMiniToolConsumptionSet(f.taskId);
    expect(await settleMiniToolCharge(f.taskId)).toMatchObject({ state: "settled", credits: 30, first: true });
    expect(await usageOf([model.key])).toEqual([{ operation_key: model.key, source: "model", provider: "wavespeed", key_id: keyId, cost_source: "missing", credits: "0.000000" }]);
  });

  it("does not leave the settlement waiting on an account cost once KEY_GONE is written back", async () => {
    const { f, keyId } = await onPayersKey();
    const model = await endedModelStep(pg, f, [{ state: "pending", lookup: { upstream: "wavespeed", predictionId: "gone", payer: "account" }, payer: "account" }]);
    await pg`UPDATE account_provider_keys SET ciphertext=NULL,deleted_at=clock_timestamp() WHERE id=${keyId}`;
    await pg`UPDATE task_upstream_steps SET output=jsonb_set(output,'{miniToolConsumption,nextLookupAt}',to_jsonb((extract(epoch from clock_timestamp())*1000)::bigint - 1000)) WHERE id=${model.stepId}`;
    const claimed = await claimExecutionSettlement(pg, f);
    await recordMiniToolConsumptionLookup({ taskId: f.taskId, stepId: model.stepId, claim: claimed.claim, costs: [KEY_GONE] });
    await recordMiniToolConsumption({ taskId: f.taskId, stepId: model.stepId, identity: model.identity, claim: claimed.claim });
    await terminalExecution(pg, f); await completeMiniToolConsumptionSet(f.taskId);
    const row = await executionSnapshot(pg, f);
    const settlement = row.result.settlement as { pendingConsumptionKeys: string[] };
    expect(settlement.pendingConsumptionKeys).toEqual([]);
    expect(await settleMiniToolCharge(f.taskId)).toEqual({ state: "settled", credits: 0, first: true });
  });
});
