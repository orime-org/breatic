// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A tool's failure reaches the model with no secret in its words (inner#2244).
 *
 * When `execute` throws, the AI SDK sends the error's message to the model as
 * the call's result (`createToolModelOutput`, ai 7.0.68), and the model runs
 * at an outside service. The error is redacted where it leaves the tool and
 * thrown again as the same object, because how the call ended is read from
 * that object afterwards (`endingOf` in the server's `tool-ending.ts`).
 */

import { redactErrorText, redactText, redactValue } from "@breatic/shared";
import type { Tool } from "ai";

/** Marks a tool that already went through {@link withRedactedErrors}. */
const REDACTED_ERRORS = Symbol("redactedErrors");

/**
 * Take the secrets out of what a tool threw.
 * @param thrown - What it threw.
 * @returns The same error with its message and stack redacted, or a redacted copy of anything else.
 */
function redactThrown(thrown: unknown): unknown {
  if (typeof thrown === "string") return redactText(thrown);
  if (!(thrown instanceof Error)) return redactValue(thrown);
  const stack = thrown.stack === undefined ? undefined : redactValue(thrown).stack;
  try {
    thrown.message = redactErrorText(thrown);
    if (stack !== undefined) thrown.stack = stack;
    return thrown;
  } catch {
    // A frozen error cannot be rewritten; its redacted copy goes in its place.
    return redactValue(thrown);
  }
}

/**
 * A tool whose failures reach the model with no secret in their words.
 * @param tool - The tool.
 * @returns The tool, its `execute` wrapped once.
 */
export function withRedactedErrors(tool: Tool): Tool {
  if (hasRedactedErrors(tool)) return tool;
  const execute = tool.execute;
  if (execute === undefined) return Object.assign({ ...tool }, { [REDACTED_ERRORS]: true });
  return Object.assign(
    {
      ...tool,
      execute: async (...args: Parameters<typeof execute>): Promise<unknown> => {
        try {
          return await execute(...args);
        } catch (err) {
          throw redactThrown(err);
        }
      },
    },
    { [REDACTED_ERRORS]: true },
  );
}

/**
 * Whether a tool came out of {@link withRedactedErrors}.
 * @param tool - The tool.
 * @returns True when it did.
 */
export function hasRedactedErrors(tool: Tool): boolean {
  return (tool as Tool & { [REDACTED_ERRORS]?: boolean })[REDACTED_ERRORS] === true;
}
