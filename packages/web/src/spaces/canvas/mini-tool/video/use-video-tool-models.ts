// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The facts a video tool panel reads beyond its draft (inner#1306): the quote debounce, the output cap, the erase,
 * expand and segment retake (inner#2262) limits from `GET /canvas/limits`, and for lip-sync the configured model's and the tracking ranges and the caps
 * (inner#2047, inner#2403).
 */
import { useQuery } from '@tanstack/react-query';
import type { VideoToolId } from '@breatic/shared/mini-tools';
import { canvasLimitsQuery, type CanvasEraseLimits, type CanvasExpandLimits, type CanvasLipSyncLimits, type CanvasRetakeLimits } from '@web/data/api/canvas';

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
  /** The segment retake's limits, absent while unknown or where none is offered. */
  retake?: CanvasRetakeLimits;
  /** The lip-sync model's and the tracking ranges and the caps; absent while unknown or where none is offered. */
  lipSync?: CanvasLipSyncLimits;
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
  const limits = useQuery({ ...canvasLimitsQuery(), enabled: lipSyncTool || toolId === 'video.split' || toolId === 'video.erase' || toolId === 'video.expand' || toolId === 'video.retake' }).data;
  const lipSync: CanvasLipSyncLimits | undefined = lipSyncTool && limits?.lipSync != null ? limits.lipSync : undefined;
  return { quoteDebounceMs: limits?.quoteDebounceMs ?? 0, ...(limits?.maxOutputs?.[toolId] === undefined ? {} : { maxOutputs: limits.maxOutputs[toolId] }),
    ...(toolId === 'video.erase' && limits?.erase != null ? { erase: limits.erase } : {}), ...(toolId === 'video.expand' && limits?.expand != null ? { expand: limits.expand } : {}),
    ...(toolId === 'video.retake' && limits?.retake != null ? { retake: limits.retake } : {}), ...(lipSync === undefined ? {} : { lipSync }) };
}
