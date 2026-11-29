// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the server's `/healthz` probes: every Postgres and Redis connection
 * the server uses (AGENTS.md#health-checks).
 */
import { getRedis, pingDb, pingRedis, yjsRawPg, type CompletionPullInfo, type HealthCheck } from "@breatic/core";
import { getChatSubscriberRedis } from "@server/agent/run-stream.js";
import { getCompletionInbox } from "@server/modules/completion-inbox/completion-inbox.js";

/**
 * The server's health checks.
 * @returns One check per critical connection.
 */
export function serverHealthChecks(): HealthCheck[] {
  return [
    // Single SELECT-1 liveness helper, shared across all services.
    { name: "postgres", check: () => pingDb() },
    // Liveness for the separate Yjs-store Postgres DB.
    { name: "postgres_yjs", check: () => pingDb(yjsRawPg) },
    // Single PING liveness helper, shared across all services.
    { name: "redis_general", check: () => pingRedis(getRedis()) },
    // The connection Agent chat runs hear their stops and readers on
    // (inner#1717); without it no run can be stopped or attached to.
    { name: "redis_chat_subscriber", check: () => pingRedis(getChatSubscriberRedis()) },
  ];
}

/**
 * What `/healthz` adds beside the checks: the completion inbox's last pull
 * success and last error, which do not turn the status unhealthy.
 * @returns The fields.
 */
export function serverHealthInfo(): { completion_pull: CompletionPullInfo } {
  return { completion_pull: getCompletionInbox().info() };
}
