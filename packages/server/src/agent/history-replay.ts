// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Stored logical history, projected for the current request (inner#1549).
 *
 * A provider caches the prefix of a request and reads it back on the next one
 * only when it is the same, byte for byte. `conversation_messages.for_model`
 * keeps logical messages and picture facts. Replay projects a copy under the
 * current picture policy; unchanged prefixes can still reuse the cache.
 *
 * A reply's thinking can go back only while everything sent before it is what
 * its turn sent: Anthropic's preserved thinking holds "everything you sent
 * before it is unchanged", system and tools included. New reply rows keep a
 * prefix hash per generation step; a step whose prefix or body changed goes
 * back without its thinking. Legacy rows use the turn's prefix hash instead.
 * Taking a block out changes every byte after it,
 * so the replies made while it was there stop matching too, and the ones made
 * after it was gone still match. Putting it back -- the tools or the system
 * prompt change and change back, as the tools do when the user switches the
 * interface language and switches it back -- does the same to the replies
 * made while it was gone, so the blocks kept need not be one run: after A, B,
 * A, A, the first and third keep theirs and the second does not (Anthropic
 * answered all four, with the interface language switched).
 *
 * A row written before any of this was kept is rendered from its parts the
 * way it always was.
 */

import { createHash } from "node:crypto";
import { asSchema } from "ai";
import type { ModelMessage } from "ai";
import { ASK_USER, PROPOSE_CANVAS_ACTION, REQUEST_SPACE_CONTENT, expandAgentPictures, instructionsText, projectAgentRequest } from "@breatic/domain";
import type { AgentPicture, AgentPicturePolicy, ResolvedAgentConfig } from "@breatic/domain";
import { z } from "zod";
import { readCanvasSchema, readDocumentSchema, type ChatAttachedChip, type MessageData, type MessagePart, type ReadCanvas, type ReadDocument } from "@breatic/shared";

import { UNANSWERED_ASK, UNANSWERED_SPACE_REQUEST } from "@server/agent/ask-result.js";
import { toModelMessages } from "@server/agent/model-messages.js";
import { withCurrentReminder } from "@server/agent/user-turn.js";

/** A stored message with durable protocol facts, when available. */
export type ReplayRow = MessageData & {
  /** `conversation_messages.for_model`, unread. */
  forModel: unknown;
};

/** Everything in a request besides its messages: the agent config it ran with. */
export type RequestPrefix = Pick<ResolvedAgentConfig, "instructions" | "tools" | "modelId"> & {
  picturePolicy?: AgentPicturePolicy;
};

const ROLES = new Set(["system", "user", "assistant", "tool"]);

// Read as it was written, never rebuilt: a schema that strips or reorders
// anything would change the bytes this exists to keep.
const sentMessage = z.custom<ModelMessage>((value) => {
  if (value === null || typeof value !== "object") return false;
  const { role, content } = value as { role?: unknown; content?: unknown };
  return typeof role === "string" && ROLES.has(role) && (typeof content === "string" || Array.isArray(content));
});

/**
 * The open Space a message carried, on rows written before inner#2258: which
 * one, the hash of its section, and whether it went in full. Read so such a
 * row still parses; nothing writes it any more.
 */
const snapshot = z.object({ spaceId: z.string(), key: z.string(), full: z.boolean() });
const picture = z.object({ label: z.string(), sourceUrl: z.string(), url: z.string(), sizeBytes: z.number().nonnegative(), mediaType: z.literal("image/jpeg") });
const generationStep = z.object({ messageStart: z.number().int().nonnegative(), messageEnd: z.number().int().nonnegative(), prefixHash: z.string() });

const userForModel = z.object({
  messages: z.array(sentMessage),
  snapshot: snapshot.optional(),
  pictures: z.array(picture).optional(),
});

const replyForModel = z.object({
  messages: z.array(sentMessage),
  prefixHash: z.string(),
  /** The model the turn started on (#1363); absent from rows written before the picker. */
  modelId: z.string().optional(),
  /** The upstream that served the turn's calls, which a segment resumed by an answer to its card stays on (inner#1743). */
  servedUpstream: z.string().optional(),
  /** The account key row the turn ran on, which its resume reads the key back by (inner#1953); absent on our keys. */
  keyId: z.string().optional(),
  turnTokens: z.number(),
  endTokens: z.number(),
  /**
   * Where `endTokens` came from: the provider's own count, or the character
   * fallback when no call reported one. Rows written before inner#1567 have
   * neither, and their count is not trusted to decide a fold.
   */
  endTokensFrom: z.enum(["provider", "chars"]).optional(),
  /**
   * The turn's last call whose usage the provider reported: the hash of the
   * whole request it sent, and how many of this row's messages that request
   * held. The next turn trusts `endTokens` only while its replay of the same
   * prefix hashes the same (inner#1567, design 6.2).
   */
  lastRequest: z.object({ hash: z.string(), messages: z.number().int().nonnegative() }).optional(),
  /** The open Space a resumed segment's own message carried (inner#1542), on rows written before inner#2258. */
  snapshot: snapshot.optional(),
  /**
   * The documents each read this reply made showed, by the read's call id
   * (inner#2258): kept beside the messages the model is sent, never in them,
   * for a document proposal to be checked against.
   */
  readDocuments: z.record(z.string(), z.array(readDocumentSchema)).optional(),
  /**
   * The canvases each read this reply made showed, by the read's call id
   * (inner#2039): kept beside the messages, for a canvas proposal on
   * existing nodes to be checked against.
   */
  readCanvases: z.record(z.string(), z.array(readCanvasSchema)).optional(),
  pictures: z.array(picture).optional(),
  steps: z.array(generationStep).optional(),
  countCoverage: z.object({ version: z.literal(1), turnHash: z.string().optional(), endHash: z.string().optional() }).optional(),
});

/** A user row's logical messages, picture facts and Space snapshot. */
export type UserForModel = z.infer<typeof userForModel>;

/** A reply row's protocol messages, picture facts and request coverage. */
export type ReplyForModel = z.infer<typeof replyForModel>;

// Parts that carry a model's working or only a provider's private payload.
// `custom` holds nothing but `providerOptions`, which goes too.
const THINKING_PARTS = new Set(["reasoning", "reasoning-file", "custom"]);

/**
 * The same messages without the model's thinking.
 *
 * Takes out every reasoning part and every `providerOptions`, on parts and on
 * messages alike: through OpenRouter, the signed `reasoning_details` ride on a
 * step's first tool call, so removing the reasoning parts alone leaves them.
 * An assistant message left with nothing is dropped.
 * @param messages - Messages as they were sent.
 * @returns The messages without thinking.
 * @throws {never} Never.
 */
export function stripThinking(messages: readonly ModelMessage[]): ModelMessage[] {
  return messages.flatMap((message): ModelMessage[] => {
    const { providerOptions: _dropped, ...rest } = message;
    if (typeof rest.content === "string") return [rest];
    const content = (rest.content as ReadonlyArray<{ type: string; providerOptions?: unknown }>)
      .filter((part) => !THINKING_PARTS.has(part.type))
      .map(({ providerOptions: _gone, ...part }) => part);
    if (content.length === 0 && rest.role === "assistant") return [];
    return [{ ...rest, content } as ModelMessage];
  });
}

/**
 * Hash some text.
 * @param text - The text.
 * @returns Its SHA-256, hex.
 * @throws {never} Never.
 */
function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * The hash of a request with no messages yet.
 * @param prefix - The system prompt, tools and model.
 * @returns The hash.
 * @throws {never} Never.
 */
function seedHash(prefix: RequestPrefix): string {
  // The tool definitions as the SDK converts them for the provider.
  const tools = Object.entries(prefix.tools).map(([name, definition]) => [
    name,
    definition.description ?? null,
    asSchema(definition.inputSchema).jsonSchema,
  ]);
  return sha256(JSON.stringify([
    prefix.modelId, instructionsText(prefix.instructions), tools,
    ...(prefix.picturePolicy === undefined ? [] : [{ projectionVersion: 1, ...prefix.picturePolicy }]),
  ]));
}

/**
 * The hash once one more message is added.
 * @param hash - The hash so far.
 * @param message - The message.
 * @returns The new hash.
 * @throws {never} Never.
 */
function extendHash(hash: string, message: ModelMessage): string {
  return sha256(`${hash}\n${JSON.stringify(message)}`);
}

/**
 * The hash of a request's prefix: its system prompt, tools and model, and the
 * messages in front.
 *
 * Built one message at a time, so replay reaches the same value by adding
 * each message as it lays it down.
 * @param prefix - The system prompt, tools and model.
 * @param messages - The messages, oldest first.
 * @returns The hash.
 * @throws {never} Never.
 */
export function prefixHash(prefix: RequestPrefix, messages: readonly ModelMessage[]): string {
  return messages.reduce(extendHash, seedHash(prefix));
}

/** One stored message, as it is replayed. */
export interface ReplayedRow {
  /** The stored message. */
  row: ReplayRow;
  /** What it is sent as. */
  messages: ModelMessage[];
  /** Selected logical messages before the deterministic tool-picture expansion. */
  logicalMessages?: ModelMessage[];
  /** Durable reply facts, when the row kept them. */
  reply?: ReplyForModel;
  /** A reply sent again as it was sent, thinking included. */
  asSent: boolean;
  /** Hash of the projected segment whose provider increment may be reused. */
  turnCoverageHash?: string;
  /** Hash of the entire projected conversation through this row. */
  endCoverageHash?: string;
  /** The reply's `lastRequest` is the prefix this replay lays down, byte for byte. */
  lastRequestMatches?: boolean;
}

/**
 * Whether a reply ended because the model's content review refused it.
 * @param parts - The reply's parts.
 * @returns True when it did.
 * @throws {never} Never.
 */
export function endedRefused(parts: readonly MessagePart[]): boolean {
  return parts.some((part) => part.type === "failed" && part.reason === "content_blocked");
}

/**
 * The turns with a reply the content review refused (inner#2472).
 * @param rows - Stored messages.
 * @returns Their turn indexes.
 * @throws {never} Never.
 */
function refusedTurnsOf(rows: ReadonlyArray<Pick<ReplayRow, "turnIndex" | "parts">>): Set<number> {
  return new Set(rows.flatMap((row) => (endedRefused(row.parts ?? []) ? [row.turnIndex] : [])));
}

/**
 * Stored messages without the turns the content review refused, whole
 * (inner#2472): sent again, what was refused would have every later request
 * refused too. The user still sees them.
 * @param rows - Stored messages.
 * @returns The rest, in order.
 * @throws {never} Never.
 */
export function withoutRefusedTurns<Row extends Pick<ReplayRow, "turnIndex" | "parts">>(rows: readonly Row[]): Row[] {
  const refused = refusedTurnsOf(rows);
  return rows.filter((row) => !refused.has(row.turnIndex));
}

/**
 * Read only validated durable JPEG facts, without importing legacy URLs.
 * @param rows - Stored conversation rows.
 * @returns Their prepared picture facts in row order.
 * @throws {never} Never.
 */
export function pictureFactsOfRows(rows: readonly ReplayRow[]): AgentPicture[] {
  return rows.flatMap((row) => {
    const kept = (row.role === "user" ? userForModel : replyForModel).safeParse(row.forModel);
    return kept.success ? kept.data.pictures ?? [] : [];
  });
}

/**
 * A stored user message with the reminder it was sent with brought up to date
 * (inner#2384): its text parts are replayed as stored except for the retired
 * product-terms sentence.
 * @param message - A stored user message.
 * @returns The message as it is replayed.
 */
function withCurrentRemindersIn(message: ModelMessage): ModelMessage {
  if (message.role !== "user") return message;
  if (typeof message.content === "string") return { ...message, content: withCurrentReminder(message.content) };
  return { ...message, content: message.content.map((part) => (part.type === "text" ? { ...part, text: withCurrentReminder(part.text) } : part)) };
}

/**
 * The history as it is replayed, row by row, oldest first.
 * @param rows - Stored messages, oldest first.
 * @param prefix - What the request carries besides its messages.
 * @param following - Current messages whose pictures participate in the same history budget.
 * @param following.messages - The current turn's logical user messages.
 * @param following.pictures - Their durable prepared JPEG facts.
 * @returns Each row with what it is sent as.
 * @throws {never} Never.
 */
export function replayRows(
  rows: readonly ReplayRow[],
  prefix: RequestPrefix,
  following: { messages: readonly ModelMessage[]; pictures: readonly AgentPicture[] } = { messages: [], pictures: [] },
): ReplayedRow[] {
  const out: ReplayedRow[] = [];
  let hash = seedHash(prefix);
  const facts: AgentPicture[] = [];
  const raw = rows.map((row) => {
    const kept = (row.role === "user" ? userForModel : replyForModel).safeParse(row.forModel);
    if (kept.success) facts.push(...(kept.data.pictures ?? []));
    if (!kept.success) return toModelMessages([row]);
    return row.role === "user" ? kept.data.messages.map(withCurrentRemindersIn) : kept.data.messages;
  });
  facts.push(...following.pictures);
  const original = [...raw.flat(), ...following.messages];
  const projection = prefix.picturePolicy === undefined ? undefined : projectAgentRequest({
    messages: original, pictures: facts, policy: prefix.picturePolicy, phase: "initial",
  });
  let offset = 0;
  const sentPrefix: ModelMessage[] = [];
  const turnsWithReply = new Set<number>();
  const turnUsers = new Map<number, ModelMessage[]>();

  for (const [rowIndex, row] of rows.entries()) {
    const rowOriginal = raw[rowIndex] ?? [];
    const logical = projection?.logicalMessages.slice(offset, offset + rowOriginal.length) ?? structuredClone(rowOriginal);
    const ownChanged = projection?.changedMessageIndices.some((index) => index >= offset && index < offset + rowOriginal.length) ?? false;
    offset += rowOriginal.length;
    let replayed: ReplayedRow;
    if (row.role === "user") {
      replayed = { row, messages: logical, asSent: false };
    } else {
      const kept = replyForModel.safeParse(row.forModel);
      if (!kept.success) replayed = { row, messages: stripThinking(logical), asSent: false };
      else if (kept.data.steps?.length) {
        const messages: ModelMessage[] = [];
        let cursor = 0;
        for (const step of kept.data.steps) {
          if (step.messageStart < cursor || step.messageEnd <= step.messageStart || step.messageEnd > logical.length) continue;
          messages.push(...stripThinking(logical.slice(cursor, step.messageStart)));
          const before = [...sentPrefix, ...(prefix.picturePolicy === undefined ? messages : expandAgentPictures(messages))];
          const body = logical.slice(step.messageStart, step.messageEnd);
          const changed = JSON.stringify(body) !== JSON.stringify(rowOriginal.slice(step.messageStart, step.messageEnd));
          messages.push(...(step.prefixHash === prefixHash(prefix, before) && !changed ? body : stripThinking(body)));
          cursor = step.messageEnd;
        }
        messages.push(...stripThinking(logical.slice(cursor)));
        replayed = { row, messages, reply: kept.data, asSent: !ownChanged && JSON.stringify(messages) === JSON.stringify(rowOriginal) };
      } else if (kept.data.prefixHash === hash && !ownChanged) {
        replayed = { row, messages: logical, reply: kept.data, asSent: true };
      } else {
        replayed = { row, messages: stripThinking(logical), reply: kept.data, asSent: false };
      }
    }
    replayed = { ...replayed, messages: withEveryCallAnswered(replayed.messages) };
    replayed.logicalMessages = replayed.messages;
    if (prefix.picturePolicy !== undefined) replayed.messages = expandAgentPictures(replayed.messages);
    if (row.role === "user") turnUsers.set(row.turnIndex, replayed.messages);
    else {
      const segment = [...(turnsWithReply.has(row.turnIndex) ? [] : turnUsers.get(row.turnIndex) ?? []), ...replayed.messages];
      replayed.turnCoverageHash = prefixHash(prefix, segment);
      turnsWithReply.add(row.turnIndex);
    }
    const last = replayed.reply?.lastRequest;
    if (last !== undefined) {
      replayed.lastRequestMatches = last.messages <= replayed.messages.length &&
        replayed.messages.slice(0, last.messages).reduce(extendHash, hash) === last.hash;
    }
    for (const message of replayed.messages) hash = extendHash(hash, message);
    sentPrefix.push(...replayed.messages);
    replayed.endCoverageHash = hash;
    out.push(replayed);
  }
  return out;
}

/** What the model reads for a call of any other tool that has no result. */
const NO_RESULT = "This call has no result: the turn ended before it did.";

/**
 * What the model reads for a call left with no result.
 * @param toolName - The call's tool.
 * @returns That a card was not answered, for a tool that waits for the
 *   user; otherwise that the turn ended before the call did.
 */
function unansweredNote(toolName: string): string {
  if (toolName === ASK_USER) return UNANSWERED_ASK;
  if (toolName === REQUEST_SPACE_CONTENT) return UNANSWERED_SPACE_REQUEST;
  return NO_RESULT;
}

/**
 * A row's messages with a result for every tool call in them.
 *
 * A call can be left without one in ordinary use: a questionnaire the user
 * never answered, a turn stopped after the model asked for a tool and before
 * it ran. Providers refuse a request holding a call with no result after it,
 * so each such call gets one here, as the request is put together, right
 * after the run of tool messages that follows its call -- the way LangGraph's
 * dangling-call repair and the AI SDK's synthetic denial results do it.
 * Nothing stored changes, and the same row gives the same bytes every time.
 * @param messages - One row's messages, as they are replayed.
 * @returns The same messages, every call answered.
 */
function withEveryCallAnswered(messages: readonly ModelMessage[]): ModelMessage[] {
  const out: ModelMessage[] = [];
  let open: Array<{ toolCallId: string; toolName: string }> = [];
  /** Answer the calls still open, in one tool message after the last one. */
  const close = (): void => {
    if (open.length === 0) return;
    out.push({
      role: "tool",
      content: open.map(({ toolCallId, toolName }) => ({
        type: "tool-result" as const,
        toolCallId,
        toolName,
        output: { type: "error-text" as const, value: unansweredNote(toolName) },
      })),
    });
    open = [];
  };
  for (const message of messages) {
    if (message.role === "tool") {
      const answered = new Set(
        Array.isArray(message.content)
          ? message.content.flatMap((part) => (part.type === "tool-result" ? [part.toolCallId] : []))
          : [],
      );
      open = open.filter((call) => !answered.has(call.toolCallId));
      out.push(message);
      continue;
    }
    close();
    out.push(message);
    if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part.type === "tool-call" && part.providerExecuted !== true) {
          open.push({ toolCallId: part.toolCallId, toolName: part.toolName });
        }
      }
    }
  }
  close();
  return out;
}

/**
 * Each document as the conversation last read it (inner#2258): the newest
 * read of a document replaces the ones before it, whole or in part. A read in
 * a turn the content review refused is one the conversation no longer holds.
 * @param rows - Stored messages, oldest first, as they are replayed.
 * @returns The documents, one per Space.
 * @throws {never} Never.
 */
export function readDocumentsOf(rows: readonly ReplayRow[]): ReadDocument[] {
  const last = new Map<string, ReadDocument>();
  for (const row of withoutRefusedTurns(rows)) {
    if (row.role !== "assistant") continue;
    // Only this field is read: a row whose other fields would not parse still holds what was read.
    const kept = replyForModel.pick({ readDocuments: true }).safeParse(row.forModel);
    if (!kept.success) continue;
    for (const read of Object.values(kept.data.readDocuments ?? {})) {
      for (const document of read) last.set(document.spaceId, document);
    }
  }
  return [...last.values()];
}

/**
 * The read record each attached piece of a canvas carries (inner#2039).
 * @param chips - What a user message attached.
 * @returns The records, in order.
 * @throws {never} Never.
 */
export function canvasReadsOfChips(chips: readonly ChatAttachedChip[]): ReadCanvas[] {
  return chips.flatMap((chip) => {
    const read = chip.type === "canvas" ? readCanvasSchema.safeParse(chip.data_snapshot.read) : undefined;
    return read?.success === true ? [read.data] : [];
  });
}

/** What of a canvas proposal's answer says which nodes of the canvas it changes. */
const proposalAnswer = z.object({
  spaceId: z.string(),
  nodes: z.array(z.object({ existing: z.string().optional(), before: z.unknown().optional(), remove: z.literal(true).optional() })),
  removeEdges: z.array(z.object({ fromIndex: z.number(), toIndex: z.number() })).optional(),
});

/**
 * Canvases as read, without the nodes a canvas proposal changes (inner#2039):
 * the conversation cannot see whether the user pressed the card, so what it
 * read of them no longer holds, and the next proposal on one of them has it
 * read again. A node whose words @ a node it removes, or unwires from it,
 * changes too: those words lose that @. Their edges stay: a change to a node leaves its edges, and an
 * edge a card removed is taken as done when the next card removes it.
 * @param canvases - The canvases as read so far.
 * @param answer - What the proposal tool answered.
 * @returns The canvases.
 * @throws {never} Never.
 */
export function withoutProposed(canvases: readonly ReadCanvas[], answer: unknown): ReadCanvas[] {
  const parsed = proposalAnswer.safeParse(answer);
  if (!parsed.success) return [...canvases];
  const { spaceId, nodes, removeEdges = [] } = parsed.data;
  const changed = new Set(nodes.flatMap((node) => (node.before === undefined ? [] : [node.existing])));
  const removed = new Set(nodes.flatMap((node) => (node.remove === true ? [node.existing] : [])));
  const unwired = new Set(removeEdges.map(({ fromIndex, toIndex }) => `${nodes[fromIndex]?.existing ?? ""}>${nodes[toIndex]?.existing ?? ""}`));
  return canvases.map((canvas) =>
    canvas.spaceId !== spaceId
      ? canvas
      : {
        ...canvas,
        nodes: canvas.nodes.filter((node) =>
          !changed.has(node.id) && !Object.keys(node.mentions ?? {}).some((source) => removed.has(source) || unwired.has(`${source}>${node.id}`))),
      });
}

/** One thing a stored message did to the canvases as read: read some, or proposed changing some nodes. */
type CanvasEvent = { reads: ReadCanvas[] } | { proposed: unknown };

/**
 * What the pieces of a canvas a user message attached recorded as read.
 * @param parts - The message's parts.
 * @returns The records.
 * @throws {never} Never.
 */
function attachedReads(parts: readonly MessagePart[]): ReadCanvas[] {
  return canvasReadsOfChips(parts.flatMap((part) => (part.type === "attachment" ? [part.chip] : [])));
}

/**
 * What a stored message did to the canvases as read, in the order it did it
 * (inner#2039): a reply's Space reads and canvas proposals, and the read
 * record of each piece of a canvas a user message attached, one a reply took
 * in while it ran included.
 * @param row - A stored message.
 * @returns Its events, in order.
 * @throws {never} Never.
 */
function canvasEventsOf(row: ReplayRow): CanvasEvent[] {
  if (row.role !== "assistant") return [{ reads: attachedReads(row.parts ?? []) }];
  // Only this field is read: a row whose other fields would not parse still holds what was read.
  const kept = replyForModel.pick({ readCanvases: true }).safeParse(row.forModel);
  const reads = kept.success ? (kept.data.readCanvases ?? {}) : {};
  const events: CanvasEvent[] = [];
  for (const part of row.parts ?? []) {
    if (part.type === "user-message") events.push({ reads: attachedReads(part.parts) });
    if (part.type !== "tool") continue;
    const read = reads[part.toolCallId];
    if (read !== undefined) events.push({ reads: read });
    else if (part.toolName === PROPOSE_CANVAS_ACTION && part.status === "success") events.push({ proposed: part.output });
  }
  return events;
}

/**
 * Canvases as read so far with newer reads laid over them (inner#2039): each
 * node as its newest read showed it, and each edge as the newest read of the
 * node it goes into had it.
 * @param known - The canvases as read so far.
 * @param reads - Newer reads, oldest first.
 * @returns The canvases, one per Space.
 * @throws {never} Never.
 */
export function withCanvasReads(known: readonly ReadCanvas[], reads: readonly ReadCanvas[]): ReadCanvas[] {
  const last = new Map(known.map((canvas) => [canvas.spaceId, canvas]));
  for (const read of reads) {
    const before = last.get(read.spaceId);
    const shown = new Set(read.nodes.map((node) => node.id));
    const nodes = new Map((before?.nodes ?? []).map((node) => [node.id, node]));
    for (const node of read.nodes) nodes.set(node.id, node);
    const edges = (before?.edges ?? []).filter((edge) => !shown.has(edge.target));
    last.set(read.spaceId, { spaceId: read.spaceId, spaceName: read.spaceName, nodes: [...nodes.values()], edges: [...edges, ...read.edges] });
  }
  return [...last.values()];
}

/**
 * Each canvas as the conversation last read it (inner#2039). Of a turn the
 * content review refused, its reads do not count, and its proposals do: the
 * user may have pressed their cards (inner#2472).
 * @param rows - Stored messages, oldest first, as they are replayed.
 * @returns The canvases, one per Space.
 * @throws {never} Never.
 */
export function readCanvasesOf(rows: readonly ReplayRow[]): ReadCanvas[] {
  const refused = refusedTurnsOf(rows);
  const events = rows.flatMap((row) => canvasEventsOf(row).filter((event) => "proposed" in event || !refused.has(row.turnIndex)));
  return events.reduce<ReadCanvas[]>(
    (canvases, event) => ("reads" in event ? withCanvasReads(canvases, event.reads) : withoutProposed(canvases, event.proposed)),
    [],
  );
}
