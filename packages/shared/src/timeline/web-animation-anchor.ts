// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A Motion annotation's anchor, on its own so the main entry's annotation
 * request schema can read it without the Timeline schemas `web-animation.ts`
 * is built from (see the package rules on subpath entries).
 */

import { z } from "zod";

/** Where a Motion annotation points: a time in a result, and optionally a point on its frame as fractions. */
export const WebAnimationAnchorSchema = z.object({
  executionId: z.uuid(),
  timeSeconds: z.number().finite().min(0),
  point: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).strict().nullable(),
}).strict();

/** A Motion annotation's anchor. */
export type WebAnimationAnchor = z.infer<typeof WebAnimationAnchorSchema>;
