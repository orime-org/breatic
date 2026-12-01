// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Rejections a service lets pass instead of crashing on: the AI SDK rejects a
 * stream's flush with these when the stream is stopped. They are the two
 * `@sentry/node` 11 ignores by default (`onUnhandledRejectionIntegration`),
 * which server and worker relied on before their entries handled rejections
 * themselves (inner#2244).
 */
const IGNORED_REJECTION_NAMES = new Set(["AbortError", "AI_NoOutputGeneratedError"]);

/**
 * Whether an unhandled rejection is one a stopped AI SDK stream leaves behind.
 * @param reason - What the promise rejected with.
 * @returns True for a rejection to log and let pass.
 */
export function isIgnoredRejection(reason: unknown): boolean {
  if (typeof reason !== "object" || reason === null) return false;
  const { name } = reason as { name?: unknown };
  return typeof name === "string" && IGNORED_REJECTION_NAMES.has(name);
}
