// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Hocuspocus server configuration.
 *
 * Configures Hocuspocus with:
 * - PostgreSQL persistence (document storage)
 * - Redis extension (multi-instance sync)
 * - Throttle extension (connection rate limiting)
 * - Session admission extension (before native WebSocket upgrade)
 * - Authentication hook (session token verification)
 *
 * All tunable parameters are loaded from `config/collab.yaml`.
 */

import { runWithConsent } from "@breatic/core";
import { NO_CONSENT, REQUEST_SHAPE_REASON } from "@breatic/shared";
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { Server } from "@hocuspocus/server";
import type { Extension, Hocuspocus } from "@hocuspocus/server";
import { Redis as RedisExtension } from "@hocuspocus/extension-redis";
import { resolve } from "node:path";
import {
  createLogger,
  createAccountConsumerRuntime,
  withActorAdmission,
  type AccountIdentity,
  createRedisClient,
  getRedis,
  getRunningLeaseMs,
  createRunRecords,
  checkRateLimit,
  getSession,
  getCollabRedis,
  getProjectConcurrentEditorLimit,
  projectAuthService,
  sendMail,
  MONOREPO_ROOT,
} from "@breatic/core";
import { createConnectionGate, recordingFailedAuth } from "@collab/infra/connection-gate.js";
import { createUpgradeSessionGate } from "@collab/infra/upgrade-session-gate.js";
import { createFrameAssembler, type FrameMessage, type FramePeer } from "@collab/infra/frame-assembler.js";
import { filter as filterInbound, forgetSocket as forgetInboundSocket } from "@collab/infra/inbound-filter.js";
import { createSharedThrottle } from "@collab/infra/shared-throttle.js";
import { SOCKET_CEILINGS } from "@collab/infra/socket-ceilings.js";
import {
  createConnectionRegistry,
  type OwnSeat,
  type SeatRefreshResult,
} from "@collab/services/connection-registry.js";
import { recheckRoleOnConnect } from "@collab/services/role-recheck.js";
import { closeIfSessionEnded } from "@collab/services/session-revocation.js";
import { shouldTrackConnection } from "@collab/services/connection-tracking.js";
import {
  createLiveConnections,
  type HeldConnection,
} from "@collab/services/live-connections.js";
import {
  createSeatHandover,
  demoteForSeat,
  type SeatHandover,
} from "@collab/services/seat-handover.js";
import * as Y from "yjs";
import {
  parseDocName,
  SpaceRpcRequestSchema,
  confirmsSync,
  SyncConfirmRequestSchema,
  ANNOTATION_RPC_PREFIX,
  AnnotationRpcRequestSchema,
  type AnnotationRpcResponse,
  DocSizeSeenSchema,
  type ProjectRole,
  type SpaceRpcResponse,
} from "@breatic/shared";
import { createActivityHook } from "@collab/hooks/account-activity.js";
import { createAuthHook } from "@collab/hooks/auth.js";
import {
  forgetFollowingOnDisconnect,
  recordFollowingFromAwareness,
  recordPresenceOnConnect,
  stampIdentityOnAwareness,
} from "@collab/hooks/presence-wiring.js";
import { createLivenessHandler } from "@collab/services/socket-liveness.js";
import { keepDocumentSchemaPublished } from "@collab/services/document-schema-publisher.js";
import { replySyncConfirmation } from "@collab/services/sync-receipt.js";
import { isMetaWriteAttempt } from "@collab/hooks/meta-write-attempt-log.js";
import {
  createPersistenceExtension,
  staysLoaded,
  storeDocumentNow,
} from "@collab/services/persistence.js";
import { createUnloadGate, type UnloadGate } from "@collab/hooks/unload-gate.js";
import { createStoreLoop, type StoreLoop } from "@collab/services/store-loop.js";
import { createStoreAlerter } from "@collab/services/store-alert.js";
import {
  writeRescueFile,
  writeRescueNote,
} from "@collab/services/rescue-file.js";
import { createChangeTrackingExtension } from "@collab/services/change-tracking.js";
import { getCollabConfig, getConnectionTimings, getReassemblyLimits } from "@collab/config.js";
import { convertStoredTablesOnLoad, type ConversionOnLoad } from "@collab/services/legacy-table-conversion.js";
import { convertStoredAlignmentsOnLoad } from "@collab/services/line-alignment-conversion.js";
import { convertRetiredModelsOnLoad } from "@collab/services/retired-model-conversion.js";
import { upgradeTemplateStylesOnLoad } from "@collab/services/template-style-upgrade.js";
import { seedMediaAnnotationThreadsOnLoad } from "@collab/services/media-annotation-seed.js";
import { convertStoredTimelineTransformsOnLoad } from "@collab/services/legacy-timeline-transform-conversion.js";
import {
  acknowledge,
  addApplied,
  forget as forgetDocSize,
  forgetGoneConnections,
  openDocSizeRecord,
  pushDocSize,
  readDocSizeRecord,
  release as releaseDocSize,
  scheduleMeasure as scheduleDocSizeMeasure,
} from "@collab/services/document-size.js";
import { createDocumentSizeGate, watchDocumentSize } from "@collab/hooks/document-size-gate.js";
import { fetchDocData } from "@collab/services/yjs-documents.repo.js";
import {
  handleSpaceRpc,
} from "@collab/services/space-rpc.js";
import { handleAnnotationRpc, type AnnotationRpcContext } from "@collab/services/annotation-rpc.js";

const logger = createLogger("hocuspocus");

/**
 * Whether a stateless message is an annotation write request (inner#2291). The handler answers one sent on a Space
 * kind that holds no such annotation.
 * @param json - The parsed message.
 * @returns True for an `annotation:*` message.
 */
function isAnnotationRequest(json: unknown): boolean {
  const type = typeof json === "object" && json !== null ? (json as { type?: unknown }).type : undefined;
  return typeof type === "string" && type.startsWith(ANNOTATION_RPC_PREFIX);
}

/**
 * Answer one annotation request with the connection's own user and the document it arrived on.
 * @param ctx - The running server and the run-once records.
 * @param connection - The connection it arrived on.
 * @param connection.context - Its context, holding the user `onAuthenticate` resolved.
 * @param documentName - That connection's document.
 * @param json - The parsed message.
 * @returns The answer.
 */
async function answerAnnotationRequest(
  ctx: AnnotationRpcContext,
  connection: { context?: unknown },
  documentName: string,
  json: unknown,
): Promise<AnnotationRpcResponse> {
  const rawId = (json as { id?: unknown }).id;
  const id = typeof rawId === "string" && rawId.length > 0 && rawId.length <= 64 ? rawId : "invalid";
  const user = (connection.context as { user?: { id?: string; role?: ProjectRole } } | undefined)?.user;
  if (!user?.id || !user.role) return { id, ok: false, error: { code: "FORBIDDEN", message: "Anonymous caller" } };
  const request = AnnotationRpcRequestSchema.safeParse(json);
  if (!request.success) return { id, ok: false, error: { code: "INVALID_INPUT", message: "Malformed annotation request", reason: REQUEST_SHAPE_REASON } };
  try {
    return await handleAnnotationRpc(ctx, { userId: user.id, role: user.role }, documentName, request.data);
  } catch (err) {
    // Hocuspocus does not await the stateless hook, so nothing may reject past it.
    logger.error({ err, ctx: { documentName, userId: user.id } }, "annotation_request_failed");
    return { id, ok: false, error: { code: "INTERNAL", message: "Annotation write failed" } };
  }
}

/** External infra config (env-based, not in YAML). */
export interface CollabServerInfra {
  /** Collab Redis (DB 3) — Hocuspocus cross-instance pub/sub + Space count lock. */
  collabRedisUrl: string;
  /**
   * WebSocket listen port (`COLLAB_PORT`). Passed in rather than read here so
   * `index.ts` stays the only module that touches env — same path as
   * `redisKeyPrefix` below.
   */
  port: number;
  /**
   * Address to listen on; every address when omitted, as a deployment needs.
   * A test passes the address it connects to (#1478).
   */
  address?: string;
  /**
   * Namespace for the Hocuspocus pub/sub channels (`REDIS_KEY_PREFIX`,
   * which resolves to `ENV` when unset). Two deployments sharing a Redis
   * instance MUST differ here: pub/sub ignores the DB number, so the
   * `REDIS_*_URL` split isolates every ordinary key but not channels.
   */
  redisKeyPrefix: string;
  /**
   * The end of the shutdown drains, once shutdown has reached them; undefined
   * before. The unload gate stops retrying in time to rescue before it.
   */
  shutdownDeadline: () => number | undefined;
}

/**
 * Create and configure a Hocuspocus server instance.
 *
 * Behavior parameters are loaded from `config/collab.yaml`.
 * Infrastructure connections (DB, Redis) are passed as arguments.
 * @param infra - Database and Redis connection details
 * @returns Configured server, admission stop boundary, seat-handover channel, timed store loop and instance id.
 */
export async function createCollabServer(infra: CollabServerInfra): Promise<{ server: Server; hocuspocus: Hocuspocus; seatHandover: SeatHandover; storeLoop: StoreLoop; instanceId: string; stopUpgradeSessions: () => void }> {
  const cfg = getCollabConfig();
  const timings = getConnectionTimings();

  // Cross-instance connection registry (#1421). Records each connection
  // in Redis DB3 (the collab-coordination singleton — same connection
  // family as the Hocuspocus pub/sub + the Space count lock) so the
  // per-document connection cap counts across instances, not just this
  // process's local connections. `instanceId` namespaces this process's
  // members cluster-wide: hostname + pid for log correlation, plus a
  // random suffix so a pid reused after a container restart never
  // collides with a crashed predecessor's not-yet-expired members.
  const instanceId = `${hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`;
  const accountConsumers = createAccountConsumerRuntime({
    instanceId,
    onError: (error) => logger.error({ err: error, ctx: { instanceId } }, "collab_account_consumer_error"),
  });
  await accountConsumers.start();
  const connectionRegistry = createConnectionRegistry({
    redis: getCollabRedis(),
    instanceId,
    pingIntervalMs: timings.pingIntervalMs,
    seatExpiryMs: timings.seatExpiryMs,
  });

  // What this instance holds, indexed by socket. A sign of life (a pong, a
  // ping or any message) arrives on a socket and refreshes every seat that
  // socket carries plus the presence record of whoever owns its meta
  // connection, both to the time the socket was last heard; a demote request
  // names a socket and asks whether it is one of ours.
  //
  // Both of those answer the same question — is this connection still there —
  // so both hang off what the transport itself keeps the socket open on. Of
  // those, the pong is answered by the browser's network stack under RFC 6455
  // without the page running; awareness frames come from a JS timer that a
  // browser throttles to once a minute in a tab hidden for over five minutes,
  // so they add refreshes but are never relied on.
  //
  // A renewal can report that an arrival retried on a sign of life replaced
  // one of the person's earlier seats. The demote channel that carries that
  // request is built below, from this table, so the handler reaches it late.
  const liveConnections = createLiveConnections({
    onAlive: createLivenessHandler({
      refreshSeats: (socketId: string, heardAt: number): Promise<SeatRefreshResult[]> =>
        connectionRegistry.refreshSocket(socketId, heardAt),
      requestDemote: (documentName: string, member: string): Promise<void> =>
        seatHandover.requestDemote(documentName, member),
      presencePolicy: {
        now: Date.now,
        staleAfterMs: timings.presenceStaleAfterMs,
      },
    }),
    pingIntervalMs: timings.pingIntervalMs,
  });

  // Contexts of connections `connected` refused as a second connection to a
  // document on one socket (see there), so their `onDisconnect` releases
  // nothing.
  const refusedDuplicates = new WeakSet<object>();

  // Replacing a seat happens in Redis, from any instance; demoting the
  // connection it came from can only be done where that connection lives, so
  // the request goes out on a channel every instance listens to — including
  // this one.
  const seatHandover = createSeatHandover({
    channelPrefix: infra.redisKeyPrefix,
    publisher: getCollabRedis(),
    subscriber: createRedisClient(infra.collabRedisUrl, {
      name: "collab-seat-handover-sub",
    }),
    findConnection: (documentName: string, socketId: string) =>
      liveConnections.find(documentName, socketId),
    forgetSeat: (documentName: string, member: string): Promise<void> =>
      connectionRegistry.forgetSeat(documentName, member),
  });
  // Subscribing is part of starting: an instance that silently failed to
  // subscribe would never demote its own connections when any instance
  // replaced their seats, so those people would hold a seat and a writable
  // connection at once until that connection's next sign of life.
  await seatHandover.start();

  // Native upgrade admission and document authentication share the
  // process-wide `getRedis()` singleton (DB 0, the same general-purpose
  // client server / worker use) — a session GET is a plain command, so
  // it shares the per-process singleton rather than hand-rolling a
  // dedicated client. Subscriber / stream / Hocuspocus pub-sub
  // connections below stay separate (protocol requires dedicated
  // sockets for blocking / subscribe modes).
  const authRedis = getRedis();
  /**
   * Count one annotation request against its sender's limit, over a minute across instances (inner#2291).
   * @param userId - The sender.
   * @returns Whether the sender is still within the limit.
   * @throws {Error} When Redis cannot count it.
   */
  const limitAnnotations = async (userId: string): Promise<boolean> =>
    (await checkRateLimit(getRedis(), [{ key: `collab-annotation:${userId}`, max: getCollabConfig().annotation_requests_per_minute, windowSeconds: 60 }])).allowed;
  // Each caller's annotation request id runs once (inner#2291 design 4.7), on the records the server's run-once keeps.
  const runRecords = createRunRecords({
    redis: getRedis,
    keyPrefix: () => infra.redisKeyPrefix,
    leaseMs: getRunningLeaseMs,
    service: "collab",
    report: (event) => {
      const { kind, ...rest } = event;
      if (kind === "renew_failed") logger.warn(rest, "annotation_idempotency_renew_failed");
      else logger.error(rest, `annotation_idempotency_${kind}`);
    },
  });

  // Build extensions list
  const extensions: Extension[] = [
    // First of every chain (#40). It watches the Yjs document directly rather
    // than through `onChange`, so no other extension's failure can hide an
    // edit from the store tracker, and it owns dropping a document's
    // bookkeeping once the document has actually left memory.
    createChangeTrackingExtension(),
    createPersistenceExtension(),
    new RedisExtension({
      // Hocuspocus extension-redis supports an explicit `createClient`
      // factory; when present it bypasses the bare `new RedisClient(
      // port, host, options)` path and uses our factory for both the
      // pub and sub connections (extension calls `createClient()`
      // twice — once per role). This is the only way to get the
      // keepAlive / READONLY-aware reconnect / error tagging into the
      // pub-sub pair the extension opens.
      createClient: () =>
        createRedisClient(infra.collabRedisUrl, {
          name: "collab-hocuspocus-pubsub",
        }),
      prefix: `${infra.redisKeyPrefix}:hocuspocus`,
    }),
  ];

  // Connection gate (optional) — identifies every incoming connection by its
  // peer address during the upgrade, then either exempts a developer's own
  // machine or counts a real client's WebSocket against its address. See
  // `infra/connection-gate.ts` for why the verdict has to be decided that
  // early, why it travels as a header, and why the count is per WebSocket.
  const connectionGate = cfg.throttle_enabled
    ? createConnectionGate(
        createSharedThrottle({
          redis: getRedis(),
          maxAttempts: cfg.throttle_max_attempts,
          banMinutes: cfg.throttle_ban_time,
          onError: (err, identity) => logger.warn({ err, identity }, "connection_throttle_unavailable"),
        }),
      )
    : null;
  if (connectionGate) extensions.push(connectionGate);

  const sessionGate = createUpgradeSessionGate({
    redis: authRedis,
    register: (input) => accountConsumers.register(input),
    recordFailedUpgrade: connectionGate?.recordFailedUpgrade,
  });
  extensions.push(sessionGate);
  extensions.push({ onDestroy: async (): Promise<void> => { await accountConsumers.close(); } });

  // Authentication — verifies session token AND per-project
  // ownership. See packages/collab/src/hooks/auth.ts.
  const authenticate = createAuthHook({
    redis: authRedis,
    // The ceiling belongs to the studio that owns this project, read from
    // its current admin's membership tier (#88). It is looked up per
    // handshake and deliberately not cached: a stale ceiling would outlive
    // a tier change or a studio transfer with nothing to invalidate it.
    //
    // A handshake is per DOCUMENT, not per socket — one socket carries the
    // meta doc plus every open Space, and `onAuthenticate` fires for each
    // (@hocuspocus/server 4.6.0 keys its hook payloads by document). Meta
    // viewers and commenters skip the ceiling entirely (`auth.ts`), so the real cost
    // is one lookup per Space document opened.
    resolveConnectionLimit: getProjectConcurrentEditorLimit,
    // Cluster-wide count via the cross-instance registry (#1421), NOT
    // the local `getConnectionsCount()` (which only sees this process).
    // The count excludes this connection: registration happens later, in
    // the `connected` hook (below), so a connection never counts against
    // its own cap check.
    countConnections: (documentName: string): Promise<number> =>
      connectionRegistry.count(documentName),

    // At capacity, the handshake asks whether the arriving person already
    // holds a seat rather than settling for read-only, so nobody is kept out
    // by themselves. Replacing that seat is the `connected` hook's job.
    hasOwnSeat: (documentName: string, userId: string): Promise<OwnSeat> =>
      connectionRegistry.hasOwnSeat(documentName, userId),
  });

  // Assembled after the server exists, because the gate's final store
  // attempt goes through the instance. The hooks below run long after that,
  // so reading it late is safe.
  const storeGate: { current?: UnloadGate } = {};

  const documentSizeGate = createDocumentSizeGate();
  const recordContentActivity = createActivityHook();

  // A frame carries at most 128 KiB; larger messages arrive chunked and are
  // reassembled within the limits in config/collab.yaml (inner#1585).
  const limits = getReassemblyLimits();
  const frameAssembler = createFrameAssembler({
    maxMessageBytes: limits.maxMessageBytes,
    budgetBytes: limits.budgetBytes,
    idleTimeoutMs: limits.idleTimeoutMs,
    userOf: sessionGate.userOf,
  });

  const wsServer = new Server({
    port: infra.port,
    address: infra.address,
    quiet: cfg.quiet,
    websocketOptions: { maxPayload: limits.frameMaxBytes },
    // Every whole message then passes the size cap's inbound filter
    // (inner#1790), which forgets a socket's marks when the socket goes.
    receiveFrame: (peer: FramePeer, message: FrameMessage) => {
      if (!sessionGate.guardPeer(peer)) return undefined;
      const whole = frameAssembler.receiveFrame(peer, message);
      return whole && filterInbound(peer, whole);
    },
    onPeerClose: (peer: FramePeer, event: unknown) => {
      frameAssembler.onPeerClose(peer, event);
      forgetInboundSocket(peer);
    },
    onPeerError: (peer: FramePeer, error: unknown) => {
      frameAssembler.onPeerError(peer, error);
      forgetInboundSocket(peer);
    },

    // The library installs its own SIGINT / SIGQUIT / SIGTERM handler by
    // default (`stopOnSignals`, hocuspocus-server.esm.js:1675-1682) and it is
    // `await destroy(); process.exit(0)` — no coordination with anything else.
    // Ours does the store settle: one final attempt per document, a rescue file
    // for whatever did not land, its note, and an email to operations. Leaving
    // both installed means the library can exit the process in the middle of
    // that, and the part it would cut off is the part that tells anyone the
    // file exists. Shutdown has one owner, and it is `index.ts`.
    stopOnSignals: false,

    // Document lifecycle
    unloadImmediately: cfg.unload_immediately,
    debounce: cfg.debounce,
    maxDebounce: cfg.max_debounce,

    // Library ceilings that close a whole socket, derived from the project's
    // Space cap: infra/socket-ceilings.ts.
    ...SOCKET_CEILINGS,

    // Broadcast every change the moment it is applied, which is what the
    // framework did before it grew a batching window. The window (default
    // `0`, meaning "coalesce whatever lands in this event-loop turn") would
    // trade fewer frames for a broadcast that no longer happens inside the
    // transaction — and the Space RPC commit boundary is built on the
    // broadcast being the synchronous, observable commit point. The canvas
    // gesture handover reads on it too (#2010): it publishes a gesture's final
    // geometry, writes the document, then takes the awareness field down, and
    // a batching window would fold the first and third writes into one that
    // carries only the removal — putting a jump back on every other screen.
    // Turning it on is a behaviour change to weigh on its own, not something
    // to inherit from a default.
    flushDelay: false,

    // Authentication — verifies session token AND per-project ownership.
    // A rejection is counted against the connection's address by the gate:
    // once for a WebSocket's documents failing together, and again for every
    // failure past a full project's documents (see infra/connection-gate.ts).
    onAuthenticate: connectionGate
      ? recordingFailedAuth(authenticate, connectionGate)
      : authenticate,

    // The size cap decides first (inner#1790); a refused message records no
    // activity, as it is never applied.
    beforeSync: async (data) => {
      documentSizeGate(data);
      await recordContentActivity(data);
    },

    // Runs after every message, applied or not: an admitted update that was
    // never applied (the connection turned read-only meanwhile, or the
    // activity record threw) stops being held. An applied one was already
    // released by its transaction, so a release here means its cost is still
    // in current, and a measure takes it out.
    afterHandleMessage: async ({ documentName, connection }) => {
      if (releaseDocSize(documentName, connection)) scheduleDocSizeMeasure(documentName);
    },

    extensions,

    // The last chance to get a document's content out before it is
    // destroyed. Measured: without it, a failed store plus the last client
    // leaving loses the content silently (#40).
    beforeUnloadDocument: async ({
      documentName,
      document,
    }: {
      documentName: string;
      document: Y.Doc;
    }): Promise<void> => {
      await storeGate.current?.beforeUnloadDocument({ documentName, document });
    },

    afterUnloadDocument: async ({ documentName }) => {
      forgetDocSize(documentName);
    },

    onConnect: async ({ documentName, context, socketId }) => {
      const ctx = context as { user?: { id: string } };
      // The per-document connection cap is decided in onAuthenticate
      // (degrade to read-only); the connection is registered in the
      // cross-instance registry by the `connected` hook below (bound to the
      // Connection lifecycle so it stays symmetric with onDisconnect).
      // onConnect (which fires before auth) only logs.
      logger.info({ documentName, userId: ctx.user?.id, socketId }, "Client connected");
    },

    // Uses the DIRECT document reference the hook
    // hands us — NEVER openDirectConnection from a load hook: that same-doc
    // re-entry provably deadlocks
    // (#1567 verified the onDisconnect variant safe; load hooks are not).
    afterLoadDocument: async ({ documentName, document }) => {
      const parsed = parseDocName(documentName);

      // Publish this build's document-editor vocabulary, so a browser running
      // an older one can find out before it offers to edit. Written here
      // because the meta doc is read-only for every client, and idempotent
      // because several instances load the same meta independently.
      if (parsed?.kind === "meta") {
        // Caught here because hocuspocus does not catch for us: it wraps
        // `onLoadDocument` and leaves `afterLoadDocument` bare, so a throw
        // reaches the connection setup, which answers the client
        // "permission-denied" and logs nothing. Every client opens meta first,
        // so that reads on screen as "you cannot open any project" with
        // nothing on the server saying why.
        //
        // Failing to publish means clients read no vocabulary from meta, which
        // already means "do not intercept" — the safe side. So the load
        // continues.
        try {
          keepDocumentSchemaPublished(
            document,
            { force: getCollabConfig().document_schema.force_publish },
            () => {
              logger.info(
                { documentName, reason: "document_schema_published" },
                "document_schema_published",
              );
            },
          );
        } catch (err) {
          logger.error(
            { err, documentName, reason: "document_schema_publish_failed" },
            "document_schema_publish_failed",
          );
        }
        return;
      }

      /**
       * Runs one on-load upgrade of the stored format under its own lock, and
       * logs what it did; a failure keeps the load going in the old format,
       * which the editor still reads, and the next load tries again once the
       * lock has expired.
       * @param convert - The upgrade.
       * @param lockMs - How long its lock is held.
       * @param done - The log reason when it changed something.
       * @param failed - The log reason when it threw.
       */
      const runOnLoad = async (convert: (load: ConversionOnLoad) => Promise<number>, lockMs: number, done: string, failed: string): Promise<void> => {
        try {
          const converted = await convert({
            documentName,
            document,
            takeLock: async (key) => (await getCollabRedis().set(key, instanceId, "PX", lockMs, "NX")) === "OK",
            readStored: () => fetchDocData(documentName),
          });
          if (converted > 0) logger.info({ documentName, converted, reason: done }, done);
        } catch (err) {
          logger.error({ err, documentName, reason: failed }, failed);
        }
      };

      // Stored tables become tables whose cells hold blocks (inner#1619),
      // before any client syncs: the hook runs after the Redis extension's
      // own, and clients are answered only once it returns.
      if (parsed?.kind === "document") {
        await runOnLoad(convertStoredTablesOnLoad, getCollabConfig().doc_table_migrate_lock_ms, "doc_table_migrated", "doc_table_migrate_failed");
        // Then the alignment of right-to-left lines, the converted tables' own
        // included, takes the form that follows a line's direction (inner#2466).
        await runOnLoad(convertStoredAlignmentsOnLoad, getCollabConfig().line_alignment_migrate_lock_ms, "line_alignment_migrated", "line_alignment_migrate_failed");
      }

      // A stored Timeline is brought to the current version (frame offsets,
      // tracks without a kind, placeholders that name their kind) at the same
      // point and on the same terms as the tables above; until it succeeds the
      // editor reads the old records the same way.
      if (parsed?.kind === "timeline") {
        await runOnLoad(convertStoredTimelineTransformsOnLoad, getCollabConfig().timeline_transform_migrate_lock_ms, "timeline_transform_migrated", "timeline_transform_migrate_failed");
      }

      // A canvas node saved on a retired model is stored under its replacement
      // (#1521), and a prompt's style paragraph written before it carried its
      // record, or edited on a page that drops it, gets the record back
      // (inner#2196), and an image, video or audio node saved before
      // annotations gets its thread map (inner#2222); until they succeed web
      // reads the old forms as before.
      if (parsed?.kind === "canvas") {
        await runOnLoad(convertRetiredModelsOnLoad, getCollabConfig().retired_model_migrate_lock_ms, "retired_model_migrated", "retired_model_migrate_failed");
        await runOnLoad(upgradeTemplateStylesOnLoad, getCollabConfig().template_style_upgrade_lock_ms, "template_style_upgraded", "template_style_upgrade_failed");
        await runOnLoad(seedMediaAnnotationThreadsOnLoad, getCollabConfig().media_annotation_seed_lock_ms, "media_annotation_seeded", "media_annotation_seed_failed");
      }

      // The size record starts from the exact size, after the conversion
      // above (a write of the load itself) and before any client syncs
      // (inner#1790). A failure leaves the document unrecorded, which admits
      // every update the way a deployment without a limit does.
      try {
        openDocSizeRecord(document);
        if (readDocSizeRecord(documentName)) watchDocumentSize(document);
      } catch (err) {
        logger.error({ err, documentName, reason: "doc_size_record_failed" }, "doc_size_record_failed");
      }
    },

    // Take this connection's seat in the cross-instance registry for the
    // per-document cap (#1421). The `connected` hook fires only AFTER
    // Hocuspocus has created the Connection object (and wired its
    // onClose → onDisconnect), so a member registered here is guaranteed
    // to be unregistered by onDisconnect — the two are bound to the same
    // Connection lifecycle. A connection that passes auth but then fails
    // during document load never reaches `connected`, so it never leaks a
    // phantom member (registering in onAuthenticate instead would, because
    // onDisconnect never fires for a connection whose load failed). Meta
    // docs are exempt from the cap → not tracked.
    //
    // ONLY WRITABLE CONNECTIONS TAKE A SEAT (#88). The auth hook is the one
    // place that decides whether a connection may write and under which
    // ceiling; it hands that ceiling over as `seatCap`, null for a
    // connection that takes no seat. The seat script decides atomically
    // against that ceiling, so handshakes that all counted "one seat left"
    // cannot all get it.
    connected: async ({
      documentName,
      socketId,
      context,
      instance,
      connection,
    }) => {
      const auth = context;
      // One connection per document per socket. A session-aware client
      // (`documentName\0sessionId`) can open a document twice on one socket,
      // and both arrive with the same document name and socket id — the key
      // of every per-connection record here, so the second would overwrite
      // the first's and closing it would take the first one's seat. Our web
      // client opens one provider per document. Decided here rather than in
      // `onAuthenticate`: two handshakes sent together both pass that hook
      // before either connection exists, while by now the first one has been
      // remembered. The previous connection's `onDisconnect` has already
      // forgotten it, so a reconnect of the same document is let in.
      if (liveConnections.find(documentName, socketId) !== undefined) {
        refusedDuplicates.add(context);
        logger.warn(
          { userId: auth.user.id, documentName, socketId, reason: "duplicate_document_on_socket" },
          "auth_rejected",
        );
        connection.close({ code: 4403, reason: "duplicate-document-on-socket" });
        return;
      }
      // Remembering the socket is also what starts listening for its signs of
      // life, once, however many documents it carries.
      liveConnections.remember(
        socketId,
        documentName,
        connection as unknown as HeldConnection,
      );

      // Every Space connection learns the document's size as it arrives,
      // read-only ones too, before the awaits below so it lands with the
      // handshake; `limit` 0 when the deployment sets none (inner#1790).
      const parsedName = parseDocName(documentName);
      if (parsedName && parsedName.kind !== "meta") {
        try {
          pushDocSize(documentName, connection);
        } catch (err) {
          logger.error({ err, documentName, userId: auth.user.id }, "doc_size_push_failed");
        }
      }

      try {
        await withActorAdmission(auth.accountIdentity.userId, async () => {}, auth.accountIdentity.accessVersion);
      } catch (err) {
        logger.error({ err, ctx: { userId: auth.user.id, documentName, socketId } }, "collab_connected_account_admission_failed");
        connection.close();
        throw err;
      }

      if (auth.seatCap !== null) {
        const seat = await connectionRegistry.takeSeat(
          documentName,
          { socketId, userId: auth.user.id, arrivedAtMs: auth.arrivedAtMs },
          auth.seatCap,
        );
        if (seat.outcome === "replaced") {
          // One of this person's earlier connections gave up its seat. Now
          // that this one exists, whichever instance holds that one is told
          // to demote it.
          await seatHandover.requestDemote(documentName, seat.replaced);
        } else if (seat.outcome === "full") {
          // Lost the race for the last seat: the handshake counted room, and
          // another arrival's script ran first.
          demoteForSeat(connection, {
            reason: "connection_cap_race_degraded",
            socketId,
            userId: auth.user.id,
            documentName,
            liveCount: seat.liveCount,
            cap: auth.seatCap,
          });
        }
        // `unknown` keeps writing and retries on the next sign of life (the
        // registry logged it); `gone` means the connection left or was demoted
        // first.
      }

      // The id comes from what onAuthenticate resolved out of the credential,
      // so the list reflects who the server knows is here.
      recordPresenceOnConnect({ documentName, context, instance }, {
        now: Date.now,
        staleAfterMs: timings.presenceStaleAfterMs,
      });

      // Last, once this connection can be found: an archive, restore or role
      // change that committed after the handshake read the role has already
      // run its kick, and only this read catches it.
      try {
        await recheckRoleOnConnect(
          { documentName, userId: auth.user.id, grantedRole: auth.user.role, connection },
          projectAuthService.loadProjectRole,
        );
      } catch (err) {
        logger.error({ err, documentName, userId: auth.user.id }, "role_recheck_failed");
      }

      // The same for the session: one ended after the handshake read it was
      // announced before this connection could be found (inner#1548).
      try {
        await closeIfSessionEnded(connection, (token) => getSession(authRedis, token));
      } catch (err) {
        logger.error({ err, documentName, userId: auth.user.id }, "session_recheck_failed");
      }
    },

    // Whose caret is whose, decided here rather than taken from the client.
    // Every peer derives the name and colour it shows from this id, so the
    // server writes it from the credential it validated at the handshake.
    // Runs on every document, not just the meta one: carets live in the canvas
    // and document files, which is where an id becomes a name on a screen.
    beforeHandleAwareness: async ({ states, connection, context, socketId, documentName, document }) => {
      stampIdentityOnAwareness({ states, connection, context });
      // After the stamp, so the scratch entry is recognisable as holding only
      // the identity (see `recordFollowingFromAwareness`).
      recordFollowingFromAwareness({ states, connection, context, socketId, documentName, document }, {
        now: Date.now,
        staleAfterMs: timings.presenceStaleAfterMs,
      });
    },

    onDisconnect: async ({ documentName, context, socketId, document }) => {
      // A refused duplicate held nothing; what is recorded under its socket
      // and document belongs to the connection it duplicated.
      if (refusedDuplicates.has(context)) return;
      forgetFollowingOnDisconnect({ documentName, socketId, document });
      const ctx = context as { user?: { id: string } };
      const userId = ctx.user?.id;
      // Remove this connection from the cross-instance registry on clean
      // disconnect, so the count drops immediately (a crash instead leaves its
      // score to age past the seat expiry, and the next seat script or count
      // prunes it). onDisconnect fires for every connection
      // the `connected` hook saw, both being bound to the Connection object's
      // lifecycle. Meta / non-project docs were never tracked.
      //
      // THIS IS DELIBERATELY WIDER THAN THE REGISTER SIDE (#88). A seat is
      // taken only by a connection the auth hook handed a ceiling, i.e. a
      // writable one; this side cannot ask — `onDisconnectPayload` carries no
      // `connectionConfig` at all. It does not need to: removing a member
      // that was never added is a no-op, so unregistering every tracked
      // document is correct and idempotent. The asymmetry is safe in this
      // direction only, and a test in `auth.test.ts` pins that a ceiling is
      // only ever handed to a document this side releases.
      // The socket outlives any one document on it: closing a Space tab ends
      // that document's connection while the project stays open. Dropping it
      // here is what keeps this instance from answering a later demote with a
      // connection the framework has already torn down, and from holding its
      // document in memory until the browser tab itself closes.
      liveConnections.forget(socketId, documentName);
      forgetGoneConnections(documentName);
      if (shouldTrackConnection(documentName)) {
        await connectionRegistry.unregister(documentName, socketId);
      }
      logger.info({ documentName, userId }, "Client disconnected");
      // Beyond this connection's own following entry (keyed by socket, so its
      // close is the whole story), NOTHING about the document's contents is
      // touched here, and both halves of that are deliberate.
      //
      // The presence list is not written because this socket ending says
      // nothing about whether its owner is still in the project: one person
      // holds several connections at once, and on a multi-instance deployment
      // the others may be on a machine this one cannot see. Absence is
      // inferred by the sweep instead, from nobody anywhere refreshing the
      // timestamp (see `hooks/presence.ts`).
      //
      // Canvas node state is not touched either. A disconnect hook used to
      // reclaim a frontend driver's `handling` here; that was removed on
      // 2026-07-02 (#1580 slice 4) because a closing socket is not evidence
      // the work died — an upload goes straight to object storage, invisible
      // to collab and outliving the socket. A task's own deadline is what
      // ends it now (#186, design §4.6). The other half,
      // stripping `operationLocks`, went with the field itself in #1889: the
      // mini-tool configure lock's only producer went with the 2026-05-18 web
      // rewrite, so nothing had written an entry since and the pass walked
      // every node on every disconnect to find nothing.
    },

    // A client trying to write the meta doc gets ONE LOG LINE and nothing
    // else. Refusing the write is not this hook's job: the connection to
    // that doc is read-only for every client (`hooks/auth.ts`), and the
    // framework enforces that at each site where it would apply an update.
    //
    // This replaces a gate that decided here whether to reject, which
    // required recognising a write from the raw frame — and it got that
    // wrong, silently, for its entire life. Keeping only the observation
    // means a mistake costs a log line rather than a hole.
    //
    // Nothing in the frontend writes the meta doc, so this should never
    // fire. When it does, it is a stale build or someone probing.
    beforeHandleMessage: async ({ documentName, update, context }) => {
      const ctx = context as { user?: { id?: string }; accountIdentity: AccountIdentity };
      // Admission is a short boundary; an already admitted frame may finish,
      // while the physical lease prevents any output after invalidation.
      await withActorAdmission(ctx.accountIdentity.userId, async () => {}, ctx.accountIdentity.accessVersion);
      if (isMetaWriteAttempt(documentName, update, ctx)) {
        logger.warn(
          { documentName, userId: ctx.user?.id },
          "meta_write_attempt",
        );
      }
    },

    // Content receipts share the requesting Connection's update queue.
    // Meta requests dispatch Space lifecycle commands on their original channel.
    onStateless: async ({ documentName, document, payload, connection }) => {
      const parsed = parseDocName(documentName);
      if (!parsed) return;

      let json: unknown;
      try {
        json = JSON.parse(payload);
      } catch (err) {
        logger.error({ err, ctx: { documentName } }, "Invalid stateless payload");
        return;
      }

      if (parsed.kind !== "meta") {
        const seen = DocSizeSeenSchema.safeParse(json);
        if (seen.success) {
          acknowledge(documentName, connection, seen.data.seq);
          return;
        }
      }
      if (parsed.kind !== "meta" && isAnnotationRequest(json)) {
        const answer = await answerAnnotationRequest({ hocuspocus: wsServer.hocuspocus, runRecords, limit: limitAnnotations }, connection, documentName, json);
        connection.sendStateless(JSON.stringify(answer));
        return;
      }
      if (confirmsSync(parsed.kind)) {
        const request = SyncConfirmRequestSchema.safeParse(json);
        if (!request.success) return;
        try {
          replySyncConfirmation(document, connection, request.data.id);
        } catch (err) {
          logger.error({ err, ctx: { documentName, requestId: request.data.id } }, "Sync confirmation failed");
        }
        return;
      }
      if (parsed.kind !== "meta") return;

      const reqResult = SpaceRpcRequestSchema.safeParse(json);
      if (!reqResult.success) return;
      const req = reqResult.data;

      const ctx = (connection.context ?? {}) as {
        user?: { id?: string; role?: ProjectRole; name?: string };
      };
      const callerId = ctx.user?.id;
      const callerRole = ctx.user?.role;
      if (!callerId || !callerRole) {
        connection.sendStateless(
          JSON.stringify({
            id: req.id,
            ok: false,
            error: { code: "FORBIDDEN", message: "Anonymous caller" },
          } satisfies SpaceRpcResponse),
        );
        return;
      }

      // Events this request causes follow the consent its sender attached.
      const response = await runWithConsent(req.analyticsConsent ?? NO_CONSENT, () =>
        handleSpaceRpc(
          { hocuspocus: wsServer.hocuspocus },
          parsed.projectId,
          { userId: callerId, role: callerRole },
          req,
        ),
      );
      connection.sendStateless(JSON.stringify(response));
    },

    // Updates that did not pass `beforeSync` (another instance's, collab's
    // own writes, yjs's formatting cleanup with a null origin) are counted
    // once applied, by their length (inner#1790).
    onChange: async ({ documentName, update, transactionOrigin }) => {
      if ((transactionOrigin as { source?: unknown } | null)?.source !== "connection") {
        addApplied(documentName, update.byteLength);
      }

      // (Nothing enforces write boundaries here. The meta doc is
      // read-only for every client — see `hooks/auth.ts` — and every change
      // to it is made by collab itself, inside a `space:*` handler. The old
      // onChange audit-log was telemetry-only and has been retired.)
    },
  });

  logger.info({
    port: infra.port,
    unloadImmediately: cfg.unload_immediately,
    debounce: cfg.debounce,
    throttle: cfg.throttle_enabled,
    // The writable-connection ceiling is per-project now (#88), so there is
    // no one number to print. Name its SOURCE instead: an operator reading
    // this banner needs to know where to look, and a stale key name would
    // send them to a file that no longer has it.
    concurrentEditorsFrom: "current Studio admin membership reading: configured or negotiated concurrent_editors",
    // Belongs in the banner for the same reason: they are ceilings whose only
    // symptom, once crossed, is connections dropping. An operator has to be
    // able to read what this process is enforcing.
    ...SOCKET_CEILINGS,
  }, "Hocuspocus server configured");

  // Timed store (#40). Storing is driven from here rather than from "somebody
  // changed something", so a failed write is retried instead of costing the
  // content the moment the last client leaves.
  const storeAlerter = createStoreAlerter({
    to: cfg.store_alert_email,
    windowMs: cfg.store_alert_window_ms,
    timeoutMs: cfg.store_alert_timeout_ms,
    instanceId,
    send: sendMail,
  });
  storeGate.current = createUnloadGate({
    instanceId,
    encode: (document: Y.Doc): Uint8Array => Y.encodeStateAsUpdate(document),
    staysLoaded: (name) => staysLoaded(wsServer.hocuspocus, name),
    storeNow: ({ name }) => storeDocumentNow(wsServer.hocuspocus, name),
    writeRescue: ({ documentName, state }) =>
      writeRescueFile({
        dir: resolve(MONOREPO_ROOT, cfg.store_rescue_dir),
        documentName,
        state,
        instanceId,
      }),
    writeRescueNote,
    alert: (failure) => storeAlerter.alert(failure),
    retry: {
      windowMs: cfg.unload_store_retry_ms,
      intervalMs: cfg.unload_store_retry_interval_ms,
      rescueReserveMs: cfg.unload_rescue_reserve_ms,
    },
    shutdownDeadline: infra.shutdownDeadline,
  });
  const storeLoop = createStoreLoop({
    intervalMs: cfg.store_interval_ms,
    listDocuments: () =>
      Array.from(wsServer.hocuspocus.documents.keys(), (name) => ({ name })),
    storeNow: ({ name }) => storeDocumentNow(wsServer.hocuspocus, name),
  });
  storeLoop.start();

  return {
    server: wsServer,
    hocuspocus: wsServer.hocuspocus,
    seatHandover,
    storeLoop,
    instanceId,
    stopUpgradeSessions: sessionGate.stop,
  };
}
