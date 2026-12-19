// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The facts a fresh segment retake is checked against and freezes (inner#2262 design §4): what its model takes, the span's
 * stills and the plain-text prompt. Each refusal is a 400 whose message tells the user why.
 */
import { AppError, type MiniToolsConfig } from "@breatic/core";
import { extractPromptText, t, type VideoPresentationVersion } from "@breatic/shared";
import { retakeRangeCheck, type RetakeLimits, type RetakePlan, type RetakeRange } from "@breatic/shared/mini-tools";
import { findCatalogEntry } from "@domain/model-catalog/model-catalog.js";

/** The retake execution's configured model. */
export type RetakeModel = NonNullable<MiniToolsConfig["executions"]["video.retake"]>["model"];

/**
 * What the configured model takes: its clip seconds from its own catalog `duration`, the still's shape from the tool's
 * configuration.
 * @param model - The retake execution's model.
 * @returns The limits, or null when the catalog does not have the model or states no clip seconds, so no retake is offered.
 * @throws {Error} When the catalog cannot be read.
 */
export function retakeLimits(model: RetakeModel): RetakeLimits | null {
  const duration = findCatalogEntry(model.name)?.params.duration;
  if (duration?.min === undefined || duration.max === undefined) return null;
  return { minSeconds: duration.min, maxSeconds: duration.max, defaultSeconds: typeof duration.default === "number" ? duration.default : duration.min,
    minAspect: model.min_aspect, maxAspect: model.max_aspect };
}

/**
 * The plan of a span, refused as the panel refuses it (`retakeRangeCheck`).
 * @param display - The selected version's display grid.
 * @param range - The span.
 * @param limits - The model's limits.
 * @returns The plan.
 * @throws {AppError} `retakeAspect`, `retakeTooShort` or `retakeRange` when the check refuses it.
 */
export function retakePlan(display: VideoPresentationVersion["display"], range: RetakeRange, limits: RetakeLimits): RetakePlan {
  const checked = retakeRangeCheck(display, range, limits);
  if (checked.refusal === null) return checked;
  if (checked.refusal === "aspect") throw new AppError(400, t("server.mini_tool.retakeAspect", { min: limits.minAspect, max: limits.maxAspect }));
  if (checked.refusal === "short") throw new AppError(400, t("server.mini_tool.retakeTooShort", { min: limits.minSeconds }));
  throw new AppError(400, t("server.mini_tool.retakeRange", { min: limits.minSeconds, max: limits.maxSeconds }));
}

/**
 * The prompt a retake sends, as plain text.
 * @param prompt - The draft's prompt.
 * @returns The text.
 * @throws {AppError} `retakePromptMissing` when nothing is left of it.
 */
export function retakePrompt(prompt: string): string {
  const text = extractPromptText(prompt).trim();
  if (text === "") throw new AppError(400, t("server.mini_tool.retakePromptMissing"));
  return text;
}
