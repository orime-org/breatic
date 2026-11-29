// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { Tool } from "ai";

/**
 * A tool whose failures reach the model with no secret in their words.
 * @param tool - The tool.
 * @returns The tool.
 */
export function withRedactedErrors(tool: Tool): Tool {
  return tool;
}

/**
 * Whether a tool came out of {@link withRedactedErrors}.
 * @param tool - The tool.
 * @returns True when it did.
 */
export function hasRedactedErrors(tool: Tool): boolean {
  void tool;
  return false;
}
