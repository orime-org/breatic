// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the server holds of a local Agent's run while it lasts (inner#2487).
 *
 * The program that does the work is on the user's computer and may work for
 * hours, so no server process holds a run: everything is in Redis, and any
 * instance takes any request about it.
 *
 * | Key | Holds |
 * |---|---|
 * | run | a hash: whose run it is, the next batch, the stop, each ask with its answer, and how the run ended |
 * | frames | a stream: the reply's frames in order, and an `end` entry once the reply is written down |
 * | of | the conversation's run whose reply is not written down yet |
 * | halted | that a conversation's last run failed: what waits there waits for the user |
 * | computer | that a computer's client is connected |
 *
 * Each change is one Lua script, so two requests at once cannot both take a
 * batch, answer an ask or end a run. A run and its frames go
 * `local_run_frames_ttl_ms` after its last frame, `of` that long after the run
 * opened.
 */

import { env, getAgentConfig, getRedis } from "@breatic/core";
import type { ChatSpaceContext, LocalAgentEvent, LocalAnswer, LocalAskOption, LocalFailureReason } from "@breatic/shared";
import type { UIMessageChunk } from "ai";
import { listenOn } from "@server/agent/live-channel.js";

/** How a local run ended. */
export type LocalEnding =
  | { exit: "completed" | "stopped" }
  /** Its client went away without ending it. */
  | { exit: "lost" }
  | { exit: "failed"; reason: LocalFailureReason; said?: string; program?: string };

/** Whose run it is, and what its reply is written under. */
export interface LocalRun {
  runId: string;
  userId: string;
  projectId: string;
  conversationId: string;
  computerId: string;
  /** The message that opened the run. */
  messageId: string;
  turnIndex: number;
  /** The id the reply is stored under. */
  replyId: string;
  /** The project's Spaces, as the newest message lists them. */
  spaces: NonNullable<ChatSpaceContext["spaces"]>;
}

/** A run as Redis holds it now. */
export interface HeldRun extends LocalRun {
  /** Set once the run is over. */
  ending?: LocalEnding;
  /** The batch the client sends next. */
  next: number;
  stop: boolean;
  /** The answers the program has not been handed. */
  answers: LocalAnswer[];
}

/**
 * A run's keys.
 * @param runId - The run.
 * @returns The hash, the stream, and the channel its readers are woken on.
 * @throws {never} Never.
 */
function runKeys(runId: string): { run: string; frames: string; channel: string } {
  const base = `${env.REDIS_KEY_PREFIX}:server:local-run`;
  return { run: `${base}:${runId}`, frames: `${base}-frames:${runId}`, channel: `${base}:${runId}` };
}

/**
 * The key naming a conversation's run whose reply is not written down.
 * @param conversationId - The conversation.
 * @returns The key.
 * @throws {never} Never.
 */
const ofKey = (conversationId: string): string => `${env.REDIS_KEY_PREFIX}:server:local-run-of:${conversationId}`;

/**
 * The key saying a conversation's last run failed and the user has not sent to it since.
 * @param conversationId - The conversation.
 * @returns The key.
 * @throws {never} Never.
 */
const haltedKey = (conversationId: string): string => `${env.REDIS_KEY_PREFIX}:server:local-run-halted:${conversationId}`;

/**
 * The key a connected computer holds, and the channel it hears its events on.
 * @param userId - Whose computer.
 * @param computerId - The computer.
 * @returns The key.
 * @throws {never} Never.
 */
const computerKey = (userId: string, computerId: string): string => `${env.REDIS_KEY_PREFIX}:server:local-computer:${userId}:${computerId}`;

/**
 * How long a run's keys are kept.
 * @returns Milliseconds.
 * @throws {never} Never.
 */
const ttlMs = (): number => getAgentConfig().local_run_frames_ttl_ms;

/** KEYS run, frames, of; ARGV runId, first frames, ttlMs, then the hash's fields and values. */
const OPEN = `
redis.call('hset', KEYS[1], 'next', 1, unpack(ARGV, 4))
redis.call('xadd', KEYS[2], '*', 'chunks', ARGV[2])
redis.call('set', KEYS[3], ARGV[1], 'PX', ARGV[3])
redis.call('pexpire', KEYS[1], ARGV[3])
redis.call('pexpire', KEYS[2], ARGV[3])
return 1`;

/** KEYS run, frames; ARGV seq, chunks, asks as [id, options]s, handled ids, ttlMs, channel. */
const APPEND = `
if redis.call('hexists', KEYS[1], 'replyId') == 0 or redis.call('hexists', KEYS[1], 'ending') == 1 then return false end
for _, id in ipairs(cjson.decode(ARGV[4])) do
  if redis.call('hexists', KEYS[1], 'answer:' .. id) == 1 then redis.call('hset', KEYS[1], 'handled:' .. id, 1) end
end
if redis.call('hget', KEYS[1], 'next') == ARGV[1] then
  for _, ask in ipairs(cjson.decode(ARGV[3])) do redis.call('hset', KEYS[1], 'ask:' .. ask[1], cjson.encode(ask[2])) end
  if ARGV[2] ~= '[]' then
    redis.call('xadd', KEYS[2], '*', 'chunks', ARGV[2])
    redis.call('publish', ARGV[6], '')
  end
  redis.call('hincrby', KEYS[1], 'next', 1)
end
redis.call('pexpire', KEYS[1], ARGV[5])
redis.call('pexpire', KEYS[2], ARGV[5])
return redis.call('hgetall', KEYS[1])`;

/** KEYS run, frames; ARGV chunks, channel. */
const WRITE = `
if redis.call('hexists', KEYS[1], 'replyId') == 0 or redis.call('hexists', KEYS[1], 'ending') == 1 then return 0 end
redis.call('xadd', KEYS[2], '*', 'chunks', ARGV[1])
redis.call('publish', ARGV[2], '')
return 1`;

/** KEYS run, frames; ARGV askId, option, chunks, channel. */
const ANSWER = `
if redis.call('hexists', KEYS[1], 'replyId') == 0 or redis.call('hexists', KEYS[1], 'ending') == 1 then return 'over' end
local asked = redis.call('hget', KEYS[1], 'ask:' .. ARGV[1])
if not asked then return 'unknown' end
local offered = false
for _, option in ipairs(cjson.decode(asked)) do offered = offered or option == ARGV[2] end
if not offered then return 'not_offered' end
if redis.call('hsetnx', KEYS[1], 'answer:' .. ARGV[1], ARGV[2]) == 0 then return 'answered' end
redis.call('xadd', KEYS[2], '*', 'chunks', ARGV[3])
redis.call('publish', ARGV[4], '')
return 'ok'`;

/** KEYS run; ARGV field, value: set a field of a run that goes on. */
const MARK = `
if redis.call('hexists', KEYS[1], 'replyId') == 0 or redis.call('hexists', KEYS[1], 'ending') == 1 then return 0 end
redis.call('hset', KEYS[1], ARGV[1], ARGV[2])
return 1`;

/** KEYS run, frames, of; ARGV runId, last chunks, channel. */
const END = `
if redis.call('get', KEYS[3]) == ARGV[1] then redis.call('del', KEYS[3]) end
if redis.call('hexists', KEYS[1], 'replyId') == 0 or redis.call('hsetnx', KEYS[1], 'ended', 1) == 0 then return 0 end
redis.call('xadd', KEYS[2], '*', 'chunks', ARGV[2], 'end', 1)
redis.call('publish', ARGV[3], '')
return 1`;

/** KEYS computer; ARGV connection. */
const LEAVE = `
if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end
return 0`;

/**
 * Read a run off its hash.
 * @param runId - The run.
 * @param hash - The hash's fields.
 * @returns The run, or null when Redis no longer has it.
 * @throws {SyntaxError} When its ending is not JSON.
 */
function heldRunOf(runId: string, hash: Record<string, string>): HeldRun | null {
  if (hash.replyId === undefined) return null;
  const answers = Object.entries(hash).flatMap(([field, option]) => {
    const askId = field.startsWith("answer:") ? field.slice("answer:".length) : undefined;
    return askId === undefined || `handled:${askId}` in hash ? [] : [{ askId, option: option as LocalAskOption }];
  });
  return {
    runId,
    userId: hash.userId!,
    projectId: hash.projectId!,
    conversationId: hash.conversationId!,
    computerId: hash.computerId!,
    messageId: hash.messageId!,
    turnIndex: Number(hash.turnIndex),
    replyId: hash.replyId,
    spaces: JSON.parse(hash.spaces!) as LocalRun["spaces"],
    next: Number(hash.next),
    stop: hash.stop === "1",
    answers,
    ...(hash.ending === undefined ? {} : { ending: JSON.parse(hash.ending) as LocalEnding }),
  };
}

/**
 * Open a run's record, with the reply's first frames.
 * @param run - The run.
 * @param first - The frames.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function openRun(run: LocalRun, first: readonly UIMessageChunk[]): Promise<void> {
  const { runId, spaces, ...rest } = run;
  const fields = { ...rest, spaces: JSON.stringify(spaces) };
  const k = runKeys(runId);
  await getRedis().eval(OPEN, 3, k.run, k.frames, ofKey(run.conversationId), runId, JSON.stringify(first), String(ttlMs()), ...Object.entries(fields).flat().map(String));
}

/**
 * A run as it stands.
 * @param runId - The run.
 * @returns The run, or null when there is none.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function readRun(runId: string): Promise<HeldRun | null> {
  return heldRunOf(runId, await getRedis().hgetall(runKeys(runId).run));
}

/**
 * The conversation's run whose reply is not written down yet.
 * @param conversationId - The conversation.
 * @returns The run's id, or null.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function unwrittenRunOf(conversationId: string): Promise<string | null> {
  return getRedis().get(ofKey(conversationId));
}

/**
 * Hold back what waits in a conversation whose run failed, until the user
 * sends to it again. Like the queue it holds back, this never expires.
 * @param conversationId - The conversation.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function halt(conversationId: string): Promise<void> {
  await getRedis().set(haltedKey(conversationId), "1");
}

/**
 * The user sent again after a failure, or the conversation is deleted: nothing is held back.
 * @param conversationId - The conversation.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function goOn(conversationId: string): Promise<void> {
  await getRedis().del(haltedKey(conversationId));
}

/**
 * Whether what waits in a conversation waits for the user.
 * @param conversationId - The conversation.
 * @returns True after a failure, until the user sends again.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function isHalted(conversationId: string): Promise<boolean> {
  return (await getRedis().exists(haltedKey(conversationId))) === 1;
}

/**
 * Take a client's batch: kept when it is the next one, passed over otherwise.
 * @param runId - The run.
 * @param batch - The batch.
 * @param batch.seq - Its number.
 * @param batch.chunks - Its frames.
 * @param batch.asks - What the frames ask, by id, with the options offered.
 * @param batch.handled - The answers the program has been handed.
 * @returns The run after it, or null when the run is over.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function appendBatch(
  runId: string,
  batch: { seq: number; chunks: readonly unknown[]; asks: ReadonlyArray<readonly [string, readonly LocalAskOption[]]>; handled: readonly string[] },
): Promise<HeldRun | null> {
  const k = runKeys(runId);
  const flat = (await getRedis().eval(
    APPEND, 2, k.run, k.frames,
    String(batch.seq), JSON.stringify(batch.chunks), JSON.stringify(batch.asks), JSON.stringify(batch.handled), String(ttlMs()), k.channel,
  )) as string[] | null;
  if (flat === null) return null;
  const hash: Record<string, string> = {};
  for (let i = 0; i < flat.length; i += 2) hash[flat[i]!] = flat[i + 1]!;
  return heldRunOf(runId, hash);
}

/**
 * Write frames of the server's own into a run that goes on.
 * @param runId - The run.
 * @param chunks - The frames.
 * @returns False when the run is over.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function writeFrames(runId: string, chunks: readonly UIMessageChunk[]): Promise<boolean> {
  const k = runKeys(runId);
  return (await getRedis().eval(WRITE, 2, k.run, k.frames, JSON.stringify(chunks), k.channel)) === 1;
}

/**
 * Answer an ask; the first answer is the one that counts.
 * @param runId - The run.
 * @param answer - The answer.
 * @param chunk - The frame that shows it.
 * @returns How it went.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function answerAsk(runId: string, answer: LocalAnswer, chunk: UIMessageChunk): Promise<"ok" | "over" | "unknown" | "not_offered" | "answered"> {
  const k = runKeys(runId);
  return (await getRedis().eval(ANSWER, 2, k.run, k.frames, answer.askId, answer.option, JSON.stringify([chunk]), k.channel)) as "ok";
}

/**
 * Leave a stop for the client to act on.
 * @param runId - The run.
 * @returns False when the run is over.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function askToStop(runId: string): Promise<boolean> {
  return (await getRedis().eval(MARK, 1, runKeys(runId).run, "stop", "1")) === 1;
}

/**
 * Keep the Spaces a newer message lists.
 * @param runId - The run.
 * @param spaces - The Spaces.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function keepSpaces(runId: string, spaces: LocalRun["spaces"]): Promise<void> {
  await getRedis().eval(MARK, 1, runKeys(runId).run, "spaces", JSON.stringify(spaces));
}

/**
 * End a run; the first ending is the one that counts, and nothing is added
 * to its frames afterwards but the reply's last ones.
 * @param runId - The run.
 * @param ending - How it ended.
 * @returns False when it was over already.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function closeRun(runId: string, ending: LocalEnding): Promise<boolean> {
  return (await getRedis().eval(MARK, 1, runKeys(runId).run, "ending", JSON.stringify(ending))) === 1;
}

/**
 * Say the run's reply is written down: its pages read the last frames, and
 * the conversation has no run left to write down.
 * @param run - The run.
 * @param last - The reply's last frames.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function endFrames(run: LocalRun, last: readonly UIMessageChunk[]): Promise<void> {
  const k = runKeys(run.runId);
  await getRedis().eval(END, 3, k.run, k.frames, ofKey(run.conversationId), run.runId, JSON.stringify(last), k.channel);
}

/** How many entries of a run's stream are read at a time. */
const PAGE = 500;

/**
 * Read a run's frames after one entry.
 * @param runId - The run.
 * @param after - The last entry read, or undefined to read from the first.
 * @returns The frames, the last entry's id, and whether the reply is written down.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
async function framesAfter(runId: string, after: string | undefined): Promise<{ chunks: UIMessageChunk[]; last: string | undefined; end: boolean; more: boolean }> {
  const entries = await getRedis().xrange(runKeys(runId).frames, after === undefined ? "-" : `(${after}`, "+", "COUNT", PAGE);
  return {
    chunks: entries.flatMap(([, fields]) => JSON.parse(fields[1]!) as UIMessageChunk[]),
    last: entries.at(-1)?.[0] ?? after,
    end: entries.some(([, fields]) => fields[2] === "end"),
    more: entries.length === PAGE,
  };
}

/**
 * Every frame of a run so far.
 * @param runId - The run.
 * @returns The frames, in order.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function framesOf(runId: string): Promise<UIMessageChunk[]> {
  const all: UIMessageChunk[] = [];
  for (let after: string | undefined; ;) {
    const read = await framesAfter(runId, after);
    for (const chunk of read.chunks) all.push(chunk);
    if (!read.more) return all;
    after = read.last;
  }
}

/**
 * A run's frames from its first, then each as it comes, until its reply is
 * written down or the reader leaves.
 * @param runId - The run.
 * @param signal - The reader left.
 * @yields Each stretch of frames.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function* followFrames(runId: string, signal: AbortSignal): AsyncGenerator<UIMessageChunk[]> {
  let woken = false;
  /**
   * Ends the wait for the next frames.
   * @returns Nothing.
   */
  let wake = (): void => undefined;
  const leave = await listenOn(runKeys(runId).channel, () => {
    woken = true;
    wake();
  });
  signal.addEventListener("abort", () => wake(), { once: true });
  try {
    for (let after: string | undefined; !signal.aborted;) {
      woken = false;
      const read = await framesAfter(runId, after);
      after = read.last;
      if (read.chunks.length > 0) yield read.chunks;
      if (read.end) return;
      if (read.more) continue;
      // Looked at again with every beat too: a wake published while the
      // subscriber's connection was down is lost.
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, getAgentConfig().sse_heartbeat_interval_ms);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
        if (woken || signal.aborted) wake();
      });
    }
  } finally {
    leave();
  }
}

/**
 * Tell a computer's client something; one that is not connected hears nothing.
 * @param userId - Whose computer.
 * @param computerId - The computer.
 * @param event - What to tell it.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function tellComputer(userId: string, computerId: string, event: LocalAgentEvent): Promise<void> {
  await getRedis().publish(computerKey(userId, computerId), JSON.stringify(event));
}

/**
 * Hear what a computer's client is told.
 * @param userId - Whose computer.
 * @param computerId - The computer.
 * @param heard - What hears it.
 * @returns Stops listening.
 * @throws {Error} When Redis refuses the subscription.
 */
export async function listenAs(userId: string, computerId: string, heard: (event: LocalAgentEvent) => void): Promise<() => void> {
  return listenOn(computerKey(userId, computerId), (message) => heard(JSON.parse(message) as LocalAgentEvent));
}

/**
 * Say a computer's client is connected, for one presence span.
 * @param userId - Whose computer.
 * @param computerId - The computer.
 * @param connection - The connection that says so.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function markOnline(userId: string, computerId: string, connection: string): Promise<void> {
  await getRedis().set(computerKey(userId, computerId), connection, "PX", getAgentConfig().local_computer_presence_ms);
}

/**
 * Say a connection is gone; one that replaced it keeps the computer online.
 * @param userId - Whose computer.
 * @param computerId - The computer.
 * @param connection - The connection.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function markOffline(userId: string, computerId: string, connection: string): Promise<void> {
  await getRedis().eval(LEAVE, 1, computerKey(userId, computerId), connection);
}

/**
 * Whether a computer's client is connected.
 * @param userId - Whose computer.
 * @param computerId - The computer.
 * @returns True while it is.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function isOnline(userId: string, computerId: string): Promise<boolean> {
  return (await getRedis().exists(computerKey(userId, computerId))) === 1;
}

/**
 * Which computers' clients are connected.
 * @param userId - Whose computers.
 * @param computerIds - The computers.
 * @returns Those that are.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function onlineAmong(userId: string, computerIds: readonly string[]): Promise<Set<string>> {
  const there = await Promise.all(computerIds.map((id) => isOnline(userId, id)));
  return new Set(computerIds.filter((_, at) => there[at]));
}

/**
 * Which conversations' programs wait for an answer of the user's.
 * @param conversationIds - Local Agents that work.
 * @returns Those that wait.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function askingAmong(conversationIds: readonly string[]): Promise<Set<string>> {
  const asking = await Promise.all(conversationIds.map(async (id) => {
    const runId = await unwrittenRunOf(id);
    if (runId === null) return false;
    const fields = await getRedis().hkeys(runKeys(runId).run);
    return fields.some((field) => field.startsWith("ask:") && !fields.includes(`answer:${field.slice("ask:".length)}`));
  }));
  return new Set(conversationIds.filter((_, at) => asking[at]));
}
