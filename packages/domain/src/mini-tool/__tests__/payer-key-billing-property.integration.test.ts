// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 execution design §12.7 性质测试 row, the recording and charging half (the quote and hold half is in
 * planned-video-payer-keys.integration.test.ts): under any mix of deployment-paid and payer-paid model steps, known at
 * their end or looked up later, and the payer's key deleted at any point before the lookups, the charge sums only the
 * consumptions our keys paid plus the container work, each billed answer is recorded as usage exactly once (an account's
 * at 0 credits under the key row), and the settlement always reaches `settled`.
 *
 * Credit deduction is a critical path (docs/TDD-MANDATE.md): real PostgreSQL, the seeded execution of
 * execution-lifecycle-fixtures.ts, no upstream.
 */
import { randomUUID } from "node:crypto";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createPgClient, initCore, loadLocales } from "@breatic/core";
import type { Cost } from "@breatic/provider";
import { completeMiniToolConsumptionSet, recordMiniToolConsumption, settleMiniToolCharge } from "@domain/index.js";
import { recordMiniToolConsumptionLookup } from "@domain/mini-tool/model-step.service.js";
import { executionSnapshot, seedExecution } from "./execution-lifecycle-fixtures.js";
import { claimExecutionSettlement, confirmExecutionCost, executionIdentity, terminalExecution } from "./execution-step-fixtures.js";
import { endedModelStep } from "./model-step-fixtures.js";

const KEY_GONE: Cost = { state: "missing", reason: "the account key that paid it was replaced or deleted", payer: "account" };

/** One model step of the run: who paid it, what it cost in cents, and whether its cost is known only by a later lookup. */
interface StepCase { payer: "account" | "deployment"; cents: number; pending: boolean }

let pg: ReturnType<typeof createPgClient>;
beforeAll(() => {
  initCore({ ...process.env, PAYMENT_ENABLED: "false", CREDIT_MULTIPLIER: "1" }); loadLocales();
  pg = createPgClient(inject("DATABASE_URL"), { name: "payer-key-billing-property", max: 6 });
});
afterAll(async () => { await pg.end(); initCore(process.env); });

const stepCase: fc.Arbitrary<StepCase> = fc.record({
  payer: fc.constantFrom("account" as const, "deployment" as const),
  cents: fc.integer({ min: 1, max: 900 }),
  pending: fc.boolean(),
});

describe("payer keys under any mix of steps and any key deletion (§12.7)", () => {
  it("charges only our part, records every billed answer once and always settles", async () => {
    await fc.assert(fc.asyncProperty(
      fc.array(stepCase, { minLength: 1, maxLength: 4 }), fc.boolean(), fc.integer({ min: 1, max: 90 }),
      async (steps, keyDeleted, containerCents) => {
        const f = await seedExecution(pg, "running");
        const keyId = randomUUID();
        await pg`INSERT INTO account_provider_keys (id,user_id,upstream,ciphertext,display_hint) VALUES (${keyId},${f.userId},'wavespeed','sealed-fixture','ws…1234')`;
        await pg`UPDATE tasks SET key_id=${keyId} WHERE id=${f.taskId}`;
        const container = await executionIdentity(f);
        const ended: Awaited<ReturnType<typeof endedModelStep>>[] = [];
        for (const [index, step] of steps.entries()) {
          const cost: Cost = step.pending
            ? { state: "pending", lookup: { upstream: "wavespeed", predictionId: `p-${index}`, ...(step.payer === "account" ? { payer: "account" } : {}) }, payer: step.payer }
            : { state: "known", usd: step.cents / 100, source: "billing", payer: step.payer };
          ended.push(await endedModelStep(pg, f, [cost], index));
        }
        if (keyDeleted) await pg`UPDATE account_provider_keys SET ciphertext=NULL,deleted_at=clock_timestamp() WHERE id=${keyId}`;
        for (const [index, step] of steps.entries()) {
          const model = ended[index]!;
          if (!step.pending) { await recordMiniToolConsumption({ taskId: f.taskId, stepId: model.stepId, identity: model.identity }); continue; }
          const claimed = await claimExecutionSettlement(pg, f);
          // An account's cost asked after its key was deleted answers KEY_GONE; every other lookup answers its cost.
          const answer: Cost = step.payer === "account" && keyDeleted ? KEY_GONE : { state: "known", usd: step.cents / 100, source: "billing", payer: step.payer };
          await recordMiniToolConsumptionLookup({ taskId: f.taskId, stepId: model.stepId, claim: claimed.claim, costs: [answer] });
          await recordMiniToolConsumption({ taskId: f.taskId, stepId: model.stepId, identity: model.identity, claim: claimed.claim });
        }
        const claimed = await claimExecutionSettlement(pg, f);
        await confirmExecutionCost(f, container, claimed.claim, containerCents / 100);
        await recordMiniToolConsumption({ taskId: f.taskId, stepId: container.stepId, identity: container.identity, claim: claimed.claim });
        await terminalExecution(pg, f);
        await completeMiniToolConsumptionSet(f.taskId);

        const ours = steps.filter((step) => step.payer === "deployment").reduce((sum, step) => sum + step.cents, 0);
        expect(await settleMiniToolCharge(f.taskId)).toMatchObject({ state: "settled", credits: containerCents + ours });
        expect(((await executionSnapshot(pg, f)).result.settlement as { state: string }).state).toBe("settled");

        const rows = await pg<{ operation_key: string; key_id: string | null; credits: string }[]>`
          SELECT operation_key,key_id,credits::text FROM agent_usage_records WHERE operation_key IN ${pg(ended.map((model) => model.key))}`;
        // Each billed answer is recorded once: one usage row per model step, whatever its payer or when its cost was known.
        expect(rows).toHaveLength(steps.length);
        for (const [index, step] of steps.entries()) {
          const row = rows.find((candidate) => candidate.operation_key === ended[index]!.key);
          expect(row).toEqual(step.payer === "account"
            ? { operation_key: ended[index]!.key, key_id: keyId, credits: "0.000000" }
            : { operation_key: ended[index]!.key, key_id: null, credits: `${step.cents}.000000` });
        }
        // A second settlement charges nothing more.
        expect(await settleMiniToolCharge(f.taskId)).toMatchObject({ state: "settled", credits: containerCents + ours, first: false });
      },
    ), { numRuns: 12 });
  });
});
