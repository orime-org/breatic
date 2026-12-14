// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The asset behind a source url a run reads. */

import { getStorageAdapter } from "@breatic/core";
import { assetRepo } from "@breatic/domain";

/**
 * The asset behind one of our storage urls, whichever studio registered it (a node pasted from another studio keeps
 * the url): its sha256 and its length.
 * @param url - A source url.
 * @returns Its hash and length, or null for a url that is not ours or that no live asset is stored under.
 */
export async function sourceOf(url: string): Promise<{ sha256: string; durationSeconds: number | null } | null> {
  const key = (await getStorageAdapter()).keyFromUrl(url);
  const asset = key === null ? null : await assetRepo.findLiveByStorageKey(key);
  return asset === null ? null : { sha256: asset.contentHash, durationSeconds: asset.durationSeconds };
}
