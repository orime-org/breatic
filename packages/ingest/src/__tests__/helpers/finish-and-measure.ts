// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Finishing and measuring one object as an up_ or ft_ instance does: its
 * `finish` step, then its `measure` step (inner#2379).
 */

import type { PlatformEnv } from "@ingest/platform/types.js";
import { finishUpload, type FinishOutcome } from "@ingest/stored-finish.js";
import { measureStep } from "@ingest/workflows/steps.js";
import { FakeStep } from "../../workflows/__tests__/helpers/fake-step.js";

/**
 * Finish one object and read its media.
 * @param env - The bindings.
 * @param upload - What was written, and where its cover goes. Without a
 *   deadline it is only finished.
 * @returns How the finish ended, with what the media read answered.
 */
export async function finishAndMeasure(
  env: PlatformEnv,
  upload: Parameters<typeof finishUpload>[1] & { coverKey?: string },
): Promise<FinishOutcome> {
  const outcome = await finishUpload(env, upload);
  if (!outcome.ok || upload.deadlineAt === null) return outcome;
  const measurements = await measureStep(new FakeStep() as never, env as never, {
    report: { ...outcome.measurements, storageKey: upload.storageKey },
    deadlineAt: upload.deadlineAt,
    ...(upload.coverKey !== undefined && { coverKey: upload.coverKey }),
  });
  return { ok: true, measurements };
}
