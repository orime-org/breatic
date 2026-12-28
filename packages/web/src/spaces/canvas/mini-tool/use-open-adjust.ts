// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { parseAdjustValue, type AdjustValue } from '@breatic/shared';
import { isModelTool, miniToolById } from '@breatic/shared/mini-tools';

import { useCanvasSession } from '@web/spaces/canvas/canvas-context';
import { miniToolOpenOn } from '@web/stores/canvas-session';

/**
 * The sliders of the adjust open on a node.
 * @param nodeId - The node.
 * @param source - Whether the picture's adjust or the video's is asked about.
 * @returns The sliders, or null while no such adjust is open there.
 */
export function useOpenAdjust(nodeId: string, source: 'image' | 'video'): AdjustValue | null {
  const draft = useCanvasSession(miniToolOpenOn(nodeId));
  const spec = draft === null ? undefined : miniToolById(draft.toolId);
  const param =
    spec === undefined || isModelTool(spec) || spec.source !== source ? undefined : spec.params.find((p) => p.kind === 'adjust');
  const raw = param === undefined ? undefined : draft?.params[param.key];
  return React.useMemo(() => (param === undefined ? null : parseAdjustValue(raw)), [param, raw]);
}

/**
 * Whether Compare is held in the adjust open on a node.
 * @param nodeId - The node.
 * @returns True while the node is to show its own picture.
 */
export function useComparing(nodeId: string): boolean {
  return useCanvasSession((s) => miniToolOpenOn(nodeId)(s)?.comparing === true);
}
