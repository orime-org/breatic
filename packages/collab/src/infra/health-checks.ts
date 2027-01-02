// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Builds the collab service's `/healthz` dependency probes.
 *
 * Extracted from `index.ts` so the wiring is unit-testable. A
 * mis-wired probe is a real, shipped failure mode here: PR #155/#156
 * read the wrong "listening" field and produced a healthz that always
 * returned 503, which - combined with the docker `healthcheck:` - would
 * have had production collab containers marked unhealthy and restarted
 * in a loop. Probe wiring this load-bearing must be covered by a test.
 *
 * The builder takes opaque probe thunks instead of live clients so a
 * test can drive each dependency's reachability without standing up
 * real Postgres / Redis / Hocuspocus.
 *
 * **Postgres is a critical dependency and MUST be probed.** collab
 * persists every Yjs document to Postgres (see `persistence.ts`) and
 * authenticates against it (`auth.ts`); a healthz that omits Postgres
 * reports "ok" while document load/store is dead - the worst possible
 * state for a load balancer to see. This is required by
 * AGENTS.md#health-checks (healthz probes every Postgres and Redis
 * connection the service uses).
 */

import type { HealthCheck } from "@breatic/core";

/** Reachability probes for each of collab's critical dependencies. */
export interface CollabHealthProbes {
  /**
   * Resolves true when the general Redis (DB0) answers PING. DB0 holds
   * sessions and drives `auth.ts`; a drifted DB0 connection rejects
   * every WS auth while the rest of collab looks healthy, so healthz
   * MUST probe it (server/worker already do — this closed that gap).
   */
  pingRedisGeneral: () => Promise<boolean>;
  /** Resolves true when the project control-plane Redis (DB2) answers PING. */
  pingRedisStream: () => Promise<boolean>;
  /**
   * Resolves true when the collab coordination Redis (DB3,
   * `REDIS_COLLAB_URL`) answers PING. Houses the Hocuspocus cross-instance
   * pub/sub + the Space count lock; a drifted connection
   * silently breaks cross-instance sync while everything else looks
   * healthy, so healthz MUST probe it (same class of gap that once let a
   * drifted DB0 reject every auth with a green healthz).
   */
  pingRedisCollab: () => Promise<boolean>;
  /** Resolves true when Postgres answers a trivial round-trip query. */
  pingPostgres: () => Promise<boolean>;
  /** Resolves true when the separate yjs-store Postgres answers a round-trip. */
  pingYjsPostgres: () => Promise<boolean>;
  /** True while the Hocuspocus WS http server's listen socket is open. */
  isHocuspocusListening: () => boolean;
  /**
   * Resolves true when collab can actually PROCESS a document end-to-end —
   * opening a server-side connection to a sentinel doc, loading it, and tearing
   * it down within a timeout. The five probes above all stay green when the
   * process is alive but has STOPPED serving connections (the throttle-ban /
   * doc-pipeline-wedge failure mode: socket still listening, infra still
   * reachable, yet nothing syncs). This is the only probe that walks the real
   * load-and-process path, so a wedge flips healthz red and the LB / docker
   * healthcheck recycles the process. Resolves false (never throws) on timeout
   * or error so one stuck probe can't crash the health handler.
   */
  probeWsProcessing: () => Promise<boolean>;
  /**
   * Resolves true when this instance still hears `project_members` changes
   * (inner#911): a nonce sent on the probe channel comes back over the listen
   * connection. postgres.js does not report whether it is listening right
   * now, so this is a real round trip.
   */
  probeMemberListen: () => Promise<boolean>;
}

/**
 * Whether a document opens within a time limit. However late it opens, it is
 * closed again: left open it would stay loaded, and every later probe would
 * answer from memory without loading anything.
 * @param open - Opens a server-side connection to the document.
 * @param limitMs - How long it may take, in milliseconds.
 * @returns True when it opened in time; false when it failed or took longer.
 */
export async function opensInTime(open: () => Promise<{ disconnect: () => Promise<unknown> }>, limitMs: number): Promise<boolean> {
  const opened = open().then(
    (connection) => {
      // Best effort: the document loaded, which is what the probe asks.
      connection.disconnect().catch(() => undefined);
      return true;
    },
    () => false,
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), limitMs); });
  try {
    return await Promise.race([opened, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Assemble the `/healthz` check list for the collab service.
 * @param probes - Per-dependency reachability thunks
 * @returns The check array to hand to `startHealthServer`, which core owns
 *   and this file does not import
 */
export function buildCollabHealthChecks(probes: CollabHealthProbes): HealthCheck[] {
  return [
    { name: "redis_general", check: probes.pingRedisGeneral },
    { name: "redis_stream", check: probes.pingRedisStream },
    { name: "redis_collab", check: probes.pingRedisCollab },
    { name: "postgres", check: probes.pingPostgres },
    { name: "postgres_yjs", check: probes.pingYjsPostgres },
    { name: "postgres_member_listen", check: probes.probeMemberListen },
    { name: "hocuspocus_listening", check: async () => probes.isHocuspocusListening() },
    { name: "ws_processing", check: probes.probeWsProcessing },
  ];
}
