// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { outputCountsFor } from "@breatic/shared";

/** The part of a model entry this check reads. */
interface RunShapeCandidate {
  name: string;
  outputs_per_run?: unknown;
  prompt_label?: unknown;
}

/**
 * Assert that every model in one modality states how many results a request makes, and what its prompt box is named,
 * in a shape both the server and the browser read the same way (inner#2370): the browser parses the catalog it is
 * served and drops a malformed value, while the server reads the yaml as written.
 * @param modality - The modality being loaded, named in the error.
 * @param models - The models parsed out of that modality's yaml files.
 * @throws {Error} when a model gives a count no result count is a multiple of, or a box name that is no plain key.
 */
export function assertRunShape(modality: string, models: readonly RunShapeCandidate[]): void {
  const offenders = models.flatMap((m) => {
    const perRun = m.outputs_per_run;
    const badCount = perRun !== undefined && (typeof perRun !== "number" || !Number.isInteger(perRun) || perRun < 1 || outputCountsFor(perRun).counts.length === 0);
    const label = m.prompt_label;
    const badLabel = label !== undefined && (typeof label !== "string" || !/^[A-Za-z]+$/.test(label));
    return badCount || badLabel ? [m.name] : [];
  });
  if (offenders.length === 0) return;
  throw new Error(
    `config/models/${modality}: outputs_per_run is a whole number the result counts are multiples of, and prompt_label ` +
      `a key under canvas.generatePanel.promptLabel; not so on: ${offenders.join(", ")}`,
  );
}
