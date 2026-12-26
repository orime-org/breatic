// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { t } from "@shared/i18n/index.js";
import { MINI_TOOLS } from "@shared/mini-tools/tools.js";

/** What the picture of a video's first or last frame, taken from the video's menu, is named with (inner#1697). */
export const FRAME_NAME_PREFIX = { first: "FIRST-FRAME", last: "LAST-FRAME" } as const;

/**
 * Every prefix a new node is named with, as the code names it: a mini-tool's
 * outputs, a copy, a reading of a node (inner#2384), a result split off its node, a view saved from a panorama (inner#1696), and a video's first or last frame. Each has a catalog
 * key (`nodeNamePrefixKey`), so a node is named in its creator's language.
 */
export const NODE_NAME_PREFIXES: readonly string[] = [...new Set([
  ...MINI_TOOLS.flatMap((tool) => [
    ...("outputs" in tool && tool.outputs !== undefined ? tool.outputs : []),
    ...("output" in tool && tool.output !== undefined ? [tool.output] : []),
    ...("variant" in tool && tool.variant !== undefined ? tool.variant.options.flatMap((option) => option.outputs) : []),
  ].map((output) => output.namePrefix)),
  "COPY", "UNDERSTAND", "TRANSCRIBE", "SPLIT-RESULTS", "VIEW", ...Object.values(FRAME_NAME_PREFIX),
])];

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
 * @param value - The variant's value.
 * @returns The key.
 */
export function miniToolVariantKey(tool: string, value: string): string {
  return `canvas.miniTool.${tool}.variant.${value}`;
}

/**
 * A node name prefix in the interface language.
 * @param prefix - The prefix as the code names it.
 * @returns The prefix to write into the node's name.
 */
export function nodeNamePrefix(prefix: string): string {
  return t(nodeNamePrefixKey(prefix));
}

/**
 * The catalog key of a node name prefix.
 * @param prefix - The prefix as the code names it.
 * @returns The key.
 */
export function nodeNamePrefixKey(prefix: string): string {
  return `canvas.nodeNamePrefix.${prefix}`;
}
