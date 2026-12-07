// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The picked piece of the canvas as "Add to agent" hands it over (#2218),
 * read fresh from the document at the press. The document is the open
 * canvas, or a throwaway one holding nodes pasted from the clipboard
 * (inner#1349), so both give the same card.
 *
 * The catalog tells each generating node what it would run right now. An
 * audio node with no voice picked runs the first voice of its model's list,
 * so a first voice that is not cached yet is asked for first, by the query
 * the audio panel uses, and the pick is read again once it is in.
 */

import type { QueryClient } from '@tanstack/react-query';
import type { ModelCatalog, Voice } from '@breatic/shared';

import type * as Y from 'yjs';

import { nodeDataMap, readEdges, readNodes } from '@web/data/yjs/canvas-space';
import { itemForPick } from '@web/spaces/canvas/attach-nodes';
import type { NodeReaders } from '@web/spaces/canvas/attach-nodes';
import { firstVoiceKey, withFirstVoices } from '@web/spaces/canvas/generate/first-voice-query';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import { attachToChat } from '@web/stores/attach-to-chat';

/**
 * How a pick reads what the node views do not carry: each node's stored data,
 * what it would run from the catalog, and its model's first voice from the
 * cache, asking for nothing. Shared by "Add to agent" and the open Space sent
 * with a chat message (inner#1413), so the two read a node the same way.
 * @param queryClient - Holds each model's first voice.
 * @param catalog - The model catalog, for what each node would run.
 * @param doc - The canvas document holding the nodes.
 * @returns The readers.
 * @throws {never} Never.
 */
export function pickReaders(
  queryClient: QueryClient,
  catalog: ModelCatalog,
  doc: Y.Doc,
): NodeReaders {
  return {
    dataOf: (id) => nodeDataMap(doc, id),
    catalog,
    firstVoiceOf: (model) => queryClient.getQueryData<Voice | null>(firstVoiceKey(model)),
  };
}

/**
 * The picked piece of the canvas as one item for the agent.
 * @param queryClient - Holds each model's first voice.
 * @param catalog - The model catalog, for what each node would run.
 * @param doc - The canvas document holding the picked nodes.
 * @param ids - The picked node ids; a group brings its members.
 * @param space - The canvas the nodes are on, when they are on one.
 * @param space.id - Its Space id.
 * @param space.name - Its name.
 * @returns The item, or null for nothing to hand over.
 * @throws {never} Never; a first voice that cannot be read is left out.
 */
export async function pickForAgent(
  queryClient: QueryClient,
  catalog: ModelCatalog,
  doc: Y.Doc,
  ids: readonly string[],
  space?: { id: string; name: string },
): Promise<ReturnType<typeof itemForPick>> {
  return withFirstVoices(queryClient, (firstVoiceOf) =>
    itemForPick({ nodes: readNodes(doc), edges: readEdges(doc) }, ids, { ...pickReaders(queryClient, catalog, doc), firstVoiceOf }, space));
}

/**
 * Hand the picked piece of the canvas to the chat. Attaching says its own
 * outcome above the chat box; only a catalog that cannot be read is left to
 * the caller to say.
 * @param queryClient - Holds the catalog and each model's first voice.
 * @param projectId - The project whose chat receives it.
 * @param doc - The canvas document holding the picked nodes.
 * @param ids - The picked node ids; a group brings its members.
 * @param space - The canvas the nodes are on; a pasted clipboard is on none.
 * @param space.id - Its Space id.
 * @param space.name - Its name.
 * @returns Whether the catalog was read.
 * @throws {never} Never.
 */
export async function handToAgent(
  queryClient: QueryClient,
  projectId: string,
  doc: Y.Doc,
  ids: readonly string[],
  space?: { id: string; name: string },
): Promise<boolean> {
  let catalog: ModelCatalog;
  try {
    catalog = await queryClient.ensureQueryData(modelCatalogQuery());
  } catch {
    return false;
  }
  const item = await pickForAgent(queryClient, catalog, doc, ids, space);
  await attachToChat(projectId, item ? [item] : []);
  return true;
}
