// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Request-space-content tool — read Spaces of this project, and wait there
 * for what the user's page reads of them (inner#1552). The page reads by
 * itself, with nothing for the user to answer (inner#2258).
 */
import { getAgentConfig } from "@breatic/core";
import { spaceRequestInputSchema, type ChatSpace, type SpaceRequestInput } from "@breatic/shared";
import { tool, type Tool } from "ai";
import type { z } from "zod";

/** What a turn hands the tool when it builds it. */
export interface RequestSpaceContentContext {
  /** The Spaces this turn listed for the model; a call may name only these. */
  spaces?: readonly ChatSpace[];
}

/** What the model may send: the request, naming only Spaces in this turn's list. */
type RequestSchema = z.ZodType<SpaceRequestInput, SpaceRequestInput>;

/**
 * The request's shape, with what only this turn knows checked when the call
 * arrives: each id is in this turn's list and named once, a block range names
 * a document and node ids a canvas, and the configured cap on node ids holds.
 * @param context - This turn's Space list.
 * @returns The schema the tool takes.
 */
function schemaFor(context: RequestSpaceContentContext): RequestSchema {
  const listed = new Map((context.spaces ?? []).map((space) => [space.id, space]));
  const { space_request_max_node_ids: maxNodeIds } = getAgentConfig();
  return spaceRequestInputSchema.superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.spaces.forEach((asked, i) => {
      const space = listed.get(asked.id);
      if (space === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["spaces", i, "id"],
          message: `Space ${asked.id} is not in this turn's Space list; name a Space by the id the list gives it.`,
        });
        return;
      }
      if (seen.has(asked.id)) {
        ctx.addIssue({ code: "custom", path: ["spaces", i, "id"], message: `Space ${asked.id} is named twice; name each Space once.` });
      }
      seen.add(asked.id);
      if (asked.blocks !== undefined && space.kind !== "document") {
        ctx.addIssue({
          code: "custom",
          path: ["spaces", i, "blocks"],
          message: `Space ${asked.id} is a ${space.kind}; a range of blocks is asked for only from a document.`,
        });
      }
      if (asked.node_ids !== undefined && space.kind !== "canvas") {
        ctx.addIssue({
          code: "custom",
          path: ["spaces", i, "node_ids"],
          message: `Space ${asked.id} is a ${space.kind}; nodes are asked for only from a canvas.`,
        });
      }
      if (asked.node_ids !== undefined && asked.node_ids.length > maxNodeIds) {
        ctx.addIssue({
          code: "custom",
          path: ["spaces", i, "node_ids"],
          message: `Space ${asked.id} is asked for ${String(asked.node_ids.length)} nodes; one Space takes at most ${String(maxNodeIds)}.`,
        });
      }
    });
  });
}

/**
 * The request-space-content tool, as a turn receives it.
 *
 * It has no `execute`, like `ask_user`: the turn stops at a call, the user's
 * page reads the Spaces, and what it read comes back as this call's result
 * in the request that resumes the turn.
 * @param context - This turn's Space list.
 * @returns The tool.
 */
export function makeRequestSpaceContentTool(context: RequestSpaceContentContext): Tool<SpaceRequestInput, never> {
  return tool({
    description:
      "Read Canvas and Document Spaces of this project: any in the Space list, the current one included and " +
      "ones whose tab is not open. You are told which Spaces there are, which one is current and which nodes " +
      "are selected on a current canvas, but none of their content: read a Space before you say what is in it " +
      "or propose a change to it. Name each Space by the id the Space list gives it, and say in `reason` why " +
      "you read it. Read a whole Space, or part of one: `blocks` with `from` and an optional `to`, counted by " +
      "the `<!-- b:N -->` markers a document is read with, or `node_ids` naming canvas nodes. One call may name " +
      "several Spaces; everything it reads together is held to one length, and a Space cut short says where, " +
      "so read its rest with another call. What comes back as this call's result is each Space as it was read: " +
      "its content, or why it could not be read (a Timeline, 3D or Motion Space has no content to read; a " +
      "Space can take too long to sync, fail, or be gone). If the user writes a message before the read is " +
      "back, the result says so; then read that message. Call it once per step: a second call in the same " +
      "step is turned away.",
    inputSchema: schemaFor(context),
  });
}
