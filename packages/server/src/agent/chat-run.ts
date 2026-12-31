// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One run of the Agent in one conversation, started by whichever entrance
 * won the conversation, and run to its end on the server whoever is reading
 * (inner#1717).
 *
 * A run has two stages. The opening stage checks the conversation's owner may
 * still run it, takes what waits (first what a dead run left taken, minus what
 * a stored reply already answered), writes the opening message's row under its
 * id, holds the run's place in the running list and creates the run's
 * resumable stream. The request that started the run answers only once that
 * is done, so the page it answers finds the opening in the history and the
 * stream to attach to. The running stage is the turn itself, in the
 * background. The whole run is after-reply work, from its first line, so a
 * shutdown waits for it before closing the pools it needs.
 */
import { FAILED_DATA_PART } from "@breatic/shared";
import { ACCOUNT_CONSUMER_KIND, AccountAccessError, readAccountAccess, registerAccountConsumer, withActorAdmission, type AccountConsumer, AppError, env, ForbiddenError, getAgentConfig, logger, NotFoundError, publishChatAwaitingRead, runWithContext, runWithLocale, SpendCapReachedError } from "@breatic/core";
import { REQUEST_SPACE_CONTENT, SMALLEST_CREDIT } from "@breatic/domain";
import type { ChatSpaceContext } from "@breatic/shared";
import type { UIMessageChunk } from "ai";
import { conversationService, precheckCredits, projectService, runningTurnsService } from "@server/modules";
import { chatQueue, type RunEnding } from "@server/modules/chat-queue/chat-queue.service.js";
import * as messageRepo from "@server/modules/conversation/conversation-message.repo.js";
import { runAfterReply } from "@server/utils/after-reply.js";
import { ACCOUNT_FROZEN_STOP } from "@server/agent/account-run-access.js";
import { MainAgent } from "@server/agent/main-agent.js";
import { runWire } from "@server/agent/run-wire.js";
import { chatSubscriber, runStreams } from "@server/agent/run-stream.js";
import { isShuttingDown, ShutdownAbort, stoppedByShutdown, trackRun } from "@server/agent/shutdown-flag.js";
import { takenMessageOf, type TakenMessage, type TurnEnded } from "@server/agent/taken-message.js";

/** How a run was opened. */
export type RunEntrance =
  /** Opened by a send, a sync or the end of the run before: it opens with what waits. */
  | { kind: "head" }
  /** Opened by the user's answer to the card the turn stopped at, already taken. */
  | {
      kind: "card";
      toolCallId: string;
      output: unknown;
      turnIndex: number;
      timeZone?: string;
      space: ChatSpaceContext;
      modelId?: string;
      /** The upstream that served the paused segment, which the resumed one stays on (inner#1743). */
      upstream?: string;
      /** The account key row the paused segment ran on, which the resumed one runs on too (inner#1953). */
      keyId?: string;
      locale: string;
    };

/** Which run to start, and where. */
export interface RunStart {
  conversationId: string;
  projectId: string;
  /** The conversation's owner, who sent every message it holds. */
  userId: string;
  /** The run id the queue just wrote into the conversation's `active`. */
  runId: string;
  /** Account epoch fixed at queue/card admission. */
  accessVersion: number;
  entrance: RunEntrance;
}

/**
 * Called once a run's stream exists and before its turn runs, and awaited.
 * Nothing in the server watches; a test attaches to the run here, so it reads
 * every frame however fast the run is.
 */
export const runObservers: Array<(run: { conversationId: string; runId: string }) => Promise<void>> = [];

/**
 * The channel a run's stop is published on.
 * @param runId - The run.
 * @returns The channel.
 */
export function stopChannel(runId: string): string {
  return `${env.REDIS_KEY_PREFIX}:chat:stop:${runId}`;
}

/**
 * Where the run's own end lands in the queue.
 * @param ended - How the turn ended, or undefined when it never got that far.
 * @returns The ending.
 */
function endingOf(ended: TurnEnded | undefined): RunEnding {
  if (ended === undefined || !ended.stored) return { kind: "unsaved" };
  if (ended.shutdown === true) return { kind: "shutdown" };
  if (ended.exit === "blocked" && ended.awaitingCall !== undefined) return { kind: "awaiting", toolCallId: ended.awaitingCall };
  return { kind: "done" };
}

/**
 * A turn that says nothing and ends: a run stopped before its running stage.
 * @returns The turn's chunks: none.
 */
const SILENT = (): Promise<ReadableStream<UIMessageChunk>> =>
  Promise.resolve(new ReadableStream<UIMessageChunk>({ start: (c) => c.close() }));

/** Thrown inside the opening stage to end the run there. */
class RunNotOpened extends Error {}

/**
 * Start a run: its opening stage, then its running stage in the background.
 * @param start - Which run, where.
 * @returns Resolves once the opening stage is done: whether the run is running.
 */
export function startRun(start: RunStart): { opened: Promise<{ running: boolean }> } {
  let tell!: (value: { running: boolean }) => void;
  const opened = new Promise<{ running: boolean }>((resolve) => {
    tell = resolve;
  });
  let told = false;
  /**
   * Say how the opening went, once.
   * @param running - Whether the run is running.
   */
  const open = (running: boolean): void => {
    if (told) return;
    told = true;
    tell({ running });
  };
  const ctx = { userId: start.userId, conversationId: start.conversationId, projectId: start.projectId };
  runAfterReply({ ...ctx, runId: start.runId, task: "chat_run" }, () =>
    runWithContext(ctx, () => runIt(start, open)).finally(() => open(false)),
  );
  return { opened };
}

/**
 * The whole run. However it ends, the conversation is let go here; settling a run already settled does nothing.
 * @param start - Which run, where.
 * @param open - Says how the opening went.
 */
async function runIt(start: RunStart, open: (running: boolean) => void): Promise<void> {
  const stop = new AbortController();
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  let consumer: AccountConsumer | undefined;
  try {
    consumer = await registerAccountConsumer({
      userId: start.userId, accessVersion: start.accessVersion, kind: ACCOUNT_CONSUMER_KIND.agent,
      stop: async (cause) => { stop.abort(cause === "access_ended" ? ACCOUNT_FROZEN_STOP : new ShutdownAbort()); await finished; },
      onError: (error) => logger.error({ err: error, runId: start.runId, userId: start.userId }, "agent_account_consumer_failed"),
    });
    await runAdmitted(start, open, stop, consumer);
  } catch (error) {
    if (error instanceof AccountAccessError || stop.signal.reason === ACCOUNT_FROZEN_STOP) {
      await discardOldRun(start);
      return;
    }
    if (consumer === undefined) await endUnopenedCard(start, stop.signal);
    throw error;
  } finally {
    await chatQueue().settle(start.conversationId, start.runId, { kind: "unsaved" }).catch((err: unknown) =>
      logger.error({ err, userId: start.userId, conversationId: start.conversationId, projectId: start.projectId, runId: start.runId }, "chat_run_settle_failed"));
    finish();
    await consumer?.release();
  }
}

/**
 * Remove original-version queue work without touching a restored new run.
 * @param start - The original admitted run, never a replacement identity.
 */
async function discardOldRun(start: RunStart): Promise<void> {
  const access = await readAccountAccess(start.userId);
  await chatQueue().discardBefore(start.conversationId, start.userId, access.accessVersion ?? start.accessVersion + 1);
}

/**
 * Execute one run only after its consumer has been authoritatively registered.
 * @param start - The fixed run admission.
 * @param open - The opening-stage completion boundary.
 * @param stop - Ordinary and account stops share the original first abort reason.
 * @param consumer - The registered local execution guard.
 */
async function runAdmitted(start: RunStart, open: (running: boolean) => void, stop: AbortController, consumer: AccountConsumer): Promise<void> {
  const { conversationId, projectId, userId, runId, entrance } = start;
  const queue = chatQueue();
  const ctx = { userId, conversationId, projectId };
  /** Admit a fresh execution boundary; accepted finalizers do not use this guard. */
  const admit = async (): Promise<void> => {
    try {
      await withActorAdmission(userId, async () => {}, start.accessVersion);
      // The account is still admitted, so a lease that no longer holds was lost by this server.
      if (!consumer.isActive()) stop.abort(new ShutdownAbort());
      stop.signal.throwIfAborted();
    } catch (error) {
      if (error instanceof AccountAccessError) stop.abort(ACCOUNT_FROZEN_STOP);
      throw error;
    }
  };

  if (isShuttingDown()) {
    await endUnopenedCard(start, stop.signal);
    return;
  }

  let conversation: Awaited<ReturnType<typeof conversationService.assertWritable>>;
  try {
    conversation = await conversationService.assertWritable(conversationId, userId, projectId);
    await projectService.assertAccess(projectId, userId, "editor");
  } catch (err) {
    // Gone, or no longer the owner's to run: what waits can never run. Any
    // other failure says nothing about that, so what waits stays for a sync.
    if (err instanceof NotFoundError || err instanceof ForbiddenError) {
      logger.warn({ err, ...ctx, runId }, "chat_run_refused");
      await queue.clear(conversationId);
    } else {
      logger.error({ err, ...ctx, runId }, "chat_run_check_failed");
      await endUnopenedCard(start, stop.signal);
    }
    return;
  }
  try {
    await precheckCredits(projectId, userId, SMALLEST_CREDIT);
  } catch (err) {
    if (err instanceof SpendCapReachedError) logger.warn({ err, ...ctx, runId }, "chat_run_spend_capped");
    else if (err instanceof AppError && err.statusCode === 402) logger.warn({ err, ...ctx, runId }, "chat_run_no_credits");
    else logger.error({ err, ...ctx, runId }, "chat_run_check_failed");
    await endUnopenedCard(start, stop.signal);
    return;
  }

  // What the turn opens with, for a run that takes it from the queue.
  let opening: TakenMessage | undefined;
  let alsoTaken: TakenMessage[] = [];
  let operationKey: string | undefined;
  if (entrance.kind === "head") {
    let taken = await withActorAdmission(userId, async () => {
      await queue.discardBefore(conversationId, userId, start.accessVersion);
      return queue.head(conversationId, runId);
    }, start.accessVersion);
    let status: Awaited<ReturnType<typeof messageRepo.takenStatus>> | undefined;
    // What is taken goes until what is left can open the run: one answered
    // already, and an opening whose id a row no new message can take already
    // holds (only a request built by hand can carry one), which would fail on
    // every run. Only the opening is written under its own id.
    while (taken.length > 0) {
      status = await messageRepo.takenStatus(conversationId, taken.map((t) => t.id));
      const refused = (await messageRepo.messageIdRefused(conversationId, taken[0]!.id)) ? [taken[0]!.id] : [];
      if (status.answered.size === 0 && refused.length === 0) break;
      if (refused.length > 0) logger.warn({ ...ctx, runId, messageIds: refused }, "chat_message_id_refused");
      taken = await queue.forget(conversationId, runId, [...status.answered, ...refused]);
      if (taken.length === 0) taken = await queue.head(conversationId, runId);
    }
    const first = taken[0];
    const reused = first === undefined ? undefined : status?.unansweredRows.get(first.id);
    // A row a dead run wrote and never answered: this run answers it,
    // charged under a key of its own, since the dead run may have been
    // charged under the turn's (inner#1717).
    if (reused !== undefined) operationKey = `turn:${conversationId}:${String(reused)}:run:${runId}`;
    if (taken.length === 0) {
      // A message sent since the head was read is handed to the next run.
      const next = await withActorAdmission(userId, async () => queue.settle(conversationId, runId, { kind: "done" }), start.accessVersion);
      // Waited for, as the after-turn hand-over waits: this run's consumer stays until the next one's registers (inner#2522).
      if (next !== null) await startRun({ ...start, runId: next, entrance: { kind: "head" } }).opened;
      return;
    }
    opening = takenMessageOf(taken[0]!);
    alsoTaken = taken.slice(1).map(takenMessageOf);
  }

  const untrack = trackRun(stop);
  let ended: TurnEnded | undefined;
  const held: { lease: runningTurnsService.RunningLease | null } = { lease: null };
  const renew = setInterval(() => {
    void queue.renew(conversationId, runId).catch((err: unknown) => logger.error({ err, ...ctx, runId }, "chat_run_renew_failed"));
    void held.lease?.renew().catch((err: unknown) => logger.error({ err, ...ctx, runId }, "chat_running_lease_failed"));
  }, getAgentConfig().chat_run_renew_ms);
  let turnReady!: (turn: Promise<ReadableStream<UIMessageChunk>>) => void;
  const turn = new Promise<ReadableStream<UIMessageChunk>>((resolve) => {
    turnReady = resolve;
  });
  // Read only by the stream, which an opening that throws first never makes;
  // the throw is handled below, and the stream sees it when it reads.
  void turn.catch(() => undefined);
  let streamOpened = false;
  let wireDone!: () => void;
  const wireEnded = new Promise<void>((resolve) => {
    wireDone = resolve;
  });

  try {
    await chatSubscriber().listen(stopChannel(runId), () => stop.abort());
    /**
     * The rest of the opening stage, once the opening row is written: the
     * run's place in the running list and its stream. Then the shutdown flag
     * is read once more, before the turn runs.
     * @throws {RunNotOpened} When the server began shutting down meanwhile.
     */
    const beforeStream = async (): Promise<void> => {
      await admit();
      try {
        held.lease = await runningTurnsService.holdRunning({ ...ctx, runId });
      } catch (err) {
        // This is the UI running-list lease. The authoritative account
        // consumer was already required before the run could open.
        logger.error({ err, ...ctx, runId }, "chat_running_lease_failed");
      }
      const produced = await runStreams().createNewResumableStream(runId, () =>
        runWire({
          runId,
          ctx,
          turn: () => turn,
          afterTurn: async () => {
            try {
              return await afterTurn(start, ended);
            } finally {
              wireDone();
            }
          },
        }),
      );
      // Nobody reads the producer's own copy; pages read through attach.
      void produced?.cancel().catch(() => {});
      streamOpened = true;
      open(true);
      // All at once: each observer is called before the send it watches can answer.
      await Promise.all(runObservers.map((observe) => observe({ conversationId, runId })));
      if (isShuttingDown()) throw new RunNotOpened();
    };
    const agent = new MainAgent();
    const hooks = {
      drain: async () => {
        await admit();
        return withActorAdmission(userId, async () => (await queue.drain(conversationId, runId)).map(takenMessageOf), start.accessVersion);
      },
      admit,
      accountIdentity: { userId, accessVersion: start.accessVersion },
      beforeStream,
      onEnded: (e: TurnEnded) => {
        ended = e;
      },
      ...(operationKey === undefined ? {} : { operationKey }),
      ...(entrance.kind === "card" && entrance.keyId !== undefined ? { resumeKeyId: entrance.keyId } : {}),
    };
    const started =
      entrance.kind === "card"
        ? runWithLocale(entrance.locale, () =>
          agent.answer(entrance.toolCallId, entrance.output, entrance.turnIndex, stop.signal, entrance.timeZone, entrance.space, entrance.modelId, entrance.upstream, hooks),
        )
        : runWithLocale(opening!.locale ?? "en", async () =>
          agent.chat(
            opening!.message,
            stop.signal,
            opening!.chips,
            opening!.timeZone,
            opening!.space,
            await conversationService.modelForQueued(conversation, userId, opening!.model),
            { ...hooks, messageId: opening!.id, alsoTaken },
          ),
        );
    // A shutdown read before the running stage ends the run here. A card's
    // answer is in the store, so its turn ends failed for the shutdown; a
    // message's opening has no reply yet, so it stays taken, unacked, for
    // the next process to answer.
    const running = started.catch(async (err: unknown) => {
      if (!(err instanceof RunNotOpened)) throw err;
      if (entrance.kind !== "card") return SILENT();
      await storeFailedEnding(conversationId, entrance.turnIndex, "shutdown");
      ended = { exit: "failed", stored: true, recorded: [], shutdown: true };
      return shutdownFrames();
    });
    turnReady(running);
    await running;
    await wireEnded;
  } catch (err) {
    if (!streamOpened) {
      logger.error({ err, ...ctx, runId }, "chat_run_open_failed");
      turnReady(SILENT());
      if (stop.signal.reason === ACCOUNT_FROZEN_STOP) await discardOldRun(start);
      else await endUnopenedCard(start, stop.signal);
    } else {
      await wireEnded;
    }
  } finally {
    clearInterval(renew);
    untrack();
    await chatSubscriber().unsubscribe(stopChannel(runId));
    await held.lease?.release().catch((err: unknown) => logger.error({ err, ...ctx, runId }, "chat_running_lease_failed"));
  }
}

/**
 * Settle a run after its turn ended, and open the next one when work waits.
 * @param start - The run.
 * @param ended - How the turn ended.
 * @returns The next run's id once its opening stage is done, or null.
 */
async function afterTurn(start: RunStart, ended: TurnEnded | undefined): Promise<string | null> {
  const queue = chatQueue();
  const ending = endingOf(ended);
  const saved = ending.kind !== "unsaved";
  const awaitingRead = ending.kind === "awaiting" && ended?.awaitingTool === REQUEST_SPACE_CONTENT;
  // Unlisted while the run still holds the conversation, so a run opened next
  // never has its own listing taken away by this one. A turn that stored
  // nothing changed nothing it was paused at.
  if (saved && !awaitingRead) await markAwaitingRead(start, false);
  let next: string | null;
  try {
    next = await withActorAdmission(start.userId, async () => {
      if (saved) await queue.ack(start.conversationId, start.runId, ended?.recorded ?? []);
      return queue.settle(start.conversationId, start.runId, ending);
    }, start.accessVersion);
  } catch (error) {
    if (!(error instanceof AccountAccessError)) throw error;
    await discardOldRun(start);
    return null;
  }
  // Listed and told only once the conversation is let go, so an answer the
  // page sends on hearing it is not turned away as busy (inner#2258).
  if (awaitingRead) {
    await markAwaitingRead(start, true);
    await publishChatAwaitingRead({ userId: start.userId, projectId: start.projectId, conversationId: start.conversationId }).catch((err: unknown) =>
      logger.error({ err, userId: start.userId, conversationId: start.conversationId, projectId: start.projectId }, "chat_awaiting_read_publish_failed"));
  }
  if (next === null) return null;
  const { opened } = startRun({ ...start, runId: next, entrance: { kind: "head" } });
  return (await opened).running ? next : null;
}

/**
 * List or unlist a conversation as paused at a read of Spaces, for a page
 * opened later to answer (inner#2258). A failure is logged and not thrown:
 * what the caller is doing goes on either way.
 * @param scope - Whose conversation, in which project, and which one.
 * @param scope.userId - The user the turn belongs to.
 * @param scope.projectId - The project the conversation is in.
 * @param scope.conversationId - The conversation.
 * @param awaiting - Whether its turn is paused at a read.
 */
export async function markAwaitingRead(scope: { userId: string; projectId: string; conversationId: string }, awaiting: boolean): Promise<void> {
  // Only the three ids are logged: a run's start carries far more.
  const at = { userId: scope.userId, projectId: scope.projectId, conversationId: scope.conversationId };
  await runningTurnsService
    .markAwaitingRead(at, awaiting)
    .catch((err: unknown) => logger.error({ err, ...at }, "chat_awaiting_read_mark_failed"));
}

/**
 * The frames a card's run says when a shutdown stopped it before it ran.
 * @returns The turn's chunks.
 */
function shutdownFrames(): ReadableStream<UIMessageChunk> {
  return new ReadableStream<UIMessageChunk>({
    start(controller) {
      controller.enqueue({ type: FAILED_DATA_PART, data: { reason: "shutdown" } });
      controller.enqueue({ type: "error", errorText: "The assistant could not finish this turn." });
      controller.close();
    },
  });
}

/**
 * End the turn of a run that never opened. What a message run took stays for
 * the next sync; a card's answer is in the store already and nothing would run
 * it again, so its turn ends failed, unless the user stopped it.
 * @param start - The run.
 * @param signal - The run's own stop.
 */
async function endUnopenedCard(start: RunStart, signal: AbortSignal): Promise<void> {
  const { conversationId, entrance } = start;
  const byServer = isShuttingDown() || stoppedByShutdown(signal);
  if (entrance.kind === "card" && (byServer || !signal.aborted)) {
    await storeFailedEnding(conversationId, entrance.turnIndex, byServer ? "shutdown" : undefined);
  }
}

/**
 * Store the failed ending of a card's run that stopped before its turn ran, so
 * the user sees the turn failed and can go on with a message.
 * @param conversationId - The conversation.
 * @param turnIndex - The turn the card belongs to.
 * @param reason - Set when the server stopped the run.
 */
async function storeFailedEnding(conversationId: string, turnIndex: number, reason?: "shutdown"): Promise<void> {
  await messageRepo.addMessage(conversationId, { role: "assistant", turnIndex, parts: [{ type: "failed", ...(reason === undefined ? {} : { reason }) }] });
}
