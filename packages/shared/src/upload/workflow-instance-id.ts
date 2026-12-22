// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Workflows instance ids (inner#2072 design 4.6, 4.8). Every instance's id is
 * computed from the storage key it works on (for `md`, the key and the due time
 * it was asked at, inner#2379), so neither side stores it. Each
 * is the prefix and the first 40 hex characters of the key's SHA-256, which
 * keeps it inside the 100 characters Workflows accepts and makes a second
 * create of the same work meet the first instance (10405).
 */

/** The four Workflows this Worker runs: upload finish, link fetch, waveform, a later media read. */
export const WORKFLOW_INSTANCE_PREFIXES = ["up", "ft", "pk", "md"] as const;

/** One Workflow's id prefix. */
export type WorkflowInstancePrefix = (typeof WORKFLOW_INSTANCE_PREFIXES)[number];

/** How many hex characters of the hash an id keeps. */
const HASH_HEX_CHARS = 40;

/**
 * The instance id for one piece of work.
 * @param prefix - Which Workflow runs it.
 * @param key - What names the work: the storage key, with the due time for `md`.
 * @returns `<prefix>_<first 40 hex chars of SHA-256(key)>`.
 */
export async function workflowInstanceId(prefix: WorkflowInstancePrefix, key: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  let hex = "";
  for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, "0");
  return `${prefix}_${hex.slice(0, HASH_HEX_CHARS)}`;
}
