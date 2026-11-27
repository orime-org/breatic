// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How one turn's `web_fetch` reads pages: rate limited per user, then started
 * on the ingest Worker as a read request, which reads them in a container of
 * its own (inner#1664), and waited for on the process inbox (inner#2072 design 4.5).
 */
import { checkRateLimit, env, getRedis, getWorkerConfig, logger } from "@breatic/core";
import { ReadPagesRefused, type CompletionWaits, type ReadPages } from "@breatic/domain";
import { cancelPageReadAtIngest, pageReadResultOf, readPageReadAtIngest, startPageReadAtIngest } from "@breatic/shared";

import { getRateLimit } from "@server/config/rate-limits.js";
import { awaitReadRequest, startWaiting } from "@server/agent/await-remote-work.js";

/** The rate limit a call counts against, in `config/rate-limits.yaml`. */
const THROTTLE = "web-fetch";

/**
 * The read one turn hands its tool, bound to the user.
 *
 * One call counts once however many links it names: the container it starts
 * is what costs, and one call starts one.
 * @param who - The turn's user and its process's waits.
 * @param who.userId - Who the calls are counted against.
 * @param who.waits - The process inbox the read's message comes to.
 * @returns The read.
 * @throws {never} Never; the read it returns throws, after logging a failed read.
 */
export function readPagesFor({ userId, waits }: { userId: string; waits: CompletionWaits }): ReadPages {
  return async (request, signal) => {
    const { max, windowSeconds } = getRateLimit(THROTTLE);
    const verdict = await checkRateLimit(getRedis(), [{ key: `${THROTTLE}:${userId}`, max, windowSeconds }]);
    if (!verdict.allowed) {
      logger.warn({ action: THROTTLE, key: userId }, "rate_limit_hit");
      throw new ReadPagesRefused("rate_limited");
    }
    const requestId = crypto.randomUUID();
    try {
      const { wait } = await startWaiting(waits, `page-read:${requestId}`, (waiter) =>
        startPageReadAtIngest(
          env.INGEST_BASE_URL,
          env.INGEST_SHARED_SECRET,
          { ...request, requestId, waiter, retentionMs: getWorkerConfig().request_retention_ms },
          signal,
        ),
      );
      return await awaitReadRequest({
        wait,
        deadlineAt: request.deadlineAt,
        read: () => readPageReadAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, { requestId }),
        resultOf: pageReadResultOf,
        cancel: () => cancelPageReadAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, { requestId, deadlineAt: request.deadlineAt }),
        ...(signal !== undefined && { signal }),
      });
    } catch (err) {
      // web_fetch may answer with the pages it already held, so this is the
      // one place that sees why the read failed; a read the caller stopped is no failure.
      if (signal?.aborted !== true) logger.warn({ err, userId }, "web_fetch_read_failed");
      throw err;
    }
  };
}
