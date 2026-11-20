// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Publishing a node's task counts back to the canvas.
 *
 * Only collab may write canvas Yjs state, so every backend that moves a task
 * says so through a `node-task-counts` event on the cross-service stream,
 * which collab consumes and applies.
 *
 * Two backends send them. The worker announces a finished generation; the
 * server announces a finished upload once the ingest Worker reports the bytes
 * landed. They carry the same shape because they are the same statement about
 * a node — which is why this lives here rather than in either service.
 */

import { publishNodeEvent, type getStreamRedis } from "@breatic/core";
import type { FocusImage, NodeTaskCounts, NodeTaskResult } from "@breatic/shared";

/**
 * Publish a node's four task counts (#186, design §3.4).
 *
 * One event covers every state change, because the canvas document holds
 * only the four numbers. Which task moved is not on the wire, so nothing
 * here can be applied to the wrong row and there is no gen to check: a
 * number is either the current one or an older one, and the next state
 * change on that node replaces it outright.
 * @param streamRedis - Redis client for the stream DB.
 * @param docName - Canvas doc the node lives in.
 * @param nodeId - The node these counts belong to.
 * @param counts - All four, freshly counted from `node_tasks`.
 * @param result - The content fields, on the transition into `done` and
 *   on no other. Required rather than optional, and it is the one caller-side
 *   distinction that matters: an event carrying content is the only way that
 *   content reaches the node, so losing it has to fail whoever sent it and let
 *   the retry happen. An event carrying only the four numbers is a courtesy to
 *   other viewers, and failing a request over one throws away an answer
 *   already in hand. Having to name this parameter is what keeps the second
 *   kind from being written against this function by accident; the server
 *   sends those through `publishCountsQuietly`, which logs and carries on.
 */
export async function emitNodeTaskCounts(
  streamRedis: ReturnType<typeof getStreamRedis>,
  docName: string,
  nodeId: string,
  counts: NodeTaskCounts,
  result: NodeTaskResult | undefined,
): Promise<void> {
  await publishNodeEvent(streamRedis, {
    type: "node-task-counts",
    docName,
    nodeId,
    counts,
    ...(result !== undefined && { result }),
  });
}

/**
 * Publish a registered focus crop for collab to append to its node's pool
 * (breatic#1532 design 4.6a). The append is keyed by the crop's id, so a
 * repeated event lands nothing new; a failure throws so the caller's own retry
 * sends it again.
 * @param streamRedis - Redis client for the stream DB.
 * @param docName - Canvas doc the node lives in.
 * @param nodeId - The node whose pool the crop lands in.
 * @param image - The crop, pointing at the registered row's address.
 * @throws {Error} When the stream rejects the event.
 */
export async function emitNodeFocusImage(
  streamRedis: ReturnType<typeof getStreamRedis>,
  docName: string,
  nodeId: string,
  image: FocusImage,
): Promise<void> {
  await publishNodeEvent(streamRedis, { type: "node-focus-image", docName, nodeId, image });
}
