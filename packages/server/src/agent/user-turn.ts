// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One user message as the model is sent it.
 *
 * Only the server builds this text: the browser measures the attachments
 * against their limit with `attachmentSection`, which stays shared, but never
 * the whole turn.
 */

import type { UserContent } from "ai";
import type { AgentRunsOn, ChatAttachedChip, ChatSelectedNode, ChatSpace, ChatSpaceContext } from "@breatic/shared";
import { attachmentSection, attachmentTitle, spaceContentReadable, writeReferences } from "@breatic/shared";

/** What one user message is made of. */
export interface UserTurn extends ChatSpaceContext {
  /** What the user attached to the message, in order. */
  chips: readonly ChatAttachedChip[];
  /** What the user typed. */
  message: string;
  /** Where the Agent runs; a local one reads 3D Spaces with a tool of its own (inner#2488). Online when absent. */
  runsOn?: AgentRunsOn;
  /** Prepared JPEG facts, kept independently of the request's picture budget. */
  pictures?: readonly PreparedPicture[];
  /** Sources that could not produce a JPEG, with the reason retained for this turn. */
  pictureFailures?: readonly { label: string; sourceUrl: string; reason: string }[];
}

/** An immutable registered JPEG and the source it represents. */
export interface PreparedPicture {
  label: string;
  sourceUrl: string;
  url: string;
  sizeBytes: number;
  mediaType: "image/jpeg";
}

/**
 * The project's Spaces, one line each with its id, the current one marked.
 * Names may repeat, so a tool that names a Space names it by the id given
 * here (inner#1552).
 * @param spaces - The Spaces listed.
 * @param total - How many there are, listed or not.
 * @param currentId - The Space whose tab the user has showing, if any.
 * @param readable - Whether the Agent can read a Space's content.
 * @returns The section.
 * @throws {never} Never.
 */
function spaceListSection(spaces: readonly ChatSpace[], total: number, currentId: string | undefined, readable: (space: ChatSpace) => boolean): string {
  const lines = spaces.map(
    (s) => {
      const marks = [
        ...(s.id === currentId ? ["the current Space, whose tab the user has showing"] : []),
        ...(readable(s) ? [] : ["its content cannot be read"]),
      ];
      return `- ${JSON.stringify(s.name)} (${s.kind}, id: ${s.id})${marks.length > 0 ? ` — ${marks.join("; ")}` : ""}`;
    },
  );
  const unlisted = total - spaces.length;
  if (unlisted > 0) lines.push(`(${String(unlisted)} more not listed)`);
  return `## Spaces in this project\n\n${lines.join("\n")}`;
}

/**
 * The nodes the user has selected on the current canvas, by id, name and
 * type (inner#2258). What they hold is not here: it is read with the read
 * tool.
 * @param nodes - The nodes named.
 * @param total - How many were selected, named or not.
 * @returns The section.
 * @throws {never} Never.
 */
function selectedNodesSection(nodes: readonly ChatSelectedNode[], total: number): string {
  const lines = nodes.map((n) => `- ${JSON.stringify(n.name)} (${n.type}, id: ${n.id})`);
  const unlisted = total - nodes.length;
  if (unlisted > 0) lines.push(`(${String(unlisted)} more selected, not listed)`);
  return (
    "## Nodes the user has selected on the current canvas\n\n" +
    `${lines.join("\n")}\n\nOnly their ids, names and types are here; read what they hold with request_space_content.`
  );
}

/**
 * The objects the user has selected in the current 3D Space (inner#2488), so
 * "this" has a meaning.
 * @param objects - The objects named.
 * @param total - How many were selected, named or not.
 * @returns The section.
 * @throws {never} Never.
 */
function selectedObjectsSection(objects: NonNullable<ChatSpaceContext["selected_objects"]>, total: number): string {
  const lines = objects.map(({ id, name }) => `- ${JSON.stringify(name)} (id: ${id})`);
  const unlisted = total - objects.length;
  if (unlisted > 0) lines.push(`(${String(unlisted)} more selected, not listed)`);
  return `## Objects the user has selected in the current 3D Space\n\n${lines.join("\n")}\n\nOnly their ids and names are here; read them with read_scene.`;
}

/**
 * Where the user is on the current Timeline (inner#1451): the playhead and
 * the selected clip, so "this clip" and "from here" have a meaning. What the
 * Timeline holds is read with the read tool.
 * @param view - The playhead and the selected clip.
 * @returns The section.
 * @throws {never} Never.
 */
function timelineViewSection(view: NonNullable<ChatSpaceContext["timeline_view"]>): string {
  const lines = [`- Playhead: ${String(view.playhead_seconds)} s`];
  const clip = view.selected_clip;
  if (clip === undefined) lines.push("- No clip is selected.");
  else {
    lines.push(`- Selected clip: ${JSON.stringify(clip.name)} (${clip.kind}, ${String(clip.seconds[0])}-${String(clip.seconds[1])} s, id: ${clip.id})`);
  }
  return (
    "## Where the user is on the current Timeline\n\n" +
    `${lines.join("\n")}\n\nRead what the Timeline holds with request_space_content.`
  );
}

/**
 * The current Space's own section when its content cannot be read. Marked
 * only in the list, a model told a timeline was empty without reading it in 2
 * of 20 co-create runs, and in none of 20 with this section (inner#2258).
 * @param current - The current Space.
 * @returns The section.
 * @throws {never} Never.
 */
function unreadableCurrentSection(current: ChatSpace): string {
  return (
    `## The Space the user has open: ${JSON.stringify(current.name)} (${current.kind})\n\n` +
    `The content of a ${current.kind} Space cannot be read.`
  );
}

/**
 * The Spaces a message carries: the project's list with the current one
 * marked, the current one again when it cannot be read, then the nodes
 * selected on it or where the user is on it.
 * @param space - The user's Spaces.
 * @param runsOn - Where the Agent runs.
 * @returns The sections, in order; none when there are no Spaces.
 * @throws {never} Never.
 */
function spaceSections(space: ChatSpaceContext, runsOn: AgentRunsOn = "online"): string[] {
  const { spaces = [], spaces_total: spacesTotal = spaces.length, current_space_id: currentId, selected_nodes: selected = [] } = space;
  const sections: string[] = [];
  /**
   * Whether the Agent can read a Space's content.
   * @param one - The Space.
   * @returns True when it can.
   */
  const readable = (one: ChatSpace): boolean => spaceContentReadable(one.kind) || (runsOn === "local" && one.kind === "3d");
  if (spaces.length > 0) sections.push(spaceListSection(spaces, spacesTotal, currentId, readable));
  const current = spaces.find((s) => s.id === currentId);
  if (current !== undefined && !readable(current)) sections.push(unreadableCurrentSection(current));
  if (selected.length > 0) sections.push(selectedNodesSection(selected, space.selected_nodes_total ?? selected.length));
  const { selected_objects: objects = [] } = space;
  if (runsOn === "local" && objects.length > 0) sections.push(selectedObjectsSection(objects, space.selected_objects_total ?? objects.length));
  if (space.timeline_view !== undefined) sections.push(timelineViewSection(space.timeline_view));
  return sections;
}

/**
 * One user message as the model is sent it: the Spaces, the attachments, then
 * the words under their own heading.
 * @param turn - What the message is made of.
 * @returns Text alone when no pictures were prepared, otherwise text and JPEG parts.
 * @throws {never} Never.
 */
export function userTurnForModel(turn: UserTurn): UserContent {
  const { chips, message } = turn;
  const sections = spaceSections(turn, turn.runsOn);
  if (chips.length > 0) sections.push(attachmentSection(chips));
  for (const failed of turn.pictureFailures ?? []) {
    sections.push(`[Picture unavailable: ${failed.label}; source: ${failed.sourceUrl}; reason: ${failed.reason}]`);
  }
  const words = writeReferences(chips, message, (chip, n) => `[Attachment ${String(n)}: ${attachmentTitle(chip)}]`);
  const text = sections.length === 0 ? message : `${sections.join("\n\n")}\n\n## User message\n\n${words}`;
  if (!turn.pictures?.length) return text;
  return [
    { type: "text", text },
    ...turn.pictures.flatMap((picture) => [
      { type: "text" as const, text: `${picture.label}; source: ${picture.sourceUrl}` },
      { type: "file" as const, data: picture.url, mediaType: picture.mediaType },
    ]),
  ];
}

/** The current reminder's last sentence, which also takes the retired one's place on replay. */
const CURRENT_TERMS_SENTENCE = "Name Breatic's things the way the system prompt lists them, as the user's screen shows them.)";

/**
 * The reminder each user message closes with.
 *
 * The rule is in the system prompt. From there alone, DeepSeek wrote the
 * proposal prompts in the user's language in 14 of 18 runs; with this line
 * under the user's own words (before the exceptions clause was added), Claude
 * Opus 5.5 did in 27 of 27 (inner#1447). Written into the message, it is
 * stored and replayed with it, so it never changes a prefix the provider has
 * cached. The product terms ride along for the same reason: from the system
 * prompt alone, the model echoed the user's own word for a term in place of
 * the screen's (inner#1600).
 */
export const USER_LANGUAGE_REMINDER =
  "(Reply and write every text the user will read or edit in the language this message is written in, " +
  "unless the user or the Project Instructions ask for a specific language or the work itself sets one. " +
  CURRENT_TERMS_SENTENCE;

/**
 * The last sentence of the reminder user messages carried before product terms
 * followed the interface language (inner#2384). Messages stored with it still
 * replay it, so the replay puts the current sentence in its place.
 */
const RETIRED_TERMS_SENTENCE = "Keep the product terms the system prompt lists in English, even where this message translates them.)";

/**
 * A stored user message's text with the retired product-terms sentence replaced
 * by the current one; the user's own words never contain it, so nothing else
 * changes.
 * @param text - One stored text part.
 * @returns The text as it is replayed.
 */
export function withCurrentReminder(text: string): string {
  return text.replace(RETIRED_TERMS_SENTENCE, CURRENT_TERMS_SENTENCE);
}

/**
 * One user message exactly as the turn sends it: the user's clock, the
 * message itself, then the reminder of the user's language.
 * @param clockNote - The line that says what time it is for the user.
 * @param turn - What the message is made of.
 * @returns The clock and content with the reminder in the final text part.
 * @throws {never} Never.
 */
export function userMessageForModel(clockNote: string, turn: UserTurn): UserContent {
  const content = userTurnForModel(turn);
  if (typeof content === "string") return `${clockNote}\n\n${content}\n\n${USER_LANGUAGE_REMINDER}`;
  return [
    { type: "text", text: `${clockNote}\n\n` },
    ...content,
    { type: "text", text: USER_LANGUAGE_REMINDER },
  ];
}

/**
 * The message a segment resumed after a questionnaire opens with: the
 * user's clock and Spaces as they were when the answer was sent. It carries
 * no words of the user's -- the answer is the call's result -- so it has no
 * heading for them and no reminder about their language.
 * @param clockNote - The line saying what time it is for the user.
 * @param space - The user's Spaces when they answered.
 * @returns The message's text.
 * @throws {never} Never.
 */
export function continuationMessageForModel(clockNote: string, space: ChatSpaceContext): string {
  return [clockNote, ...spaceSections(space)].join("\n\n");
}
