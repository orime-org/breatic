// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Reading a Project's Spaces for an Agent (inner#2258), the parts the online
 * and the local Agent (inner#2487) share: what the tool says of itself, and
 * what of a read goes to the model and what the reply keeps.
 */
import type { AgentRunsOn } from "@shared/schemas/local-agent.js";
import type { SharedSpace, SpaceRequestInput } from "@shared/schemas/api.js";
import type { ReadCanvas } from "@shared/types/read-canvas.js";
import type { ReadDocument } from "@shared/types/read-document.js";

/**
 * What `request_space_content` says of itself.
 * @param runsOn - Where the Agent runs: a local one reads 3D Spaces with a tool of its own (inner#2488).
 * @returns The words.
 */
export const spaceReadDescription = (runsOn: AgentRunsOn): string =>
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
  `content, or why it could not be read (${runsOn === "local" ? "a 3D Space is read with read_scene and a Motion Space has no content to read" : "a 3D or Motion Space has no content to read"}; a Space can take ` +
  "too long to sync, fail, or be gone).";

/** What the stored part keeps of one read Space: what names it and how its read went, no content. */
export type SharedSpaceSummary = Pick<SharedSpace, "id" | "state"> & Partial<Pick<SharedSpace, "name" | "kind" | "part">>;

/**
 * The Spaces as the model reads them: a read document's blocks (inner#2258)
 * and a read canvas's node record (inner#2039) ride beside the content for a
 * proposal to be checked against, and the model, which reads the content, is
 * not sent them a second time.
 * @param spaces - The Spaces as the page read them.
 * @returns The same Spaces without their blocks or canvas record.
 */
export function spacesForModel(spaces: readonly SharedSpace[]): SharedSpace[] {
  return spaces.map((space) => {
    if (space.state !== "read") return space;
    const { blocks: _blocks, canvas: _canvas, ...read } = space;
    return read;
  });
}

/**
 * What a reply keeps of read Spaces: what names each and how its read went.
 * @param spaces - The Spaces as read.
 * @returns Their summaries.
 * @throws {never} Never.
 */
export function summariesOf(spaces: readonly SharedSpace[]): SharedSpaceSummary[] {
  return spaces.map(({ id, name, kind, part, state }) => ({
    id,
    ...(name === undefined ? {} : { name }),
    ...(kind === undefined ? {} : { kind }),
    ...(part === undefined ? {} : { part }),
    state,
  }));
}

/**
 * The documents a read showed, as a document proposal is checked against
 * them: each read document with its blocks, numbered from the range's start,
 * and how many blocks the whole document has when the page said so.
 * @param spaces - The Spaces as the page read them.
 * @param asked - The request they answer.
 * @returns The documents.
 * @throws {never} Never.
 */
export function documentsRead(spaces: readonly SharedSpace[], asked: SpaceRequestInput): ReadDocument[] {
  return spaces.flatMap((space): ReadDocument[] => {
    if (space.state !== "read" || space.kind !== "document" || space.blocks === undefined) return [];
    const from = asked.spaces.find((one) => one.id === space.id)?.blocks?.from ?? 1;
    return [{
      spaceId: space.id,
      spaceName: space.name,
      blocks: space.blocks,
      ...(from > 1 ? { first: from } : {}),
      ...(space.blocks_total === undefined ? {} : { blocksTotal: space.blocks_total }),
    }];
  });
}

/**
 * The canvases a read showed, as a canvas proposal is checked against them.
 * @param spaces - The Spaces as the page read them.
 * @returns Each read canvas's record.
 * @throws {never} Never.
 */
export function canvasesRead(spaces: readonly SharedSpace[]): ReadCanvas[] {
  return spaces.flatMap((space) => (space.state === "read" && space.canvas !== undefined ? [space.canvas] : []));
}
