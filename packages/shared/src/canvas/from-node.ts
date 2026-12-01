// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A placeholder for another step's result in a proposal card's run (inner#2193): `{ $fromNode: <node id> }` stands
 * where that result's address goes until the server fills it in.
 */

/** The key of a placeholder object: `{ $fromNode: nodeId }`. */
export const FROM_NODE_KEY = "$fromNode";

/** A placeholder for another step's result. */
export interface FromNode {
  $fromNode: string;
}

/**
 * Whether a value is a placeholder for another step's result.
 * @param value - The value.
 * @returns Whether it is one.
 */
export function isFromNode(value: unknown): value is FromNode {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && Object.keys(value).length === 1 && typeof (value as Record<string, unknown>)[FROM_NODE_KEY] === "string";
}

/**
 * The nodes a step's params take a result from, each once, in the order they first appear: a param's own value or
 * an item of a list param.
 * @param params - The step's params.
 * @returns The node ids.
 */
export function fromNodeIdsOf(params: Readonly<Record<string, unknown>>): string[] {
  const ids: string[] = [];
  for (const value of Object.values(params)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (isFromNode(item) && !ids.includes(item.$fromNode)) ids.push(item.$fromNode);
    }
  }
  return ids;
}
