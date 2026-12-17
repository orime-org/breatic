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
 * a document, node ids a canvas and a span of seconds a Timeline, and the
 * configured cap on node ids holds.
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
      if (asked.seconds !== undefined && space.kind !== "timeline") {
        ctx.addIssue({
          code: "custom",
          path: ["spaces", i, "seconds"],
          message: `Space ${asked.id} is a ${space.kind}; a span of seconds is asked for only from a Timeline.`,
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
      "Read Canvas, Document and Timeline Spaces of this project: any in the Space list, the current one " +
      "included and ones whose tab is not open. You are told which Spaces there are, which one is current, " +
      "which nodes are selected on a current canvas and where the user is on a current Timeline, but none of " +
      "their content: read a Space before you say what is in it or propose a change to it. Name each Space by " +
      "the id the Space list gives it. Read a whole Space, or part of one: `blocks` with `from` and an " +
      "optional `to`, counted by the `<!-- b:N -->` markers a document is read with, `node_ids` naming canvas " +
      "nodes, or `seconds` with `from` and an optional `to`, the clips of a Timeline that play in that span. " +
      "A Timeline reads as JSON: its frame, its length, and its tracks from top to bottom under the names the " +
      "user sees, each clip with its kind, name, `seconds` and `frames` as [start, end), what part of its " +
      "material it uses, and anything that is not the default (speed, volume, mute, place in the frame, " +
      "status); in a full read a field left out holds its default. `gaps` are the empty spans on a track, `covered` the spans " +
      "of a clip a later clip on its track hides and silences, and `not_shown` the clips the screen does not " +
      "show. A Timeline too long to read whole comes back brief (`timeline.detail` is \"brief\"), each clip by " +
      "kind, name and seconds, its name and text cut short; a brief read gives no `frames`, `source`, speed, " +
      "`volume`, `muted`, `placement`, `text_size`, `covered` or `gaps`, whatever they hold, and still gives " +
      "each clip's `status` as a full read does. If even that does not fit, " +
      "it is listed up to `listed_until_seconds`: read from there for the rest. A span of `seconds` that fits " +
      "comes back in full; there a video, picture or sound clip's `source.url` is its file, which " +
      "`understand_media` can look at or listen to. A span still brief needs a shorter span, or the Timeline " +
      "read alone. One call may name several " +
      "Spaces; everything it reads together is held to one length, and a Space cut short says where, so read " +
      "its rest with another call. What comes back as this call's result is each Space as it was read: its " +
      "content, or why it could not be read (a 3D or Motion Space has no content to read; a Space can take " +
      "too long to sync, fail, or be gone). If the user writes a message before the read is back, the result " +
      "says so; then read that message. Call it once per step: a second call in the same step is turned away.",
    inputSchema: schemaFor(context),
  });
}
