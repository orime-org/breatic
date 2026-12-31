// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Main Agent — streaming chat with AI SDK.
 *
 * Replaces the Python ToolCallRunner with AI SDK's built-in
 * `streamText()`, whose tool-call loop is bounded by `stopWhen`.
 */

import { randomUUID } from "node:crypto";
import { parseCreditDecimal, ASK_AWAITING_DATA_PART, FAILED_DATA_PART, INTERRUPTED_DATA_PART, TRUNCATED_DATA_PART, USER_MESSAGE_DATA_PART } from "@breatic/shared";

import { createUIMessageStream, stepCountIs, wrapLanguageModel } from "ai";
import { CHARGE_DESCRIPTIONS, gradeFailure, ModelStopped, provider, streamTextRetry } from "@breatic/domain";
import { ON_OUR_KEYS, turnKeysOf, type TurnKeys } from "@server/agent/turn-keys.js";
import type { ModelMessage, Tool, ToolSet, UIMessage, UIMessageChunk, UIMessageStreamWriter } from "ai";
import type { PreparedCall } from "@breatic/provider";
import {
  buildAgentConfig,
  finalizeTurn,
  AWAITS_USER,
  agentPictureOutputOf,
  expandAgentPictures,
  instructionsForAgentMemory,
  projectAgentRequest,
  pictureMiddleware,
  PROPOSE_CANVAS_ACTION,
} from "@breatic/domain";
import type { AgentGenerationStep, AgentPicture, PrepareAgentPictures, ResolvedAgentConfig } from "@breatic/domain";
import { buildSystemPrompt } from "@server/agent/context.js";
import { userClockNote } from "@server/agent/user-clock.js";
import { getAgentConfig, getStorageAdapter } from "@breatic/core";
import { assetService, creditLotService, createUsageRecorder, watchModelCalls, type ModelCallWatch } from "@breatic/domain";
import { runAfterReply } from "@server/utils/after-reply.js";
import { acceptedAgentUploadSchema, type AcceptedAgentUpload, type ReadDocument } from "@breatic/shared";
import { ACCOUNT_FROZEN_STOP, guardAgentTools } from "@server/agent/account-run-access.js";
import { saveToStorageFor } from "@server/agent/save-to-storage.js";
import { agentMemoryFor } from "@server/agent/agent-memory.js";
import { projectRecordsFor } from "@server/agent/project-records.js";
import { makePageLinks, pageLinksForTurn, type PageLinks } from "@server/agent/page-links.js";
import { getCompletionInbox } from "@server/modules/completion-inbox/completion-inbox.js";
import { readPagesFor } from "@server/agent/read-pages.js";
import { turnToolsContext } from "@server/agent/turn-tools-context.js";
import { buildTurnContext } from "@server/agent/turn-context.js";
import type { ChatAttachedChip, ChatSpaceContext, ConsentSnapshot, MessagePart, ReadCanvas, ToolFailure } from "@breatic/shared";
import { FAILURE_LINES, wireLineOf, withCanvasReads, withoutProposed, wordsForTitle } from "@breatic/shared";
import { continuationMessageForModel } from "@server/agent/user-turn.js";
import type { PreparedPicture, UserTurn } from "@server/agent/user-turn.js";
import * as messageRepo from "@server/modules/conversation/conversation-message.repo.js";
import { toStoredParts } from "@server/modules/conversation/message-part-mapping.js";
import * as conversationService from "@server/modules/conversation/conversation.service.js";
import { foldIfTooLong } from "@server/agent/turn-fold.js";
import { knownTokensAtStart, requestTokens } from "@server/agent/request-size.js";
import type { Assembly, FoldResult, FoldTrigger, TurnIdentity } from "@server/agent/turn-fold.js";
import { claimFirstMilestone, currentConsent, getContext, serverAnalyticsWanted, trackServerEvent } from "@breatic/core";
import { logger } from "@breatic/core";
import { noteFailedCall, readContextOverflow, unrecognised400, type ContextOverflow } from "@breatic/provider";
import { failureFrame } from "@server/agent/failure-frame.js";
import { canvasReadsOfChips, endedRefused, pictureFactsOfRows, prefixHash, readCanvasesOf, readDocumentsOf, replayRows, stripThinking, withoutRefusedTurns } from "@server/agent/history-replay.js";
import type { ReplyForModel, UserForModel } from "@server/agent/history-replay.js";
import { endingNote } from "@server/agent/model-messages.js";
import { inProgressStep, noteUsage, replyTokens, type ReportedUsage, type SettledCalls } from "@server/agent/reply-for-model.js";
import { measureMessages } from "@server/agent/payload-size.js";
import { withModelOutputs } from "@server/agent/stored-model-output.js";
import { endingOf, endingWithNothingRun, logToolFailure } from "@server/agent/tool-ending.js";
import { askResultForModel, SECOND_QUESTION_TURNED_AWAY, turnedAwayForModel } from "@server/agent/ask-result.js";
import type { CardResult, TurnedAwayCall } from "@server/agent/ask-result.js";
import { picturePreparerFor } from "@server/agent/prepare-pictures.js";
import { userMessageData, type TakenMessage, type TurnHooks } from "@server/agent/taken-message.js";
import { prepareUserMessage, type PrepareUserMessageWith } from "@server/agent/prepare-user-message.js";
import { ShutdownAbort, stoppedByShutdown } from "@server/agent/shutdown-flag.js";

/**
 * What opened a segment of a turn: the user's message, or the user's
 * answer to a card the turn stopped at -- a questionnaire (inner#1542) or a
 * request to read Spaces (inner#1552).
 */
type Opening =
  | {
      kind: "message";
      clockNote: string;
      turn: UserTurn;
      /** The cards this message closed instead of answering them. */
      closedAsks: string[];
    }
  | {
      kind: "answer";
      clockNote: string;
      space: ChatSpaceContext;
      toolCallId: string;
      /** The call's output as the store now holds it. */
      output: unknown;
    };

/**
 * What a stream returns when the same reply goes on with another stream: the
 * user sent something during its last step (inner#1717), or that step was cut
 * at the output limit (inner#2166).
 */
const CARRY_ON = Symbol("carry on");

/** What a waiting card is settled with when the user writes a message instead. */
const REPLIED_IN_CHAT: CardResult = { repliedInChat: true };

/**
 * What the model is told when its answer was cut at the output limit and the
 * turn goes on by itself (inner#2166).
 */
const CUT_AT_THE_LIMIT =
  "[This is not from the user: your answer reached the output limit and was cut off there. Go on from exactly where " +
  "its words stop, without repeating them or mentioning this. A tool call it broke off in was not made: make it again, " +
  "in smaller parts if it can be split. If no words were written yet, the thinking used up the limit: think briefly and answer.]";

/**
 * What a client is told when the turn's own code fails.
 *
 * Deliberately not the underlying message: provider failures carry endpoint
 * URLs and key hints, and ours carry file paths.
 */
const FAILED_TEXT = "The assistant could not finish this turn.";

/**
 * Main Agent for streaming chat interactions.
 *
 * Reads who is speaking and where -- userId, conversationId, projectId -- from
 * the AsyncLocalStorage context (set by the chat run, `chat-run.ts`). What the
 * turn runs against is not in there: the memories and the history
 * are read here, after the turn has said what it holds, because they are this
 * turn's own working rather than anything about the request.
 */
export class MainAgent {
  /**
   * The current request-scoped store (userId, conversationId, projectId) from
   * AsyncLocalStorage.
   * @returns The active request context for this agent turn.
   */
  private get ctx(): ReturnType<typeof getContext> {
    return getContext();
  }

  /**
   * Run a streaming chat turn with the user.
   * @param userMessage - The user's text message
   * @param signal - Raised when the user stops the run, the conversation is
   *   deleted or the server shuts down.
   *   Absent means this caller has no way to stop the turn.
   * @param attached - What the user attached to the message, in order.
   * @param timeZone - The zone the user's browser reported, if any.
   * @param space - The project's Spaces, the current one and the nodes selected on it.
   * @param modelId - The model the route resolved for this turn (#1363); the default when absent.
   * @param hooks - What the run lends the turn: the messages it takes in, its charge key, how it hears the end (inner#1717).
   * @returns The turn, as the SDK's own message chunks.
   */
  async chat(
    userMessage: string,
    signal?: AbortSignal,
    attached: readonly ChatAttachedChip[] = [],
    timeZone?: string,
    space: ChatSpaceContext = {},
    modelId?: string,
    hooks: TurnHooks = {},
  ): Promise<ReadableStream<UIMessageChunk>> {
    return this.runTurn(userMessage, attached, signal, timeZone, space, modelId, hooks);
  }

  /**
   * Everything a turn does before the model is called.
   * @param said - What the user typed
   * @param attached - What the user attached, stored beside the typed words
   * @param signal - Raised when the user stops the run, the conversation is
   *   deleted or the server shuts down.
   * @param timeZone - The zone the user's browser reported, if any
   * @param space - The project's Spaces, the current one and the nodes selected on it
   * @param modelId - The model the route resolved for this turn
   * @param hooks - What the run lends the turn.
   * @returns The turn, as the SDK's own message chunks.
   */
  private async runTurn(
    said: string,
    attached: readonly ChatAttachedChip[],
    signal: AbortSignal | undefined,
    timeZone: string | undefined,
    space: ChatSpaceContext,
    modelId: string | undefined,
    hooks: TurnHooks,
  ): Promise<ReadableStream<UIMessageChunk>> {
    const { conversationId } = this.ctx;

    // Save what the user said. The turn it opened is what the rest of this
    // run is filed under: the reply goes in it, and billing builds a stable
    // refKey from it (`turn:${conversationId}:${turnIndex}`) that survives
    // retries — see domain/src/credit/creditLot.service.ts `chargeOnce`. A run
    // that answers a row a dead run left is charged under a key of its own
    // (`hooks.operationKey`, `chat-run.ts`).
    //
    // Every card still waiting is closed by this message, in the same
    // transaction: its result says the user wrote a message instead, and is
    // kept beside the call in the row that asked, under that call's own tool.
    const { turnIndex, closedAsks } = await messageRepo.addUserMessage(
      conversationId,
      {
        role: "user",
        parts: [
          ...attached.map((chip): MessagePart => ({ type: "attachment", chip })),
          { type: "text", text: said },
        ],
      },
      (toolCallId, toolName) => ({ output: REPLIED_IN_CHAT, forModel: askResultForModel(toolCallId, REPLIED_IN_CHAT, toolName) }),
      hooks.messageId === undefined ? {} : { messageId: hooks.messageId },
    );

    // A conversation takes its name from the first thing said in it, so this
    // is the moment it gets one -- after the write above, which is what there
    // is to name it after. Sent on the stream rather than left for the client
    // to work out: the list and the header are showing a placeholder right
    // now, and nothing else would ever correct them.
    const title = await conversationService.titleForTurn(
      conversationId,
      wordsForTitle(attached, said),
    );

    // Everything slow happens inside the stream, not before it. The three
    // round trips for memory, the conversation and its history all used to
    // run before the stream was even opened -- so
    // nothing of the turn could reach the user until they were done, the
    // first word of the reply included, which is the one thing they were
    // waiting for.
    //
    // The user's clock opens this turn's message, on its own line, ahead of
    // any attached content, so it never sits under the "User message"
    // heading. The system prompt does not carry it. The user's Spaces
    // follow it, read fresh with each message. Storage keeps the logical
    // message and picture facts; each request projects a copy under its
    // picture policy. Unchanged prefixes can reuse the provider's cache.
    const opening: Opening = {
      kind: "message",
      clockNote: userClockNote(new Date(), timeZone),
      turn: { ...space, chips: attached, message: said },
      closedAsks,
    };
    await hooks.beforeStream?.(turnIndex);
    return this.runStream(opening, turnIndex, title, signal, modelId, undefined, hooks, await turnKeysOf(this.ctx.projectId));
  }

  /**
   * Resume a turn that stopped at a card, once the user's answer has been
   * taken: a questionnaire's (inner#1542) or a Space request's (inner#1552).
   *
   * The answer is already in the store -- the route settled it before calling
   * this -- so what runs here is the turn's next segment: the paused turn as
   * history, the answer as the call's result, and the model asked again.
   * @param toolCallId - The call answered.
   * @param output - The call's output as the store now holds it, which is
   *   what the card draws; the model's copy of the result is in the store.
   * @param turnIndex - The turn that asked.
   * @param signal - Raised when the user stops the run, the conversation is
   *   deleted or the server shuts down.
   * @param timeZone - The zone the user's browser reported, if any.
   * @param space - The project's Spaces, the current one and the nodes selected on it.
   * @param modelId - The model the turn started on, as the route resolved it (#1363).
   * @param upstream - The upstream that served the paused segment, which the
   *   resumed one stays on so the turn's thinking reaches the same backend.
   * @param hooks - What the run lends the turn (inner#1717).
   * @returns The segment, as the SDK's own message chunks.
   */
  async answer(
    toolCallId: string,
    output: unknown,
    turnIndex: number,
    signal?: AbortSignal,
    timeZone?: string,
    space: ChatSpaceContext = {},
    modelId?: string,
    upstream?: string,
    hooks: TurnHooks = {},
  ): Promise<ReadableStream<UIMessageChunk>> {
    const opening: Opening = {
      kind: "answer",
      clockNote: userClockNote(new Date(), timeZone),
      space,
      toolCallId,
      output,
    };
    await hooks.beforeStream?.(turnIndex);
    return this.runStream(opening, turnIndex, null, signal, modelId, upstream, hooks, await turnKeysOf(this.ctx.projectId, { keyId: hooks.resumeKeyId }));
  }

  /**
   * The turn, as a stream of the SDK's own message chunks.
   *
   * What used to be a loop translating each model part into an event of our
   * own is now two things: the SDK's stream merged in as it is, and the
   * turn's obligations settled once at the end. The protocol carries text,
   * reasoning and every state of a tool call without us naming any of them,
   * which is the whole reason for the move -- a tool's arguments and its
   * result reach the client because the protocol has a place for them, not
   * because we remembered to forward them.
   *
   * What the turn owes at the end lives in `onFinish`: the reply is written
   * down, the tokens are charged for, and one line says how it went. That
   * callback runs when the stream ends *and* when a reader lets go of it --
   * the SDK attaches it to both `flush` and `cancel` -- so a closed page
   * still closes the books. Folding memory is not among them: it belongs in
   * front of the call whose request it can shorten, at the start of the turn
   * or between its steps, or right after a call the provider turned away.
   * Assembling what the model is asked happens inside `execute`, not before
   * the stream is built. Everything it takes -- the two memory reads,
   * the conversation and its history -- is time the
   * user spends in front of a screen where nothing has happened, and a
   * stream that exists already has somewhere to put the name in the meantime.
   * @param opening - What opened this segment: the user's message (the
   *   clock, Spaces, attachments and typed words, laid out with each
   *   assembly), or the answer to the card or read the turn stopped at.
   * @param turnIndex - The turn this run answers. A parameter and not a
   *   context field: it is known one line before the call, both the reply and
   *   the charge are filed under it, and neither has anything sensible to do
   *   with a turn it could not identify.
   * @param title - What the conversation is called now, or null when there was
   *   nothing to name it after. An already-named conversation answers with
   *   the name it has (`conversation.service.ts` returns it rather than
   *   null), so this is sent on every turn and the client writes down the
   *   same name again -- which is what keeps the list and the header from
   *   showing a placeholder after the turn that named it.
   * @param signal - Raised when the user stops the run, the conversation is
   *   deleted or the server shuts down.
   * @param requestedModel - The model the route resolved for this turn (#1363).
   * @param resumeOn - The upstream a resumed segment stays on.
   * @param hooks - What the run lends the turn (inner#1717).
   * @param turnKeys - The keys the turn runs on, or why they could not be read (inner#1953).
   * @returns The turn's chunks, in the SDK's own protocol.
   */
  private runStream(
    opening: Opening,
    turnIndex: number,
    title: string | null,
    signal?: AbortSignal,
    requestedModel?: string,
    resumeOn?: string,
    hooks: TurnHooks = {},
    turnKeys: TurnKeys = ON_OUR_KEYS,
  ): ReadableStream<UIMessageChunk> {
    const { userId, conversationId, projectId } = this.ctx;
    // The account key row the turn runs on (inner#1953): its calls are recorded under it at no credits, its reply
    // records it for a resumed segment, and a later lookup asks with it. Null on our keys.
    const keyId = "failed" in turnKeys ? null : turnKeys.keyId;
    const keys = "failed" in turnKeys ? undefined : turnKeys.keys;
    const { keyOwner } = turnKeys;
    const agentCfg = getAgentConfig();
    // The asking browser's choice, held for the end of the turn, which can
    // run after the request that started it has returned.
    const consent = currentConsent();
    let turnStudioId = "";

    // What the turn ended up running on, for the charge at the end. Settled
    // inside `execute`, which is where the config is assembled.
    let modelId = "";
    // The tool set the model ran with, for writing down what each call gave
    // it. Settled with `modelId`, after any fold, so it is the set of the call
    // that produced the reply.
    let turnTools: Readonly<Record<string, Tool>> = {};

    // The card this segment stopped at, if it did, and the ones put in the
    // same step after it. Decided when the model's stream finishes: a tool in
    // `AWAITS_USER` has no `execute`, so the SDK stops the step at it and never
    // consults `stopWhen` (`ai@7.0.68` `dist/index.js:10046-10053`).
    let awaitingCall: string | undefined;
    // The tool of that card: a read of Spaces is answered by the page itself (inner#2258).
    let awaitingTool: string | undefined;
    let turnedAwayCalls: TurnedAwayCall[] = [];
    // Media a questionnaire may show: what `search_images` returned in this
    // conversation, read from the history and added to as this turn searches.
    const vouchedMedia = new Set<string>();
    // The links web_fetch may read (inner#1664): the history's, this turn's
    // message and what this turn's tools come back with; the turns folded into
    // memory are read only when a link misses those, once per turn.
    let pageLinks: PageLinks | undefined;
    let foldedLinks: Promise<PageLinks> | undefined;
    /** Capability, tool set and preparation cache remain fixed through consolidation. */
    let fixedAgentConfig: ResolvedAgentConfig | undefined;
    let preparePictures: PrepareAgentPictures | undefined;
    let preparedTurn: UserTurn | undefined;
    let requestPictureFacts: AgentPicture[] = [];
    /** Where the stretch of thinking now open began, if one is. */
    let thinkingOpenedAt: number | undefined;
    /** The id of the thinking part now open on the wire, if one is. */
    let openThinkingId: string | undefined;
    /** How long the turn has thought so far, summed over closed stretches. */
    let thoughtForMs = 0;
    /** Count the stretch now open, if one is, and leave none open. */
    const closeThinking = (): void => {
      if (thinkingOpenedAt === undefined) return;
      thoughtForMs += Date.now() - thinkingOpenedAt;
      thinkingOpenedAt = undefined;
    };
    /** Whether the user has been told how long the turn thought. */
    let thoughtSaid = false;
    /**
     * Tell the user how long the turn thought, once it is known to end
     * here; said once a turn, by whichever ending gets there first.
     * @param writer - The stream the turn is written to.
     */
    const sayThoughtFor = (writer: UIMessageStreamWriter): void => {
      if (thoughtSaid) return;
      // A turn ended inside a thought never streams its end, so every page
      // would keep drawing it as still thinking; the store closes it.
      if (openThinkingId !== undefined) writer.write({ type: "reasoning-end", id: openThinkingId });
      openThinkingId = undefined;
      closeThinking();
      if (thoughtForMs > 0) writer.write({ type: "data-thinking-time", data: { ms: thoughtForMs } });
      thoughtSaid = true;
    };

    // Every paid call this turn makes is recorded where it happens, one row
    // each (#296); the turn is charged what those rows add up to. Model calls
    // are recorded as each one's response arrives, never from `result.usage`:
    // that getter calls `consumeStream()`, and on the exit that matters most --
    // a stop mid-loop -- reading it would drive the rest of the loop after
    // the turn was stopped.
    const usage = createUsageRecorder({
      // A segment resumed after a card is charged on its own: the
      // charge below is taken once per key, and the segment that asked has
      // already settled under the turn's.
      operationKey:
        hooks.operationKey ??
        (opening.kind === "answer"
          ? `turn:${conversationId}:${String(turnIndex)}:answer:${opening.toolCallId}`
          : `turn:${conversationId}:${String(turnIndex)}`),
      feature: "chat_turn",
      actorUserId: userId,
      projectId,
      onMissingCost: (row) =>
        logger.error({ row, userId, conversationId }, "agent_usage_cost_missing"),
      ...(keyId === null ? {} : { keyId }),
    });
    // Set once the model is known; records the turn's model calls.
    let calls: ModelCallWatch | undefined;

    // The SDK does not throw when the provider fails. It puts an `error`
    // chunk on the stream and closes it normally, so nothing rejects and
    // nothing is there to catch: an expired key, a 429 past the retry budget
    // and a bad model id all end a turn that, read from the outside, looks
    // like one that finished. The chunk is what says otherwise, and the
    // stream's `onError` below is handed it -- so that one callback covers
    // both a provider that failed and our own code throwing.
    let failure: unknown;
    /**
     * The error behind a model stream's failure, which the wire carries only
     * as the user's line: the one behind its error chunk -- the provider's, or
     * our own step code's -- or the one made for a reply the content filter
     * ended, which has no error chunk.
     */
    let streamFailure: unknown;

    // How each tool call that came back with nothing ended, by call id.
    //
    // Kept because the protocol does not carry it: the SDK replaces every
    // error text on the wire with one generic line, deliberately, since the
    // same channel also carries provider failures that name endpoints and
    // hint at keys. That is the right call for the wire and the wrong one for
    // the record -- a stored "An error occurred." is what the model reads
    // back next turn, so it cannot tell a refused connection from a bad
    // argument and cannot do anything differently. This callback is handed
    // the error itself, before any of that.
    const howToolEnded = new Map<string, ToolFailure>();
    /**
     * How a tool call that failed ended. Every tool reads its abort as the
     * user stopping it; one a shutdown stopped failed (inner#1717).
     * @param err - What the call failed with.
     * @returns The ending to record.
     */
    const toolEndingOf = (err: unknown): ToolFailure => {
      if (signal?.reason === ACCOUNT_FROZEN_STOP) return { kind: "user_aborted", userKey: FAILURE_LINES.stopped, forModel: "Account access ended the Agent wait; original accepted work has its own outcome." };
      const ending = endingOf(err);
      return ending.kind === "user_aborted" && stoppedByShutdown(signal) ? endingOf(new ShutdownAbort()) : ending;
    };
    /** What a tool answered, for calls whose result chunk never got read. */
    const whatToolAnswered = new Map<string, unknown>();

    // Durable protocol facts for the reply row (`for_model`): each finished
    // step's messages in order, plus the prefix hash of each generation.
    // Picture projection can change later requests without rewriting these
    // facts. Provider counts size the turn only while their coverage holds.
    const steps: ModelMessage[][] = [];
    const generationSteps: AgentGenerationStep[] = [];
    let generationPrefix = "";
    let lastRequest: ModelMessage[] = [];
    let prefixChangedDuringTurn = false;
    let completeUsage = true;
    // True while the last finished step ended on a provider error and no later
    // request has started: that step is partial and went nowhere.
    let lastStepUnsent = false;
    let reported: ReportedUsage = {};
    // The assembly the turn sends, once it has been read; a fold replaces it.
    let sent: Assembly | undefined;
    /** The reply's id, on its `start` frame and on its stored row. */
    const replyId = randomUUID();
    const acceptedUploads = new Map<string, AcceptedAgentUpload[]>();
    let replyPersisted = false;
    /**
     * Persist a delayed committed fact against its exact original stopped tool.
     * @param toolCallId - The original SDK tool call.
     * @param upload - The committed original grant.
     */
    const attachAccepted = async (toolCallId: string, upload: AcceptedAgentUpload): Promise<void> => {
      if (!await messageRepo.attachAcceptedUpload(replyId, toolCallId, upload)) throw new Error("Original accepted-upload tool record is unavailable");
    };
    /**
     * Record grant acceptance independently of the Agent wait and its wire result.
     * @param accepted - The committed grant bound to the original SDK call.
     */
    const onAccepted = (accepted: AcceptedAgentUpload & { toolCallId?: string }): void => {
      const { toolCallId } = accepted;
      if (toolCallId === undefined) {
        logger.error({ userId, projectId, conversationId, replyId, uploadId: accepted.uploadId }, "agent_accepted_upload_missing_tool_call");
        return;
      }
      const upload = acceptedAgentUploadSchema.parse({ uploadId: accepted.uploadId, deadlineAt: accepted.deadlineAt });
      const previous = acceptedUploads.get(toolCallId) ?? [];
      if (!previous.some((entry) => entry.uploadId === upload.uploadId)) acceptedUploads.set(toolCallId, [...previous, upload]);
      if (replyPersisted) runAfterReply({ task: "accepted_upload_association", userId, projectId, conversationId, replyId, toolCallId, uploadId: upload.uploadId }, () => attachAccepted(toolCallId, upload));
    };
    // Input plus output the provider reported for the conversation's latest
    // call, the count the next call is checked against: the previous turn's
    // until this turn's first call reports. A fold voids it: it measured the
    // request before the fold.
    let lastCallTotal: number | undefined;
    // The request now going out, and the latest one whose call reported its
    // usage: the next turn checks its replayed prefix against this one before
    // it trusts the count (design 6.2).
    let pendingRequest: { hash: string; messages: number } | undefined;
    let reportedRequest: { hash: string; messages: number } | undefined;
    // Folds set off by the provider turning a call away, this turn.
    let overflowFolds = 0;
    // Calls cut at the output limit that the turn went on after by itself.
    let lengthContinuations = 0;
    // A fold of this turn could not start or failed. The turn folds no more:
    // its window and the consolidation model are the same, so a second try
    // pays again for the same answer (design 6.4).
    let foldFailed = false;
    // The turn ended because its request could not be made to fit.
    let tooLong = false;

    // The messages the user sent while the turn ran, each with the user
    // message the model was given for it and the step it was read at: the
    // number of steps the turn had finished, across every stream of it
    // (inner#1717). The one record every reader of the turn's messages goes
    // by -- the requests, the folds, the stored reply and its replayed copy.
    const takenIn: Array<{ item: TakenMessage; message: ModelMessage; pictures: readonly PreparedPicture[]; position: number }> = [];
    // Taken with the opening, read in the first step.
    let alsoTaken = hooks.alsoTaken ?? [];
    // What the turn's tools work against: the opening's Spaces, until a
    // message taken in carries others; each later step and stream uses the
    // latest (inner#1717).
    const toolSpace = {
      // Each document as the conversation last read it, read from the history
      // the turn is first assembled from (inner#2258).
      readDocuments: [] as ReadDocument[],
      // Each canvas as the conversation last read it, the pieces of a canvas
      // this turn's messages attached included (inner#2039).
      readCanvases: [] as ReadCanvas[],
      spaces: (opening.kind === "message" ? opening.turn.spaces : opening.space.spaces) ?? [],
      changed: false,
    };

    /**
     * What preparing a user message needs of this turn, once it is assembled.
     * @param agentConfig - The turn's resolved configuration.
     * @returns The turn's side of the preparation.
     */
    const preparingWith = (agentConfig: ResolvedAgentConfig): PrepareUserMessageWith => ({
      seesPictures: agentConfig.seesPictures,
      preparePictures: preparePictures!,
      pageLinks: pageLinks!,
      ...(signal === undefined ? {} : { signal }),
    });

    /**
     * The user messages taken in at a step.
     * @param position - The step.
     * @returns The messages, in the order they were taken.
     */
    const takenAt = (position: number): ModelMessage[] =>
      takenIn.filter((t) => t.position === position).map((t) => t.message);

    /**
     * Finished steps with the messages taken in before each, in the order the
     * model read them; with `andNext`, the ones taken for the step after.
     * @param stepList - The steps' messages.
     * @param andNext - Whether to add what was taken for the next step.
     * @returns The messages.
     */
    const withTaken = (stepList: readonly ModelMessage[][], andNext = true): ModelMessage[] => [
      ...stepList.flatMap((step, i) => [...takenAt(i), ...step]),
      ...(andNext ? takenAt(stepList.length) : []),
    ];

    /**
     * Take messages in: make each the user message the model is given, keep
     * it in the record and say it on the wire, before the step that reads it.
     * @param writer - The stream the turn is written to.
     * @param items - What the run handed over.
     * @returns The user messages, in order.
     */
    const takeIn = async (writer: UIMessageStreamWriter, items: readonly TakenMessage[]): Promise<ModelMessage[]> => {
      const out: ModelMessage[] = [];
      for (const item of items) {
        const prepared = await prepareUserMessage(
          { clockNote: userClockNote(new Date(item.sentAt), item.timeZone), turn: { ...item.space, chips: item.chips, message: item.message } },
          preparingWith(sent!.agentConfig),
        );
        requestPictureFacts = [...requestPictureFacts, ...prepared.pictures];
        if (item.space.spaces !== undefined) {
          toolSpace.spaces = item.space.spaces;
          toolSpace.changed = true;
        }
        const attachedReads = canvasReadsOfChips(item.chips);
        if (attachedReads.length > 0) {
          toolSpace.readCanvases = withCanvasReads(toolSpace.readCanvases, attachedReads);
          toolSpace.changed = true;
        }
        takenIn.push({ item, message: prepared.message, pictures: prepared.pictures, position: steps.length });
        writer.write({
          type: USER_MESSAGE_DATA_PART,
          data: userMessageData(item),
        });
        out.push(prepared.message);
      }
      return out;
    };

    /**
     * The reply's durable protocol facts: the finished steps, the step
     * the turn ended inside, and a note when it did not end on its own.
     * @param ended - How the turn ended and what it left behind.
     * @param ended.exit - How the turn ended.
     * @param ended.stored - The reply's parts as they are stored, which say how
     *   the turn ended.
     * @param ended.parts - The reply's parts, as the user received them.
     * @param ended.tools - The turn's tools.
     * @param ended.settled - How the turn's calls ended.
     * @returns The copy, or undefined when the model was never asked.
     * @throws {never} Never; a step that cannot be rebuilt is left out.
     */
    const keptOfReply = async (ended: {
      exit: "aborted" | "failed" | "too_long" | "blocked" | "completed";
      stored: readonly MessagePart[];
      parts: UIMessage["parts"];
      tools: ToolSet;
      settled: SettledCalls;
    }): Promise<ReplyForModel | undefined> => {
      if (sent === undefined) return undefined;
      // A partial step nothing carried on is rebuilt from what reached the user.
      const sentOn = lastStepUnsent ? steps.slice(0, -1) : steps;
      // The messages taken in go back where the model read them (inner#1717).
      const collected = withTaken(sentOn);
      let unfinished: ModelMessage[] = [];
      if (ended.exit === "aborted" || ended.exit === "failed") {
        try {
          unfinished = await inProgressStep(ended.parts, sentOn.length, ended.tools, ended.settled, collected);
        } catch (err) {
          // Left out, the step reaches later turns only as the note below.
          logger.error({ err, userId, conversationId, projectId, turnIndex }, "turn_unfinished_step_unconvertible");
        }
      }
      // A segment paused at a card has not ended: its answer is
      // appended to this copy and must follow the call it answers.
      const note = ended.exit === "blocked" ? undefined : endingNote(ended.stored);
      // A resumed segment's own message is kept in its row, since no user's
      // row holds it; its hash is of everything before that message, which is
      // what the next request will have sent ahead of this row.
      const own = opening.kind === "answer" ? sent.userKept.messages : [];
      const ahead = opening.kind === "answer" ? sent.messages.slice(0, -own.length) : sent.messages;
      const messages: ModelMessage[] = [
        ...own,
        ...collected,
        // Every call in a kept copy has its result: a second question turned
        // away in the step that stopped gets its refusal here.
        ...(ended.exit === "blocked" && turnedAwayCalls.length > 0 ? [turnedAwayForModel(turnedAwayCalls)] : []),
        ...unfinished,
        ...(note === undefined ? [] : [{ role: "assistant" as const, content: note }]),
      ];
      const keptSteps = generationSteps.slice(0, sentOn.length);
      const pictureFacts = [
        ...steps.flat().flatMap((message) => message.role === "tool" ? message.content.flatMap((part) =>
          part.type === "tool-result" ? agentPictureOutputOf(part.output)?.pictures ?? [] : [],
        ) : []),
        ...takenIn.flatMap((t) => t.pictures),
      ];
      const complete = ended.exit === "completed" && !lastStepUnsent && completeUsage && !prefixChangedDuringTurn &&
        unfinished.length === 0 && note === undefined && messages.at(-1)?.role === "assistant" &&
        reported.firstInput !== undefined && reported.lastInput !== undefined && reported.lastOutput !== undefined;
      const sentSegment = expandAgentPictures([...sent.userKept.messages, ...messages.slice(own.length)]);
      return {
        messages,
        prefixHash: prefixHash(sent.agentConfig, ahead),
        // The model this turn started on, which a segment resumed by an
        // answer to its card runs on too (#1363), and the upstream that
        // served it, which the resumed segment stays on (inner#1743).
        modelId: sent.agentConfig.modelId,
        ...(calls?.served() === undefined ? {} : { servedUpstream: calls.served() }),
        // The account key row it ran on, which a resumed segment reads its key back by (inner#1953).
        ...(keyId === null ? {} : { keyId }),
        steps: keptSteps,
        ...(pictureFacts.length === 0 ? {} : { pictures: pictureFacts }),
        countCoverage: {
          version: 1,
          ...(complete ? {
            turnHash: prefixHash(sent.agentConfig, sentSegment),
            endHash: prefixHash(sent.agentConfig, [...ahead, ...expandAgentPictures(messages)]),
          } : {}),
        },
        ...(reportedRequest === undefined ? {} : { lastRequest: reportedRequest }),
        ...replyTokens(reported, {
          user: measureMessages(sent.userKept.messages),
          // A resumed segment's own message is the `user` above; counted once.
          reply: measureMessages(messages.slice(own.length)),
          request: requestTokens(sent),
        }),
      };
    };

    /**
     * Read everything the model is given, and lay it out as it will be sent.
     *
     * Repeatable on purpose: a consolidation changes both halves of what this
     * reads — the watermark shortens the history, and the folded turns land in
     * the memory entries and the progress note — so the turn runs it again afterwards rather than editing the first
     * result, which would leave the folded turns missing from both places.
     * @returns The request, and what it was built from.
     */
    const assemble = async (): Promise<Assembly> => {
      // The running turn is left out of the history on purpose. Its message
      // is put in front of the model separately, below, so a copy in the
      // history would be the same question asked twice.
      //
      // A resumed segment is the exception: the turn it resumes is its
      // history, the paused reply with the answer appended to it included.
      const { memoryContext, history, watermark, projectInstructions, role, agentName } = await buildTurnContext(
        userId,
        conversationId,
        projectId,
        opening.kind === "answer" ? turnIndex + 1 : turnIndex,
      );

      for (const row of history) {
        for (const part of row.parts) {
          if (part.type === "tool" && part.toolName === "search_images" && part.status === "success") {
            for (const url of searchedPictures(part.output)) vouchedMedia.add(url);
          }
        }
      }
      const storage = await getStorageAdapter();
      // The history above the watermark is added each time it is read.
      pageLinks ??= makePageLinks();
      for (const row of history) pageLinks.addRow(row);
      // The instructions are text the Project's members wrote (#1400).
      if (projectInstructions !== undefined) pageLinks.addUserMessage({ role: "user", content: projectInstructions });

      if (preparePictures === undefined) {
        turnStudioId = await assetService.resolveOwnerStudioId(projectId);
        const pictureIdentity = { projectId, userId, studioId: turnStudioId, waits: getCompletionInbox(), accountIdentity: hooks.accountIdentity };
        preparePictures = picturePreparerFor(pictureIdentity);
      }

      // One factory decides model, instructions and tools — see
      // domain/agent/agent-config.ts for why nothing else may assemble them.
      const firstAssembly = fixedAgentConfig === undefined;
      fixedAgentConfig ??= await buildAgentConfig({
        basePrompt: buildSystemPrompt(), memoryContext, projectInstructions, role, agentName,
        ...(requestedModel === undefined ? {} : { modelId: requestedModel }),
        ...(signal === undefined ? {} : { signal }),
        toolContext: {
          mediaUrlAllowed: (url) => storage.keyFromUrl(url) !== null || vouchedMedia.has(url),
          pageUrlFor: async (url) => {
            const held = pageLinks?.urlFor(url);
            if (held !== undefined) return held;
            foldedLinks ??= pageLinksForTurn(conversationId, watermark).catch((err: unknown) => {
              // A failed read is tried again on the next miss.
              foldedLinks = undefined;
              throw err;
            });
            return (await foldedLinks).urlFor(url);
          },
          preparePictures,
          // Whether a model-calling tool is offered, and the keys its calls go out on (inner#1953).
          ...(keys === undefined ? {} : { keys }),
          // Whose key that is to the user the turn answers, so a tool's key failure says whose it was.
          ...(keys === undefined || keyOwner === undefined ? {} : { keyHolder: keyOwner === userId ? "self" : "admin" }),
          // The Spaces a request to read Spaces may name: this turn's list.
          spaces: (opening.kind === "message" ? opening.turn.spaces : opening.space.spaces) ?? [],
        },
      });
      const agentConfig: ResolvedAgentConfig = firstAssembly ? fixedAgentConfig : {
        ...fixedAgentConfig,
        instructions: instructionsForAgentMemory(fixedAgentConfig.instructions.base, memoryContext, projectInstructions, role, agentName),
      };
      // What a document proposal is checked against: each document as the
      // conversation last read it. Read from the history the turn first
      // assembles, which a resumed segment's read answer is in; a fold later
      // in the turn takes no read away from it.
      if (firstAssembly) {
        toolSpace.readDocuments = readDocumentsOf(history);
        // The running turn's own message is not in the history (see assemble).
        const opened = opening.kind === "message" ? canvasReadsOfChips(opening.turn.chips) : [];
        toolSpace.readCanvases = withCanvasReads(readCanvasesOf(history), opened);
        toolSpace.changed = true;
      }
      let userMessage: ModelMessage;
      if (opening.kind === "message") {
        const prepared = await prepareUserMessage(
          { clockNote: opening.clockNote, turn: preparedTurn ?? opening.turn },
          preparingWith(agentConfig),
        );
        preparedTurn = prepared.turn;
        userMessage = prepared.message;
      } else {
        userMessage = { role: "user", content: continuationMessageForModel(opening.clockNote, opening.space) };
        pageLinks.addUserMessage(userMessage);
      }
      const replayable = withoutRefusedTurns(history);
      requestPictureFacts = [
        ...pictureFactsOfRows(replayable),
        ...(preparedTurn?.pictures ?? []),
        ...takenIn.flatMap((t) => t.pictures),
      ];
      const replayed = replayRows(replayable, agentConfig, { messages: [userMessage], pictures: preparedTurn?.pictures ?? [] });
      // Keep logical facts before projection so a later turn can reselect pictures.
      const userKept: UserForModel = {
        messages: [userMessage],
        ...((preparedTurn?.pictures?.length ?? 0) === 0 ? {} : { pictures: [...preparedTurn!.pictures!] }),
      };
      const logical = [...replayed.flatMap((one) => one.logicalMessages ?? one.messages), userMessage];
      const projection = agentConfig.picturePolicy === undefined ? undefined : projectAgentRequest({
        messages: logical, pictures: requestPictureFacts, policy: agentConfig.picturePolicy, phase: "initial",
      });
      if ((projection?.changedMessageIndices.length ?? 0) > 0) prefixChangedDuringTurn = true;
      return {
        agentConfig,
        replayed,
        watermark,
        ...(role === undefined ? {} : { role }),
        userKept,
        messages: projection?.messages ?? logical,
        logicalMessages: projection?.logicalMessages ?? logical,
      };
    };

    /**
     * Who the folds of this turn are for, and how the user hears of one.
     * @param writer - The stream the turn is written to.
     * @returns The identity a fold is run under.
     */
    const foldFor = (writer: UIMessageStreamWriter): TurnIdentity => ({
      userId,
      conversationId,
      projectId,
      turnIndex,
      ...(signal ? { signal } : {}),
      // A fold is a model call of its own, seconds long, with somebody
      // watching. This does not make the wait shorter; it makes it
      // explainable. Transient, like the heartbeat: it is a word about the
      // turn, not a piece of the answer, so it must not become a message part
      // or count as the turn having started to speak.
      onStart: () => writer.write({ type: "data-memory-consolidating", transient: true, data: {} }),
    });

    /**
     * Fold when the request does not fit, unless a fold of this turn already
     * failed: then a precheck sends as it stands, and an overflow ends as one
     * whose fold moved nothing.
     * @param writer - The stream the turn is written to.
     * @param finished - This turn's finished steps, as they go back to the model.
     * @param trigger - What set it off.
     * @returns How it ended; see {@link FoldResult}.
     */
    const fold = async (writer: UIMessageStreamWriter, finished: readonly ModelMessage[], trigger: FoldTrigger): Promise<FoldResult> => {
      if (foldFailed) return trigger.kind === "precheck" ? "none" : "untouched";
      const result = await foldIfTooLong(sent!, finished, foldFor(writer), trigger);
      if (result === "untouched") foldFailed = true;
      return result;
    };

    /**
     * Keep this turn's message as it is about to go out, so later turns send
     * it again as it is. Losing the copy costs this turn nothing: later turns
     * render the message from its parts the way they always did, so the
     * cache stops matching from this message on and this turn's reply goes
     * back without its thinking. A resumed segment's own message is kept in
     * its reply row instead: the user's row of this turn holds the message
     * that opened it.
     * @param assembly - What is about to be sent.
     * @throws {never} Never; a failed write is logged.
     */
    const keepUserMessage = async (assembly: Assembly): Promise<void> => {
      if (opening.kind !== "message") return;
      try {
        await messageRepo.setUserForModel(conversationId, turnIndex, assembly.userKept);
      } catch (err) {
        logger.error({ err, userId, conversationId, projectId, turnIndex }, "turn_user_for_model_write_failed");
      }
    };

    /**
     * Read everything again after a fold moved the watermark, and make it what
     * the turn sends from now on.
     *
     * A failure here ends the turn as failed: what is still in hand was read
     * at the old watermark and with the old memory, and sending it, or folding
     * from it again, would repeat a refKey and write turns already in memory
     * a second time.
     * @returns The new assembly.
     * @throws {unknown} Whatever the reassembly threw.
     */
    const reassemble = async (): Promise<Assembly> => {
      try {
        sent = await assemble();
      } catch (err) {
        logger.error({ err, userId, conversationId, projectId, turnIndex }, "turn_reassembly_failed");
        throw err;
      }
      await keepUserMessage(sent);
      return sent;
    };

    /**
     * The messages a stream that carries on after a fold starts from: the
     * reassembled history and message, then this turn's finished steps. A fold
     * changed the memory in the prefix, so no thinking replayed after it is
     * what its turn sent; the steps go without it, signatures included.
     * @param assembly - The reassembled request.
     * @returns The messages.
     */
    const carriedOn = (assembly: Assembly): ModelMessage[] => [...assembly.messages, ...withTaken(steps.map((step) => stripThinking(step)))];

    /**
     * Ask the model, once everything it needs has been read, and carry the
     * turn on through any fold its requests need (inner#1567, design 6.4).
     *
     * Before each call, the provider's last count is checked against the
     * window; past it, the oldest turns are folded first. A call the provider
     * turns away as too long is not shown to the user: the turn folds and a
     * new stream carries on inside the same reply, with the finished steps as
     * they ran, so no tool runs twice. What the user sent during a last step
     * is read the same way, in one more stream of the same reply.
     * @param writer - The stream the turn is written to.
     * @throws {unknown} When the turn fails; the stream's `onError` records it.
     */
    const askTheModel = async (writer: UIMessageStreamWriter): Promise<void> => {
      // The payer's key row is gone or could not be read: the turn ends here, asking no model on any other key.
      if ("failed" in turnKeys) throw turnKeys.failed;
      sent = await assemble();
      if (sent.agentConfig.contextWindowFallback === true) {
        logger.warn({ userId, conversationId, model: sent.agentConfig.modelId, window: sent.agentConfig.contextWindow }, "agent_context_window_fallback");
      }
      const knownAtStart = knownTokensAtStart(sent.replayed);
      const opened = await fold(writer, [], { kind: "precheck", at: "start", known: knownAtStart });
      signal?.throwIfAborted();
      // The last count the conversation has stands for the first call until
      // that call reports. A fold voids it, and one that could not run is not
      // tried again before the call.
      lastCallTotal = opened === "none" ? knownAtStart : undefined;
      if (opened === "moved") await reassemble();
      else await keepUserMessage(sent);

      const { agentConfig } = sent;
      modelId = agentConfig.modelId;
      turnTools = agentConfig.tools;
      // The studio whose material a proposal may name: the project's owner,
      // which is also where a saved picture is charged.
      const studioId = await assetService.resolveOwnerStudioId(projectId);
      turnStudioId = studioId;
      // Chat is the one call site that asks for reasoning: it plans,
      // searches and decides between tools, and shows its working. It is
      // also the one whose prefix repeats -- every step of a turn and every
      // later turn resends it -- so it is the one that asks for caching.
      const wants = { thinking: true, cache: agentCfg.prompt_cache_ttl, session: conversationId };
      const route = resumeOn === undefined ? undefined : { mode: "upstream" as const, upstream: resumeOn };
      const prepared = provider().llm.prepare(agentConfig.modelId, wants, route, keys);
      const watch = watchModelCalls(usage, { model: agentConfig.modelId, description: CHARGE_DESCRIPTIONS.agentChat, keyId }, prepared.pendingCosts, provider().llm);
      calls = watch;

      let messages = sent.messages;
      for (;;) {
        const outcome = await streamOnce(writer, { messages, prepared, watch, studioId });
        if (outcome === undefined) return;
        // What the user sent during the last step, or a step cut at the output
        // limit: the same reply goes on from the request that step sent, as the
        // SDK goes on to its next step, so the request keeps the prefix it had.
        if (outcome === CARRY_ON) {
          messages = [...lastRequest, ...steps.at(-1)!, ...takenAt(steps.length)];
          continue;
        }

        overflowFolds += 1;
        const folded = await fold(writer, withTaken(steps.map((step) => stripThinking(step))), {
          kind: "overflow",
          overflow: outcome.overflow,
          known: lastCallTotal,
          attempt: overflowFolds,
          error: outcome.error,
        });
        signal?.throwIfAborted();
        if (folded === "too_long") {
          // Not an error frame: the panel shows the reason in the reply and
          // offers no "send it again", which would only fail the same way.
          tooLong = true;
          sayThoughtFor(writer);
          writer.write({ type: FAILED_DATA_PART, data: { reason: "too_long" } });
          writer.write({ type: "finish" });
          return;
        }
        if (folded !== "moved") {
          // Nothing moved, so what would go out is what was just turned away.
          throw new Error(`The fold after a context overflow ended ${folded}; the request was not sent again.`, { cause: outcome.error });
        }
        lastCallTotal = undefined;
        prefixChangedDuringTurn = true;
        messages = carriedOn(await reassemble());
      }
    };

    /**
     * Run one model stream of the turn and write it to the user.
     *
     * Everything goes out as it comes except the `finish` and the first error,
     * held until the stream ends. When that first error is a call the provider
     * turned away as too long, the turn folds instead and neither goes out.
     * Otherwise the error goes out after the thinking figure and everything
     * else, followed only by the held `finish`: the SDK carries on past a
     * provider's error chunk when the step's tool calls ran, and the panel
     * reads nothing after an error frame. Any later error is dropped, as the
     * panel would never read it.
     * @param writer - The stream the turn is written to.
     * @param run - What this stream starts from.
     * @param run.messages - The messages it starts from.
     * @param run.prepared - The model, as provider prepared it for the turn.
     * @param run.watch - The turn's recorder of model calls.
     * @param run.studioId - The studio whose material a proposal may name.
     * @returns The overflow that cut this stream short, CARRY_ON when one more
     *   stream of the same reply reads what the user sent during its last step
     *   or goes on from an answer cut at the output limit, or undefined when
     *   the stream ended the turn.
     */
    const streamOnce = async (
      writer: UIMessageStreamWriter,
      run: {
        messages: ModelMessage[];
        prepared: PreparedCall;
        watch: ModelCallWatch;
        studioId: string;
      },
    ): Promise<{ error: unknown; overflow: ContextOverflow } | typeof CARRY_ON | undefined> => {
      const { prepared, watch, studioId } = run;
      // Whether this stream ended its last step with nothing left to run,
      // under the step ceiling, so what the user sent meanwhile is read in
      // one more stream of the same reply instead of waiting for the next run.
      let mayCarryOn = false;
      // Whether its last step was cut at the output limit with the turn free to go on from there.
      let cutShort = false;
      // `failed` and `turnedAway` are set from the stream's own error callback,
      // which has run for every error chunk by the time the user sees the
      // stream end, and before the stream's end callback. A reply the content
      // filter ended has no error chunk: the end callback sets `refused`, and
      // `failed` with it.
      const seen: { failed?: true; refused?: true; turnedAway?: { error: unknown; overflow: ContextOverflow } } = {};
      /**
       * The tools' context for the Spaces the turn works against now. The
       * paying tools record their calls on this turn's recorder, the save
       * stores for this project and user, the canvas proposal check reads
       * material for this studio, the document proposal checks against the
       * documents this conversation read, and the record tools read this user's
       * records in this project. Cast because the tool set arrives as a
       * plain record, whose context type the SDK reads as absent; each tool's
       * `contextSchema` is what checks this at run time, before its `execute`.
       * @returns The context, by tool.
       */
      const toolsContextNow = (): never => {
        toolSpace.changed = false;
        const saveIdentity = { projectId, userId, waits: getCompletionInbox(), accountIdentity: hooks.accountIdentity, onAccepted };
        return turnToolsContext(sent!.agentConfig.tools, usage, {
          saveToStorage: saveToStorageFor(saveIdentity),
          studioId,
          projectId,
          actorUserId: userId,
          readDocuments: toolSpace.readDocuments,
          readCanvases: toolSpace.readCanvases,
          records: projectRecordsFor({ userId, projectId, conversationId, turnIndex, spaces: toolSpace.spaces }),
          memory: agentMemoryFor({ userId, projectId, conversationId }),
          readPages: readPagesFor({ userId, waits: getCompletionInbox() }),
          completionWaits: getCompletionInbox(),
        }) as never;
      };
      const result = streamTextRetry({
        model: wrapLanguageModel({ model: prepared.model, middleware: pictureMiddleware }),
        ...prepared.options,
        system: prepared.system(sent!.agentConfig.instructions),
        messages: run.messages,
        prepareStep: async ({ messages: stepMessages }) => {
          signal?.throwIfAborted();
          await hooks.admit?.();
          signal?.throwIfAborted();
          // The SDK carries the previous projected request plus the new step.
          // Keep its omissions for this run; raw response steps remain separate
          // so the next turn can reconstruct all original picture facts.
          let logical = stepMessages;
          let instructions: ReturnType<PreparedCall["system"]> | undefined;
          // Checked against the provider's count for this turn's previous call
          // (the first call was checked before the stream); a fold voids it
          // until the next call reports, so two folds always have a call
          // between them.
          if (steps.length > 0) {
            const folded = await fold(writer, withTaken(steps.map((step) => stripThinking(step))), {
              kind: "precheck",
              at: "step",
              known: lastCallTotal,
            });
            signal?.throwIfAborted();
            if (folded === "moved") {
              lastCallTotal = undefined;
              prefixChangedDuringTurn = true;
              const next = await reassemble();
              logical = carriedOn(next);
              instructions = prepared.system(next.agentConfig.instructions);
            }
          }
          // What the user sent meanwhile goes at the end of this step's request,
          // one user message each, unless this is the turn's last step: what is
          // left then opens the next run (inner#1717). The messages taken before
          // ride in the request the SDK carries from step to step.
          if (alsoTaken.length > 0) {
            logical = [...logical, ...(await takeIn(writer, alsoTaken))];
            alsoTaken = [];
          }
          if (hooks.drain !== undefined && steps.length < agentCfg.max_tool_iterations - 1) {
            const got = await hooks.drain();
            if (got.length > 0) logical = [...logical, ...(await takeIn(writer, got))];
          }
          const current = sent!;
          const { agentConfig } = current;
          const own = opening.kind === "answer" ? current.userKept.messages.length : 0;
          const offset = (current.logicalMessages ?? current.messages).length;
          const activeSteps = generationSteps.map((step) => ({
            ...step,
            messageStart: offset + step.messageStart - own,
            messageEnd: offset + step.messageEnd - own,
          }));
          const projected = agentConfig.picturePolicy === undefined ? undefined : projectAgentRequest({
            messages: logical, pictures: requestPictureFacts, policy: agentConfig.picturePolicy, phase: "step",
            steps: activeSteps, prefixHash: (prefix) => prefixHash(agentConfig, prefix),
          });
          const actual = projected?.messages ?? logical;
          if (lastRequest.length > 0 && JSON.stringify(actual.slice(0, lastRequest.length)) !== JSON.stringify(lastRequest)) prefixChangedDuringTurn = true;
          lastRequest = structuredClone(actual);
          generationPrefix = prefixHash(agentConfig, actual);
          // What this call sends, as the next turn will find it in the reply
          // row: the hash of the whole request and how many of the row's
          // messages it holds. Kept once the call reports its usage.
          pendingRequest = { hash: generationPrefix, messages: actual.length - (current.messages.length - own) };
          reportedRequest = undefined;
          return {
            messages: actual,
            ...(instructions === undefined ? {} : { instructions }),
            // A message taken in for this step carried Spaces: the tools work against them from here on.
            ...(toolSpace.changed ? { toolsContext: toolsContextNow() } : {}),
          };
        },
        tools: hooks.admit ? guardAgentTools(sent!.agentConfig.tools, hooks.admit) : sent!.agentConfig.tools,
        toolsContext: toolsContextNow(),
        // One ceiling for the whole turn, every stream of it together: a
        // stream that carries on after a fold has the steps already taken
        // counted against it.
        stopWhen: stepCountIs(Math.max(1, agentCfg.max_tool_iterations - steps.length)),
        // Per call, which is the only unit there is: the `stopWhen` above
        // lets one turn make many, and each of them is bounded by this. An
        // answer with no ceiling is carried whole by every later turn's
        // history.
        maxOutputTokens: agentCfg.max_output_tokens,
        // The run's stop reaches the model here. Without it a stop would end
        // only the reading and the settling, and the model would keep
        // running: a signal handed in here ends the stream within
        // milliseconds, makes no further model call, and is passed on to
        // every tool the turn invokes.
        abortSignal: signal,
        // How long the model thought, summed across the stretches it thought
        // in. The provider says when each one opens and closes, so this is
        // measured rather than inferred from what came after it -- the gap
        // between a stretch ending and the next part starting is a tool call
        // and a round trip, which is not thinking.
        onChunk: ({ chunk }) => {
          if (chunk.type === "reasoning-start") thinkingOpenedAt = Date.now();
          else if (chunk.type === "reasoning-end" && thinkingOpenedAt !== undefined) {
            thoughtForMs += Date.now() - thinkingOpenedAt;
            thinkingOpenedAt = undefined;
          } else if (chunk.type === "tool-error" && !howToolEnded.has(chunk.toolCallId)) {
            // Recorded as it arrives rather than at the end of the step. A
            // call whose arguments the model shaped wrongly is refused at the
            // door: the SDK never runs it, so `onToolExecutionEnd` never fires,
            // and a turn stopped before the step ends never reaches
            // `onStepFinish` -- left to that, the refusal would be stored as a
            // failure with nothing said why. What arrives is a string -- the
            // SDK renders the error with `toString()` -- reading
            // `AI_InvalidToolInputError: ...` with the schema complaint after
            // it, which is what the model needs to send the call again. First
            // account of a call wins, here and below, so which of the two ran
            // first stops mattering.
            howToolEnded.set(chunk.toolCallId, toolEndingOf(chunk.error));
          }
        },
        // Fires when a model response is parsed, before the tools it asked
        // for run: a turn stopped while a tool is running has still paid for
        // the call that asked for it. A call the provider turned away never
        // gets here, so it is neither recorded nor charged.
        onLanguageModelCallEnd: (event) => {
          // A call cut at the output limit leaves the user a reply cut short, or none at all; which backend served it is
          // the only lead when that limit was not ours (inner#2217).
          if (event.finishReason === "length") {
            logger.warn(
              {
                userId,
                conversationId,
                modelId,
                upstream: provider().llm.servedBy(event),
                backend: provider().llm.backendOf(event),
                outputTokens: event.usage.outputTokens,
                reasoningTokens: event.usage.outputTokenDetails?.reasoningTokens,
                maxOutputTokens: agentCfg.max_output_tokens,
              },
              "agent_call_hit_output_limit",
            );
          }
          watch.callEnded(event);
          reported = noteUsage(reported, event.usage);
          const { inputTokens, outputTokens } = event.usage;
          if (inputTokens === undefined || outputTokens === undefined) {
            completeUsage = false;
            lastCallTotal = undefined;
          } else {
            lastCallTotal = inputTokens + outputTokens;
            reportedRequest = pendingRequest;
          }
        },
        // Fires as each request is about to go out, after the previous
        // step's onStepFinish: the request carries that step as it is.
        onStepStart: () => {
          lastStepUnsent = false;
        },
        onStepFinish: (step) => {
          const own = opening.kind === "answer" ? sent!.userKept.messages.length : 0;
          // The messages taken in up to and with this step sit ahead of it.
          const messageStart = own + steps.flat().length + takenIn.filter((t) => t.position <= steps.length).length;
          generationSteps.push({ messageStart, messageEnd: messageStart + step.response.messages.length, prefixHash: generationPrefix });
          steps.push(step.response.messages);
          lastStepUnsent = step.finishReason === "error";
        },
        onToolExecutionEnd: ({ toolCall, toolOutput }) => {
          // Both endings are kept, because the chunk carrying either one can
          // be thrown away before anything reads it: the SDK reports a tool
          // ending first and enqueues it after, and a turn that ends in
          // between loses what was enqueued. The part is then left saying the
          // call is still running, and the only account of it left anywhere
          // is this one.
          if (toolOutput.type === "tool-error") {
            if (howToolEnded.has(toolCall.toolCallId)) return;
            const ending = toolEndingOf(toolOutput.error);
            howToolEnded.set(toolCall.toolCallId, ending);
            logToolFailure(toolOutput.error, ending, { toolName: toolCall.toolName, toolCallId: toolCall.toolCallId, userId, conversationId, projectId });
            return;
          }
          whatToolAnswered.set(toolCall.toolCallId, toolOutput.output);
          // A picture found in this turn may be shown on a questionnaire the
          // model puts later in the same turn.
          if (toolCall.toolName === "search_images") {
            for (const url of searchedPictures(toolOutput.output)) vouchedMedia.add(url);
          }
          // A page this turn found or read may be read later in the same turn.
          pageLinks?.addToolResult(toolCall.toolName, toolOutput.output);
          // A node a proposal changes is read again before the next proposal on it (inner#2039).
          if (toolCall.toolName === PROPOSE_CANVAS_ACTION) {
            toolSpace.readCanvases = withoutProposed(toolSpace.readCanvases, toolOutput.output);
            toolSpace.changed = true;
          }
        },
        // Records nothing a failure itself: the same failure reaches the end of
        // the stream as an error chunk and is recorded there, alongside the
        // ones our own code throws, and recording it twice would put two lines
        // in the log for one failed turn. It replaces the default, which writes
        // the provider's error -- endpoint and key hints included -- straight
        // to the console, around our logger. What it does do is tell an
        // overflow apart, which the turn folds for instead of failing, and
        // note a 400 nobody recognised, so the wording list can learn it.
        // The first error decides: an overflow after another error, in a step
        // the SDK carried on to, comes on a turn that has already failed.
        onError: ({ error }) => {
          const overflow = readContextOverflow(error);
          if (overflow === undefined) {
            const unknown400 = unrecognised400(error);
            if (unknown400 !== undefined) {
              const { level, ...why } = gradeFailure(error);
              logger[level]({ ...unknown400, ...why, userId, conversationId, turnIndex, model: modelId }, "agent_unrecognised_400");
            }
            // What reaches the turn's `onError` is the line the user is shown.
            streamFailure ??= error;
          } else if (seen.failed !== true) {
            seen.turnedAway = { error, overflow };
            return;
          }
          seen.failed = true;
        },
        // Whether the model runs out of room is not ours to decide; whether
        // the user is told it happened is. Said on the wire rather than
        // only in storage, because this is the one signal the browser cannot
        // work out for itself -- the same reason a failed turn puts its own
        // mark on the reply as it happens. The SDK turns the frame into a
        // part of the reply, which is what carries it into storage and back.
        // A stream cut short by an overflow after one of its steps finished
        // still ends here (one turned away on its first call records no step,
        // and the SDK skips this callback); the turn has not ended, so none of
        // this is said on it.
        onFinish: ({ finishReason, toolCalls }) => {
          if (seen.turnedAway !== undefined) return;
          // Said its piece with steps to spare: the end is decided once what
          // waits has been looked at, below.
          if (finishReason === "stop" && seen.failed !== true && hooks.drain !== undefined && steps.length < agentCfg.max_tool_iterations) {
            mayCarryOn = true;
            return;
          }
          if (finishReason === "length") {
            // The user is told only when the turn cannot go on by itself.
            if (
              seen.failed !== true && toolCalls.length === 0 &&
              lengthContinuations < agentCfg.length_continuations_per_turn && steps.length < agentCfg.max_tool_iterations
            ) {
              cutShort = true;
              return;
            }
            writer.write({ type: TRUNCATED_DATA_PART, data: {} });
          }
          // The stream carries no error for a reply the content filter ended,
          // so the failure is made here and told below as any other is.
          if (finishReason === "content-filter" && seen.failed !== true && signal?.aborted !== true) {
            streamFailure = new ModelStopped(finishReason, "the content filter ended the reply");
            noteFailedCall(streamFailure, { model: modelId, upstream: watch.served() });
            seen.failed = true;
            seen.refused = true;
          }
          // Said on the wire for the same reason as the one above: the SDK
          // turns the frame into a part of the reply, so the figure reaches
          // the user as the turn ends, ahead of an error the stream held.
          // A turn that never gets here is told after the stream, or at the
          // end of `execute`, or, when stopped, has the figure written into
          // its stored parts at the exit below.
          sayThoughtFor(writer);
          // The step stopped at a card when it holds a call to a tool that
          // waits for the user (`AWAITS_USER`) the schema took and nothing
          // has answered. The first, whichever tool made it, is the one the
          // turn waits on; any later one in the step is turned away. Said on the wire here, while the writer is still open, so
          // the panel draws the card as waiting rather than as a call that
          // came to nothing -- the rule lives on this side only. Written last,
          // so it is the last part of the segment that asked: the browser
          // splits the reply there once the user answers and the turn
          // resumes in the same message. A stream that met an error, in its
          // last step or one the SDK carried on past, is a failed turn, stored
          // with its calls as never run, so it names no card.
          const asks =
            finishReason === "error" || seen.failed === true
              ? []
              : toolCalls
                .filter((call) => AWAITS_USER.includes(call.toolName) && call.invalid !== true && !howToolEnded.has(call.toolCallId))
                .map(({ toolCallId, toolName }) => ({ toolCallId, toolName }));
          if (asks[0] !== undefined) {
            awaitingCall = asks[0].toolCallId;
            awaitingTool = asks[0].toolName;
            turnedAwayCalls = asks.slice(1);
            writer.write({ type: ASK_AWAITING_DATA_PART, data: { toolCallId: awaitingCall } });
          }
        },
      });

      // The one field the wire has for a failure, filled with the line a
      // user is shown. Left to its default the SDK writes one fixed English
      // sentence here -- a default that exists so a server does not leak its
      // own error text, which a translation key does not do either. Without
      // this the panel has nothing to go on until the turn is stored and read
      // back, so the same failure reads one way while it happens and another
      // after a reload.
      // A call turned away to steer the model has no line; what goes out for
      // it says so, and the panel draws nothing.
      const reader = result
        .toUIMessageStream({ sendStart: false, onError: (err) => wireLineOf(endingOf(err)) })
        .getReader();
      let finished: UIMessageChunk | undefined;
      let failed: UIMessageChunk | undefined;
      // Calls whose arguments have started and not finished arriving.
      const openCalls = new Set<string>();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.type === "error") {
          failed ??= value;
          continue;
        }
        if (value.type === "finish") {
          finished = value;
          continue;
        }
        if (value.type === "tool-input-start") openCalls.add(value.toolCallId);
        else if (value.type === "tool-input-available" || value.type === "tool-input-error") openCalls.delete(value.toolCallId);
        if (value.type === "reasoning-start") openThinkingId = value.id;
        else if (value.type === "reasoning-end") openThinkingId = undefined;
        else if (value.type === "finish-step" && openThinkingId !== undefined) {
          // A step the provider broke off inside a thought ends it with no
          // `reasoning-end`, and the browser's `finish-step` stops tracking
          // the part and leaves it marked as thinking (`ai@7.0.68`
          // `process-ui-message-stream.ts:883-887`).
          writer.write({ type: "reasoning-end", id: openThinkingId });
          openThinkingId = undefined;
        }
        writer.write(value);
      }
      if (seen.turnedAway !== undefined) return seen.turnedAway;
      if (cutShort && failed === undefined && signal?.aborted !== true) {
        lengthContinuations += 1;
        // A provider can leave the thought or the call it was cut inside open.
        closeThinking();
        for (const toolCallId of openCalls) {
          const ending = endingWithNothingRun(false);
          howToolEnded.set(toolCallId, ending);
          writer.write({ type: "tool-output-error", toolCallId, errorText: wireLineOf(ending) });
        }
        // Without its thinking: a thought cut short carries no signature, and a provider that signs them refuses it.
        const said = stripThinking(steps.at(-1)!);
        steps[steps.length - 1] = [...said, { role: "user", content: CUT_AT_THE_LIMIT }];
        const { messageStart, ...sentAs } = generationSteps.at(-1)!;
        generationSteps[generationSteps.length - 1] = { ...sentAs, messageStart, messageEnd: messageStart + said.length };
        return CARRY_ON;
      }
      if (mayCarryOn && failed === undefined && signal?.aborted !== true) {
        const got = await hooks.drain!();
        if (got.length > 0) {
          await takeIn(writer, got);
          return CARRY_ON;
        }
        sayThoughtFor(writer);
      }
      if (seen.refused === true) failed ??= { type: "error", errorText: wireLineOf(endingOf(streamFailure)) };
      if (failed !== undefined) {
        if (signal?.aborted !== true) sayThoughtFor(writer);
        writer.write({ type: FAILED_DATA_PART, data: failureFrame(streamFailure, keyOwner) });
        writer.write(failed);
      }
      if (finished !== undefined) writer.write(finished);
      return undefined;
    };

    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        // The reply is named before anything else is written, under the id it
        // is stored with: a frame ahead of `start` would make the page draw the
        // reply under a name of its own, then a second copy under this one.
        writer.write({ type: "start", messageId: replyId });
        // A conversation is named after the first thing said in it, and the
        // name is settled before the model is asked anything. Written ahead
        // of everything below so the panel and the list stop showing a
        // placeholder while the rest of this is still going on.
        if (title !== null) {
          writer.write({ type: "data-conversation-titled", data: { title } });
        }
        // The cards a message closed, so the panel shows them as replied to.
        if (opening.kind === "message") {
          for (const toolCallId of opening.closedAsks) writer.write({ type: "data-ask-replied", data: { toolCallId } });
        }
        try {
          await askTheModel(writer);
        } catch (err) {
          // Before a model stream exists, the SDK cannot emit its own abort.
          // Pass the same stop through its wire protocol; ordinary failures
          // still reach the single application error logger below.
          if (signal?.aborted === true && err === signal.reason) {
            if (!stoppedByShutdown(signal)) writer.write({ type: "abort" });
          } else {
            // Said before the error frame the SDK writes for this throw: the
            // page draws a failed reply only from this mark (inner#1717).
            sayThoughtFor(writer);
            writer.write({ type: FAILED_DATA_PART, data: failureFrame(err, keyOwner) });
            throw err;
          }
        } finally {
          // Whatever ended the turn without saying it: a throw of our own,
          // which the SDK turns into the error frame after this, or a stop,
          // said before its mark as it is stored.
          sayThoughtFor(writer);
          // The user's stop, said on the wire as the mark it is stored as, so
          // every attached page draws the reply as stopped (inner#1717).
          if (signal?.aborted === true && !stoppedByShutdown(signal)) writer.write({ type: INTERRUPTED_DATA_PART, data: signal?.reason === ACCOUNT_FROZEN_STOP ? { reason: "account_access" } : {} });
          // A shutdown is not the user's stop: the turn failed, and every
          // attached page is told so before the error frame (inner#1717).
          if (stoppedByShutdown(signal)) {
            writer.write({ type: FAILED_DATA_PART, data: { reason: "shutdown" } });
            writer.write({ type: "error", errorText: FAILED_TEXT });
          }
        }
      },
      // The one place a failed turn is noticed, whichever way it failed: the
      // SDK hands this callback both an error chunk arriving on the stream
      // (which is how a provider failure gets here) and anything the turn's
      // own code throws. Without it the line at the end reports a turn that
      // finished. The SDK makes the line returned here into an error chunk
      // and hands that to this callback too: the first call is the failure.
      onError: (err) => {
        if (failure === undefined) this.logFailure(streamFailure ?? err);
        failure ??= err;
        return FAILED_TEXT;
      },
      onFinish: async ({ responseMessage, isAborted }) => {
        const shutdown = stoppedByShutdown(signal);
        const exit = shutdown
          ? "failed"
          : isAborted
          ? "aborted"
          : failure !== undefined
            ? "failed"
            : tooLong
              ? "too_long"
              : awaitingCall !== undefined
                ? "blocked"
                : "completed";

        // A stretch still open is one the turn broke off inside, and what it
        // had thought so far is still how long it thought. Closed here rather
        // than in the model stream's own end callback: `ai@7.0.68` closes an
        // aborted stream from the reader's abort path
        // (`dist/index.js:9355-9372`) and the callback that would have run
        // instead fires from a flush that returns early with no steps
        // recorded (`:9269-9277`), so a turn stopped during its first step --
        // the stop button pressed while the first answer streams -- never
        // reaches it. This exit runs however the turn ended.
        closeThinking();

        const replyParts = toStoredParts(withTakenParts(responseMessage.parts, takenIn));
        if (thoughtForMs > 0 && !replyParts.some((p) => p.type === "thinking-time")) {
          replyParts.push({ type: "thinking-time", ms: thoughtForMs });
        }

        // Both marks are recorded rather than left to be inferred: without
        // them a stopped turn and a failed one read back as a turn that
        // simply had little to say, and a reload would show either as a
        // finished answer.
        if (exit === "aborted" && !replyParts.some((p) => p.type === "interrupted")) replyParts.push(signal?.reason === ACCOUNT_FROZEN_STOP ? { type: "interrupted", reason: "account_access" } : { type: "interrupted" });
        if (exit === "failed" && !replyParts.some((p) => p.type === "failed")) {
          replyParts.push(shutdown ? { type: "failed", reason: "shutdown" } : { type: "failed" });
        }

        // Put the reasons back. What came off the wire says only that
        // something went wrong, and that sentence is what the model would
        // read back next turn -- see `howToolEnded`.
        for (const [i, part] of replyParts.entries()) {
          if (part.type !== "tool" || part.status !== "error") continue;
          const ending = howToolEnded.get(part.toolCallId);
          if (ending !== undefined) replyParts[i] = { ...part, failure: ending };
        }

        // A stored message is a record of something that already happened,
        // so nothing in it may still say "running". A call in flight when
        // the turn ended never gets a result, and there is no later moment
        // that would close it out.
        //
        // Why it ended is what `exit` says, and it has to be asked: a call
        // left hanging by a provider that dropped mid-step looks exactly
        // like one left hanging by the user pressing stop, and recording
        // the second as the first tells the next turn the user did
        // something they never did.
        //
        // What a call falls back to once both lookups below have missed --
        // see `tool-ending.ts` for why a call nothing was reported about is
        // one that never ran.
        const leftHanging: ToolFailure = endingWithNothingRun(exit === "aborted");
        for (const [i, part] of replyParts.entries()) {
          if (part.type !== "tool" || part.status !== "pending") continue;
          // The card the user is shown waits for them; a second card in the
          // same step was turned away. Neither is a call that came to nothing.
          if (exit === "blocked" && part.toolCallId === awaitingCall) {
            replyParts[i] = { ...part, status: "awaiting" };
            continue;
          }
          if (exit === "blocked" && turnedAwayCalls.some((call) => call.toolCallId === part.toolCallId)) {
            replyParts[i] = { ...part, status: "error", failure: { kind: "turned_away", forModel: SECOND_QUESTION_TURNED_AWAY } };
            continue;
          }
          // A call the SDK already reported on can still be left pending
          // here: the ending is reported before the chunk carrying it is
          // pulled from the stream, and a stream that ends in between
          // discards that chunk. What it ended with is in hand either way,
          // and asked for before the account above -- that one describes a
          // call nothing was ever reported about, and a call that answered
          // recorded as one that never ran invites the next turn to spend
          // whatever this one already spent all over again.
          if (whatToolAnswered.has(part.toolCallId)) {
            const output = whatToolAnswered.get(part.toolCallId);
            replyParts[i] = { ...part, status: "success", output };
            continue;
          }
          const ending = howToolEnded.get(part.toolCallId) ?? leftHanging;
          replyParts[i] = { ...part, status: "error", failure: ending };
        }

        // Every call is settled now, from either source of a success, so this
        // is where what the model was given gets written down beside each.
        const recordedParts = replyParts.map((part) => part.type === "tool" && acceptedUploads.has(part.toolCallId)
          ? { ...part, acceptedUploads: acceptedUploads.get(part.toolCallId)! } : part);
        const storedParts = await withModelOutputs(recordedParts, turnTools, { conversationId });

        const replyForModel = await keptOfReply({
          exit,
          stored: storedParts,
          parts: responseMessage.parts,
          tools: turnTools,
          settled: { answered: whatToolAnswered, ended: howToolEnded },
        });

        let creditsUsed = 0;
        const failures = await finalizeTurn({
          steps: {
            // Every turn that ran leaves a reply, even one with no parts: a
            // turn that finished having produced nothing is read back as a
            // reply with nothing in it, which is what draws "No reply this
            // turn" when the conversation is opened again.
            persist: async () => {
              await messageRepo.addMessage(
                conversationId,
                { role: "assistant", parts: storedParts, turnIndex },
                replyForModel,
                replyId,
              );
              replyPersisted = true;
              // A commit acknowledgement can arrive while the original reply's
              // insert is in flight. Merge every known fact after that insert,
              // while still allowing callbacks arriving later to attach alone.
              for (const [toolCallId, uploads] of acceptedUploads) {
                for (const upload of uploads) await attachAccepted(toolCallId, upload);
              }
            },
            // Runs before `persist` (inner#1617): the charge request is
            // recorded as soon as the turn's usage rows are in, before the
            // reply is saved.
            bill: async () => {
              // A call whose cost is not in hand is looked up and charged
              // later, under a key of its own.
              await calls?.handOff().catch((err: unknown) =>
                logger.error({ err, userId, conversationId, turnIndex }, "usage_lookup_enqueue_failed"),
              );
              const settled = await usage.settleForCharge();
              for (const err of settled.writeFailures) {
                logger.error({ err, userId, conversationId, turnIndex }, "agent_usage_record_failed");
              }
              creditsUsed = settled.credits;
              if (creditsUsed === 0) return;

              // The turn-scoped refKey makes this idempotent: a reconnect or
              // a re-entry on the same turn will not double-charge.
              const outcome = await creditLotService.chargeOnce(
                "operation",
                usage.operation.operationKey,
                {
                  projectId,
                  actorUserId: userId,
                  amount: creditsUsed,
                  description: CHARGE_DESCRIPTIONS.agentChat,
                  model: modelId,
                  provider: calls?.served(),
                },
              );
              if (outcome && parseCreditDecimal(outcome.shortfall) > 0n) {
                // The pool ran out mid-turn, or its credits were reassigned
                // while the model was answering. The reply is already with the
                // user, so what could not be charged goes to reconciliation.
                logger.error(
                  {
                    userId,
                    conversationId,
                    turnIndex,
                    studioId: outcome.studioId,
                    charged: outcome.charged,
                    shortfall: outcome.shortfall,
                  },
                  "CREDIT_SHORTFALL_AFTER_COMPLETION — manual reconciliation required",
                );
              }
            },
          },
        });

        // Ahead of the next message, which names the conversation again.
        if (endedRefused(replyParts)) {
          await conversationService.dropTitleOfTurn(conversationId, turnIndex).catch((err: unknown) =>
            logger.error({ err, userId, conversationId, turnIndex }, "refused_turn_title_drop_failed"),
          );
        }

        hooks.onEnded?.({
          exit,
          stored: !failures.some((f) => f.step === "persist"),
          recorded: [...(hooks.messageId === undefined ? [] : [hooks.messageId]), ...takenIn.map((t) => t.item.id)],
          ...(awaitingCall === undefined ? {} : { awaitingCall, ...(awaitingTool === undefined ? {} : { awaitingTool }) }),
          ...(shutdown ? { shutdown: true } : {}),
        });

        // The finalizer does not log -- it is in domain, which has no
        // logger. This is the layer that knows the user and the
        // conversation.
        for (const stepFailure of failures) {
          if (stepFailure.step === "bill") {
            logger.error(
              { err: stepFailure.error, userId, conversationId, refKey: usage.operation.operationKey, amount: creditsUsed },
              "credit_charge_settle_failed",
            );
            continue;
          }
          logger.error(
            { err: stepFailure.error, userId, conversationId, step: stepFailure.step },
            "turn_finalizer_step_failed",
          );
        }

        if (exit === "completed") {
          await this.reportFirstFinishedTurn({ consent, studioId: turnStudioId }).catch((err: unknown) =>
            logger.warn({ err, userId, conversationId }, "first_agent_action_report_failed"),
          );
        }

        logger.info(
          {
            userId,
            conversationId,
            // Which model answered. The config says what was asked for; only
            // this says what ran, and a deployment that moved to another
            // model has nothing else to read.
            modelId,
            responseLength: this.proseLengthOf(replyParts),
            creditsUsed,
            exit,
          },
          "agent_response",
        );
      },
    });
    return stream;
  }

  /**
   * Send `first_agent_action_completed` when this is the account's first
   * finished turn (inner#1442 design §4.8).
   * @param turn - The finished turn.
   * @param turn.consent - The asking browser's choice.
   * @param turn.studioId - The project's owning studio.
   */
  private async reportFirstFinishedTurn(turn: { consent: ConsentSnapshot; studioId: string }): Promise<void> {
    const { userId, projectId } = this.ctx;
    if (!(await claimFirstMilestone("first-agent", userId))) return;
    if (!serverAnalyticsWanted(turn.consent)) return;
    trackServerEvent(
      "first_agent_action_completed",
      {
        userId,
        insertId: `first-agent:${userId}`,
        properties: { studio_id: turn.studioId || undefined, project_id: projectId },
      },
      turn.consent,
    );
  }

  /**
   * How much prose a turn produced, for the line that records it.
   * @param parts - What the turn wrote down.
   * @returns The number of characters of prose in it.
   */
  private proseLengthOf(parts: MessagePart[]): number {
    return parts.reduce((n, part) => (part.type === "text" ? n + part.text.length : n), 0);
  }

  /**
   * Record a turn that failed, whichever way it failed.
   *
   * A turn fails in three places that look nothing alike -- the provider hands
   * a value to the model stream's `onError`, our own code throws, the content
   * filter ends the reply -- and each owes whoever is on call the same line.
   * @param err - Whatever failed.
   */
  private logFailure(err: unknown): void {
    const { userId, conversationId } = this.ctx;
    const { level, ...why } = gradeFailure(err);
    logger[level]({ err, ...why, userId, conversationId }, "agent_turn_failed");
  }
}

/**
 * The reply's parts with every message taken in present once, at the step it
 * was read at. A stop can land after a step took a message and before the
 * frame saying so was read off the stream (inner#1717).
 * @param parts - The reply's parts, as the SDK assembled them.
 * @param taken - The messages the turn took in, with the step each was read at.
 * @returns The parts, any missing message put back before its step.
 */
function withTakenParts(
  parts: UIMessage["parts"],
  taken: ReadonlyArray<{ item: TakenMessage; position: number }>,
): UIMessage["parts"] {
  const present = new Set(
    parts.flatMap((p) => (p.type === USER_MESSAGE_DATA_PART ? [((p as { data?: { id?: unknown } }).data?.id)] : [])),
  );
  const out = [...parts];
  for (const t of taken) {
    if (present.has(t.item.id)) continue;
    const part = {
      type: USER_MESSAGE_DATA_PART,
      data: userMessageData(t.item),
    } as UIMessage["parts"][number];
    let seenSteps = -1;
    const at = out.findIndex((p) => p.type === "step-start" && ++seenSteps === t.position);
    if (at === -1) out.push(part);
    else out.splice(at, 0, part);
  }
  return out;
}

/**
 * The picture addresses a `search_images` answer carries.
 * @param output - What the tool answered.
 * @returns Each picture's thumbnail address.
 */
function searchedPictures(output: unknown): string[] {
  const images = (output as { images?: unknown } | null)?.images;
  if (!Array.isArray(images)) return [];
  return images
    .map((image) => (image as { thumbnailUrl?: unknown } | null)?.thumbnailUrl)
    .filter((url): url is string => typeof url === "string");
}
