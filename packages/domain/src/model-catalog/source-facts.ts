// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the asset ledger measured of the files a run sends, for the limits a model sets on them (inner#2134).
 */

import { getStorageAdapter } from "@breatic/core";
import type { MediaFacts } from "@breatic/shared";

import { findLiveByStorageKey } from "@domain/asset/asset.repo.js";

/** One file as the ledger measured it, and its length in seconds where it has one. */
export interface SourceFacts extends MediaFacts {
  readonly duration: number | null;
}

/**
 * What the ledger measured of every file of ours a run's params name, whichever studio registered it: a node pasted
 * from another studio keeps the address, and rows under one address describe the same bytes.
 * @param params - The run's params.
 * @returns The facts by address; an address that is not ours, or that no live asset is stored under, is left out.
 * @throws {Error} When the ledger or the storage configuration cannot be read.
 */
export async function sourceFactsOf(params: Readonly<Record<string, unknown>>): Promise<Record<string, SourceFacts>> {
  const urls = new Set(Object.values(params).flat().filter((value): value is string => typeof value === "string" && /^https?:\/\//.test(value)));
  if (urls.size === 0) return {};
  const storage = await getStorageAdapter();
  const found = await Promise.all([...urls].map(async (url): Promise<[string, SourceFacts][]> => {
    const key = storage.keyFromUrl(url);
    const asset = key === null ? null : await findLiveByStorageKey(key);
    return asset === null ? [] : [[url, { width: asset.width, height: asset.height, bytes: asset.sizeBytes, mimeType: asset.mimeType, duration: asset.durationSeconds }]];
  }));
  return Object.fromEntries(found.flat());
}
