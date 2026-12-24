// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Run a request once per press (inner#1490).
 *
 * The browser sends one `Idempotency-Key` per press and re-sends it, unchanged,
 * while it has no answer. The first arrival claims a Redis record and runs the
 * handler; a repeat while it runs gets `409`, a repeat after it finished gets
 * the stored answer back. The handler's answer, its replay and the 409 carry
 * `Idempotency-Status`, which is how the browser tells "finished" from "the
 * network or a proxy failed before we heard back"; the 400 and 422 this
 * refuses with before running carry none, and the browser takes them as final.
 *
 * The running record holds a lease renewed while the handler runs, so a slow
 * handler keeps it and a process that dies frees it within one lease. The
 * finished answer replaces the running record only while that record is still
 * this run's: a run whose lease lapsed and was taken over leaves the newer
 * record alone.
 */

import { createHash, randomUUID } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Redis } from "ioredis";
import {
  IDEMPOTENCY_RETENTION_SECONDS,
  REQUEST_SHAPE_REASON,
  t,
  type IdempotencyScope,
} from "@breatic/shared";

/**
 * A run-once record as stored in Redis. A finished record carries its answer's
 * fields beside `state` and `fingerprint`, the shape the server has always stored.
 */
type RunRecord =
  | { state: "running"; fingerprint: string; owner: string }
  | ({ state: "done"; fingerprint: string } & Record<string, unknown>);

/** What a claim found: this run's to execute, another run's, another body's, or a finished answer. */
export type RunClaim =
  | { state: "claimed"; owner: string }
  | { state: "running" }
  | { state: "mismatch" }
  | { state: "done"; answer: Record<string, unknown> };

/** One request's record, apart from any transport (inner#2291 design 4.7). */
export interface RunRecords {
  /**
   * Take the record for this run, or say what holds it.
   * @param ctx - Who and what.
   * @param fingerprint - The request content's hash.
   * @returns The claim.
   */
  claim: (ctx: RunContext, fingerprint: string) => Promise<RunClaim>;
  /**
   * Keep a claimed record's lease alive until stopped.
   * @param ctx - Who and what.
   * @param owner - The claim's owner token.
   * @returns `stop`, which clears the timer and waits for a renewal in flight.
   */
  keepLease: (ctx: RunContext, owner: string) => { stop: () => Promise<void> };
  /**
   * Store the answer as the finished record, unless another run took the record over.
   * @param ctx - Who and what.
   * @param owner - The claim's owner token.
   * @param fingerprint - The request content's hash.
   * @param answer - What later repeats get back; no `state` or `fingerprint` key.
   * @returns Whether a repeat finds a record of the run; false when the store failed, which is reported, never thrown.
   */
  finish: (ctx: RunContext, owner: string, fingerprint: string, answer: Record<string, unknown>) => Promise<boolean>;
}

/** Returns the record when one exists, otherwise writes `running` and returns nil. */
const CLAIM_SCRIPT = `
local v = redis.call('get', KEYS[1])
if v then return v end
redis.call('set', KEYS[1], ARGV[1], 'PX', ARGV[2])
return false`;

/** Extends the lease only while the record is still this run's running record. */
const RENEW_SCRIPT = `
local v = redis.call('get', KEYS[1])
if not v then return 0 end
local r = cjson.decode(v)
if r.state ~= 'running' or r.owner ~= ARGV[1] then return 0 end
redis.call('pexpire', KEYS[1], ARGV[2])
return 1`;

/** Writes the finished answer unless another run has taken the record over. */
const FINISH_SCRIPT = `
local v = redis.call('get', KEYS[1])
if v then
  local r = cjson.decode(v)
  if r.state ~= 'running' or r.owner ~= ARGV[1] then return 0 end
end
redis.call('set', KEYS[1], ARGV[2], 'EX', ARGV[3])
return 1`;

/** Who and what a log line about one record is about. */
export interface RunContext {
  userId: string;
  scope: IdempotencyScope;
  key: string;
}

/**
 * What run-once tells its service to log; core itself never logs.
 * `lease_lost`: another run took the record over; `renew_failed`: one renewal
 * failed while the lease still held; `lease_expired`: renewals failed past
 * the lease; `store_failed`: the finished answer could not be stored.
 */
export type RunOnceEvent =
  | ({ kind: "lease_lost" } & RunContext)
  | ({ kind: "renew_failed" | "lease_expired" | "store_failed"; err: unknown } & RunContext);

/** What a service hands {@link createRunOnce}. */
export interface RunOnceDeps {
  /** The service's Redis (DB0). */
  redis: () => Redis;
  /** The deployment's `REDIS_KEY_PREFIX`. */
  keyPrefix: () => string;
  /** How long a running record lives without a renewal (`getRunningLeaseMs`). */
  leaseMs: () => number;
  /** Log one event. */
  report: (event: RunOnceEvent) => void;
  /** The service the records are kept under; `server` when not given. */
  service?: string;
}

/** The variables run-once reads, the signed-in user, and the one it sets: whether a repeat finds this run's record. */
interface RunOnceVariables {
  user: { id: string };
  answerStored?: boolean;
}

/**
 * Answer with an error envelope and, when given, an `Idempotency-Status`.
 * @param c - The request context.
 * @param status - The HTTP status.
 * @param messageKey - The locale key of what the caller reads.
 * @param idempotencyStatus - The status header, when this answer has one.
 * @param reason - `REQUEST_SHAPE_REASON` when the request itself was malformed.
 * @returns The response.
 */
function refuse(
  c: Context,
  status: 400 | 409 | 422,
  messageKey: string,
  idempotencyStatus?: "in_progress",
  reason?: typeof REQUEST_SHAPE_REASON,
): Response {
  const headers: Record<string, string> = idempotencyStatus
    ? { "Idempotency-Status": idempotencyStatus }
    : {};
  return c.json(
    { error: { code: status, message: t(messageKey), ...(reason ? { reason } : {}) } },
    status,
    headers,
  );
}

/** The HTTP answer the middleware stores. */
interface StoredResponse {
  status: number;
  body: string;
  contentType: string | null;
}

/**
 * Hand back a finished answer as it was first given.
 * @param c - The request context.
 * @param record - The finished record.
 * @returns The replayed response.
 */
function replay(c: Context, record: StoredResponse): Response {
  const headers: Record<string, string> = {
    "Idempotency-Status": "done",
    "Idempotent-Replayed": "true",
  };
  if (record.contentType) headers["Content-Type"] = record.contentType;
  return c.body(record.body, record.status as ContentfulStatusCode, headers);
}

/**
 * Build a service's run-once records.
 * @param deps - Redis, the key prefix, the lease, the log sink and the service.
 * @returns The claim, lease and finish.
 */
export function createRunRecords(deps: RunOnceDeps): RunRecords {
  const service = deps.service ?? "server";
  /**
   * The record's key.
   * @param ctx - Who and what.
   * @returns The Redis key.
   */
  const keyOf = (ctx: RunContext): string =>
    `${deps.keyPrefix()}:${service}:idempotency:${ctx.userId}:${ctx.scope}:${ctx.key}`;

  return {
    claim: async (ctx, fingerprint) => {
      const owner = randomUUID();
      const running: RunRecord = { state: "running", fingerprint, owner };
      const existing = (await deps.redis().eval(
        CLAIM_SCRIPT,
        1,
        keyOf(ctx),
        JSON.stringify(running),
        String(deps.leaseMs()),
      )) as string | null;
      if (existing === null) return { state: "claimed", owner };
      const record = JSON.parse(existing) as RunRecord;
      if (record.fingerprint !== fingerprint) return { state: "mismatch" };
      if (record.state === "running") return { state: "running" };
      const { state: _state, fingerprint: _fingerprint, ...answer } = record;
      return { state: "done", answer };
    },

    keepLease: (ctx, owner) => {
      const redisKey = keyOf(ctx);
      const leaseMs = deps.leaseMs();
      let securedUntil = Date.now() + leaseMs;
      let inFlight: Promise<void> = Promise.resolve();
      let stopped = false;

      /**
       * One renewal; never rejects. A renewal that errors is retried on the next
       * tick; the renewer gives up only when the record is no longer this run's,
       * or when the lease it last secured has run out.
       * @returns A promise that settles when the renewal does.
       */
      const renew = async (): Promise<void> => {
        try {
          const renewed = await deps.redis().eval(RENEW_SCRIPT, 1, redisKey, owner, String(leaseMs));
          if (renewed === 1) {
            securedUntil = Date.now() + leaseMs;
            return;
          }
          stopped = true;
          clearInterval(timer);
          deps.report({ kind: "lease_lost", ...ctx });
        } catch (err) {
          deps.report({ kind: "renew_failed", err, ...ctx });
          if (Date.now() > securedUntil) {
            stopped = true;
            clearInterval(timer);
            deps.report({ kind: "lease_expired", err, ...ctx });
          }
        }
      };

      const timer = setInterval(() => {
        if (!stopped) inFlight = renew();
      }, Math.floor(leaseMs / 3));

      return {
        stop: async (): Promise<void> => {
          stopped = true;
          clearInterval(timer);
          await inFlight;
        },
      };
    },

    finish: async (ctx, owner, fingerprint, answer) => {
      const record: RunRecord = { ...answer, state: "done", fingerprint };
      try {
        const written = await deps.redis().eval(
          FINISH_SCRIPT,
          1,
          keyOf(ctx),
          owner,
          JSON.stringify(record),
          String(IDEMPOTENCY_RETENTION_SECONDS[ctx.scope]),
        );
        if (written !== 1) deps.report({ kind: "lease_lost", ...ctx });
        return true;
      } catch (err) {
        deps.report({ kind: "store_failed", err, ...ctx });
        return false;
      }
    },
  };
}

/**
 * Build a service's run-once middleware.
 * @param deps - Redis, the key prefix, the lease and the log sink.
 * @returns `runOnce(scope)`.
 */
export function createRunOnce(
  deps: RunOnceDeps,
): (scope: IdempotencyScope) => MiddlewareHandler<{ Variables: RunOnceVariables }> {
  const records = createRunRecords(deps);

  /**
   * Run the route once per `Idempotency-Key`; mount after `requireAuth` and
   * the request validators.
   * @param scope - Which run-once request this route is.
   * @returns The middleware.
   */
  function runOnce(scope: IdempotencyScope): MiddlewareHandler<{ Variables: RunOnceVariables }> {
    return async (c, next) => {
      const key = c.req.header("idempotency-key");
      // Only a page built before this route required a key leaves it out.
      if (!key) return refuse(c, 400, "server.idempotency.missing", undefined, REQUEST_SHAPE_REASON);

      const ctx: RunContext = { userId: c.get("user").id, scope, key };
      const fingerprint = createHash("sha256").update(await c.req.text()).digest("hex");
      const claim = await records.claim(ctx, fingerprint);
      if (claim.state === "mismatch") return refuse(c, 422, "server.idempotency.mismatch");
      if (claim.state === "running") return refuse(c, 409, "server.idempotency.in_progress", "in_progress");
      if (claim.state === "done") return replay(c, claim.answer as unknown as StoredResponse);

      const lease = records.keepLease(ctx, claim.owner);
      try {
        await next();
      } finally {
        await lease.stop();
      }
      // A failed store is logged by finish and the answer still goes back: the request has done all its writes.
      const stored = await records.finish(ctx, claim.owner, fingerprint, {
        status: c.res.status,
        body: await c.res.clone().text(),
        contentType: c.res.headers.get("Content-Type"),
      });
      c.set("answerStored", stored);
      c.res.headers.set("Idempotency-Status", "done");
    };
  }

  return runOnce;
}
