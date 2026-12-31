// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The boundary between the shape we store and the shape the wire carries.
 *
 * The transport speaks the SDK's protocol; the store keeps its own layout,
 * because a dependency's model of a message decides how it talks and not how
 * our rows are written. Code can be rewritten when the library changes; rows
 * already written cannot.
 *
 * Three of our parts have no counterpart in the SDK's list. `interrupted`,
 * `failed` and `truncated` are things we know about a turn, not things a
 * model streamed, so
 * they travel as data parts -- the one channel the protocol leaves open for
 * what it does not define -- and not transient ones: a user who reloads has
 * to still see that a turn was cut off.
 */
import { ACCEPTED_AGENT_UPLOADS_PART, acceptedAgentUploadsDataSchema, type AcceptedAgentUpload } from "@breatic/shared";
import { getToolName, isToolUIPart } from "ai";
import type { UIMessage } from "ai";
import { ACCOUNT_KEY_FAILURE_KINDS, ACCOUNT_KEY_FAILURE_REASONS, ASK_AWAITING_DATA_PART, BLOCKED_DATA_PART, FAILED_DATA_PART, INTERRUPTED_DATA_PART, LOCAL_ANSWER_DATA_PART, LOCAL_ASK_DATA_PART, LOCAL_FAILURE_REASONS, TRUNCATED_DATA_PART, USER_MESSAGE_DATA_PART, NOTHING_SAID_WHY, attachmentPart, wireLineOf } from "@breatic/shared";
import type { ChatAttachedChip, ChatKeyRefusal, LocalAnswer, LocalAsk, MessageData, MessagePart, StoredMessageMetadata, ToolFailure } from "@breatic/shared";
import { NOTHING_OF_IT_RAN } from "@server/agent/tool-ending.js";

/** What one message's parts look like on the wire. */
type UiParts = UIMessage["parts"];

/** One part of one message on the wire. */
type UiPart = UiParts[number];

/** How long the turn thought, as the wire names it. */
const THINKING_TIME = "data-thinking-time";

/**
 * How far a tool got, from the state the SDK last reported.
 * @param state - The tool part's state.
 * @returns Our word for the same thing.
 */
function statusOf(state: string): "pending" | "success" | "error" {
  if (state === "output-available") return "success";
  if (state === "output-error" || state === "output-denied") return "error";
  return "pending";
}

/**
 * The arguments a refused call arrived with, when there are any.
 *
 * The SDK declares `rawInput` on one arm of the part union -- the one for a
 * call that ended in an error -- and this is handed the whole union, on which
 * a field belonging to a single arm cannot be read. Hence off the object.
 * @param part - The tool part, in whatever state it ended in.
 * @returns What the model sent, or undefined when the SDK recorded nothing.
 */
function rawInputOf(part: object): Record<string, unknown> | string | undefined {
  const raw = (part as { rawInput?: unknown }).rawInput;
  // A string when the arguments would not parse as JSON, an object when they
  // parsed but failed the tool's schema. Both are what the model sent.
  if (typeof raw === "string") return raw;
  if (typeof raw === "object" && raw !== null) return raw as Record<string, unknown>;
  return undefined;
}

/**
 * Turn one tool part into the single row we store for one use of one tool.
 * @param part - The tool part, in whatever state it ended in.
 * @returns Our stored shape.
 */
function storedTool(part: Extract<UiPart, { toolCallId: string }>): MessagePart {
  const status = statusOf(part.state);
  const stored: Extract<MessagePart, { type: "tool" }> = {
    type: "tool",
    toolCallId: part.toolCallId,
    toolName: getToolName(part),
    // What the model sent. A call refused before it ran has no `input` --
    // the SDK only fills that in once the arguments have passed the tool's
    // schema -- and puts what arrived on `rawInput` instead. Recording an
    // empty object there would hand the model back a record of itself
    // calling the tool with nothing, next to an error about arguments it
    // cannot see.
    input: (part.input ?? rawInputOf(part) ?? {}) as Record<string, unknown> | string,
    status,
  };
  // Written only in the state that has one. A pending row carrying an empty
  // output would read as a tool that answered with nothing.
  if (status === "success") stored.output = part.output;
  // The model was still emitting the arguments when this ended, so whatever
  // is in `input` came from a partial parse of them.
  if (part.state === "input-streaming") stored.argumentsIncomplete = true;
  if (status === "error") {
    // Written so that a part is never stored `error` with no account of
    // itself, and written as not knowing: what this side of the boundary has
    // is the wire, and the wire carries the line a user is shown, not the
    // reason. The turn replaces this from the callbacks handed the error
    // itself -- one for a tool that ran and failed, one for a call refused
    // before it ran -- and this stands for the case where neither saw it.
    stored.failure = NOTHING_SAID_WHY;
  }
  return stored;
}

/**
 * A message the user sent mid-turn, as the store keeps it: what was attached,
 * then the words, the order a message the user opened a turn with is kept in.
 * @param data - The data part's payload, as the wire carried it.
 * @returns The stored part, or undefined when the payload is not one.
 */
function storedUserMessage(data: unknown): MessagePart | undefined {
  const { id, words, chips, sentAt } = (data ?? {}) as { id?: unknown; words?: unknown; chips?: unknown; sentAt?: unknown };
  if (typeof id !== "string" || typeof words !== "string" || typeof sentAt !== "string") return undefined;
  return {
    type: "user-message",
    id,
    sentAt,
    parts: [
      ...(Array.isArray(chips) ? chips : []).map((chip) => ({ type: "attachment" as const, chip: chip as ChatAttachedChip })),
      { type: "text", text: words },
    ],
  };
}

/** The failure reasons a stored reply keeps; any other failure is stored as an ordinary one. */
const STORED_FAILURE_REASONS: ReadonlySet<string> = new Set(["too_long", "shutdown", "content_blocked", ...ACCOUNT_KEY_FAILURE_KINDS, ...LOCAL_FAILURE_REASONS]);

/** The failure reasons whose own words, the model's or the program's, are kept with them. */
const SAID_WITH: ReadonlySet<string> = new Set(["content_blocked", ...LOCAL_FAILURE_REASONS]);

/** Why a reply was interrupted, when it was not the user who stopped it. */
const INTERRUPTIONS: ReadonlySet<unknown> = new Set(["account_access", "client_gone"]);

/** Why an upstream refused the payer's own key, as a stored failure keeps it (inner#1953). */
const KEY_REFUSALS: ReadonlySet<string> = new Set(ACCOUNT_KEY_FAILURE_REASONS);

/**
 * A failed mark, as the store keeps it: its reason when it is one the reply keeps, and for a failure of the payer's
 * own key (inner#1953) the upstream, the key's own reason and whose key it was, or for refused content (inner#2417) the
 * model's own words, so a reload still tells the user what to do.
 * @param data - The mark's data as it was streamed.
 * @returns The stored part.
 */
function storedFailure(data: unknown): Extract<MessagePart, { type: "failed" }> {
  const { reason, upstream, keyReason, keyOwner, said, program } = (data ?? {}) as { reason?: unknown; upstream?: unknown; keyReason?: unknown; keyOwner?: unknown; said?: unknown; program?: unknown };
  if (typeof reason !== "string" || !STORED_FAILURE_REASONS.has(reason)) return { type: "failed" };
  const kept = { type: "failed", reason } as Extract<MessagePart, { type: "failed" }>;
  if (reason === "too_long" || reason === "shutdown") return kept;
  if (SAID_WITH.has(reason)) {
    return {
      ...kept,
      ...(typeof said === "string" && said !== "" ? { said } : {}),
      ...(typeof program === "string" && program !== "" ? { program } : {}),
    };
  }
  return {
    ...kept,
    ...(typeof upstream === "string" && upstream !== "" ? { upstream } : {}),
    ...(typeof keyReason === "string" && KEY_REFUSALS.has(keyReason) ? { keyReason: keyReason as ChatKeyRefusal } : {}),
    ...(typeof keyOwner === "string" && keyOwner !== "" ? { keyOwner } : {}),
  };
}

/**
 * Turn what a finished turn streamed into what gets written down.
 * @param parts - The parts the SDK assembled for this message.
 * @returns The same message in the shape the store keeps.
 */
export function toStoredParts(parts: UiParts): MessagePart[] {
  const stored: MessagePart[] = [];
  const accepted = new Map<string, AcceptedAgentUpload[]>();
  const asked = new Map<string, string>();
  for (const part of parts) {
    if (isToolUIPart(part)) {
      stored.push(storedTool(part));
      continue;
    }
    if (part.type === ACCEPTED_AGENT_UPLOADS_PART) {
      const parsed = acceptedAgentUploadsDataSchema.safeParse((part as { data?: unknown }).data);
      if (parsed.success) accepted.set(parsed.data.toolCallId, parsed.data.uploads);
    }
    else if (part.type === "text") stored.push({ type: "text", text: part.text });
    else if (part.type === "reasoning") stored.push({ type: "reasoning", text: part.text });
    else if (part.type === INTERRUPTED_DATA_PART) {
      const reason = (part as { data?: { reason?: unknown } }).data?.reason;
      stored.push({ type: "interrupted", ...(INTERRUPTIONS.has(reason) ? { reason: reason as "account_access" | "client_gone" } : {}) });
    }
    else if (part.type === FAILED_DATA_PART) stored.push(storedFailure((part as { data?: unknown }).data));
    else if (part.type === USER_MESSAGE_DATA_PART) {
      const said = storedUserMessage((part as { data?: unknown }).data);
      if (said !== undefined) stored.push(said);
    }
    // Both frames were checked when the run's server took them in (`agent/local-run.ts`).
    else if (part.type === LOCAL_ASK_DATA_PART) {
      const { id = "", data } = part as { id?: string; data: LocalAsk };
      asked.set(id, data.title);
    }
    else if (part.type === LOCAL_ANSWER_DATA_PART) {
      const { askId, option } = (part as { data: LocalAnswer }).data;
      const title = asked.get(askId);
      if (title !== undefined) stored.push({ type: "local-answer", askId, title, option });
    }
    else if (part.type === TRUNCATED_DATA_PART) stored.push({ type: "truncated" });
    else if (part.type === THINKING_TIME) {
      const ms = (part as { data?: { ms?: unknown } }).data?.ms;
      if (typeof ms === "number" && Number.isFinite(ms) && ms >= 0) {
        stored.push({ type: "thinking-time", ms });
      }
    }
    // Anything else the protocol carries -- step boundaries, sources, the
    // beat -- is about the exchange rather than the message, and the message
    // is what this stores.
  }
  return stored.map((part) => {
    if (part.type !== "tool") return part;
    const uploads = accepted.get(part.toolCallId);
    return uploads ? { ...part, acceptedUploads: uploads } : part;
  });
}

/**
 * Turn a stored message back into what the client renders.
 * @param parts - The parts as they were written down.
 * @returns The same message in the shape the SDK's client reads.
 */
export function toUiParts(parts: MessagePart[]): UiParts {
  // A questionnaire still waiting reads back the way it went out: the call,
  // and after everything else the segment that asked holds, the mark naming
  // it as the card the user is shown.
  const ui = parts.map((part): UiPart =>
    part.type === "tool" && part.status === "awaiting"
      ? { type: `tool-${part.toolName}`, toolCallId: part.toolCallId, input: part.input, state: "input-available" }
      : toUiPart(part),
  );
  const marks = parts.flatMap((part): UiPart[] =>
    part.type === "tool" && part.status === "awaiting" ? [{ type: ASK_AWAITING_DATA_PART, data: { toolCallId: part.toolCallId } }] : [],
  );
  const accepted = parts.flatMap((part): UiPart[] => part.type === "tool" && part.acceptedUploads?.length
    ? [{ type: ACCEPTED_AGENT_UPLOADS_PART, data: { toolCallId: part.toolCallId, uploads: part.acceptedUploads } }]
    : []);
  return [...ui, ...marks, ...accepted];
}

/**
 * A stored failure with its line under the name this release reads.
 *
 * Carries the pre-#1378 name until inner#2130 removes it, in the release that also
 * runs the rename migration again: a row written before migration 0116, or by
 * a server of the previous release while a deploy rolls out, keeps the line
 * under `readerKey`.
 * @param failure - The failure as the row holds it.
 * @returns The same failure, its line under `userKey`.
 */
function underUserKey(failure: ToolFailure): ToolFailure {
  if ("userKey" in failure || !("readerKey" in failure)) return failure;
  const { readerKey, ...rest } = failure as ToolFailure & { readerKey: unknown };
  return { ...rest, userKey: readerKey } as ToolFailure;
}

/**
 * One stored part, as the client renders it.
 * @param part - The part as it was written down.
 * @returns The same part in the shape the SDK's client reads.
 */
function toUiPart(part: MessagePart): UiPart {
  if (part.type === "text") return { type: "text", text: part.text };
  if (part.type === "reasoning") return { type: "reasoning", text: part.text };
  if (part.type === "interrupted") return { type: INTERRUPTED_DATA_PART, data: part.reason === undefined ? {} : { reason: part.reason } };
  if (part.type === "failed") {
    const { type: _failed, ...data } = part;
    return { type: FAILED_DATA_PART, data };
  }
  if (part.type === "local-answer") {
    const { type: _answered, ...data } = part;
    return { type: LOCAL_ANSWER_DATA_PART, data };
  }
  if (part.type === "truncated") return { type: TRUNCATED_DATA_PART, data: {} };
  if (part.type === "blocked") return { type: BLOCKED_DATA_PART, data: {} };
  if (part.type === "thinking-time") return { type: THINKING_TIME, data: { ms: part.ms } };
  if (part.type === "attachment") return attachmentPart(part.chip);
  if (part.type === "user-message") {
    const words = part.parts.flatMap((one) => (one.type === "text" ? [one.text] : [])).join("");
    const chips = part.parts.flatMap((one) => (one.type === "attachment" ? [one.chip] : []));
    return { type: USER_MESSAGE_DATA_PART, data: { id: part.id, words, chips, sentAt: part.sentAt } };
  }


  const base = {
    type: `tool-${part.toolName}`,
    toolCallId: part.toolCallId,
    input: part.input,
  };
  if (part.status === "success") {
    return { ...base, state: "output-available", output: part.output } as UiPart;
  }
  if (part.status === "error") {
    // Two fields, and neither of them is the reason. `errorText` carries a
    // key for the panel to translate -- a key rather than a sentence
    // because the row outlives the language it was written in -- or, for a
    // call turned away, the marker that says to draw nothing; and
    // `failureKind` says which of the four endings this was (failed,
    // stopped, turned away, never ran), which is a
    // different question from what to say about it. The model's copy of
    // the reason names hosts, statuses and, for a refused fetch, addresses
    // inside the network, and it stops here.
    // A row stored before a call that never ran had an ending of its own
    // carries the same reason as one, and reads back as one (inner#1620).
    const failure: ToolFailure | undefined =
      part.failure?.forModel === NOTHING_OF_IT_RAN
        ? { kind: "never_ran", forModel: NOTHING_OF_IT_RAN }
        : part.failure === undefined
          ? undefined
          : underUserKey(part.failure);
    return {
      ...base,
      state: "output-error",
      errorText: failure === undefined ? undefined : wireLineOf(failure),
      failureKind: failure?.kind,
    } as UiPart;
  }
  return { ...base, state: "input-available" } as UiPart;
}

/**
 * One stored message as the client's `Chat` takes it.
 *
 * The metadata comes from `@breatic/shared` so that this side and the browser
 * declare the same fields once. The message type itself cannot: `UIMessage`
 * is the SDK's, and shared does not depend on `ai`.
 */
export type StoredUiMessage = UIMessage<StoredMessageMetadata>;

/**
 * Turn stored messages into what the client renders them from.
 *
 * The flat views the row also carries -- `content` and `thinking`, the parts
 * read out as plain strings -- do not come along. They exist so a reader that
 * wants only the prose need not walk the parts, and on the wire they would be
 * a second copy of what the parts already say, which the client would have to
 * keep in step with the first.
 * @param messages - The messages as they were written down.
 * @returns The same messages in the shape the SDK's client holds.
 */
export function toUiMessages(messages: MessageData[]): StoredUiMessage[] {
  return messages.map((message) => ({
    // The row's own id. Keying on anything else -- position, turn index --
    // would be making up something the store already knows.
    id: message.id ?? "",
    role: message.role,
    parts: toUiParts(message.parts),
    metadata: { turnIndex: message.turnIndex, ts: message.ts },
  }));
}
