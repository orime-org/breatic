// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What happens to a renewal stop after the conversion opened it (inner#2537
 * acceptance 4, 5, 7, 12; design §5.3, §5.4, §6.2, §6.3, §6.5).
 *
 * The billing service reports a round at
 * `PUT /internal/v1/commerce/enterprise-renewal-stops/:conversionKey/attempts/:attempt`,
 * signed as `commerce` and answered once per `(conversionKey, attempt)` through
 * `answerOnce`: the same receipt again replays the stored answer, another
 * receipt for the same round is 422, a receipt for an older round is
 * `{ applied: false, reason: "superseded" }` and one for a conversion with no
 * task is `{ applied: false, reason: "unknown_task" }`. A current-round
 * `stopped` or `no_action` confirms the task; `failed` moves it to
 * `needs_reconciliation` with reason `billing_failed` and opens the round's
 * one alert, or, when the deadline sweep already moved it there, stores the
 * receipt, changes the reason and keeps the alert it opened. No receipt
 * touches the enterprise agreement or the tier.
 *
 * The back office retries a task only from `needs_reconciliation`
 * (`POST /internal/v1/enterprise-membership-operations/:key/renewal-stop/retry`,
 * `idempotency-key: bo-<uuid>`): the next round, a new deadline, cleared alert
 * columns and a new outbox row. Every other state is 409
 * `renewal_stop_not_retryable`; every answer is stored under the key and
 * replayed, and the key reused for another request is 409
 * `idempotency_conflict`.
 *
 * Where the deadline sweep's effect is needed it is arranged in SQL, as the
 * row the sweep leaves (`needs_reconciliation`, `no_receipt`, alert opened);
 * the sweep itself is tested in the integration-tests package.
 *
 * Real PostgreSQL and Redis; the internal app on a loopback socket.
 */

import { randomUUID } from "node:crypto";
import fc from "fast-check";
import { beforeEach, describe, expect, it } from "vitest";
import { initCore } from "@breatic/core";
import { COMMERCE_SECRET, PREVIOUS_SECRET, SECRET, call, useInternalApp, type CallResult } from "./internal-api-harness.js";

const suite = useInternalApp("internal-api-enterprise-renewal-stop-receipts");

const limits = { team_studios: 8, projects_per_studio: 500, concurrent_editors: 30, studio_members: 200, project_members: 80, storage_bytes: 1099511627776 };
const body = { targetTier: "enterprise", expiresAt: "2099-10-26T00:00:00.000Z", entryTimezone: "UTC", contractNumber: "ENT-2537", limits, expectedRevision: null, expectedStoredTier: "pro" };

/** Receipts of each outcome, in the version-1 shape of design §5.4. */
const RECEIPTS = {
  stopped: {
    version: 1, outcome: "stopped", decidedAt: "2027-01-01T13:20:05.123Z",
    subscriptions: [{ subscriptionId: "sub_123", tier: "pro", result: "stopped" }, { subscriptionId: "prepaid_ab12", tier: "team", result: "prepaid" }],
  },
  no_action: {
    version: 1, outcome: "no_action", decidedAt: "2027-01-01T13:21:00.000Z",
    subscriptions: [{ subscriptionId: "sub_456", tier: "pro", result: "already_stopping" }],
  },
  failed: {
    version: 1, outcome: "failed", decidedAt: "2027-01-01T13:22:00.000Z",
    subscriptions: [{ subscriptionId: "sub_789", tier: "team", result: "failed", reason: "stripe_rejected:resource_missing" }],
  },
} as const;
type Outcome = keyof typeof RECEIPTS;

beforeEach(() => {
  initCore({
    ...process.env,
    CHARGING_ENABLED: "true",
    INTERNAL_API_ENABLED: "true",
    INTERNAL_API_SECRET: SECRET,
    INTERNAL_API_SECRET_PREVIOUS: PREVIOUS_SECRET,
    COMMERCE_API_SECRET: COMMERCE_SECRET,
    COMMERCE_API_URL: "http://127.0.0.1:9",
    EMAIL_BACKEND: "disabled",
  });
});

/**
 * A back-office operation key.
 * @returns A fresh `bo-<uuid>`.
 */
function key(): string {
  return `bo-${randomUUID()}`;
}

/**
 * Convert a fresh account to enterprise, opening its renewal stop.
 * @param tier - The tier it converts from.
 * @returns The account and the conversion key.
 */
async function converted(tier = "pro"): Promise<{ userId: string; conversionKey: string }> {
  const [row] = await suite.sql<{ id: string }[]>`insert into users (email,membership_tier) values (${`${randomUUID()}@example.test`},${tier}) returning id`;
  const conversionKey = key();
  const saved = await call(suite.baseUrl, `/internal/v1/accounts/${row!.id}/enterprise-membership`, { body: { ...body, expectedStoredTier: tier }, idempotencyKey: conversionKey });
  expect(saved.json.status).toBe("applied");
  return { userId: row!.id, conversionKey };
}

/**
 * Send one receipt signed by the billing service.
 * @param conversionKey - The conversion.
 * @param attempt - The round it reports.
 * @param receipt - The receipt body.
 * @returns What came back.
 */
function receive(conversionKey: string, attempt: number | string, receipt: unknown): Promise<CallResult> {
  return call(suite.baseUrl, `/internal/v1/commerce/enterprise-renewal-stops/${conversionKey}/attempts/${attempt}`, {
    method: "PUT", admin: "commerce", secret: COMMERCE_SECRET, body: receipt,
  });
}

/**
 * Ask the back office's retry of one conversion's stop.
 * @param conversionKey - The conversion.
 * @param idempotencyKey - The retry request's own key; null sends none.
 * @returns What came back.
 */
function retry(conversionKey: string, idempotencyKey: string | null = key()): Promise<CallResult> {
  return call(suite.baseUrl, `/internal/v1/enterprise-membership-operations/${conversionKey}/renewal-stop/retry`, { method: "POST", body: {}, idempotencyKey });
}

/**
 * Read one operation over the back office's read endpoint.
 * @param conversionKey - The operation key.
 * @returns What came back.
 */
function operation(conversionKey: string): Promise<CallResult> {
  return call(suite.baseUrl, `/internal/v1/enterprise-membership-operations/${conversionKey}`);
}

/** One stop task as stored. */
interface StopRow {
  user_id: string;
  converted_at: Date;
  attempt: number;
  status: string;
  reason: string | null;
  deadline_at: Date;
  receipt: unknown;
  receipt_at: Date | null;
  alert_opened_at: Date | null;
  alert_mailed_at: Date | null;
  alert_last_error: string | null;
  seconds_left: number;
}

/**
 * The one live stop task of a conversion.
 * @param conversionKey - The conversion.
 * @returns Its row.
 */
async function stop(conversionKey: string): Promise<StopRow> {
  const rows = await suite.sql<StopRow[]>`
    select user_id,converted_at,attempt,status,reason,deadline_at,receipt,receipt_at,alert_opened_at,alert_mailed_at,alert_last_error,
      extract(epoch from deadline_at - now())::float8 as seconds_left
    from enterprise_renewal_stops where conversion_key=${conversionKey} and deleted_at is null`;
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

/**
 * The stored row without the clock-relative column, for comparing states.
 * @param conversionKey - The conversion.
 * @returns Its stored columns.
 */
async function stored(conversionKey: string): Promise<Omit<StopRow, "seconds_left">> {
  const { seconds_left: _ignored, ...row } = await stop(conversionKey);
  return row;
}

/**
 * The row the deadline sweep leaves behind for an overdue task.
 * @param conversionKey - The conversion.
 */
async function overdue(conversionKey: string): Promise<void> {
  await suite.sql`
    update enterprise_renewal_stops set status='needs_reconciliation', reason='no_receipt', deadline_at=now() - interval '1 minute', alert_opened_at=now() - interval '30 seconds'
    where conversion_key=${conversionKey} and status='pending'`;
}

/**
 * The stop outbox rows of one conversion, oldest first.
 * @param conversionKey - The conversion.
 * @returns Their payloads.
 */
async function events(conversionKey: string): Promise<Array<Record<string, unknown>>> {
  const rows = await suite.sql<{ type: string; payload: Record<string, unknown> }[]>`
    select type,payload from commerce_outbox where aggregate_key=${`renewal-stop:${conversionKey}`} order by seq`;
  expect(rows.every((r) => r.type === "enterprise_renewal_stop")).toBe(true);
  return rows.map((r) => r.payload);
}

/**
 * The enterprise facts no receipt may change.
 * @param userId - The account.
 * @returns Its tier, agreement and tier history.
 */
async function entitlement(userId: string): Promise<unknown> {
  return {
    user: await suite.sql`select membership_tier from users where id=${userId}`,
    agreement: await suite.sql`select * from enterprise_memberships where user_id=${userId}`,
    history: await suite.sql`select from_tier,to_tier,reason,reference_id from membership_tier_changes where user_id=${userId} order by id`,
  };
}

/**
 * The stored-state invariants of design §6.5.
 * @param row - One task.
 */
function expectInvariants(row: Omit<StopRow, "seconds_left">): void {
  expect(["pending", "confirmed", "needs_reconciliation"]).toContain(row.status);
  if (row.status === "needs_reconciliation") {
    expect(["no_receipt", "billing_failed"]).toContain(row.reason);
    expect(row.alert_opened_at).not.toBeNull();
  }
  if (row.status === "confirmed") expect(row.receipt).not.toBeNull();
  if (row.alert_mailed_at !== null) expect(row.alert_opened_at).not.toBeNull();
}

describe("receipts (acceptance 4)", () => {
  it.each(["stopped", "no_action"] as const)("confirms a pending task on a current-round %s receipt and leaves the enterprise agreement alone", async (outcome) => {
    const { userId, conversionKey } = await converted();
    const before = await entitlement(userId);
    const answer = await receive(conversionKey, 1, RECEIPTS[outcome]);
    expect(answer.status).toBe(200);
    expect(answer.json).toEqual({ applied: true });
    const row = await stored(conversionKey);
    expect(row).toMatchObject({ status: "confirmed", attempt: 1, reason: null, receipt: RECEIPTS[outcome], alert_opened_at: null });
    expect(row.receipt_at).not.toBeNull();
    expect(await entitlement(userId)).toEqual(before);
  });

  it("moves a pending task to needs_reconciliation on a failed receipt and opens the round's alert", async () => {
    const { userId, conversionKey } = await converted("team");
    const before = await entitlement(userId);
    expect(await receive(conversionKey, 1, RECEIPTS.failed)).toMatchObject({ status: 200, json: { applied: true } });
    const row = await stored(conversionKey);
    expect(row).toMatchObject({ status: "needs_reconciliation", reason: "billing_failed", attempt: 1, receipt: RECEIPTS.failed, alert_mailed_at: null });
    expect(row.alert_opened_at).not.toBeNull();
    expect(row.receipt_at).not.toBeNull();
    expect(await entitlement(userId)).toEqual(before);
  });

  it("replays the same receipt without changing anything, and refuses another receipt for the same round with 422", async () => {
    const { conversionKey } = await converted();
    await receive(conversionKey, 1, RECEIPTS.failed);
    const after = await stored(conversionKey);
    const again = await receive(conversionKey, 1, RECEIPTS.failed);
    expect(again).toMatchObject({ status: 200, json: { applied: true } });
    expect(await stored(conversionKey)).toEqual(after);
    const other = await receive(conversionKey, 1, RECEIPTS.stopped);
    expect(other.status).toBe(422);
    expect(other.json).toEqual({ code: "idempotency_key_reused" });
    expect(await stored(conversionKey)).toEqual(after);
  });

  it("answers unknown_task for a conversion with no task and opens none", async () => {
    const nobody = key();
    const answer = await receive(nobody, 1, RECEIPTS.stopped);
    expect(answer.status).toBe(200);
    expect(answer.json).toEqual({ applied: false, reason: "unknown_task" });
    expect(await suite.sql`select 1 from enterprise_renewal_stops where conversion_key=${nobody}`).toEqual([]);
  });

  it("stores the first current-round failed receipt after the deadline sweep, keeps its alert and changes the reason", async () => {
    const { userId, conversionKey } = await converted();
    await overdue(conversionKey);
    const swept = await stored(conversionKey);
    const before = await entitlement(userId);
    expect(await receive(conversionKey, 1, RECEIPTS.failed)).toMatchObject({ status: 200, json: { applied: true } });
    const row = await stored(conversionKey);
    expect(row).toMatchObject({ status: "needs_reconciliation", reason: "billing_failed", receipt: RECEIPTS.failed, attempt: 1 });
    expect(row.receipt_at).not.toBeNull();
    expect(row.alert_opened_at).toEqual(swept.alert_opened_at);
    expect(row.alert_mailed_at).toBeNull();
    expect(await entitlement(userId)).toEqual(before);
  });

  it("confirms a task the deadline sweep moved to needs_reconciliation when a late success arrives", async () => {
    const { conversionKey } = await converted();
    await overdue(conversionKey);
    expect(await receive(conversionKey, 1, RECEIPTS.stopped)).toMatchObject({ status: 200, json: { applied: true } });
    expect(await stored(conversionKey)).toMatchObject({ status: "confirmed", receipt: RECEIPTS.stopped });
  });

  it("answers superseded for a receipt of an older round and changes nothing", async () => {
    const { userId, conversionKey } = await converted();
    await overdue(conversionKey);
    expect((await retry(conversionKey)).status).toBe(200);
    const current = await stored(conversionKey);
    const before = await entitlement(userId);
    const late = await receive(conversionKey, 1, RECEIPTS.stopped);
    expect(late.status).toBe(200);
    expect(late.json).toEqual({ applied: false, reason: "superseded" });
    expect(await stored(conversionKey)).toEqual(current);
    expect(await entitlement(userId)).toEqual(before);
  });

  it("refuses a malformed receipt or round before anything is stored", async () => {
    const { conversionKey } = await converted();
    const before = await stored(conversionKey);
    for (const bad of [{ ...RECEIPTS.stopped, version: 2 }, { ...RECEIPTS.stopped, outcome: "maybe" }, { ...RECEIPTS.stopped, upstream: "raw" }]) {
      expect(await receive(conversionKey, 1, bad)).toMatchObject({ status: 422, json: { code: "invalid_body" } });
    }
    expect(await receive(conversionKey, "zero", RECEIPTS.stopped)).toMatchObject({ status: 422, json: { code: "invalid_body" } });
    expect(await stored(conversionKey)).toEqual(before);
    // A corrected receipt under the same round still runs: nothing was claimed.
    expect(await receive(conversionKey, 1, RECEIPTS.stopped)).toMatchObject({ status: 200, json: { applied: true } });
  });

  it("lets only the billing service report a receipt", async () => {
    const { conversionKey } = await converted();
    const backOffice = await call(suite.baseUrl, `/internal/v1/commerce/enterprise-renewal-stops/${conversionKey}/attempts/1`, { method: "PUT", body: RECEIPTS.stopped });
    expect(backOffice.status).toBe(403);
    expect(await stored(conversionKey)).toMatchObject({ status: "pending", receipt: null });
  });

  it("holds: the first current-round receipt decides, repeats replay, others are 422, and the stored invariants always hold", async () => {
    const outcomes = Object.keys(RECEIPTS) as Outcome[];
    await fc.assert(fc.asyncProperty(fc.boolean(), fc.array(fc.constantFrom(...outcomes), { minLength: 1, maxLength: 5 }), async (sweptFirst, sequence) => {
      const { userId, conversionKey } = await converted();
      if (sweptFirst) await overdue(conversionKey);
      const swept = await stored(conversionKey);
      const before = await entitlement(userId);
      const first = sequence[0]!;
      for (const outcome of sequence) {
        const answer = await receive(conversionKey, 1, RECEIPTS[outcome]);
        if (outcome === first) expect(answer).toMatchObject({ status: 200, json: { applied: true } });
        else expect(answer.status).toBe(422);
        expectInvariants(await stored(conversionKey));
      }
      const row = await stored(conversionKey);
      expect(row.receipt).toEqual(RECEIPTS[first]);
      if (first === "failed") {
        expect(row).toMatchObject({ status: "needs_reconciliation", reason: "billing_failed" });
        if (sweptFirst) expect(row.alert_opened_at).toEqual(swept.alert_opened_at);
      } else {
        expect(row.status).toBe("confirmed");
      }
      expect(await entitlement(userId)).toEqual(before);
    }), { numRuns: 10 });
  });
});

describe("the operation read shows each state (acceptance 5)", () => {
  it("shows a confirmed task with the billing service's receipt", async () => {
    const { conversionKey } = await converted();
    await receive(conversionKey, 1, RECEIPTS.stopped);
    const row = await stored(conversionKey);
    const read = await operation(conversionKey);
    expect(read.status).toBe(200);
    expect(read.json.status).toBe("applied");
    expect(read.json.renewalStop).toMatchObject({
      version: 1, status: "confirmed", reason: null, attempt: 1, receipt: RECEIPTS.stopped, retryable: false,
      convertedAt: row.converted_at.toISOString(), deadlineAt: row.deadline_at.toISOString(),
    });
  });

  it("shows a task with no receipt as needs_reconciliation with how its alert went", async () => {
    const { conversionKey } = await converted();
    await overdue(conversionKey);
    await suite.sql`update enterprise_renewal_stops set alert_last_error='backend_disabled' where conversion_key=${conversionKey}`;
    const row = await stored(conversionKey);
    const read = await operation(conversionKey);
    expect(read.json.renewalStop).toEqual({
      version: 1, status: "needs_reconciliation", reason: "no_receipt", attempt: 1,
      convertedAt: row.converted_at.toISOString(), deadlineAt: row.deadline_at.toISOString(), receipt: null,
      alert: { openedAt: row.alert_opened_at!.toISOString(), mailedAt: null, lastError: "backend_disabled" },
      retryable: true,
    });
  });

  it("shows a failed receipt as needs_reconciliation for billing_failed with the receipt and a mailed alert", async () => {
    const { conversionKey } = await converted();
    await receive(conversionKey, 1, RECEIPTS.failed);
    await suite.sql`update enterprise_renewal_stops set alert_mailed_at=now() where conversion_key=${conversionKey}`;
    const row = await stored(conversionKey);
    const read = await operation(conversionKey);
    expect(read.json.renewalStop).toMatchObject({
      status: "needs_reconciliation", reason: "billing_failed", receipt: RECEIPTS.failed, retryable: true,
      alert: { openedAt: row.alert_opened_at!.toISOString(), mailedAt: row.alert_mailed_at!.toISOString(), lastError: null },
    });
  });
});

describe("the back office's retry (acceptance 12)", () => {
  it("opens the next round from needs_reconciliation with a new deadline, cleared alert and a new outbox row", async () => {
    const { userId, conversionKey } = await converted();
    await receive(conversionKey, 1, RECEIPTS.failed);
    await suite.sql`update enterprise_renewal_stops set deadline_at=now() - interval '1 minute', alert_mailed_at=now(), alert_last_error='smtp: 451' where conversion_key=${conversionKey}`;
    const old = await stop(conversionKey);
    const before = await entitlement(userId);

    const answer = await retry(conversionKey);
    expect(answer.status).toBe(200);

    const row = await stop(conversionKey);
    expect(row).toMatchObject({
      status: "pending", attempt: 2, reason: null, receipt: null, receipt_at: null,
      alert_opened_at: null, alert_mailed_at: null, alert_last_error: null, converted_at: old.converted_at,
    });
    expect(row.deadline_at.getTime()).toBeGreaterThan(old.deadline_at.getTime());
    expect(row.seconds_left).toBeGreaterThan(1700);
    expect(row.seconds_left).toBeLessThanOrEqual(1801);
    const payload = { conversionKey, userId, convertedAt: old.converted_at.toISOString() };
    expect(await events(conversionKey)).toEqual([{ ...payload, attempt: 1 }, { ...payload, attempt: 2 }]);
    expect(await entitlement(userId)).toEqual(before);

    // The new round is reported and confirmed like the first.
    expect(await receive(conversionKey, 2, RECEIPTS.no_action)).toMatchObject({ status: 200, json: { applied: true } });
    expect(await stored(conversionKey)).toMatchObject({ status: "confirmed", attempt: 2, receipt: RECEIPTS.no_action });
    const read = await operation(conversionKey);
    expect(read.json.renewalStop).toMatchObject({ status: "confirmed", attempt: 2, retryable: false });
  });

  it("stores the retry's answer under its key", async () => {
    const { conversionKey } = await converted();
    await overdue(conversionKey);
    const retryKey = key();
    const answer = await retry(conversionKey, retryKey);
    expect(answer.status).toBe(200);
    const rows = await suite.sql<{ conversion_key: string; requested_by: string; result: unknown }[]>`
      select conversion_key,requested_by,result from enterprise_renewal_stop_retry_operations where key=${retryKey}`;
    expect(rows).toEqual([{ conversion_key: conversionKey, requested_by: "admin_7", result: expect.anything() }]);
  });

  it("replays a stored success under the same key without opening another round", async () => {
    const { conversionKey } = await converted();
    await overdue(conversionKey);
    const retryKey = key();
    const first = await retry(conversionKey, retryKey);
    expect(first.status).toBe(200);
    await overdue(conversionKey);
    const again = await retry(conversionKey, retryKey);
    expect(again.status).toBe(first.status);
    expect(again.json).toEqual(first.json);
    expect((await stop(conversionKey)).attempt).toBe(2);
    expect(await events(conversionKey)).toHaveLength(2);
  });

  it.each(["pending", "confirmed"] as const)("refuses a %s task with 409 renewal_stop_not_retryable and changes nothing", async (state) => {
    const { conversionKey } = await converted();
    if (state === "confirmed") await receive(conversionKey, 1, RECEIPTS.stopped);
    const before = await stored(conversionKey);
    const answer = await retry(conversionKey);
    expect(answer.status).toBe(409);
    expect(answer.json).toEqual({ code: "renewal_stop_not_retryable" });
    expect(await stored(conversionKey)).toEqual(before);
    expect(await events(conversionKey)).toHaveLength(1);
  });

  it("refuses a conversion that opened no task with 409", async () => {
    const [row] = await suite.sql<{ id: string }[]>`insert into users (email,membership_tier) values (${`${randomUUID()}@example.test`},'base') returning id`;
    const baseKey = key();
    await call(suite.baseUrl, `/internal/v1/accounts/${row!.id}/enterprise-membership`, { body: { ...body, expectedStoredTier: "base" }, idempotencyKey: baseKey });
    const answer = await retry(baseKey);
    expect(answer.status).toBe(409);
    expect(await suite.sql`select 1 from enterprise_renewal_stops where conversion_key=${baseKey}`).toEqual([]);
  });

  it("replays a stored 409 under the same key even after the task became retryable", async () => {
    const { conversionKey } = await converted();
    const retryKey = key();
    const refused = await retry(conversionKey, retryKey);
    expect(refused).toMatchObject({ status: 409, json: { code: "renewal_stop_not_retryable" } });
    await overdue(conversionKey);
    const again = await retry(conversionKey, retryKey);
    expect(again.status).toBe(409);
    expect(again.json).toEqual(refused.json);
    expect((await stop(conversionKey)).attempt).toBe(1);
    expect(await events(conversionKey)).toHaveLength(1);
    expect((await retry(conversionKey)).status).toBe(200);
  });

  it("refuses the same key for another conversion with 409 idempotency_conflict", async () => {
    const a = await converted();
    const b = await converted("team");
    await overdue(a.conversionKey);
    await overdue(b.conversionKey);
    const retryKey = key();
    expect((await retry(a.conversionKey, retryKey)).status).toBe(200);
    const before = await stored(b.conversionKey);
    const reused = await retry(b.conversionKey, retryKey);
    expect(reused.status).toBe(409);
    expect(reused.json).toEqual({ code: "idempotency_conflict" });
    expect(await stored(b.conversionKey)).toEqual(before);
  });

  it.each([null, "not-a-key"])("refuses a missing or malformed retry key %s", async (retryKey) => {
    const { conversionKey } = await converted();
    await overdue(conversionKey);
    const before = await stored(conversionKey);
    const answer = await retry(conversionKey, retryKey);
    expect(answer).toMatchObject({ status: 422, json: { code: "invalid_body" } });
    expect(await stored(conversionKey)).toEqual(before);
  });
});
