// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the registration behind a material address says (inner#1315).
 *
 * An agent's proposal hands the user's material over by address. Whether an
 * address is ours, belongs to this studio and is still live, and what numbers
 * a node holding it lands with, are all answered by the ledger row registered
 * under the key that address names.
 */

import { getStorageAdapter } from "@breatic/core";
import type { NodeMediaFields, StudioAssetEntity } from "@breatic/shared";
import { findByStorageKeys, findCoverUrlOf, findLiveByKeyInStudio } from "@domain/asset/asset.repo.js";

/** What the registration behind one material address says. */
export interface MaterialFacts {
  /** What the ledger judged the stored bytes to be. */
  kind: StudioAssetEntity["kind"];
  /** The numbers a node holding it lands with. */
  media: NodeMediaFields;
}

/**
 * The registration behind each material address. An address with no entry is
 * not in our storage at all; one marked `"missing"` is in our storage but has
 * no live registration in this studio, which is what a mistyped copy of a
 * real address looks like.
 */
export type MaterialTable = ReadonlyMap<string, MaterialFacts | "missing">;

/**
 * Read the registration behind each address, for one studio.
 *
 * An address that is not ours is left out without asking the ledger; one whose
 * key has no live row in this studio is marked missing. A video carries its cover,
 * the way an upload settles one onto its node.
 * @param studioId - The studio the material must belong to.
 * @param urls - The addresses a proposal names.
 * @returns What each address that is this studio's holds.
 * @throws {unknown} When the ledger or the storage configuration cannot be read.
 */
export async function materialFacts(studioId: string, urls: readonly string[]): Promise<MaterialTable> {
  const storage = await getStorageAdapter();
  const table = new Map<string, MaterialFacts | "missing">();
  for (const url of new Set(urls)) {
    const key = storage.keyFromUrl(url);
    if (key === null) continue;
    const row = await findLiveByKeyInStudio(studioId, key);
    if (row === null) {
      table.set(url, "missing");
      continue;
    }
    table.set(url, { kind: row.kind, media: mediaOf(row, await findCoverUrlOf(row)) });
  }
  return table;
}

/**
 * The media fields the ledger holds now for each address, whichever Studio
 * registered it. A record written earlier may lack what a late read has found
 * since (inner#2379), so whoever hands such a record on reads this first.
 * @param urls - The addresses.
 * @returns The fields by address; one that is not ours, or has no live row, is left out.
 * @throws {unknown} When the ledger or the storage configuration cannot be read.
 */
export async function ledgerMedia(urls: readonly string[]): Promise<ReadonlyMap<string, NodeMediaFields>> {
  const storage = await getStorageAdapter();
  const keys = new Map(urls.flatMap((url) => {
    const key = storage.keyFromUrl(url);
    return key === null ? [] : [[url, key] as const];
  }));
  const rows = await findByStorageKeys([...keys.values()]);
  return new Map([...keys].flatMap(([url, key]) => {
    const row = rows.get(key);
    return row === undefined ? [] : [[url, mediaOf(row.asset, row.cover?.fileUrl ?? null)] as const];
  }));
}

/**
 * A row's media fields as a node keeps them.
 * @param row - The row.
 * @param coverUrl - Its cover's address, null when it has none.
 * @returns The fields.
 */
function mediaOf(row: StudioAssetEntity, coverUrl: string | null): NodeMediaFields {
  return { coverUrl, width: row.width, height: row.height, duration: row.durationSeconds, mimeType: row.mimeType, size: row.sizeBytes };
}
