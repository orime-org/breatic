// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a run of a model this deployment cannot serve, or no upstream of it takes, is refused with (inner#1743, #1521):
 * the sentence the user reads, naming what is missing or the limit broken.
 */

import { AppError, ValidationError } from "@breatic/core";
import { inputRefusalText, t, type InputRefusalShape, type RefusalShown } from "@breatic/shared";
import type { Servability } from "@domain/model-catalog/model-catalog.js";

/**
 * The refusal of a model that cannot be served on its route.
 * @param served - Why it cannot.
 * @param displayName - What the user knows the model as.
 * @returns A 422 naming the upstream the route is not bound to, or a 503 naming the variables it reads.
 */
export function unservableError(served: Exclude<Servability, { servable: true }>, displayName: string): AppError {
  if (served.reason === "unbound") {
    return new ValidationError(t("server.model.upstream_not_bound", { model: displayName, upstream: served.upstream }));
  }
  return new AppError(503, t("server.model.not_configured", { model: displayName, envVars: served.envVars.join(", ") }));
}

/**
 * The refusal of a run no upstream takes, naming the limit it broke.
 * @param refusal - What the upstreams said.
 * @param displayName - What the user knows the model as.
 * @param by - The tool, or the way picked in it, the run is of; left out where the user picked the model.
 * @returns The 422.
 */
export function inputRefusalError(refusal: InputRefusalShape, displayName: string, by?: RefusalShown["by"]): ValidationError {
  return new ValidationError(inputRefusalText(refusal, displayName, { by }));
}
