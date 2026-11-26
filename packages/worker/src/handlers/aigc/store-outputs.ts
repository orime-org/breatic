// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Storing a model run's outputs through the ingest Worker (#1532 design 4.7): a link output in an `ft_` instance, the
 * bytes an upstream answered inline written into an upload grant and finished in an `up_` instance.
 *
 * Temporary: until breatic#1532 design 4.7 storage lands in the next step, which replaces this module, the call
 * throws and the task fails in Stage 2 with no charge.
 */

import type { StoredAsset } from "@breatic/domain";

/** What one output of a model run is stored as: the project and task that own it, and its type. */
export interface AigcOutputContext {
  projectId: string;
  actingUserId: string;
  /** Where the asset came from: a model run's output is always the AI's. */
  assetSource: "ai";
  generationTaskId: string;
  /** When the task runs out, in epoch milliseconds; the store is cut there. */
  deadlineAt: number;
  taskType: string;
  ext: string;
  contentType: string;
}

/** One output a model run answered: the bytes it gave inline, or an upstream's temporary link. */
export type AigcOutputSource = { kind: "bytes"; bytes: Blob } | { kind: "url"; url: string };

/**
 * Store one output of a model run and register it.
 * @param _source - The output's bytes or link.
 * @param _context - What it is stored as.
 * @returns The registered row.
 * @throws {Error} Always, until the next step implements the storage.
 */
export async function storeOutputsAtIngest(_source: AigcOutputSource, _context: AigcOutputContext): Promise<StoredAsset> {
  throw new Error("AIGC output storage via ft_/up_ is not implemented yet");
}
