// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Application error hierarchy.
 *
 * Service layer throws AppError subclasses; the global error-handler
 * middleware converts them to structured JSON responses.
 */

import { formatCredits, GENERATION_PAUSED_REASON, getActiveLocale, t, TIER_LIMIT_REASON, type ProjectCreditsView, type TierLimitReached } from "@breatic/shared";
import { getGenerationAdmissionConfig } from "@core/config/generation-admission.js";

/** Base application error with an HTTP status code. */
export class AppError extends Error {
  /** HTTP status code to return. */
  public readonly statusCode: number;
  /** A code the client branches on, sent as `error.reason`; absent when it shows the message alone. */
  public readonly reason?: string;

  /**
   * Build an application error carrying an HTTP status and message.
   * @param statusCode - HTTP status code
   * @param message - Human-readable error message
   * @param reason - The code the client branches on, if any
   */
  constructor(statusCode: number, message: string, reason?: string) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    if (reason !== undefined) this.reason = reason;
  }
}

/**
 * This service, or one it forwards to, cannot answer right now (503). `reason`
 * says which case, so the browser can tell it apart from other failures.
 */
export class UnavailableError extends AppError {
  /** What is unavailable or why, sent as `error.reason`. */
  public readonly reason: string;

  /**
   * Construct a 503 error.
   * @param message - What to tell the user, already in their language.
   * @param reason - What is unavailable or why.
   */
  constructor(message: string, reason: string) {
    super(503, message);
    this.name = "UnavailableError";
    this.reason = reason;
  }
}

/**
 * New generation is paused for a deployment (inner#2522): a 503 the browser tells apart by `reason`, with the wait
 * the error handler sends as `Retry-After`.
 */
export class GenerationPausedError extends UnavailableError {
  /** Whole seconds to wait before asking again. */
  public readonly retryAfterSeconds: number;

  /** Construct the refusal in the request's language, with the configured wait. */
  constructor() {
    super(t("server.generation.paused"), GENERATION_PAUSED_REASON);
    this.name = "GenerationPausedError";
    this.retryAfterSeconds = getGenerationAdmissionConfig().retry_after_seconds;
  }
}

/** Resource not found (404). */
export class NotFoundError extends AppError {
  /**
   * Construct a 404 error.
   * @param message - human-readable description of the missing resource
   */
  constructor(message: string) {
    super(404, message);
    this.name = "NotFoundError";
  }
}

/** Resource conflict (409). */
export class ConflictError extends AppError {
  /**
   * Construct a 409 error.
   * @param message - human-readable description of the conflicting state
   */
  constructor(message: string) {
    super(409, message);
    this.name = "ConflictError";
  }
}

/** Validation failed (422). */
export class ValidationError extends AppError {
  /**
   * Construct a 422 error.
   * @param message - human-readable description of the validation failure
   */
  constructor(message: string) {
    super(422, message);
    this.name = "ValidationError";
  }
}

/** Access forbidden (403). */
export class ForbiddenError extends AppError {
  /**
   * Construct a 403 error.
   * @param message - human-readable description of why access is denied
   */
  constructor(message: string) {
    super(403, message);
    this.name = "ForbiddenError";
  }
}

/** Not authenticated (401). */
export class UnauthorizedError extends AppError {
  /**
   * Construct a 401 error.
   * @param message - human-readable description of the authentication failure
   */
  constructor(message: string) {
    super(401, message);
    this.name = "UnauthorizedError";
  }
}


/** Refused until a known wait is over (429). */
export class TooManyRequestsError extends AppError {
  /** Whole seconds the caller must wait, rounded up so a retry never lands early. */
  public readonly retryAfterSeconds: number;

  /**
   * Construct a 429 error that says how long to wait.
   * @param message - human-readable description of why the request is refused
   * @param retryAfterSeconds - how long until the same request will be accepted
   */
  constructor(message: string, retryAfterSeconds: number) {
    super(429, message);
    this.name = "TooManyRequestsError";
    this.retryAfterSeconds = Math.ceil(retryAfterSeconds);
  }
}

/** A monthly spend limit work would pass: whose, how much, and when the month resets. */
export interface SpendCapLimit {
  /** The person's own limit, or the Studio's total. */
  scope: "member" | "studio";
  /** The limit, as a decimal string. */
  limit: string;
  /** The first instant of the next UTC month, as ISO text. */
  resetsAt: string;
}

/** Work refused by a Studio's monthly spend limit (402, inner#1968). */
export class SpendCapReachedError extends AppError {
  /** What the web client tells this refusal apart by, as `error.reason`. */
  public readonly reason = "spend_cap_reached";
  /** The person's own limit, or the Studio's total. */
  public readonly scope: SpendCapLimit["scope"];
  /** The limit, as a decimal string. */
  public readonly limit: string;
  /** When the month resets, as ISO text. */
  public readonly resetsAt: string;

  /**
   * Build the refusal, in the caller's language.
   * @param cap - The limit the work would pass.
   */
  constructor(cap: SpendCapLimit) {
    super(
      402,
      cap.scope === "member"
        ? t("server.spend_cap.member", { limit: formatCredits(cap.limit, getActiveLocale()) })
        : t("server.spend_cap.studio"),
    );
    this.name = "SpendCapReachedError";
    this.scope = cap.scope;
    this.limit = cap.limit;
    this.resetsAt = cap.resetsAt;
  }
}

/** A write refused because a plan's ceiling is reached (inner#1040): 409 for a count, 507 for storage. */
export class TierLimitReachedError extends AppError {
  /** Which ceiling, its number and what the caller can do about it; sent beside the message. */
  public readonly reached: TierLimitReached;

  /**
   * Build the refusal.
   * @param statusCode - 409 for a count, 507 for storage.
   * @param message - The ceiling in a sentence, in the caller's language.
   * @param reached - The same ceiling as fields.
   */
  constructor(statusCode: 409 | 507, message: string, reached: TierLimitReached) {
    super(statusCode, message, TIER_LIMIT_REASON);
    this.name = "TierLimitReachedError";
    this.reached = reached;
  }
}

/** The figures a balance refusal is explained with: the studio and its position when it was refused. */
export type HoldRefusalFigures = { studioId: string } & ProjectCreditsView;

/**
 * A run refused because the Studio cannot cover its estimate. Its sentence reads the account and the Studio's debt, so
 * it is built by the application once the admission's transaction has ended, never while it holds a connection.
 */
export class HoldRefused extends Error {
  /**
   * Carry what the refusal's sentence is built from.
   * @param userId - The caller.
   * @param required - The run's settled estimate.
   * @param figures - The studio's position when it was refused.
   */
  constructor(readonly userId: string, readonly required: number, readonly figures: HoldRefusalFigures) {
    super("Run hold refused");
    this.name = "HoldRefused";
  }
}
