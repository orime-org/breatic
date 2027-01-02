// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { z } from "zod";

import type { ModelAudioSpec } from "@shared/upload/model-audio-types.js";

/** The MP3 copies the ingest Worker makes. */
export const modelAudioSpecSchema = z.object({
  version: z.literal(1),
  kbps: z.number().int().min(64).max(320),
});

/**
 * Where the MP3 copy of a stored audio is kept.
 * @param sourceKey - The audio's registered storage key.
 * @param spec - The copy.
 * @returns The copy's key.
 * @throws {never} Never.
 */
export function modelAudioKeyFor(sourceKey: string, spec: ModelAudioSpec): string {
  return `${sourceKey}.model-v${spec.version}-${spec.kbps}k.mp3`;
}
