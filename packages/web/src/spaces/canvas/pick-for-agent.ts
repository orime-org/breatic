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
import type { ModelCatalog } from '@breatic/shared';

import type * as Y from 'yjs';

import { nodeDataMap, readEdges, readNodes } from '@web/data/yjs/canvas-space';
import { itemForPick } from '@web/spaces/canvas/attach-nodes';
import type { KeyPlan } from '@web/data/api/byok';
import { keyPlanKey } from '@web/features/byok/byok-query';
import type { NodeReaders } from '@web/spaces/canvas/attach-nodes';
import { withFirstVoices } from '@web/spaces/canvas/generate/first-voice-query';
import type { FirstVoiceOf } from '@web/spaces/canvas/generate/node-task-request';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import { attachToChat } from '@web/stores/attach-to-chat';

/**
 * How a pick reads what the node views do not carry: each node's stored data,
 * what it would run from the catalog, and its model's first voice. Shared by
 * "Add to agent", the canvas read for the Agent (inner#1413) and the press of
 * a card that changes nodes on the canvas (inner#2039), so all three read a
 * node the same way.
 * @param catalog - The model catalog, for what each node would run.
 * @param doc - The canvas document holding the nodes.
 * @param firstVoiceOf - Reads each model's first voice.
 * @param keyPlan - Whose key the Project's runs use; left out where what is forced is not read.
 * @returns The readers.
 * @throws {never} Never.
 */
export function pickReaders(catalog: ModelCatalog, doc: Y.Doc, firstVoiceOf: FirstVoiceOf, keyPlan?: KeyPlan): NodeReaders {
  return { dataOf: (id) => nodeDataMap(doc, id), catalog, firstVoiceOf, keyPlan };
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
 * @param keyPlan - Whose key the Project's runs use.
 * @returns The item, or null for nothing to hand over.
 * @throws {never} Never; a first voice that cannot be read is left out.
 */
export async function pickForAgent(
  queryClient: QueryClient,
  catalog: ModelCatalog,
  doc: Y.Doc,
  ids: readonly string[],
  space?: { id: string; name: string },
  keyPlan?: KeyPlan,
): Promise<ReturnType<typeof itemForPick>> {
  return withFirstVoices(queryClient, (firstVoiceOf) =>
    itemForPick({ nodes: readNodes(doc), edges: readEdges(doc) }, ids, pickReaders(catalog, doc, firstVoiceOf, keyPlan), space));
}

/**
 * Hand the picked piece of the canvas to the chat. Attaching says its own
 * outcome above the chat box; only a catalog that cannot be read is left to
 * the caller to say.
 * @param queryClient - Holds the catalog, each model's first voice and the key plan the page reads.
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
  const item = await pickForAgent(queryClient, catalog, doc, ids, space, queryClient.getQueryData<KeyPlan>(keyPlanKey(projectId)));
  await attachToChat(projectId, item ? [item] : []);
  return true;
}
