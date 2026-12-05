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
 * A step's params with each value a result may stand in mapped: a param's own value and every item of a list param.
 * @param params - The step's params.
 * @param map - What each such value becomes.
 * @returns The params, mapped.
 */
export function mapParamValues(params: Readonly<Record<string, unknown>>, map: (value: unknown) => unknown): Record<string, unknown> {
  return Object.fromEntries(Object.entries(params).map(([key, value]) => [key, Array.isArray(value) ? value.map(map) : map(value)]));
}

/**
 * The nodes a step's params take a result from, each once, in the order they first appear.
 * @param params - The step's params.
 * @returns The node ids.
 */
export function fromNodeIdsOf(params: Readonly<Record<string, unknown>>): string[] {
  const ids: string[] = [];
  mapParamValues(params, (value) => {
    if (isFromNode(value) && !ids.includes(value.$fromNode)) ids.push(value.$fromNode);
    return value;
  });
  return ids;
}
