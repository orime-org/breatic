// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What each tool of one turn is handed through the SDK's tool context.
 *
 * The context is keyed by tool, and each tool's `contextSchema` reads its own
 * entry, so one entry carries everything that tool needs: every tool keeps
 * the turn's usage recorder, and the ones that need something of the turn
 * carry it in the shape they use: the save and the canvas proposal the
 * project (inner#1315), the catalog tools the studio whose payer's keys a run goes out on (inner#1953), the 3D generation proposal the project whose images
 * it resolves (inner#1691), the document proposal each document the conversation read (inner#1509, inner#2258),
 * the record tools the user's records (inner#1469), the memory tools the
 * user's memory (#1363), and the page read its rate-limited reader (inner#1664).
 */

import { canonicalMediaSourceFor } from "@server/agent/canonical-media-source.js";
import {
  GET_GENERATION_TEMPLATE,
  LIST_GENERATION_MODELS,
  PROPOSE_CANVAS_ACTION,
  PROPOSE_DOCUMENT_EDIT,
  PROPOSE_SCENE_GENERATION,
  RECORD_TOOL_NAMES,
  MEMORY_TOOL_NAMES,
  SAVE_IMAGE,
  UNDERSTAND_MEDIA,
  WEB_FETCH,
  usageContextFor,
  type ReadDocument,
  type AgentMemory,
  type CompletionWaits,
  type ProjectRecords,
  type ReadPages,
  type SaveToStorage,
} from "@breatic/domain";
import type { ReadCanvas } from "@breatic/shared";

type UsageRecorder = Parameters<typeof usageContextFor>[1];

/**
 * The context for one turn's tool set.
 * @param tools - The tool set the call runs with.
 * @param usage - The turn's recorder.
 * @param turn - What this turn's project lends its tools.
 * @param turn.saveToStorage - How a found picture is stored for this project and user.
 * @param turn.studioId - The studio whose material a proposal may name.
 * @param turn.projectId - The project owning the long-media operation, when supplied.
 * @param turn.actorUserId - The user who owns the long-media operation, when supplied.
 * @param turn.readDocuments - Each document as the conversation last read
 *   it, which a document proposal goes to.
 * @param turn.readCanvases - Each canvas as the conversation last read it,
 *   which a canvas proposal on existing nodes goes to (inner#2039).
 * @param turn.records - The user's records this turn may read (inner#1469).
 * @param turn.memory - The user's memory this turn may write and read (#1363).
 * @param turn.readPages - How this turn's page reads are rate limited and sent (inner#1664).
 * @param turn.completionWaits - The process inbox a long-media job's messages wake this turn through (inner#2072).
 * @returns The context, by tool name.
 * @throws {never} Never.
 */
export function turnToolsContext(
  tools: Readonly<Record<string, unknown>>,
  usage: UsageRecorder,
  turn: {
    saveToStorage: SaveToStorage;
    studioId: string;
    projectId?: string;
    actorUserId?: string;
    readDocuments: readonly ReadDocument[];
    readCanvases: readonly ReadCanvas[];
    records: ProjectRecords;
    memory: AgentMemory;
    readPages: ReadPages;
    completionWaits: CompletionWaits;
  },
): Record<string, Record<string, unknown>> {
  const context: Record<string, Record<string, unknown>> = { ...usageContextFor(tools, usage) };
  if (context[SAVE_IMAGE]) context[SAVE_IMAGE] = { ...context[SAVE_IMAGE], saveToStorage: turn.saveToStorage };
  if (context[WEB_FETCH]) context[WEB_FETCH] = { ...context[WEB_FETCH], readPages: turn.readPages };
  if (context[UNDERSTAND_MEDIA]) {
    context[UNDERSTAND_MEDIA] = {
      ...context[UNDERSTAND_MEDIA],
      saveToStorage: turn.saveToStorage,
      studioId: turn.studioId,
      ...(turn.projectId ? { projectId: turn.projectId } : {}),
      ...(turn.actorUserId ? { actorUserId: turn.actorUserId } : {}),
      resolveCanonicalMediaSource: (url: string) => canonicalMediaSourceFor(url, turn.studioId),
      completionWaits: turn.completionWaits,
    };
  }
  // The proposal and the catalog tools judge a run on the keys of this studio's payer (inner#1953).
  for (const name of [PROPOSE_CANVAS_ACTION, LIST_GENERATION_MODELS, GET_GENERATION_TEMPLATE]) {
    if (context[name]) context[name] = { ...context[name], studioId: turn.studioId };
  }
  if (context[PROPOSE_SCENE_GENERATION] && turn.projectId) {
    context[PROPOSE_SCENE_GENERATION] = { ...context[PROPOSE_SCENE_GENERATION], projectId: turn.projectId };
  }
  if (context[PROPOSE_CANVAS_ACTION]) {
    context[PROPOSE_CANVAS_ACTION] = { ...context[PROPOSE_CANVAS_ACTION], readCanvases: turn.readCanvases };
  }
  if (context[PROPOSE_DOCUMENT_EDIT]) {
    context[PROPOSE_DOCUMENT_EDIT] = { ...context[PROPOSE_DOCUMENT_EDIT], readDocuments: turn.readDocuments };
  }
  for (const name of RECORD_TOOL_NAMES) {
    if (context[name]) context[name] = { ...context[name], records: turn.records };
  }
  for (const name of MEMORY_TOOL_NAMES) {
    if (context[name]) context[name] = { ...context[name], memory: turn.memory };
  }
  return context;
}
