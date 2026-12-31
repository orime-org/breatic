// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What the operator asked of the generation admission pause (inner#2522). */
export type GenerationAdmissionOptions =
  | { help: true }
  | { help: false; action: "status" }
  | { help: false; action: "pause" | "resume"; operator: string };

/**
 * Validate a pause, resume or status request.
 * @param args - Command arguments after the script name.
 * @returns Help or a complete request.
 * @throws {Error} When the arguments do not name one of the three actions, or a change names no operator.
 */
export function parseGenerationAdmissionOptions(args: string[]): GenerationAdmissionOptions {
  if (args.length === 1 && args[0] === "--help") return { help: true };
  const [action, ...flags] = args;
  if (action === "status") {
    if (flags.length > 0) throw new Error("status takes no options");
    return { help: false, action };
  }
  if (action !== "pause" && action !== "resume") throw new Error("Expected pause, resume or status");
  if (flags.length !== 2 || flags[0] !== "--operator" || !flags[1] || flags[1].startsWith("--")) {
    throw new Error("pause and resume need exactly one --operator <id>");
  }
  return { help: false, action, operator: flags[1] };
}
