// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The prefixes new nodes are named with (inner#2384). */
export const NODE_NAME_PREFIXES: readonly string[] = [];

/**
 * The catalog key of a mini-tool option's name.
 * @param tool - The tool's id.
 * @param param - The param's key.
 * @param value - The option's value.
 * @returns The key.
 */
export function miniToolOptionKey(tool: string, param: string, value: string): string {
  return `canvas.miniTool.${tool}.option.${param}.${value}`;
}

/**
 * The catalog key of a mini-tool variant's name.
 * @param tool - The tool's id.
 * @param index - The variant's place in the list.
 * @returns The key.
 */
export function miniToolVariantKey(tool: string, index: number): string {
  return `canvas.miniTool.${tool}.variant.${String(index)}`;
}

/**
 * The catalog key of a node name prefix.
 * @param prefix - The prefix as the code names it.
 * @returns The key.
 */
export function nodeNamePrefixKey(prefix: string): string {
  return `canvas.nodeNamePrefix.${prefix}`;
}
