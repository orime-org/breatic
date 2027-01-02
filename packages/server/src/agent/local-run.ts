// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A local Agent's runs, as the server takes part in them (inner#2487).
 *
 * The program works on the user's computer. The desktop client there listens
 * for work, takes it, sends the reply's frames up and says how the run ended;
 * the server queues, keeps and writes down, and waits for nothing. A run
 * whose client is gone is ended by whoever finds it: the client reconnecting
 * without it, or, once its lease has run out, the next look at the
 * conversation. It is not run again, since what it did to the user's files
 * and Project is done.
 *
 * Ending is two steps, so a crash between them loses nothing: the ending is
 * recorded once, and then the reply is written down and the conversation let
 * go, which anyone who finds the run over may do again.
 */

import crypto from "node:crypto";
import { AppError, ConflictError, getAgentConfig, holdLocalRun, logger, NotFoundError, releaseLocalRun, ValidationError, type AccountIdentity } from "@breatic/core";
import { conversationRepo, cutText, instructionsForAgentMemory, instructionsText, messageText } from "@breatic/domain";
import {
  FAILED_DATA_PART,
  FAILURE_LINES,
  INTERRUPTED_DATA_PART,
  LOCAL_ANSWER_DATA_PART,
  LOCAL_ASK_DATA_PART,
  localAskSchema,
  t,
  USER_MESSAGE_DATA_PART,
  wordsForTitle,
  type ConversationEntity,
  type LocalAgentEvent,
  type LocalAskOption,
  type LocalComputer,
  type LocalRunMessage,
  type LocalRunState,
  type LocalRunTaken,
  type MessagePart,
  type ToolFailure,
} from "@breatic/shared";
import { createUIMessageStream, uiMessageChunkSchema, type UIMessage, type UIMessageChunk } from "ai";
import { admitAgentAction } from "@server/agent/account-run-access.js";
import { beatingStream } from "@server/agent/beating-stream.js";
import { buildSystemPrompt } from "@server/agent/context.js";
import * as store from "@server/agent/local-run-store.js";
import { lentTools } from "@server/agent/local-tools.js";
import type { HeldRun, LocalEnding, LocalRun } from "@server/agent/local-run-store.js";
import { openableHead } from "@server/agent/run-head.js";
import { BEAT, frame } from "@server/agent/run-wire.js";
import { takenMessageOf, userMessageData, type TakenMessage } from "@server/agent/taken-message.js";
import { userTurnForModel } from "@server/agent/user-turn.js";
import { agentInstructionsService, conversationService, memoryService, projectService, runningTurnsService } from "@server/modules";
import { chatQueue } from "@server/modules/chat-queue/chat-queue.service.js";
import * as messageRepo from "@server/modules/conversation/conversation-message.repo.js";
import { toStoredParts } from "@server/modules/conversation/message-part-mapping.js";
import { isUniqueViolation } from "@server/utils/pg-error.js";

/** What a client may send: what its program says, thinks, does and asks. */
const SENT_BY_CLIENT: ReadonlySet<string> = new Set([
  "text-start", "text-delta", "text-end",
  "reasoning-start", "reasoning-delta", "reasoning-end",
  "tool-input-start", "tool-input-delta", "tool-input-available", "tool-input-error",
  "tool-output-available", "tool-output-error",
  LOCAL_ASK_DATA_PART,
]);

/** What a program's own step is stored with when the run ended before its result came. */
const CUT_OFF = "The turn ended before the result of this came back, so whether it finished is not known.";

/**
 * How long a local run holds its conversation without a word from its client.
 * @returns Milliseconds.
 * @throws {never} Never.
 */
const leaseMs = (): number => getAgentConfig().local_run_lease_ms;

/**
 * The refusal of a request about a run that is over.
 * @returns The error.
 * @throws {never} Never.
 */
const runOver = (): AppError => new AppError(409, t("server.error.conflict"), "run_over");

/**
 * A conversation of this user's that runs on a computer.
 * @param userId - Who asks.
 * @param conversationId - The conversation.
 * @returns The conversation.
 * @throws {NotFoundError} When it is gone or another user's.
 * @throws {ConflictError} When it runs online.
 */
async function localConversation(userId: string, conversationId: string): Promise<ConversationEntity & { projectId: string; computerId: string }> {
  const found = await conversationRepo.getConversation(conversationId);
  if (found === null || found.userId !== userId || found.projectId === null) throw new NotFoundError(t("server.conversation.not_found"));
  if (found.computerId === null) throw new ConflictError(t("server.error.conflict"));
  return { ...found, projectId: found.projectId, computerId: found.computerId };
}

/**
 * A run of this user's.
 * @param userId - Who asks.
 * @param runId - The run.
 * @returns The run.
 * @throws {NotFoundError} When there is none, or it is another user's.
 */
export async function ownRun(userId: string, runId: string): Promise<HeldRun> {
  const run = await store.readRun(runId);
  if (run === null || run.userId !== userId) throw new NotFoundError(t("server.error.not_found"));
  return run;
}

/**
 * A run of this user's that goes on, its hold on the conversation renewed.
 * @param userId - Who asks.
 * @param runId - The run.
 * @returns The run.
 * @throws {NotFoundError} When there is none, or it is another user's.
 * @throws {AppError} 409 `run_over` when it is over; one whose lease ran out is ended here.
 */
export async function liveRun(userId: string, runId: string): Promise<HeldRun> {
  const run = await ownRun(userId, runId);
  if (run.ending === undefined && (await chatQueue().renew(run.conversationId, runId, leaseMs()))) {
    await Promise.all([runningTurnsService.runningLeaseOf(run, leaseMs()).renew(), holdLocalRun(run, leaseMs())]);
    return run;
  }
  await endRun(run, { exit: "lost" });
  throw runOver();
}

/**
 * Tell an Agent's computer about the work that waits, if any does.
 * @param of - The Agent.
 * @param of.userId - Whose it is.
 * @param of.projectId - Its project.
 * @param of.conversationId - Its conversation.
 * @param of.computerId - Where it runs.
 */
async function announce(of: Pick<LocalRun, "userId" | "projectId" | "conversationId" | "computerId">): Promise<void> {
  const { active, work } = await chatQueue().peek(of.conversationId);
  // A run that goes on takes the message in itself, once it is told.
  if (active !== null) await store.tellComputer(of.userId, of.computerId, { type: "signal", runId: active });
  else if (work) await store.tellComputer(of.userId, of.computerId, { type: "work", conversationId: of.conversationId, projectId: of.projectId });
}

/**
 * The user sent to an Agent: what a failure held back is work again too, and its computer is told.
 * @param of - The Agent.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function goOn(of: Parameters<typeof announce>[0]): Promise<void> {
  await store.goOn(of.conversationId);
  await announce(of);
}

/**
 * The frames a reply ends with.
 * @param ending - How its run ended.
 * @returns The mark of anything but a finished reply, and the frame that closes the stream.
 * @throws {never} Never.
 */
function lastFrames(ending: LocalEnding): UIMessageChunk[] {
  switch (ending.exit) {
    case "completed":
      return [{ type: "finish" }];
    case "stopped":
      return [{ type: INTERRUPTED_DATA_PART, data: {} }, { type: "finish" }];
    case "lost":
      return [{ type: INTERRUPTED_DATA_PART, data: { reason: "client_gone" } }, { type: "finish" }];
    case "failed": {
      const { reason, said, program } = ending;
      return [
        { type: FAILED_DATA_PART, data: { reason, ...(said === undefined ? {} : { said }), ...(program === undefined ? {} : { program }) } },
        { type: "error", errorText: "The local Agent could not go on." },
      ];
    }
  }
}

/**
 * Put a reply together from its frames.
 * @param frames - Every frame of the run, its marks included.
 * @param ending - How the run ended.
 * @returns The parts as they are stored.
 */
async function replyParts(frames: readonly UIMessageChunk[], ending: LocalEnding): Promise<MessagePart[]> {
  let parts: UIMessage["parts"] = [];
  const reader = createUIMessageStream({
    execute: ({ writer }) => {
      for (const one of frames) if (one.type !== "error") writer.write(one);
    },
    onFinish: ({ responseMessage }) => {
      parts = responseMessage.parts;
    },
  }).getReader();
  try {
    while (!(await reader.read()).done);
  } catch (err) {
    // Frames out of their own order, a delta of a text never opened: what
    // came before them is the reply.
    logger.error({ err }, "local_run_frames_unreadable");
  }
  const failure: ToolFailure =
    ending.exit === "stopped"
      ? { kind: "user_aborted", forModel: CUT_OFF, userKey: FAILURE_LINES.stopped }
      : { kind: "tool_failed", forModel: CUT_OFF, userKey: FAILURE_LINES.badAnswer };
  return toStoredParts(parts).map((part) => (part.type === "tool" && part.status === "pending" ? { ...part, status: "error", failure } : part));
}

/**
 * Write a run's reply down and let its conversation go; done again, it changes nothing.
 *
 * What waits is told to the computer. After a failure the next run would fail
 * the same way, so nothing that waits is handed out until the user sends again.
 * @param run - A run that is over.
 * @param ending - How it ended.
 * @throws {Error} When the reply cannot be stored; the next look at the conversation tries again.
 */
async function writeDown(run: LocalRun, ending: LocalEnding): Promise<void> {
  const last = lastFrames(ending);
  const parts = await replyParts([...(await store.framesOf(run.runId)), ...last], ending);
  try {
    await messageRepo.addMessage(run.conversationId, { role: "assistant", parts, turnIndex: run.turnIndex }, undefined, run.replyId);
  } catch (err) {
    // Written by whoever found the run over first, or its conversation is deleted.
    if (!isUniqueViolation(err) && !(err instanceof NotFoundError)) throw err;
  }
  const queue = chatQueue();
  await queue.ack(run.conversationId, run.runId, [run.messageId, ...parts.flatMap((p) => (p.type === "user-message" ? [p.id] : []))]);
  // Before the conversation is let go: a message sent from then on goes on by itself.
  if (ending.exit === "failed" && (await queue.peek(run.conversationId)).work) await store.halt(run.conversationId);
  // Its computer opens the next run, so none is opened here.
  await queue.settle(run.conversationId, run.runId, { kind: "shutdown" });
  await Promise.all([runningTurnsService.runningLeaseOf(run).release(), releaseLocalRun(run)]);
  await store.endFrames(run, last);
  await announce(run);
}

/**
 * End a run and write its reply down.
 * @param run - The run.
 * @param ending - How it ended, unless something ended it before.
 * @returns False when it was over already.
 */
async function endRun(run: HeldRun, ending: LocalEnding): Promise<boolean> {
  // Asked to stop and never heard from again is stopped.
  const how: LocalEnding = ending.exit === "lost" && run.stop ? { exit: "stopped" } : ending;
  const first = await store.closeRun(run.runId, how);
  const ended = first ? how : (await store.readRun(run.runId))?.ending;
  if (ended !== undefined && (first || (await store.unwrittenRunOf(run.conversationId)) === run.runId)) await writeDown(run, ended);
  return first;
}

/**
 * End a conversation's run that nobody works on any more or that was stopped
 * and whose computer went away, and write down the reply of one that ended
 * without it.
 * @param conversationId - The conversation.
 * @param works - Whether its client still works on a run that holds the conversation; it does unless told otherwise.
 * @returns The run that goes on, or null when none does.
 */
export async function settleRun(conversationId: string, works: (run: HeldRun) => boolean = () => true): Promise<HeldRun | null> {
  const runId = await store.unwrittenRunOf(conversationId);
  if (runId === null) return null;
  const run = await store.readRun(runId);
  if (run === null) return null;
  const goesOn = run.ending === undefined && (await chatQueue().peek(conversationId)).active === runId && works(run);
  if (goesOn && !(run.stop && !(await store.isOnline(run.userId, run.computerId)))) return run;
  await endRun(run, { exit: "lost" });
  return null;
}

/**
 * What a computer's client hears while it is connected (`GET /local-agent/events`).
 *
 * Before anything else, the runs it was given and no longer has are ended,
 * and it is told what waits: so whatever was published while it was away is
 * said again, and an event is only ever a reminder.
 * @param client - The client.
 * @param client.userId - The signed-in user.
 * @param client.computer - Their computer.
 * @param client.connection - Its own id for this connection.
 * @param client.runs - The runs its programs still work on.
 * @param client.left - Its request's signal.
 * @returns The SSE body.
 * @throws {never} Never; a failure is logged and ends the stream, and the client connects again.
 */
export function listenForWork(client: { userId: string; computer: LocalComputer; connection: string; runs: readonly string[]; left: AbortSignal }): ReadableStream<string> {
  const { userId, computer, connection, runs, left } = client;
  return beatingStream({
    left,
    onError: (err) => logger.error({ err, userId, computerId: computer.id }, "local_agent_events_failed"),
    beat: (write) => write(": beat\n\n"),
    run: async (write, signal) => {
      /**
       * Tell the client something.
       * @param event - What.
       * @returns Nothing.
       */
      const tell = (event: LocalAgentEvent): void => write(`data: ${JSON.stringify(event)}\n\n`);
      const leave = await store.listenAs(userId, computer.id, tell);
      try {
        await store.markOnline(userId, computer.id, connection);
        await conversationRepo.renameComputer(userId, computer);
        const agents = await conversationRepo.listOnComputer(userId, computer.id);
        const over = new Set(runs);
        await Promise.all(agents.map(async ({ id, projectId }) => {
          const run = await settleRun(id, (held) => runs.includes(held.runId));
          const { work } = await chatQueue().peek(id);
          if (run === null) {
            if (work) tell({ type: "work", conversationId: id, projectId });
            return;
          }
          over.delete(run.runId);
          if (run.stop || run.answers.length > 0 || work) tell({ type: "signal", runId: run.runId });
        }));
        // Ended while the client was away: its next frames are refused, which stops the program.
        for (const runId of over) tell({ type: "signal", runId });
        tell({ type: "ready" });
        if (!signal.aborted) await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      } finally {
        leave();
        await store.markOffline(userId, computer.id, connection);
      }
    },
  });
}

/**
 * A computer's client is there (`POST /local-agent/presence`). It says so
 * itself: a computer that went to sleep leaves its connection looking open.
 * @param userId - The signed-in user.
 * @param computerId - Their computer.
 * @param connection - The connection it listens on.
 */
export async function present(userId: string, computerId: string, connection: string): Promise<void> {
  await store.markOnline(userId, computerId, connection);
}

/**
 * A user's message for the program.
 * @param taken - The message.
 * @returns Its text, with the Spaces and the attachments described, and the files attached.
 * @throws {never} Never.
 */
function forProgram(taken: TakenMessage): LocalRunMessage {
  return {
    id: taken.id,
    // Without prepared pictures it is one text; the program opens the files itself.
    text: userTurnForModel({ ...taken.space, runsOn: "local", chips: taken.chips, message: taken.message }) as string,
    files: taken.chips.flatMap(({ name, data_snapshot: { url } }) => (typeof url === "string" && url !== "" ? [{ name, url }] : [])),
  };
}

/** What saying that a message was cut takes at most, with who said it. */
const CUT_ROOM = 60;

/**
 * Who said what in a message, in order: what the user added while a reply was written is their own.
 * @param message - The message.
 * @param message.role - Who wrote it.
 * @param message.parts - Its parts.
 * @returns Each stretch, letter by letter; none that is empty.
 * @throws {never} Never.
 */
function saidIn({ role, parts }: { role: string; parts: MessagePart[] }): Array<{ role: string; text: string[] }> {
  const stretches: Array<{ role: string; parts: MessagePart[] }> = [{ role, parts: [] }];
  for (const part of parts) {
    if (part.type === "user-message") stretches.push({ role: "user", parts: part.parts }, { role, parts: [] });
    else stretches.at(-1)!.parts.push(part);
  }
  return stretches.map((one) => ({ role: one.role, text: [...messageText(one.parts, Infinity)] })).filter(({ text }) => text.length > 0);
}

/**
 * What somebody said, cut to a length. A reply keeps its end, where it says what came of it or asks something.
 * @param role - Who said it.
 * @param text - What, letter by letter.
 * @param room - How many letters to keep.
 * @returns The line.
 * @throws {never} Never.
 */
function fitted(role: string, text: readonly string[], room: number): string {
  if (role === "user" || text.length <= room) return `${role}: ${cutText(text.join(""), room)}`;
  const cut = text.length - room;
  return `${role}: [${String(cut)} characters before this cut]${text.slice(cut).join("")}`;
}

/**
 * What was said before a turn, for a program that has no session holding it.
 * What the user asked for goes in first, the newest of it first, in all the
 * room the replies leave and at least half of it; then the replies. What does
 * not fit between two that do is named, so no message looks unanswered.
 * @param conversationId - The conversation.
 * @param turnIndex - The turn.
 * @returns The text, oldest first.
 * @throws {Error} When the database cannot be read.
 */
async function historyBefore(conversationId: string, turnIndex: number): Promise<string> {
  const { messages } = await messageRepo.getTurns(conversationId, { beforeTurn: turnIndex });
  const said = messages.flatMap(saidIn);
  const lines = new Map<(typeof said)[number], string>();
  let left = getAgentConfig().local_history_max_chars;
  const replies = said.reduce((sum, one) => sum + (one.role === "user" ? 0 : one.text.length + CUT_ROOM), 0);
  for (const [who, share] of [["user", Math.max(left / 2, left - replies)], ["assistant", left]] as const) {
    let room = Math.min(left, share);
    for (const one of said.toReversed()) {
      if (one.role !== who || room <= CUT_ROOM) continue;
      const line = fitted(who, one.text, Math.floor(room - CUT_ROOM));
      lines.set(one, line);
      room -= line.length + CUT_ROOM;
      left -= line.length + CUT_ROOM;
    }
  }
  return said
    .slice(said.findIndex((one) => lines.has(one)))
    // A word or two takes no more than saying that it was cut.
    .map((one) => lines.get(one) ?? fitted(one.role, one.text, one.text.length < CUT_ROOM / 2 ? one.text.length : 0))
    .join("\n\n");
}

/**
 * Open a run for the messages it took.
 * @param conversation - The Agent.
 * @param runId - The run that holds the conversation.
 * @param accessVersion - The account epoch it was admitted under.
 * @returns The run, or null when nothing is left to run.
 */
async function openTaken(
  conversation: ConversationEntity & { projectId: string; computerId: string },
  runId: string,
  accessVersion: number,
): Promise<LocalRunTaken | null> {
  const { id: conversationId, projectId, computerId, userId } = conversation;
  const { taken, unansweredRows } = await openableHead({ userId, projectId, conversationId, runId, accessVersion });
  if (taken.length === 0) return null;
  const [opening, ...also] = taken.map(takenMessageOf) as [TakenMessage, ...TakenMessage[]];
  const turnIndex = unansweredRows.get(opening.id) ?? (await messageRepo.addUserMessage(
    conversationId,
    { role: "user", parts: [...opening.chips.map((chip): MessagePart => ({ type: "attachment", chip })), { type: "text", text: opening.message }] },
    // A local Agent's turn never stops at a card, so no call is waiting to be closed.
    () => ({ output: null, forModel: null }),
    { messageId: opening.id },
  )).turnIndex;
  await conversationService.titleForTurn(conversationId, wordsForTitle(opening.chips, opening.message));
  const [memory, projectInstructions, history, project] = await Promise.all([
    memoryService.buildContext(userId, conversationId, projectId),
    agentInstructionsService.textFor(projectId),
    historyBefore(conversationId, turnIndex),
    projectService.get(projectId, userId),
  ]);
  const run: LocalRun = { runId, userId, projectId, conversationId, computerId, messageId: opening.id, turnIndex, replyId: crypto.randomUUID(), spaces: spacesOf([opening, ...also]) ?? [] };
  // Before the run is there: one that fails after that is found with nobody working on it, and its reply says the client went away.
  const tools = await lentTools(run);
  await store.openRun(run, [{ type: "start", messageId: run.replyId }, ...also.map(userMessageChunk)]);
  await Promise.all([runningTurnsService.holdRunning(run, leaseMs()), holdLocalRun(run, leaseMs())]);
  return {
    status: "start",
    runId,
    projectName: project.name,
    turnIndex,
    messages: [opening, ...also].map(forProgram),
    instructions: instructionsText(instructionsForAgentMemory(buildSystemPrompt("local"), memory, projectInstructions, conversation.role, conversation.title)),
    ...(history === "" ? {} : { history }),
    tools,
  };
}

/**
 * The project's Spaces, as the newest message that lists them does.
 * @param taken - The messages, oldest first.
 * @returns The Spaces, or undefined when none lists them.
 * @throws {never} Never.
 */
function spacesOf(taken: readonly TakenMessage[]): LocalRun["spaces"] | undefined {
  return taken.findLast((one) => one.space.spaces !== undefined)?.space.spaces;
}

/**
 * The frame of a message the run took in.
 * @param taken - The message.
 * @returns The frame.
 * @throws {never} Never.
 */
function userMessageChunk(taken: TakenMessage): UIMessageChunk {
  return { type: USER_MESSAGE_DATA_PART, id: taken.id, data: userMessageData(taken) };
}

/**
 * Take an Agent's waiting work, as its computer (`POST /local-agent/runs`).
 * @param identity - The signed-in user.
 * @param asked - Which Agent, from which computer.
 * @param asked.conversation_id - The Agent.
 * @param asked.computer_id - The computer.
 * @returns The run, or that one goes on already or nothing waits.
 * @throws {AppError} 404 when it is not this user's, 403 when they may not edit its project, 409 when it does not run on that computer.
 */
export async function takeWork(identity: AccountIdentity, asked: { conversation_id: string; computer_id: string }): Promise<LocalRunTaken> {
  const conversation = await localConversation(identity.userId, asked.conversation_id);
  if (conversation.computerId !== asked.computer_id) throw new ConflictError(t("server.error.conflict"));
  await projectService.assertAccess(conversation.projectId, identity.userId, "editor");
  if ((await settleRun(conversation.id)) !== null) return { status: "running" };
  if (await store.isHalted(conversation.id)) return { status: "idle" };
  const queue = chatQueue();
  const claimed = await admitAgentAction(identity, async () => {
    await queue.discardBefore(conversation.id, identity.userId, identity.accessVersion);
    return queue.claim(conversation.id, leaseMs());
  });
  if (claimed.status !== "start") return { status: claimed.status === "running" ? "running" : "idle" };
  let opened: LocalRunTaken | null = null;
  try {
    opened = await openTaken(conversation, claimed.runId, identity.accessVersion);
  } finally {
    if (opened === null) {
      await queue.settle(conversation.id, claimed.runId, { kind: "shutdown" });
      // A message sent since the queue was read was told to a run that never opened.
      await announce({ ...conversation, conversationId: conversation.id });
    }
  }
  return opened ?? { status: "idle" };
}

/**
 * Hold a client's frames to what a program may say.
 * @param chunks - The frames as they arrived.
 * @returns What they ask the user, by id, with the options offered.
 * @throws {ValidationError} When one is malformed or not the client's to send.
 */
async function asksIn(chunks: ReadonlyArray<Record<string, unknown>>): Promise<Array<[string, LocalAskOption[]]>> {
  const asks: Array<[string, LocalAskOption[]]> = [];
  for (const chunk of chunks) {
    const known = typeof chunk.type === "string" && SENT_BY_CLIENT.has(chunk.type);
    if (!known || (await uiMessageChunkSchema().validate!(chunk)).success !== true) throw new ValidationError(t("server.error.validation"));
    if (chunk.type !== LOCAL_ASK_DATA_PART) continue;
    const ask = localAskSchema.safeParse(chunk.data);
    if (typeof chunk.id !== "string" || !ask.success) throw new ValidationError(t("server.error.validation"));
    asks.push([chunk.id, ask.data.options]);
  }
  return asks;
}

/**
 * Take a run's next frames (`POST /local-agent/runs/:id/frames`).
 * @param userId - The signed-in user.
 * @param runId - The run.
 * @param batch - The batch.
 * @param batch.seq - Its number.
 * @param batch.chunks - Its frames.
 * @param batch.handled - The answers the program has been handed.
 * @returns What the client does next.
 * @throws {AppError} 404 when it is not this user's, 409 `run_over` when it is over, 422 for a frame that is not the program's to send.
 */
export async function takeFrames(userId: string, runId: string, batch: { seq: number; chunks: Array<Record<string, unknown>>; handled: string[] }): Promise<LocalRunState> {
  const { conversationId } = await liveRun(userId, runId);
  const run = await store.appendBatch(runId, { ...batch, asks: await asksIn(batch.chunks) });
  if (run === null) throw runOver();
  const { next, stop, answers } = run;
  return { next, stop, answers, waiting: (await chatQueue().pending(conversationId)).length };
}

/**
 * Hand a run the messages sent since it started (`POST /local-agent/runs/:id/messages`):
 * every one it took that its client does not have, so one whose answer was
 * lost on the way is handed over again.
 * @param userId - The signed-in user.
 * @param runId - The run.
 * @param have - The messages of the run the client has.
 * @returns The messages, which the reply shows from here on.
 * @throws {AppError} 404 when it is not this user's, 409 `run_over` when it is over.
 */
export async function takeMessages(userId: string, runId: string, have: readonly string[]): Promise<LocalRunMessage[]> {
  const { conversationId } = await liveRun(userId, runId);
  const queue = chatQueue();
  await queue.drain(conversationId, runId);
  const taken = (await queue.head(conversationId, runId)).filter(({ id }) => !have.includes(id)).map(takenMessageOf);
  // One the reply does not hold goes back to the queue when the run ends; one it holds already stays where it is.
  if (taken.length > 0 && !(await store.writeFrames(runId, taken.map(userMessageChunk)))) throw runOver();
  const spaces = spacesOf(taken);
  if (spaces !== undefined) await store.keepSpaces(runId, spaces);
  return taken.map(forProgram);
}

/**
 * Answer what a program asks (`POST /local-agent/runs/:id/answers`).
 * @param userId - The signed-in user.
 * @param runId - The run.
 * @param askId - The ask.
 * @param option - The user's answer.
 * @throws {AppError} 404 when the run is not this user's or asks no such thing, 409 when it is answered or the run is over, 422 for an answer that was not offered.
 */
export async function answer(userId: string, runId: string, askId: string, option: LocalAskOption): Promise<void> {
  const run = await ownRun(userId, runId);
  const data = { askId, option };
  switch (await store.answerAsk(runId, data, { type: LOCAL_ANSWER_DATA_PART, id: askId, data })) {
    case "over":
      throw runOver();
    case "unknown":
      throw new NotFoundError(t("server.chat.ask_not_found"));
    case "not_offered":
      throw new ValidationError(t("server.error.validation"));
    case "answered":
      throw new ConflictError(t("server.chat.ask_already_answered"));
    case "ok":
      await store.tellComputer(userId, run.computerId, { type: "signal", runId });
  }
}

/**
 * End a run as its client says (`POST /local-agent/runs/:id/finish`).
 * @param userId - The signed-in user.
 * @param runId - The run.
 * @param ending - How it ended.
 * @throws {AppError} 404 when it is not this user's, 409 `run_over` when it was over already.
 */
export async function finish(userId: string, runId: string, ending: LocalEnding): Promise<void> {
  if (!(await endRun(await ownRun(userId, runId), ending))) throw runOver();
}

/**
 * Stop the run a conversation's user is watching: its client is told, and one
 * that is not connected has its run ended here.
 * @param runId - The run.
 * @returns False when there was nothing to stop.
 */
export async function stop(runId: string): Promise<boolean> {
  const run = await store.readRun(runId);
  if (run === null || !(await store.askToStop(runId))) return false;
  if (await store.isOnline(run.userId, run.computerId)) await store.tellComputer(run.userId, run.computerId, { type: "signal", runId });
  else await endRun(run, { exit: "stopped" });
  return true;
}

/**
 * End the run of a conversation that is deleted, if one goes on; its client learns of it with its next frames.
 * @param conversationId - The conversation.
 * @param runId - The run.
 */
export async function drop(conversationId: string, runId: string | null): Promise<void> {
  await store.goOn(conversationId);
  const run = runId === null ? null : await store.readRun(runId);
  if (run === null) return;
  await endRun(run, { exit: "stopped" });
  await store.tellComputer(run.userId, run.computerId, { type: "signal", runId: run.runId });
}

/**
 * Where a local Agent runs, and whether its client is there.
 * @param conversation - The Agent.
 * @returns The computer, or undefined for an online Agent.
 */
export async function computerOf(conversation: ConversationEntity): Promise<(LocalComputer & { online: boolean }) | undefined> {
  const { userId, computerId, computerName } = conversation;
  if (computerId === null || computerName === null) return undefined;
  return { id: computerId, name: computerName, online: await store.isOnline(userId, computerId) };
}

/**
 * Move an Agent to the computer in front of its user (`PUT /local-agent/conversations/:id/computer`).
 * @param userId - The signed-in user.
 * @param conversationId - The Agent.
 * @param computer - The computer.
 * @throws {AppError} 404 when it is not this user's, 409 when it runs online or is working.
 */
export async function moveTo(userId: string, conversationId: string, computer: LocalComputer): Promise<void> {
  const conversation = await localConversation(userId, conversationId);
  if ((await settleRun(conversationId)) !== null || (await chatQueue().peek(conversationId)).active !== null) {
    throw new AppError(409, t("server.chat.turn_busy"), "turn_busy");
  }
  await conversationRepo.moveToComputer(conversationId, computer);
  await announce({ userId, projectId: conversation.projectId, conversationId, computerId: computer.id });
}

/**
 * A run's frames for a page: every one so far, then each as it comes.
 * @param runId - The run.
 * @param left - The page's request signal.
 * @returns The SSE body, or null when there is no such run.
 */
export async function readAsPage(runId: string, left: AbortSignal): Promise<ReadableStream<string> | null> {
  if ((await store.readRun(runId)) === null) return null;
  return beatingStream({
    left,
    onError: (err) => logger.error({ err, runId }, "local_run_read_failed"),
    beat: (write) => write(BEAT),
    run: async (write, signal) => {
      write(BEAT);
      write(frame({ type: "data-run", transient: true, data: { runId } }));
      for await (const chunks of store.followFrames(runId, signal)) write(chunks.map(frame).join(""));
    },
  });
}
