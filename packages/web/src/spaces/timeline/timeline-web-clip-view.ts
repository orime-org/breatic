// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { TimelineExecution, TimelineExecutionStatus, TimelineWebAnimationClip } from '@breatic/shared';
import { webAnimationExecutionFailed } from '@breatic/shared/space-content';

import { timelineWebSourceOf } from '@web/data/yjs/timeline-arrangement';
import { requestTitle, type TitleTranslator } from '@web/spaces/web-animation/web-animation-title';

/**
 * What a web-animation copy on a track shows: its picture is ready, its execution is still running, its execution
 * ended without a result, or its reference is not resolved yet; with the request it came from and its status.
 */
export interface TimelineWebClipView {
  state: 'ready' | 'pending' | 'failed' | 'unresolved';
  /** The one title rule's name for it, once its reference is resolved. */
  title: string | null;
  /** The whole prompt or modification instruction. */
  request: string | null;
  /** For a modification, the request of the result it started from. */
  baseRequest: string | null;
  /** The execution that made it. */
  originExecutionId: string | null;
  status: TimelineExecutionStatus | null;
  phase: TimelineExecution['phase'];
  failureReason: string | null;
}

/**
 * What a web copy on a track shows, named by the one title rule from what made it (#1490 design §8.1).
 * @param clip - The copy.
 * @param web - The resolution of its references.
 * @param t - The translator.
 * @returns Its view.
 * @throws {never} Never.
 */
export function webClipView(clip: TimelineWebAnimationClip, web: Parameters<typeof timelineWebSourceOf>[0], t: TitleTranslator): TimelineWebClipView {
  const { operationId } = clip.contentBinding;
  const sourceId = timelineWebSourceOf(web, clip);
  const source = sourceId === null ? undefined : web.sources[sourceId];
  const execution = operationId === null ? undefined : web.executions[operationId];
  const origin = source ?? execution;
  const named = origin === undefined ? { title: null, request: null, baseRequest: null, originExecutionId: null }
    : { title: requestTitle(origin, t),
      request: origin.request, baseRequest: origin.base?.request ?? null, originExecutionId: origin.executionId };
  if (source !== undefined) return { state: 'ready', ...named, status: null, phase: null, failureReason: null };
  if (execution === undefined) return { state: 'unresolved', ...named, status: null, phase: null, failureReason: null };
  return {
    state: webAnimationExecutionFailed(execution.status) ? 'failed' : 'pending', ...named,
    status: execution.status, phase: execution.status === 'running' ? execution.phase : null, failureReason: execution.failureReason,
  };
}
