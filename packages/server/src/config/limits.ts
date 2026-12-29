// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Business limits configuration loader.
 *
 * Loads the operator-tunable numbers from `config/limits.yaml`:
 *
 *   - page sizes for the activity feed, the node-history panel and the
 *     credit overlay.
 *   - the canvas reference-pool cap.
 *   - the decision window — how long someone has to answer an invitation, a
 *     transfer, or a role-upgrade request.
 *   - how long a vendor's voice list is reused before asking again.
 *   - the largest request body a public API route reads, and how long a
 *     connection keeps reading after a body over a limit is refused.
 *
 * Mirrors the `pricing.ts` / `text-tools.ts` business-config loaders:
 * a yaml file under `config/` validated by a Zod schema and memoized.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { MONOREPO_ROOT } from "@breatic/core";

/** Schema for `config/limits.yaml`. */
export const limitsConfigSchema = z.object({
  activity_feed_page_default: z.number().int().positive().default(50),
  activity_feed_page_max: z.number().int().positive().default(100),
  canvas_reference_pool_cap: z.number().int().positive().default(50),
  node_history_page_size: z.number().int().positive().default(20),
  audio_recording_max_seconds: z.number().int().positive().default(600),
  canvas_text_font_wait_ms: z.number().int().positive().default(3000),
  document_versions_max_per_space: z.number().int().positive().default(100),
  document_versions_page_size: z.number().int().positive().default(30),
  studio_project_page_default: z.number().int().positive().default(50),
  studio_project_page_max: z.number().int().positive().default(100),
  credit_page_default: z.number().int().positive().default(30),
  credit_page_max: z.number().int().positive().default(100),
  enterprise_account_page_default: z.number().int().positive().default(25),
  enterprise_account_page_max: z.number().int().positive().default(100),
  enterprise_account_scan_batch: z.number().int().positive().default(100),
  account_management_page_size: z.number().int().positive().default(25),
  account_management_scan_batch: z.number().int().positive().default(100),
  decision_window_days: z.number().int().positive().default(7),
  annotation_notice_max_recipients: z.number().int().positive().default(100),
  request_body_max_bytes: z.number().int().positive().default(1048576),
  // At most Node's own requestTimeout default; a timer cannot hold more than 2^31-1 ms.
  request_body_linger_seconds: z.number().int().positive().max(300).default(30),
  /**
   * How long a shutdown waits for in-flight work, Agent chat runs included,
   * before it closes the pools anyway (inner#1717).
   */
  server_shutdown_deadline_ms: z.number().int().positive().default(4000),
  /** How much of that a shutdown waits for the requests in progress to be answered (inner#2057). */
  server_request_drain_ms: z.number().int().positive().default(2000),
}).refine((value) => value.server_request_drain_ms < value.server_shutdown_deadline_ms, {
  message: "The request drain must end before the shutdown deadline", path: ["server_request_drain_ms"],
}).refine((value) => value.enterprise_account_page_default <= value.enterprise_account_page_max, {
  message: "Enterprise account page default exceeds its maximum", path: ["enterprise_account_page_default"],
});

/** Hours per day × minutes per hour × seconds per minute — written once. */
const SECONDS_PER_DAY = 24 * 60 * 60;

let _cached: z.infer<typeof limitsConfigSchema> | null = null;

/**
 * Load and cache the business limits from `config/limits.yaml`.
 * @returns The validated limits config (memoized after the first read).
 * @throws {z.ZodError} if a value is malformed (non-positive / non-integer).
 */
function loadConfig(): z.infer<typeof limitsConfigSchema> {
  if (_cached) return _cached;
  const dir = resolve(MONOREPO_ROOT, "config");
  const raw = readFileSync(resolve(dir, "limits.yaml"), "utf-8");
  _cached = limitsConfigSchema.parse(parse(raw) as unknown);
  return _cached;
}

/**
 * Activity-feed keyset page size (default when no `?limit`, and the
 * hard ceiling a client `?limit` is clamped to).
 * @returns `{ default: number, max: number }` page-size bounds.
 */
export function getActivityFeedPageLimits(): { default: number; max: number } {
  const c = loadConfig();
  return { default: c.activity_feed_page_default, max: c.activity_feed_page_max };
}

/**
 * Studio project list paging bounds (default when no `?limit`, and the
 * ceiling a client `?limit` is clamped to).
 * @returns `{ default: number, max: number }` page-size bounds.
 */
export function getStudioProjectPageLimits(): { default: number; max: number } {
  const c = loadConfig();
  return { default: c.studio_project_page_default, max: c.studio_project_page_max };
}

/**
 * Credit paging bounds for the overlay's purchase list and ledger (default
 * when no `?limit`, and the ceiling a client `?limit` is clamped to).
 * @returns `{ default: number, max: number }` page-size bounds.
 */
export function getCreditPageLimits(): { default: number; max: number } {
  const c = loadConfig();
  return { default: c.credit_page_default, max: c.credit_page_max };
}

/**
 * Paging bounds and the internal candidate batch size for enterprise-account reads.
 * @returns The configured default, maximum and candidate batch size.
 * @throws {Error} When configuration cannot be read or violates its schema.
 */
export function getEnterpriseAccountPageLimits(): { default: number; max: number; scanBatch: number } {
  const config = loadConfig();
  return { default: config.enterprise_account_page_default, max: config.enterprise_account_page_max, scanBatch: config.enterprise_account_scan_batch };
}

/**
 * Read the common account management and history page size.
 * @returns The configured page size and candidate scan batch.
 * @throws {Error} When the deployment limits are invalid.
 */
export function getAccountManagementPageLimits(): { pageSize: number; scanBatch: number } {
  const config = loadConfig();
  return { pageSize: config.account_management_page_size, scanBatch: config.account_management_scan_batch };
}

/**
 * Max entries in one canvas node's reference pool — incoming reference
 * edges (#1782). Served to the frontend via
 * `GET /canvas/limits`; the frontend enforces it at add time (the pool
 * lives in Yjs, the server never gates collaborative writes).
 * @returns The per-node reference-pool cap.
 */
export function getCanvasReferencePoolCap(): number {
  return loadConfig().canvas_reference_pool_cap;
}

/**
 * How long a shutdown waits for in-flight work before it closes the pools
 * (inner#1717).
 * @returns The deadline in milliseconds.
 */
export function getServerShutdownDeadlineMs(): number {
  return loadConfig().server_shutdown_deadline_ms;
}

/**
 * How long a shutdown waits for the requests in progress to be answered
 * before it stops the account consumers (inner#2057).
 * @returns The limit in milliseconds, below the shutdown deadline.
 */
export function getServerRequestDrainMs(): number {
  return loadConfig().server_request_drain_ms;
}

/**
 * Page size the frontend requests per infinite-scroll page of a node's
 * history (#1619). Served to the frontend via `GET /canvas/limits`.
 * @returns The node-history page size.
 */
export function getNodeHistoryPageSize(): number {
  return loadConfig().node_history_page_size;
}

/**
 * The longest recording the canvas takes from the microphone, in seconds
 * (inner#1697). Served to the frontend via `GET /canvas/limits`.
 * @returns The seconds.
 */
export function getAudioRecordingMaxSeconds(): number {
  return loadConfig().audio_recording_max_seconds;
}

/**
 * The longest an arrange of the canvas waits for the fonts of its text nodes,
 * in milliseconds (inner#1858). Served to the frontend via `GET /canvas/limits`.
 * @returns The milliseconds.
 */
export function getCanvasTextFontWaitMs(): number {
  return loadConfig().canvas_text_font_wait_ms;
}

/**
 * How many live snapshots one document may hold, and how many a list page
 * returns (inner#1129).
 * @returns The ceiling and the page size.
 */
export function getDocumentVersionLimits(): { maxPerSpace: number; pageSize: number } {
  const config = loadConfig();
  return { maxPerSpace: config.document_versions_max_per_space, pageSize: config.document_versions_page_size };
}

/**
 * A day in milliseconds, for readers converting a span back into days.
 *
 * Not a window and not a TTL — the unit itself. The landing page divides
 * `expires_at - created_at` by it to say how long a request had, which is a
 * question about a row rather than about today's configuration.
 */
export const MS_PER_DAY = SECONDS_PER_DAY * 1000;

/**
 * How long someone has to answer something waiting on them, in days.
 *
 * One window for all five such flows — studio invite, project invite,
 * studio transfer, project transfer, role-upgrade request. Use this one
 * when the number is being SHOWN to a person (an email sentence, a page
 * that explains why a link stopped working); use `getDecisionWindowMs` or
 * `getDecisionWindowSeconds` when it is being computed with.
 *
 * Not for account-security lifetimes. Password reset, email verification,
 * sessions and recovery codes are each set against their own threat and
 * live where they are used.
 * @returns The decision window in days.
 */
export function getDecisionWindowDays(): number {
  return loadConfig().decision_window_days;
}

/**
 * The most people one annotation write may ask to notify in each of its two groups (inner#2342).
 * @returns The cap.
 */
export function getAnnotationNoticeMaxRecipients(): number {
  return loadConfig().annotation_notice_max_recipients;
}

/**
 * The same window in milliseconds, for `Date.now() + window`.
 *
 * The conversion lives here rather than at each deadline write: spelled out
 * at every call site, it is one transcription error away from two flows
 * disagreeing about the same window. Derived from the seconds form rather
 * than from days again, so the day→second factor is applied in exactly one
 * place.
 * @returns The decision window in milliseconds.
 */
export function getDecisionWindowMs(): number {
  return getDecisionWindowSeconds() * 1000;
}

/**
 * The same window in seconds, for callers that need the duration rather than
 * the instant — anything that takes "how long" instead of "until when".
 * `no-hardcoded-request-ttl` names this function as the way out, which is part
 * of why it exists: without it the only escape from the rule would be to write
 * a day out by hand.
 * @returns The decision window in seconds.
 */
export function getDecisionWindowSeconds(): number {
  return getDecisionWindowDays() * SECONDS_PER_DAY;
}

/**
 * The largest request body any public API route reads, in bytes
 * (inner#1006). Larger bodies are refused with 413 before a route runs; the
 * browser learns it from `GET /assets/upload-config` and moves a larger body
 * through a transfer upload on the routes that take one.
 * @returns The limit in bytes.
 */
export function getRequestBodyMaxBytes(): number {
  return loadConfig().request_body_max_bytes;
}

/**
 * How long a connection whose body was refused for being over a limit keeps
 * reading and discarding the rest before it is closed (inner#1782). Shared
 * by the public app and the internal API.
 * @returns The deadline in seconds.
 */
export function getRequestBodyLingerSeconds(): number {
  return loadConfig().request_body_linger_seconds;
}
