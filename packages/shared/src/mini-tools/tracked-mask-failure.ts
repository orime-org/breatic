// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { z } from "zod";

import type { TaskFailureReason } from "@shared/types/task-failure.js";

/**
 * Each code a failed tracking analysis stores, the task-row code it is told as on the host node and the panel's failure
 * line, and whether the panel offers to run the analysis again (execution design §12.3 analysis code table).
 */
const TABLE = {
  empty_foreground: { row: "tracking_empty", retryable: false },
  model_rejected: { row: "tracking_rejected", retryable: false },
  tracking_output_mismatch: { row: "tool_failed", retryable: true },
  timeout: { row: "tool_failed", retryable: true },
  failed: { row: "tool_failed", retryable: true },
  analysis_failed: { row: "tool_failed", retryable: true },
  expired: { row: "expired", retryable: true },
  internal: { row: "internal", retryable: true },
  analysis_start_failed: { row: "internal", retryable: true },
  // A key failure always stores `keyFailureStored`'s string as its message; its own code is the cause.
  account_key_failed: { row: "account_key_failed", retryable: false },
  account_key_missing: { row: "account_key_missing", retryable: false },
  upstream_unavailable: { row: "upstream_unavailable", retryable: false },
} as const satisfies Record<string, { row: TaskFailureReason; retryable: boolean }>;

/** The codes a failed tracking analysis stores (execution design §12.3 code table). */
export const TRACKED_MASK_FAILURE_CODES = Object.keys(TABLE) as (keyof typeof TABLE)[];
/** A tracking failure code. */
export type TrackedMaskFailureCode = keyof typeof TABLE;

/**
 * The error a failed tracking analysis stores: its code for the panel, the task-row code (or a key failure's stored string)
 * as its message, and the step it failed at; the entry point and the fallbacks write no step (execution design §12.3).
 */
export const trackedMaskErrorSchema = z.strictObject({
  code: z.enum(TRACKED_MASK_FAILURE_CODES as [TrackedMaskFailureCode, ...TrackedMaskFailureCode[]]),
  message: z.string().min(1).optional(),
  step: z.enum(["prepare", "track", "join"]).optional(),
});

/**
 * Whether running the analysis again with the same frozen input can succeed: not when the selection found nothing, the
 * model refused it or a key failed.
 * @param code - The stored code.
 * @returns True for a retryable code.
 * @throws {never} Never.
 */
export function trackedMaskRetryable(code: TrackedMaskFailureCode): boolean {
  return TABLE[code].retryable;
}

/**
 * The task-row code a tracking failure is told as, for a record that stores no message of its own.
 * @param code - The stored code.
 * @returns A cause `readTaskFailure` knows.
 * @throws {never} Never.
 */
export function trackedMaskTaskRowCode(code: TrackedMaskFailureCode): TaskFailureReason {
  return TABLE[code].row;
}
