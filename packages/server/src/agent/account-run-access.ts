// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { ToolSet } from "ai";

/** The local abort reason that ends Agent continuation while accepted uploads settle. */
export const ACCOUNT_FROZEN_STOP = Symbol("account-frozen-stop");

/**
 * Admit each actual tool invocation independently of model telemetry callbacks.
 * @param tools - The already configured tools and their original contexts.
 * @param admit - Fixed account identity admission, called immediately before execution.
 * @returns Tools preserving their ordinary and streaming results.
 */
export function guardAgentTools(tools: ToolSet, admit: () => Promise<void>): ToolSet {
  return Object.fromEntries(Object.entries(tools).map(([name, tool]) => {
    const execute = tool.execute;
    if (!execute) return [name, tool];
    return [name, {
      ...tool,
      execute: async function* (...args: Parameters<typeof execute>): AsyncGenerator<unknown> {
        await admit();
        const output: unknown = await execute(...args);
        if (typeof output === "object" && output !== null && Symbol.asyncIterator in output) {
          yield* output as AsyncIterable<unknown>;
        } else yield output;
      },
    }];
  }));
}
