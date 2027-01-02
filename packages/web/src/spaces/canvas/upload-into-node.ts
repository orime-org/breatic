// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { t } from '@breatic/shared';
import { assetsApi, canvasApi } from '@web/data/api';
import { sendFileAndFinish } from '@web/data/upload/finish-upload';
import { hashFile } from '@web/data/upload/hash';
import type { NodeUploadTag } from '@web/data/upload/ingest-upload';
import type { UploadFailure } from '@web/data/upload/media-upload';
import { thisPress } from '@web/data/tier-limit/tier-limit-prompt';
import { isNodeLocked, setNodeExtractedText } from '@web/data/yjs/canvas-space';
import { docName } from '@web/data/yjs/manager';
import { checkAdd } from '@web/data/yjs/space-write';
import { withNames } from '@web/lib/slotted-text';
import { toast } from '@web/lib/toast';
import { checkFileAdmission, fileToNodeSpec, fillNodeFromFile, refusedFormatParams, type UploadNodeSpec } from '@web/spaces/canvas/canvas-upload';
import { fillActionOf } from '@web/spaces/canvas/node-activity';
import { evaluateNodeGate } from '@web/spaces/canvas/node-gate';
import { warnNodeGate } from '@web/spaces/canvas/node-gate-toast';
import { extractText } from '@web/spaces/canvas/text-extract';
import { resolveUploadFailure } from '@web/spaces/canvas/upload-failure';
import { stashRetryFile } from '@web/spaces/canvas/upload-retry-files';
import { useSpaceOperationsStore } from '@web/stores/space-operations';
import { useUploadMarksStore } from '@web/stores/upload-marks';

/** The node a file goes into. */
export interface UploadTarget {
  projectId: string;
  spaceId: string;
  nodeId: string;
}

/** What the picker, Retry, a tool export and a recording may add to a fill. */
export interface UploadIntoNodeOptions {
  /** The node's modality; the file's own kind when absent. */
  modality?: UploadNodeSpec['nodeType'];
  /** What a file made in the browser carries: its mini-tool, or the figures of a pose image. */
  tag?: NodeUploadTag;
  /** An upload mark the caller's press already began, which this fill ends. */
  continuing?: string;
  /**
   * Called when the upload ended with no file kept to send again: refused
   * before the server opened it, or refused for good after. The caller still
   * holding the file (a recording, inner#1697) offers it once more.
   */
  onUnkept?: () => void;
}

/**
 * Carry out what a failed upload into a node calls for (#237, #186 §3.7.3):
 * a failure the server was never told of is reported against its row and the
 * file kept for Retry, with nothing said, since the row under the node's
 * failed count is what the user reads; any other is said in a toast, and the
 * file kept only when sending it again can end differently.
 * @param target - The canvas the node is on.
 * @param outcome - How the upload ended.
 * @param file - The file.
 * @param tag - What the file carries (its mini-tool, or the figures of a pose image), which the Retry sends again.
 * @returns Whether the file is kept to send again.
 */
export function failUploadIntoNode(target: Pick<UploadTarget, 'projectId' | 'spaceId'>, outcome: UploadFailure, file: File, tag?: NodeUploadTag): boolean {
  const { projectId, spaceId } = target;
  const plan = resolveUploadFailure(outcome);
  if (plan.kind === 'reportToServer') {
    stashRetryFile(projectId, spaceId, plan.taskId, file, tag);
    void canvasApi.reportNodeTaskFailure(plan.taskId).catch((err: unknown) => {
      // The report is itself a request that can fail for the same reason, and
      // the row still has its budget to fall back on; the line is for devtools.
      console.warn('node task failure report rejected', plan.taskId, err);
    });
    return true;
  }
  toast[plan.severity](withNames(t, plan.toastKey, { filename: file.name, ...refusedFormatParams(file) }));
  if (plan.keepFileFor === undefined) return false;
  stashRetryFile(projectId, spaceId, plan.keepFileFor, file, tag);
  return true;
}

/**
 * Fill an existing canvas node from a file and wait until its bytes are on
 * their way; how the upload ends shows on the node.
 * @param target - The node.
 * @param file - The file.
 * @param options - Modality, what the file carries, a continuing mark and who hears of a file not kept.
 * @returns Once the bytes are on their way or the fill stopped.
 */
export function uploadIntoNode(target: UploadTarget, file: File, options: UploadIntoNodeOptions = {}): Promise<void> {
  return startUploadIntoNode(target, file, options) ?? Promise.resolve();
}

/**
 * Fill an existing canvas node from a file: the picker, the error-state
 * Retry and a 3D capture placed on a canvas all come here.
 *
 * The node's lock is read again now (a collaborator can lock it while a
 * picker is open), a Space that cannot take an add sends nothing, the node
 * shows the wait from here until the server answers, and the front-end
 * operation is registered before the first await so leaving cannot slip in.
 * @param target - The node.
 * @param file - The file.
 * @param options - Modality, what the file carries, a continuing mark and who hears of a file not kept.
 * @returns The send the leave guard waits on, ending when the bytes are on their way or the fill stopped; undefined when it never started.
 */
export function startUploadIntoNode(target: UploadTarget, file: File, options: UploadIntoNodeOptions = {}): Promise<void> | undefined {
  const { projectId, spaceId, nodeId } = target;
  const { tag, continuing, onUnkept } = options;
  // Taken before anything waits: several files filled by one press share it.
  const press = thisPress();
  const modality = options.modality ?? fileToNodeSpec(file).nodeType;
  const marks = useUploadMarksStore.getState();
  const gateBlock = evaluateNodeGate({ locked: isNodeLocked(projectId, spaceId, nodeId) });
  if (gateBlock) {
    warnNodeGate(t(gateBlock.toastKey));
    if (continuing !== undefined) marks.answer(spaceId, nodeId, continuing);
    return undefined;
  }
  const added = checkAdd(docName.canvasSpace(projectId, spaceId));
  if (!added.ok) {
    if (continuing !== undefined) marks.fail(spaceId, nodeId, continuing, { key: 'spaces.sizeCap.reason' });
    return undefined;
  }
  const markOp = continuing ?? marks.begin(spaceId, nodeId, fillActionOf(fileToNodeSpec(file)));
  const work = (async (): Promise<void> => {
    let maxBytes = Infinity;
    try {
      maxBytes = (await assetsApi.fetchUploadConfig()).maxUploadBytes;
    } catch {
      // The server's 413 remains the authoritative gate.
    }
    const rejection = checkFileAdmission(file, maxBytes);
    if (rejection !== null) {
      useUploadMarksStore.getState().fail(spaceId, nodeId, markOp, {
        key: `canvas.upload.${rejection}`,
        params: { filename: file.name, ...refusedFormatParams(file) },
      });
      onUnkept?.();
      return;
    }
    await fillNodeFromFile(nodeId, file, modality, projectId, {
      getUploadConfig: assetsApi.fetchUploadConfig,
      hashFile,
      requestTicket: assetsApi.requestUploadTicket,
      sendToIngest: sendFileAndFinish,
      spaceId,
      markOp,
      press,
      ...(tag !== undefined && { tag }),
      ...(onUnkept !== undefined && { onRefused: onUnkept }),
      extractText,
      // Only the text path reaches this: it reads the content here, so there
      // is nobody else to write it. A media node's content arrives from the
      // server through Yjs.
      setContent: (id, content) => setNodeExtractedText(projectId, spaceId, id, content, false),
      onUploadFailure: (outcome, f) => {
        if (!failUploadIntoNode(target, outcome, f, tag)) onUnkept?.();
      },
    });
  })();
  const ops = useSpaceOperationsStore.getState();
  ops.register(spaceId, nodeId);
  void work.finally(() => ops.unregister(spaceId, nodeId));
  return work;
}
