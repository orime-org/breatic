// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the result of a call that waits for the user is sent to the model
 * as: `ask_user` (inner#1542) and `request_space_content` (inner#1552).
 *
 * The call waits, so its result is written later than the call -- when the
 * user answers on the card or the page sends what it read (inner#2258), the
 * user writes a message instead, or the turn turns a second card away -- and
 * it is appended to the asking row's
 * copy of what was sent, beside the call it answers. Each result is filed
 * under the call's own tool name: one filed under another is a result the
 * provider pairs with nothing.
 */
import type { ModelMessage } from "ai";
import { ASK_USER } from "@breatic/domain";
import type { AskUserResult, SharedSpace } from "@breatic/shared";

/**
 * What a Space request ends with: the Spaces as read, or a message written
 * instead. A read the user declined is in rows written before inner#2258 only.
 */
export type SpaceRequestResult = { spaces: SharedSpace[] } | { repliedInChat: true };

/** What any call that waits for the user ends with. */
export type CardResult = AskUserResult | SpaceRequestResult;

/** What the stored part keeps of one read Space: what names it and how its read went, no content. */
export type SharedSpaceSummary = Pick<SharedSpace, "id" | "state"> & Partial<Pick<SharedSpace, "name" | "kind" | "part">>;

/** What the card draws of a waiting call's result. */
export type CardOutput = Exclude<CardResult, { spaces: SharedSpace[] }> | { spaces: SharedSpaceSummary[] };

/** A call turned away, named by its id and its tool. */
export interface TurnedAwayCall {
  toolCallId: string;
  toolName: string;
}

/** What the model reads for a questionnaire the user left without an answer. */
export const UNANSWERED_ASK = "The user did not answer this questionnaire.";

/** What the model reads for a request to read Spaces that the page never answered. */
export const UNANSWERED_SPACE_REQUEST = "Nothing was read for this request; call request_space_content again if you still need those Spaces.";

/** What a second call in one step that waits (a questionnaire or a read of Spaces) is told. */
export const SECOND_QUESTION_TURNED_AWAY =
  "This call was not run: a step stops at one questionnaire or read of Spaces, and an earlier call in this step already did. " +
  "Make it again once that one is answered, if you still need it.";

/**
 * The tool message carrying a waiting call's result.
 * @param toolCallId - The call.
 * @param result - What it ended with.
 * @param toolName - The call's tool; a questionnaire unless said otherwise.
 * @returns The message, as it is sent and kept.
 */
export function askResultForModel(toolCallId: string, result: CardResult, toolName: string = ASK_USER): ModelMessage {
  return {
    role: "tool",
    content: [{ type: "tool-result", toolCallId, toolName, output: { type: "json", value: result } }],
  };
}

/**
 * The tool message carrying the refusals of cards turned away in a step.
 * @param calls - The calls turned away.
 * @returns The message, as it is sent and kept.
 */
export function turnedAwayForModel(calls: readonly TurnedAwayCall[]): ModelMessage {
  return {
    role: "tool",
    content: calls.map(({ toolCallId, toolName }) => ({
      type: "tool-result" as const,
      toolCallId,
      toolName,
      output: { type: "error-text" as const, value: SECOND_QUESTION_TURNED_AWAY },
    })),
  };
}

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
    if (!("blocks" in space) && !("canvas" in space)) return space;
    const { blocks: _blocks, canvas: _canvas, ...read } = space as SharedSpace & { blocks?: unknown; canvas?: unknown };
    return read;
  });
}

/**
 * What the card draws of a waiting call's result, and what the browser is
 * told it ended with. A shared Space keeps only what names it and how its read
 * went: the content goes to the model alone, never back to the page or into
 * the part the card is drawn from.
 * @param result - What the call ended with.
 * @returns The card's output.
 */
export function cardOutputOf(result: CardResult): CardOutput {
  if (!("spaces" in result)) return result;
  return {
    spaces: result.spaces.map(({ id, name, kind, part, state }) => ({
      id,
      ...(name === undefined ? {} : { name }),
      ...(kind === undefined ? {} : { kind }),
      ...(part === undefined ? {} : { part }),
      state,
    })),
  };
}
