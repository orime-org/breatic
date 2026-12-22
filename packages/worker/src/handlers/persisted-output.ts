// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One output of a generation, as it is written down (#209 + #210).
 *
 * It sits in a file of its own because two ends read it: the dispatcher, which
 * fills it in as each output reaches R2, and the local mini-tools, whose
 * outputs are already ours and reach the node through this shape alone. A copy
 * at either end would let one of them drift while the other still compiles.
 */

import type { StoredAsset } from "@breatic/domain";

/**
 * What one output carries to the node and to the task row.
 *
 * The media numbers ride along because a generation has no browser holding
 * that row: this is the whole of what reaches a node, and one left to measure
 * its own media shows nothing until the bytes decode.
 */
export interface PersistedOutput {
  url?: string;
  /**
   * The asset the file registered as (inner#1691): a 3D Space's row holds
   * the asset, and a billed run delivered again settles it from here.
   */
  asset_id?: string;
  /**
   * The text a read answered with, for a run that produces no file.
   *
   * Beside `url` rather than sharing it: `persistOutputs` decides what to
   * store by whether an output names an address, and a sentence that happens
   * to begin with `http` is not one.
   */
  content?: string;
  cover_url?: string;
  width?: number | null;
  height?: number | null;
  duration_seconds?: number | null;
  /** What the ledger judged this file to be, off the bytes that landed. */
  mime_type?: string | null;
  /** What the ledger counted the bytes at. */
  size_bytes?: number | null;
  extra?: Record<string, unknown>;
}

/**
 * One output built from the row its bytes registered as.
 *
 * What a local mini-tool answers with: its bytes went through the ingest
 * Worker on the way to the temporary file being filed, so the cover and the
 * numbers are already known and nothing later goes looking for them.
 * @param stored - The row the bytes registered as.
 * @returns The output entry, whose URL is the row's.
 */
export function storedAsOutput(
  stored: StoredAsset,
): PersistedOutput & { url: string } {
  return {
    url: stored.fileUrl,
    asset_id: stored.assetId,
    // Absent rather than null when there is none, so a caller spreading this
    // over an output that already carries one does not blank it.
    ...(stored.coverUrl !== null && { cover_url: stored.coverUrl }),
    width: stored.width,
    height: stored.height,
    duration_seconds: stored.durationSeconds,
    mime_type: stored.mimeType,
    size_bytes: stored.sizeBytes,
  };
}

/**
 * One result of a run that made several (inner#2037), as the task row keeps it once the run is billed: what it stored
 * and what it cost, or why it failed. Every delivery of a billed run is rebuilt from these. A result carries no cost of
 * its own when one node of a mini-tool takes the whole set (inner#2467, `isOneVersion`).
 */
export type StoredCell =
  | { index: number; status: "done"; output: PersistedOutput; credits?: number }
  | { index: number; status: "failed"; reason: string };

/**
 * The cells a task's stored result holds, if its run made several results.
 * @param result - The task's stored result.
 * @returns The cells in cell order, or undefined for a run of one result.
 */
export function cellsOf(result: unknown): StoredCell[] | undefined {
  const cells = typeof result === "object" && result !== null ? (result as { cells?: unknown }).cells : undefined;
  return Array.isArray(cells) ? (cells as StoredCell[]) : undefined;
}

/**
 * Whether a run's results are one version of its node, with one cost and one history row, as those of a mini-tool whose
 * one node takes every result are (inner#2467).
 * @param cells - The run's cells.
 * @returns True when no result carries a cost of its own.
 */
export function isOneVersion(cells: readonly StoredCell[]): boolean {
  return cells.every((cell) => cell.status === "done" && cell.credits === undefined);
}

/** What a node is told about one output, in the shape the event carries. */
export interface NodeOutputResult {
  content: string | undefined;
  coverUrl: string | undefined;
  width: number | null;
  height: number | null;
  duration: number | null;
  mimeType: string | null;
  size: number | null;
}

/**
 * What a node is told about one output.
 * @param output - The output, or undefined when the run made none for it.
 * @returns Its fields in the event's names.
 */
export function nodeResultOf(output: PersistedOutput | undefined): NodeOutputResult {
  return {
    content: output?.content ?? output?.url,
    coverUrl: output?.cover_url,
    // The paid result already holds what the container measured, and these
    // deliveries are the only ones the node will get for it.
    width: output?.width ?? null,
    height: output?.height ?? null,
    duration: output?.duration_seconds ?? null,
    mimeType: output?.mime_type ?? null,
    size: output?.size_bytes ?? null,
  };
}

/** A node a run made no output for, and why (inner#2082): its place in the run and the stored failure it settles with. */
export interface MissingOutput {
  index: number;
  reason: string;
}

/**
 * The nodes a run's stored result says it made no output for.
 * @param result - The task's stored result.
 * @returns Each such node's place and reason; empty when there is none.
 */
export function missingOf(result: unknown): MissingOutput[] {
  const missing = typeof result === "object" && result !== null ? (result as { missing?: unknown }).missing : undefined;
  return Array.isArray(missing) ? missing.filter((m): m is MissingOutput => typeof m?.index === "number" && typeof m?.reason === "string") : [];
}

/**
 * What each target node is told, read off the outputs this run produced.
 *
 * The two vocabularies meet here and nowhere else: an output names its fields
 * the way the transports and storage do, and a node's event names them the
 * way the document does. Three exits carry this — the redelivery of a paid
 * result, the Stage-4 publish, and the crash net's recovery — and each one
 * spelling the mapping out for itself is three places to edit when a field
 * joins, which is how this run's own two arrived.
 * @param nodeIds - The nodes this run writes to, in output order.
 * @param outputs - What it produced, one per node.
 * @param cells - Every result of a run that made several (inner#2037): its one node is told the first that
 *   succeeded and carries them all.
 * @param missing - The nodes the run made no output for, each failing with its own reason (inner#2082).
 * @returns One result per node, in the shape the event carries.
 */
export function nodeResultsFrom(
  nodeIds: readonly string[],
  outputs: readonly PersistedOutput[],
  cells?: readonly StoredCell[],
  missing: readonly MissingOutput[] = [],
): Array<NodeOutputResult & { nodeId: string; cells?: StoredCell[]; failure?: string }> {
  if (cells !== undefined) {
    const first = cells.find((cell) => cell.status === "done");
    return nodeIds.map((nodeId) => ({ nodeId, ...nodeResultOf(first?.output), cells: [...cells] }));
  }
  // The outputs fill the nodes in order around the ones the run left without one.
  let next = 0;
  return nodeIds.map((nodeId, i) => {
    const left = missing.find((m) => m.index === i);
    return left !== undefined ? { nodeId, ...nodeResultOf(undefined), failure: left.reason } : { nodeId, ...nodeResultOf(outputs[next++]) };
  });
}

/**
 * What a history row says about the run behind it.
 *
 * Three deliveries write these rows — a run finishing, a redelivery after the
 * provider already answered, and the net that picks up a crashed run — and
 * each is the only row its node gets. The model is the field that needs a
 * rule: a result carries the name only when the provider echoed one, and a
 * reading's answer is text and a finish reason, so the job's own model is
 * what a row would otherwise be missing.
 * @param run - Where each field comes from.
 * @param run.reportedModel - The model the stored result named, when it did.
 * @param run.jobModel - The model the job asked for.
 * @param run.credits - What this run was billed, in credits.
 * @param run.durationMs - How long the run took from its first start, in milliseconds.
 * @param run.params - What the run was given.
 * @param run.toolId - The mini-tool that made the result; the row is named by it.
 * @param run.billingPending - Whether the task still waits on its cost: `credits` is then what is known so far.
 * @returns The metadata, in the shape the history row holds.
 */
export function generationMetadata(run: {
  reportedModel: string | undefined;
  jobModel: string | undefined;
  credits: number | undefined;
  durationMs: number | undefined;
  params: Record<string, unknown> | undefined;
  toolId: string | undefined;
  billingPending?: boolean;
}): {
  model?: string;
  credits?: number;
  billing?: "pending";
  durationMs?: number;
  params?: Record<string, unknown>;
  toolId?: string;
} {
  return {
    model: run.reportedModel ?? run.jobModel,
    credits: run.credits,
    ...(run.billingPending === true && { billing: "pending" as const }),
    durationMs: run.durationMs,
    params: run.params,
    ...(run.toolId !== undefined && { toolId: run.toolId }),
  };
}
