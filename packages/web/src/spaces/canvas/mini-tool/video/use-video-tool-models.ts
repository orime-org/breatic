// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The facts a video tool panel reads beyond its draft (inner#1306): the quote debounce, the output cap, the erase and
 * expand limits from `GET /canvas/limits`, and for lip-sync the offered models joined to their catalog entries with the
 * tracking range and caps (inner#2047 §13.3).
 */
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { VideoToolId } from '@breatic/shared/mini-tools';
import { canvasLimitsQuery, type CanvasEraseLimits, type CanvasExpandLimits } from '@web/data/api/canvas';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import type { LipSyncChoices } from '@web/spaces/canvas/mini-tool/video/VideoToolControls';

/** What the panel reads of its tool's limits. */
export interface VideoToolModels {
  /** How long the priced inputs hold still before the panel asks for a quote (config `quote_debounce_ms`). */
  quoteDebounceMs: number;
  /** The most outputs one run of this tool creates (config `executions[tool].max_outputs`), absent while unknown. */
  maxOutputs?: number;
  /** The erase model input's limits, absent while unknown or where none is offered. */
  erase?: CanvasEraseLimits;
  /** The expand limits, absent while unknown or where none is offered. */
  expand?: CanvasExpandLimits;
  /** The lip-sync models the catalog serves, in the limits' order, and the tracking range and caps; absent while unknown. */
  lipSync?: LipSyncChoices;
}

/**
 * Read the limits for an open video tool.
 * @param args - The panel.
 * @param args.toolId - The tool.
 * @returns The facts.
 * @throws {never} Never.
 */
export function useVideoToolModels(args: { toolId: VideoToolId }): VideoToolModels {
  const { toolId } = args;
  const lipSyncTool = toolId === 'video.lip-sync';
  const limits = useQuery({ ...canvasLimitsQuery(), enabled: lipSyncTool || toolId === 'video.split' || toolId === 'video.erase' || toolId === 'video.expand' }).data;
  const catalog = useQuery({ ...modelCatalogQuery(), enabled: lipSyncTool }).data;
  const offered = limits?.lipSync;
  // The offered models in the limits' order, each joined to its catalog entry; one the catalog does not serve is left out.
  const lipSync = React.useMemo((): LipSyncChoices | undefined => {
    if (!lipSyncTool || offered == null || catalog === undefined) return undefined;
    return { ...offered, models: offered.models.flatMap((model) => {
      const entry = catalog.video.find((candidate) => candidate.name === model.name);
      return entry === undefined ? [] : [{ ...entry, ...model }];
    }) };
  }, [lipSyncTool, offered, catalog]);
  return { quoteDebounceMs: limits?.quoteDebounceMs ?? 0, ...(limits?.maxOutputs?.[toolId] === undefined ? {} : { maxOutputs: limits.maxOutputs[toolId] }),
    ...(toolId === 'video.erase' && limits?.erase != null ? { erase: limits.erase } : {}), ...(toolId === 'video.expand' && limits?.expand != null ? { expand: limits.expand } : {}),
    ...(lipSync === undefined ? {} : { lipSync }) };
}
