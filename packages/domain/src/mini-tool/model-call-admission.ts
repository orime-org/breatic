// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The admission of a video mini-tool's model calls (inner#1306 execution design §11.5, inner#2048 §12.4): a call our keys
 * pay runs on the upstream its model was measured on, one the payer's key pays on the payer's route; either is frozen
 * into the plan. Before anything is held or queued, each planned call must be one an upstream here can serve on those
 * keys and takes, and is priced on that route.
 */

import { AppError, ValidationError, getMiniToolsConfig } from "@breatic/core";
import type { Route } from "@breatic/provider";
import { inputRefusalText, t } from "@breatic/shared";
import type { EstimateInput } from "@breatic/shared/pricing";
import { estimateModelCredits, findCatalogEntry, inputRefusalFor, MIN_TASK_CREDIT_COST, servability } from "@domain/model-catalog/model-catalog.js";
import { provider } from "@domain/provider/instance.js";
import type { ResolvedKeys } from "@domain/provider/provider-keys.js";
import { accountKeys } from "@domain/provider/run-keys.js";

/** The route a video mini-tool model call takes, frozen into its run's plan at admission. */
export interface MiniToolModelRoute { mode: "upstream"; upstream: string }

/**
 * The route a run's model calls take on its keys: the payer's chosen upstream while the payer's key pays (a media key
 * always names one), the measured upstream (`miniToolModelRoute`) otherwise.
 * @param keys - The run's keys.
 * @param keys.media - The media's keys.
 * @returns The route.
 * @throws {Error} When `config/mini-tools.yaml` cannot be read.
 */
export function miniToolRunRoute(keys: { media: ResolvedKeys }): MiniToolModelRoute {
  const { keyId, route } = keys.media;
  return keyId !== null && route.mode === "upstream" ? { mode: "upstream", upstream: route.upstream } : miniToolModelRoute();
}

/**
 * The route every video mini-tool model call on our keys takes now: the configured upstream the tools' models and recipes were
 * measured on (`model_upstream` in `config/mini-tools.yaml`).
 * @returns The route.
 * @throws {Error} When `config/mini-tools.yaml` cannot be read.
 */
export function miniToolModelRoute(): MiniToolModelRoute {
  return { mode: "upstream", upstream: getMiniToolsConfig().model_upstream } satisfies Route;
}

/**
 * Admit one planned model call and price it on the run's keys: refused when no upstream here with a key of that set
 * serves it on the run's route (a 503 only when neither the deployment nor the payer has one), or when the upstream
 * does not take it (a vendor limit such as a length in seconds).
 * @param model - The catalog model.
 * @param input - The call, as it is priced.
 * @param keys - The run's keys, resolved once at its preparation.
 * @param keys.media - The media's keys.
 * @returns Its credits as the catalog estimates them; the floor every unpriced run holds when nothing prices it.
 * @throws {AppError} 503 when the model is not in the catalog or not configured on these keys; 400 when the upstream
 *   refuses the call.
 * @throws {ValidationError} When the route names an upstream the model is not bound on.
 */
export async function admitModelCall(model: string, input: EstimateInput, keys: { media: ResolvedKeys }): Promise<number> {
  const entry = findCatalogEntry(model);
  if (entry === undefined) throw new AppError(503, t("server.mini_tool.unavailable"));
  const name = entry.display_name ?? entry.name;
  const route = miniToolRunRoute(keys);
  const held = accountKeys(keys.media);
  const served = servability(model, route, held);
  if (!served.servable) {
    if (served.reason === "unbound") throw new ValidationError(t("server.model.upstream_not_bound", { model: name, upstream: served.upstream }));
    throw new AppError(503, t("server.model.not_configured", { model: name, envVars: served.envVars.join(", ") }));
  }
  const refusal = await inputRefusalFor(model, input, route, held);
  // A vendor limit is refused as the tools' own range checks are (a 400 the panel shows), before anything is priced.
  if (refusal !== null) throw new AppError(400, inputRefusalText(refusal, name, { by: "tool" }));
  const estimate = await estimateModelCredits(model, input, route, held);
  // A servable call no upstream prices here (the gateway before it publishes the model's price) holds the floor every
  // unpriced run holds (inner#2339).
  return estimate === undefined ? MIN_TASK_CREDIT_COST : estimate.credits;
}

/**
 * The seconds a model's vendor takes per call (inner#1306 execution design §11.5): written once, as the `seconds` limits
 * of its provider rejects, and read from there by the panel limits, admission and the product guide.
 * @param model - The catalog model.
 * @returns The shortest length (0 when no reject states one) and the longest (null when none states one).
 * @throws {Error} When provider is not initialised.
 */
export function modelSecondsRange(model: string): { minSeconds: number; maxSeconds: number | null } {
  let minSeconds = 0;
  let maxSeconds: number | null = null;
  for (const limit of provider().inputLimits(model)) {
    if (limit.measure !== "seconds") continue;
    if (limit.min !== undefined) minSeconds = Math.max(minSeconds, limit.min);
    if (limit.max !== undefined) maxSeconds = maxSeconds === null ? limit.max : Math.min(maxSeconds, limit.max);
  }
  return { minSeconds, maxSeconds };
}
