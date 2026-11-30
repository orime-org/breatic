// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Cross-process control-plane events.
 *
 * Eight pub/sub channels:
 *
 *   - `activity:new`       — relay a new activity row to the project's
 *                            connected clients
 *   - `asset-peaks:ready`  — an audio's waveform peaks were written, per project
 *   - `video-presentation:changed` — what users see of a video's
 *                            presentation changed, per project
 *   - `scene-look:settled` — how an uploaded 3D part picture was settled, for
 *                            its uploader, per project
 *   - `chats:awaiting-read` — an Agent turn paused at a read of Spaces, for
 *                            its user's page on that project, per deployment
 *   - `connections:close`  — close every connection to a project after a
 *                            duplicate / archive / restore
 *   - `sessions:revoked`   — sessions that ended, per deployment
 *   - `uploads:ended`      — how an upload ended, for its uploader, per
 *                            deployment
 *
 * Membership changes do not travel here: collab hears them from the trigger
 * on `project_members` (core `listenProjectMemberChanges`).
 *
 * Space lifecycle (`space:created` / `:deleted` / `:locked`) used
 * to live here but moved to collab stateless RPC 2026-05-23 (ADR
 * yjs-collab-only-write-authz). The `SpaceRpc*` schemas in
 * `./space-rpc.ts` replace those event types.
 *
 * Channel naming convention: `project:{projectId}:{topic}`.
 *
 * Pub/sub channels are NOT scoped to Redis logical DBs (they are
 * global to the Redis instance), but we keep the publishers and
 * subscribers on DB2 to colocate with Hocuspocus's existing
 * cross-instance pub/sub usage and avoid mixing semantics with the
 * auth-related DB0 (session / lock / rate-limit).
 */

import { z } from "zod";
import type { UploadStatus } from "@shared/upload/upload-status.js";
import type { SceneLookPictureSettlement } from "@shared/scene.js";

// ── Project lifecycle (transactional outbox → durable stream) ───────
//
// Yjs document store lives in a SEPARATE Postgres database from the
// business tables, so a project duplicate can no longer copy
// `yjs_documents` inside the business transaction. Instead
// the server writes one of these commands to a transactional outbox in
// the same business tx; a relay forwards it to a durable Redis Stream;
// collab consumes it and performs the yjs-DB side idempotently. Archive
// and restore ride the same stream for their connection kick, committed
// with the state change they announce. (Create is NOT on this stream —
// collab lazy-seeds the meta doc on first load.)

/** Copy a source project's Yjs documents into a freshly duplicated one. */
export interface ProjectDuplicatedLifecycleEvent {
  type: "project:duplicated";
  sourceId: string;
  newId: string;
  /** Epoch ms — when the business duplicate committed. */
  ts: number;
}

/** Drop a just-archived project's live connections so they come back read-only. */
export interface ProjectArchivedLifecycleEvent {
  type: "project:archived";
  projectId: string;
  /** Epoch ms — when the business archive committed. */
  ts: number;
}

/** Drop a just-restored project's live connections so they come back writable. */
export interface ProjectRestoredLifecycleEvent {
  type: "project:restored";
  projectId: string;
  /** Epoch ms — when the business restore committed. */
  ts: number;
}

/** Discriminated union of every project-lifecycle command on the stream. */
export type ProjectLifecycleEvent =
  | ProjectDuplicatedLifecycleEvent
  | ProjectArchivedLifecycleEvent
  | ProjectRestoredLifecycleEvent;

// ── Channel names (single source of truth) ──────────────────────────

/**
 * Glob pattern that matches every project-scoped pub/sub channel
 * the Collab process needs to subscribe to. Using a single
 * `psubscribe` keeps the connection count down vs subscribing each
 * channel separately.
 */
/**
 * Control event announcing a new project_activities row written by
 * server or worker - collab relays it as the `activity:new` stateless
 * signal on the project meta doc (ADR 2026-07-04 project-activity-feed).
 * Fire-and-forget pub/sub by design: an offline collab instance safely
 * misses it (clients refetch via REST when the panel opens).
 */
export interface ActivityNewControlEvent {
  type: "project-activity:new";
  projectId: string;
  ts: number;
}

/**
 * Pub/sub channel for {@link ActivityNewControlEvent}. Matched by
 * {@link allProjectChannelsPattern}, so the collab control-plane
 * subscriber receives it without a second subscription.
 * @param prefix - Deployment namespace (`REDIS_KEY_PREFIX`, defaults to `ENV`).
 * @param projectId - Project scope of the channel.
 * @returns The channel name `{prefix}:project:{projectId}:activity:new`.
 */
export function activityNewChannel(prefix: string, projectId: string): string {
  return `${prefix}:project:${projectId}:activity:new`;
}

/**
 * Control event announcing that an audio asset's peaks were written (#1580), sent once to each live Project
 * referencing the audio; collab relays it as the `asset-peaks:ready` stateless signal on that Project's meta doc, and
 * a cut band waiting for the audio's waveform reads it again.
 */
export interface AssetPeaksReadyControlEvent {
  type: "project-asset-peaks:ready";
  projectId: string;
  assetId: string;
  /** The audio's own address, which is what a cut band knows its source by. */
  url: string;
  ts: number;
}

/**
 * Pub/sub channel for {@link AssetPeaksReadyControlEvent}. Matched by {@link allProjectChannelsPattern}.
 * @param prefix - Deployment namespace (`REDIS_KEY_PREFIX`, defaults to `ENV`).
 * @param projectId - A Project referencing the audio.
 * @returns The channel name `{prefix}:project:{projectId}:asset-peaks:ready`.
 */
export function assetPeaksReadyChannel(prefix: string, projectId: string): string {
  return `${prefix}:project:${projectId}:asset-peaks:ready`;
}

/**
 * Control event announcing that what users see of a video's presentation changed (a failure, the expiry, abandon,
 * a new job or the job's end; frames-split §7.20), sent once to each live Project referencing a live row under the
 * video's storage key; collab relays it as the `video-presentation:changed` stateless signal on that Project's meta
 * doc, and every surface showing the video reads its presentation again.
 */
export interface VideoPresentationChangedControlEvent {
  type: "project-video-presentation:changed";
  projectId: string;
  assetId: string;
  /** The video's registered address, which is what a node knows its source by. */
  url: string;
  ts: number;
}

/**
 * Pub/sub channel for {@link VideoPresentationChangedControlEvent}. Matched by {@link allProjectChannelsPattern}.
 * @param prefix - Deployment namespace (`REDIS_KEY_PREFIX`, defaults to `ENV`).
 * @param projectId - A Project referencing the video.
 * @returns The channel name `{prefix}:project:{projectId}:video-presentation:changed`.
 */
export function videoPresentationChangedChannel(prefix: string, projectId: string): string {
  return `${prefix}:project:${projectId}:video-presentation:changed`;
}

/**
 * Control event announcing how collab settled an uploaded picture for a 3D
 * part (inner#1693 design 6.3): written, or why not. Collab relays it as the
 * `scene-look:settled` stateless signal on the project meta doc; the
 * uploader's page ends that part's upload and, when it was not written, tells
 * them why. Fire-and-forget: the picture is in the Project's pictures either
 * way.
 */
export interface SceneLookSettledControlEvent {
  type: "project-scene-look:settled";
  projectId: string;
  spaceId: string;
  objectId: string;
  part: string;
  picture: string;
  userId: string;
  outcome: SceneLookPictureSettlement;
  ts: number;
}

/**
 * Pub/sub channel for {@link SceneLookSettledControlEvent}. Matched by
 * {@link allProjectChannelsPattern}.
 * @param prefix - Deployment namespace (`REDIS_KEY_PREFIX`, defaults to `ENV`).
 * @param projectId - Project the Space belongs to.
 * @returns The channel name `{prefix}:project:{projectId}:scene-look:settled`.
 */
export function sceneLookSettledChannel(prefix: string, projectId: string): string {
  return `${prefix}:project:${projectId}:scene-look:settled`;
}

/** Why every collab instance closes a project's connections. */
export type ProjectConnectionsCloseReason = "content-updated" | "archived" | "restored";

/**
 * Control event asking every collab instance to close its connections to one
 * project (inner#1497 §6.2). The lifecycle consumer that handled the command runs
 * on one instance; the connections are spread across all of them.
 */
export interface ProjectConnectionsCloseEvent {
  type: "project-connections:close";
  projectId: string;
  reason: ProjectConnectionsCloseReason;
  ts: number;
}

/**
 * Pub/sub channel for {@link ProjectConnectionsCloseEvent}. Matched by
 * {@link allProjectChannelsPattern}.
 * @param prefix - Deployment namespace (`REDIS_KEY_PREFIX`, defaults to `ENV`).
 * @param projectId - Project whose connections are closed.
 * @returns The channel name `{prefix}:project:{projectId}:connections:close`.
 */
export function projectConnectionsCloseChannel(prefix: string, projectId: string): string {
  return `${prefix}:project:${projectId}:connections:close`;
}

/**
 * Control event announcing that sessions ended (inner#1548): signed out,
 * signed out of other devices, or ended by a password reset. Every collab
 * instance closes the connections opened with them. Carries session ids (a
 * hash of the token, see core `sessionId`), never the tokens.
 */
export interface SessionsRevokedEvent {
  type: "sessions:revoked";
  userId: string;
  sessionIds: string[];
  ts: number;
}

/**
 * Pub/sub channel for {@link SessionsRevokedEvent}. Outside the project
 * pattern: a session is not scoped to a project.
 * @param prefix - Deployment namespace (`REDIS_KEY_PREFIX`, defaults to `ENV`).
 * @returns The channel name `{prefix}:sessions:revoked`.
 */
export function sessionsRevokedChannel(prefix: string): string {
  return `${prefix}:sessions:revoked`;
}

/**
 * An upload ended, told to its uploader (#1580): published at the finish's
 * terminal exits with the status the status read answers, and relayed by collab
 * to the uploader's meta connections as the `upload:ended` signal.
 */
export interface UploadEndedEvent {
  type: "upload:ended";
  /** The uploader; nobody else is told. */
  userId: string;
  status: UploadStatus;
}

/**
 * Pub/sub channel for {@link UploadEndedEvent}, one per deployment.
 * @param prefix - Deployment namespace (`REDIS_KEY_PREFIX`, defaults to `ENV`).
 * @returns The channel name `{prefix}:uploads:ended`.
 */
export function uploadEndedChannel(prefix: string): string {
  return `${prefix}:uploads:ended`;
}

/**
 * An Agent turn settled paused at a read of Spaces (inner#2258), told to the
 * conversation's user: published once the conversation is released, and
 * relayed by collab to that user's connections on the project's meta document
 * as the `chat:awaiting-read` signal, whose page reads the Spaces and answers.
 */
export const chatAwaitingReadEventSchema = z.object({
  type: z.literal("chat:awaiting-read"),
  /** The conversation's user; nobody else is told. */
  userId: z.string(),
  projectId: z.string(),
  conversationId: z.string(),
});

export type ChatAwaitingReadEvent = z.infer<typeof chatAwaitingReadEventSchema>;

/**
 * Pub/sub channel for {@link ChatAwaitingReadEvent}, one per deployment.
 * @param prefix - Deployment namespace (`REDIS_KEY_PREFIX`, defaults to `ENV`).
 * @returns The channel name `{prefix}:chats:awaiting-read`.
 */
export function chatAwaitingReadChannel(prefix: string): string {
  return `${prefix}:chats:awaiting-read`;
}

/**
 * Glob pattern matching every project-scoped control channel the collab process
 * subscribes to. One `psubscribe` instead of one subscription per channel keeps
 * the connection count down.
 *
 * The `prefix` is what keeps two deployments sharing a Redis instance from
 * hearing each other: pub/sub ignores the DB number (`SUBSCRIBE` is
 * instance-wide), so the `REDIS_*_URL` split isolates every ordinary key but
 * NOT these channels — and what travels on them changes what connected clients
 * may do (#1831).
 *
 * What actually keeps `dev` from hearing `dev-agent` is that a LITERAL `:`
 * follows the prefix, not the fact that the prefix comes first. Verified
 * against a real Redis: `PSUBSCRIBE dev:*` does NOT receive a publish to
 * `dev-agent:project:x:activity:new`, while `PSUBSCRIBE dev*` DOES — the
 * separator is the whole defence. So the rule for any future channel family is:
 * never let a wildcard sit directly against the prefix. (Leading vs trailing is
 * a separate, weaker question — `project:*:dev` is also safe. The prefix leads
 * here for consistency with the Hocuspocus channels, whose `prefix` option
 * always emits `{prefix}:hocuspocus:{doc}`.)
 * @param prefix - Deployment namespace (`REDIS_KEY_PREFIX`, defaults to `ENV`).
 * @returns The pattern `{prefix}:project:*`.
 */
export function allProjectChannelsPattern(prefix: string): string {
  return `${prefix}:project:*`;
}
