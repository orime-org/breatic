// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A line for the application to log about something domain did or could not do. Domain never logs; it names each
 * line where it happens, so every caller writes the same event for the same thing.
 */

/** One line to log. */
export interface LogLine {
  level: "info" | "warn" | "error";
  event: string;
  fields: Record<string, unknown>;
}

/**
 * Error lines for failures of one kind.
 * @param event - What failed.
 * @param errors - The errors.
 * @returns One line per error.
 */
export function failureLines(event: string, errors: readonly unknown[]): LogLine[] {
  return errors.map((err) => ({ level: "error", event, fields: { err } }));
}
