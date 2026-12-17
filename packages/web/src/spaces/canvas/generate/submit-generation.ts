// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Send one Generate press, once (inner#1490).
 *
 * The three Generate panels (image, video, audio) submit the same way: one
 * press per node, held in the run-once registry so it outlives the panel,
 * re-sent with its key until the server answers for good. The answer closes
 * the Generate panel open on that node, whichever opening it is.
 */

import { t, type TaskCreateInput } from '@breatic/shared';

import type { KeyPlan } from '@web/data/api/byok';
import { canvasApi } from '@web/data/api/canvas';
import { toast } from '@web/lib/toast';
import { canvasSessions, type CanvasSessionState } from '@web/stores/canvas-session';
import { getRunning, runOnce, spaceTaskIntent, useRunning } from '@web/stores/task-actions-in-flight';
import { useUploadMarksStore } from '@web/stores/upload-marks';
import { executeFailureMessage } from '@web/spaces/canvas/generate/execute-error-message';
import { relaxedRefusedHere } from '@web/spaces/canvas/generate/gateway-params';

/** The three Generate panels. */
type GeneratePanelKind = Extract<
  NonNullable<CanvasSessionState['panelKind']>,
  'generate' | 'generateVideo' | 'generateAudio'
>;

/**
 * The run-once intent of a Generate press on one node.
 * @param spaceId - The Space the node lives in.
 * @param nodeId - The node.
 * @returns The intent id.
 */
function generateIntent(spaceId: string, nodeId: string): string {
  return spaceTaskIntent('generate', spaceId, nodeId);
}

/**
 * Whether a Generate press on this node is still waiting, outside React.
 * @param spaceId - The Space the node lives in.
 * @param nodeId - The node.
 * @returns True while it waits.
 */
export function isGenerating(spaceId: string, nodeId: string): boolean {
  return getRunning(generateIntent(spaceId, nodeId)) !== undefined;
}

/**
 * Whether a Generate press on this node is still waiting; the execute button
 * reads it.
 * @param spaceId - The Space the node lives in.
 * @param nodeId - The node.
 * @returns True while it waits.
 */
export function useGenerating(spaceId: string, nodeId: string): boolean {
  return useRunning(generateIntent(spaceId, nodeId)) !== undefined;
}

/**
 * Send a Generate press.
 * @param opts - The press.
 * @param opts.spaceId - The Space the node lives in.
 * @param opts.nodeId - The node.
 * @param opts.panelKind - Which Generate panel the press came from.
 * @param opts.buildPayload - Builds the request body at the press.
 * @param opts.keyPlan - The Project's key plan as the panel read it; a run asking relaxed moderation from mainland China
 *   is stopped here (inner#2429). Required, so a panel that sends relaxed moderation cannot leave it out; one whose
 *   request never carries it passes undefined.
 */
export function submitGeneration(opts: {
  spaceId: string;
  nodeId: string;
  panelKind: GeneratePanelKind;
  buildPayload: () => TaskCreateInput;
  keyPlan: KeyPlan | undefined;
}): void {
  void runOnce(generateIntent(opts.spaceId, opts.nodeId), {
    scope: 'generate',
    prepare: () => {
      const body = opts.buildPayload();
      if (!relaxedRefusedHere(body.params ?? {}, opts.keyPlan)) return body;
      toast.warning(t('canvas.task.failure.relaxed_moderation_region'));
      return null;
    },
    // Once the server takes it, a failure line an earlier upload or tool left
    // on the node goes; the generation shows its progress in the task count.
    send: async (key, body: TaskCreateInput) => {
      await canvasApi.createTask(body, key);
      useUploadMarksStore.getState().clearFailed(opts.spaceId, opts.nodeId);
    },
    // The Space's session as it is now: its tab may have been closed and
    // opened again since the press.
    onDone: () => {
      canvasSessions.peek(opts.spaceId)?.getState().closePanelOn(opts.nodeId, opts.panelKind);
      return undefined;
    },
    // Unconditional: a press that failed after the user closed the panel
    // still explains itself.
    onFailure: async (err) => {
      toast.error(await executeFailureMessage(err, t));
    },
  });
}
