// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Why a generation was not admitted, and the line an application logs for it: shared by the server's two generation
 * routes and the worker, which admits a proposal card's later run steps (inner#2193).
 */

import type { TaskFailureDetail, TaskFailureReason } from "@breatic/shared";
import type { StorageFull } from "@domain/asset/storage-full.js";

/** Why a generation was not admitted, told both ways. */
export interface AdmissionRefusal {
  /** The cause a run step's node shows. */
  reason: TaskFailureReason;
  /** What that cause's sentence names. */
  detail?: TaskFailureDetail;
  /**
   * What a request is refused with: an `AppError`, or a `HoldRefused` the application explains once the
   * admission's transaction has ended.
   */
  error: Error;
  /** For a gate refusal, what the `execute_gate_rejected` log line records. */
  log?: Record<string, unknown>;
  /** The error behind an `internal` refusal, for the caller's log. */
  cause?: unknown;
  /** For a storage refusal, whose storage is full, for the application to tell the Studio's admin. */
  full?: StorageFull;
}

/** The line an application logs for a refusal. */
export type RefusalLogLine =
  | { level: "error"; event: "generation_admission_failed"; fields: { err: unknown } }
  | { level: "warn"; event: "execute_gate_rejected"; fields: Record<string, unknown> };

/**
 * What an application logs for a refusal: our own failure as an error with its cause; a gate refusal as a warning,
 * since it means the panel's own gate was bypassed or drifted, worth a trace for security monitoring. Any other
 * refusal (no credits, full storage, a spend limit, an inactive account) is the user's situation and needs no line.
 * @param refusal - The refusal.
 * @returns The line, or null.
 */
export function refusalLogLine(refusal: AdmissionRefusal): RefusalLogLine | null {
  if (refusal.reason === "internal") return { level: "error", event: "generation_admission_failed", fields: { err: refusal.cause } };
  return refusal.log === undefined ? null : { level: "warn", event: "execute_gate_rejected", fields: refusal.log };
}
