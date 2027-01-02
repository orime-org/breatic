// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Stored history, in the form the model is given.
 *
 * These are two shapes for two audiences and they are not the same shape.
 * Storage keeps one message per turn with its pieces in order — the reply and
 * everything it did along the way, which is what a person reads. The protocol
 * wants the same history split differently: a tool call belongs to the
 * assistant, its result arrives as a message of its own.
 *
 * Replay reads logical messages from `for_model` and projects them for the
 * current request. This renders rows stored before that copy was kept, and
 * is the replay's only way to send those older rows (`history-replay.ts`).
 */

import type { ModelMessage } from "ai";
import type { JSONValue, ToolResultPart } from "ai";

import { acceptedAgentUploadsDataSchema, formatAcceptedAgentUploadNote, NOTHING_SAID_WHY, stripDsml } from "@breatic/shared";
import { userTurnForModel } from "@server/agent/user-turn.js";
import { EARLIER_RESULT_NOTE } from "@server/agent/stored-model-output.js";
import { AWAITS_USER } from "@breatic/domain";
import type { MessageData, MessagePart } from "@breatic/shared";

/** A tool part, once narrowed out of the union. */
type ToolPart = Extract<MessagePart, { type: "tool" }>;

/**
 * Whether this use of a tool is one the model is shown.
 *
 * A call still running has nothing to report yet, and a call whose arguments
 * never finished arriving is left out along with its own half: what was
 * stored is a partial parse, and replaying it puts words in the model's
 * mouth.
 * @param part - The tool part to judge.
 * @returns True when it reaches the model.
 */
function reachesTheModel(part: ToolPart): boolean {
  // A card -- a questionnaire (inner#1542) or a request to read Spaces
  // (inner#1552) -- goes back as the call and the user's answer once it has
  // one, and not while it still waits: a call without its result makes the
  // SDK refuse the request. A card turned away goes back as its refusal,
  // which is how the model learns it was not shown. A question from before
  // the card is in the reply as words, written there by the turn, so sending
  // the call too would put it in the context twice.
  if (AWAITS_USER.includes(part.toolName)) return part.failure?.kind === "turned_away" || isAnswer(part);
  return part.status !== "pending" && part.argumentsIncomplete !== true;
}

/**
 * What a tool returned, in the typed form the SDK requires.
 *
 * The field is a discriminated union, not a string — `ai@7.0.68` validates it
 * with `z.discriminatedUnion` before the request goes out, so handing over the
 * stored string is rejected at the door.
 *
 * A call that answered is handed back as the model was given it when the turn
 * ran, which the turn wrote down beside the answer (`forModel`). A structured
 * answer is never read here: it is in whatever shape the tool had when the row
 * was written, and reading it with the current code is what made conversations
 * fail every turn once a tool's answer gained a field (inner#1481).
 *
 * A row from before that copy was kept is either a string -- the model read
 * that string -- or a structured answer, which goes back as a note saying the
 * result is no longer available.
 *
 * Only called for parts that ended. What goes is the model's half of the
 * detail, never the key the panel translates, and a sentence saying as much
 * for the rows that predate the field.
 * @param part - The tool part to render
 * @returns The output in its typed form, saying plainly when the tool failed
 */
function toolOutput(part: ToolPart): ToolResultPart["output"] {
  // A card's answer is what the card holds: a questionnaire's answers, or a
  // Space request's summary (its content lives only in the row's kept copy,
  // which a row on this path does not have).
  if (AWAITS_USER.includes(part.toolName) && isAnswer(part)) return { type: "json", value: part.output as JSONValue };
  if (part.status === "error") {
    // The field is newer than some of the rows it is read off, and a row
    // written before it existed has none. An empty string reads as a call
    // that failed for no reason at all, and what the model does next is
    // decided by this sentence.
    return { type: "error-text", value: part.failure?.forModel ?? NOTHING_SAID_WHY.forModel };
  }
  const copy = part.forModel;
  if (copy?.type === "text") return copy;
  if (copy?.type === "json") {
    // Written from the SDK's own JSON arm and stored as JSON, so it reads back
    // as the same JSON value.
    return { type: "json", value: copy.value as Extract<ToolResultPart["output"], { type: "json" }>["value"] };
  }
  if (typeof part.output === "string") return { type: "text", value: part.output };
  return { type: "text", value: EARLIER_RESULT_NOTE };
}

/**
 * The note that says a turn did not get to finish.
 *
 * The model reads its own past replies to know what it has already said. A
 * reply that was cut off looks, on the way back in, exactly like one it chose
 * to end there -- so it carries on as though the answer were given, and the
 * user never gets the rest.
 *
 * Ordinary client stops retain their original source. Account control has
 * its own stored reason and never claims that the user pressed stop.
 */
const STOP_NOTE = "[This turn did not finish: the user pressed stop.]";
const CLIENT_GONE_NOTE = "[This turn did not finish: the computer it ran on went away. What it had already done stays done.]";
const ACCOUNT_STOP_NOTE = "[Account access ended this Agent turn. Original accepted work settles independently; a valid session starts a new turn.]";

/**
 * The note that says a turn broke off on its own.
 *
 * Worded apart from the stop above because the two lead somewhere different:
 * a turn the user stopped was not wanted, a turn that broke off was. Reading
 * the second as the first would have the model wait to be asked again for
 * something it should offer to finish.
 */
const FAILED_NOTE = "[This turn could not be finished; it broke off partway.]";

/**
 * The note for a turn that ended because there was too much to process: what
 * it was asked, with its own attachments and tool results, did not fit the
 * model's context window, and folding earlier history into memory could not
 * make it fit (or the turn's folds reached `overflow_folds_per_turn`).
 * Nothing broke, so the model is not told to look for a fault.
 */
const TOO_LONG_NOTE = "[This turn could not be finished: there was too much to process at once, so its request was too long for the model.]";

/**
 * The note that says a turn ran out of room rather than out of things to say.
 *
 * Apart from both above because it leads somewhere neither does: what the
 * model was saying is still wanted and nothing about it went wrong, so the
 * turn to make of this is to carry on from where the sentence stops.
 */
const TRUNCATED_NOTE = "[This turn was cut off at the output limit, mid-sentence.]";

/**
 * The note a reply ends on when its turn did not end on its own.
 *
 * Read off the reply's stored parts, which record how the turn ended, so a
 * row stored before its copy as sent was kept and a row with one end the
 * same way.
 * @param parts - The reply's stored parts.
 * @returns The note, or undefined for a turn that ended on its own.
 * @throws {never} Never.
 */
export function endingNote(parts: readonly MessagePart[]): string | undefined {
  if (parts.some((p) => p.type === "interrupted" && p.reason === "account_access")) return ACCOUNT_STOP_NOTE;
  if (parts.some((p) => p.type === "interrupted" && p.reason === "client_gone")) return CLIENT_GONE_NOTE;
  if (parts.some((p) => p.type === "interrupted")) return STOP_NOTE;
  if (parts.some((p) => p.type === "failed" && p.reason === "too_long")) return TOO_LONG_NOTE;
  if (parts.some((p) => p.type === "failed")) return FAILED_NOTE;
  if (parts.some((p) => p.type === "truncated")) return TRUNCATED_NOTE;
  return undefined;
}

/**
 * Turn rows stored without a kept copy into the messages the model is sent.
 *
 * Such rows kept no signed thinking, so none goes back. A call still in flight
 * is left out along with its own half — a call with no answer puts the
 * exchange in a state the protocol has no move for.
 *
 * A call the user stopped does go back, saying so. It used to be dropped whole,
 * which left the next turn reading as one the model had finished answering: it
 * had no way to know its own reply had been cut off, and carried on as though
 * it had.
 * @param history - Stored messages, oldest first
 * @returns The same history in protocol form, oldest first
 */
export function toModelMessages(history: readonly MessageData[]): ModelMessage[] {
  const out: ModelMessage[] = [];

  for (const message of history) {
    if (message.role === "user") {
      const attached = message.parts.flatMap((p) => (p.type === "attachment" ? [p.chip] : []));
      out.push({ role: "user", content: userTurnForModel({ chips: attached, message: message.content }) });
      continue;
    }

    // A fact about the turn, so it is said once at the end of it. The SDK
    // opens a fresh text part per step, and a note on each would tell the
    // model it stopped and then went on -- with the first landing before a
    // tool call it made afterwards.
    //
    // Said on the assistant's own message rather than as a message of its
    // own: a `system` message in the middle of a conversation is a shape
    // some providers reject, and a `user` one would be words the user never
    // said. Bracketed so the model reads it as a note about the turn rather
    // than as something it wrote.
    const note = endingNote(message.parts);

    for (const part of message.parts) {
      if (part.type === "text") {
        out.push({ role: "assistant", content: stripDsml(part.text) });
        continue;
      }

      if (part.type !== "tool" || !reachesTheModel(part)) continue;

      out.push({
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            input: part.input,
          },
        ],
      });
      out.push({
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            output: toolOutput(part),
          },
        ],
      });
    }
    if (note !== undefined) out.push({ role: "assistant", content: note });
    for (const part of message.parts) {
      if (part.type !== "tool" || part.status !== "error") continue;
      const accepted = acceptedAgentUploadsDataSchema.safeParse({ toolCallId: part.toolCallId, uploads: part.acceptedUploads });
      if (accepted.success) for (const upload of accepted.data.uploads) out.push({ role: "assistant", content: formatAcceptedAgentUploadNote(part.toolCallId, upload) });
    }
  }

  return out;
}

/**
 * Whether a card's call ended with the user's answer: a questionnaire's
 * answers, the Spaces shared or declined, or word that they wrote a message
 * instead.
 * @param part - The card's part.
 * @returns True when it holds such an answer.
 */
function isAnswer(part: ToolPart): boolean {
  if (part.status !== "success") return false;
  const output = part.output as
    | { answers?: unknown; spaces?: unknown; declined?: unknown; repliedInChat?: unknown }
    | null
    | undefined;
  return Array.isArray(output?.answers) || Array.isArray(output?.spaces) || output?.declined === true || output?.repliedInChat === true;
}
