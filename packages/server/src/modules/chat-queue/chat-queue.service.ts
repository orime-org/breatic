// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One run per conversation, and the messages waiting for it (inner#1717).
 *
 * A conversation has at most one Agent run at a time, named by the run id in
 * its `active` key. Messages sent while it runs wait in its `queue`; each step
 * of the run moves what waits into `taken` and hands it to the model, and the
 * taken list is dropped only once the reply that answers them is stored. A
 * run that dies keeps its taken messages, and whichever instance opens the
 * next run reads them first, so a sent message is answered or withdrawn and
 * never silently lost.
 *
 * Every operation is one Lua script: deciding who runs and moving messages
 * between the lists has to happen in one step, or two instances (or a send
 * racing the end of a run) each see the conversation free and both, or
 * neither, start a run. Every key starts with `REDIS_KEY_PREFIX`. `queue`,
 * `taken` and `awaiting` never expire: they hold what the user sent and the
 * card waiting for their answer, and are emptied only once answered,
 * withdrawn, refused (the conversation is gone or no longer the owner's to
 * run) or the conversation is deleted.
 */

import crypto from "node:crypto";
import { env, getAgentConfig, getRedis, type Redis, type AccountIdentity } from "@breatic/core";
import type { ChatMessageInput } from "@breatic/shared";

/** One message waiting for, or taken by, a run; the send request as restored, plus who sent it. */
export type QueueItem = Omit<ChatMessageInput, "id" | "project_id" | "conversation_id"> & {
  id: string;
  sentAt: string;
  userId: string;
  acceptLanguage: string;
  /** Account epoch fixed at message admission; old stored items decode as zero. */
  accessVersion: number;
};

/** What a send did. */
export type EnqueueResult =
  | { status: "start"; runId: string; queue: QueueItem[] }
  | { status: "queued" | "duplicate" | "full"; queue: QueueItem[] };

/** What a sync found, or the run it opened. */
export type ClaimResult = { status: "start"; runId: string } | { status: "running" | "awaiting" | "idle" };

/** How a run ended, which decides what happens to its conversation next. */
export type RunEnding =
  /** Any other end, finished, stopped or failed alike: what waits opens the next run. */
  | { kind: "done" }
  | { kind: "unsaved" }
  | { kind: "awaiting"; toolCallId: string }
  | { kind: "shutdown" };

/** The queue operations, bound to one Redis connection. */
export interface ChatQueue {
  enqueue(conversationId: string, item: QueueItem): Promise<EnqueueResult>;
  /** Queue a message for a run somebody else opens: a local Agent's computer takes its own work (inner#2487). */
  leave(conversationId: string, item: QueueItem): Promise<EnqueueResult>;
  /** Open a run for what waits; `lease` is how long it holds the conversation unrenewed, the chat run's when absent. */
  claim(conversationId: string, lease?: number): Promise<ClaimResult>;
  /** Take the conversation for a card's answer; `awaiting` is the card that was waiting, for `giveBack`. Busy while a run or a dead run's taken messages hold it. */
  resume(conversationId: string, runId: string, identity: AccountIdentity): Promise<{ status: "start"; awaiting: string | null } | { status: "busy" }>;
  /** Hand back a conversation `resume` took for an answer that was then refused: to a new run when messages came meanwhile, otherwise freed with the card waiting again. */
  giveBack(conversationId: string, runId: string, awaiting: string | null): Promise<string | null>;
  head(conversationId: string, runId: string): Promise<QueueItem[]>;
  drain(conversationId: string, runId: string): Promise<QueueItem[]>;
  forget(conversationId: string, runId: string, ids: readonly string[]): Promise<QueueItem[]>;
  /** Drop what the run's stored reply recorded; anything else it took goes back to the head of the queue, in order. */
  ack(conversationId: string, runId: string, recorded: readonly string[]): Promise<void>;
  remove(conversationId: string, id: string): Promise<"removed" | "taken" | "gone">;
  settle(conversationId: string, runId: string, ending: RunEnding): Promise<string | null>;
  renew(conversationId: string, runId: string, lease?: number): Promise<boolean>;
  /** Remove only old accepted messages and the exact old active/card identity. */
  discardBefore(conversationId: string, userId: string, cutoffVersion: number): Promise<void>;
  clear(conversationId: string): Promise<void>;
  /** The messages waiting, in order. */
  pending(conversationId: string): Promise<QueueItem[]>;
  /** Whether a message of this id was already taken, as `enqueue` answers `duplicate` for it. */
  seen(conversationId: string, id: string): Promise<boolean>;
  /** Whether a run holds the conversation, a card waits, and whether there is work a claim would start a run for. */
  peek(conversationId: string): Promise<{ active: string | null; awaiting: boolean; work: boolean }>;
  /** Which of these conversations have a card waiting for the user's answer (inner#2250). */
  awaitingAmong(conversationIds: readonly string[]): Promise<Set<string>>;
}

/** Appends a list's items to a reply table. Shared head of every script that answers with the queue. */
const APPEND = `
local function append(out, key)
  for _, v in ipairs(redis.call('lrange', key, 0, -1)) do table.insert(out, v) end
  return out
end`;

/** Preserve the actor epoch independently of active TTL and an awaiting card. */
const IDENTITY = `
local function remember(key, raw, runId, leaseMs)
  local item = raw and cjson.decode(raw) or {}
  redis.call('set', key, cjson.encode({runId=runId, userId=item.userId or '', accessVersion=item.accessVersion or 0}), 'PX', leaseMs)
end
local function keepCard(key, toolCallId, identityKey)
  local raw = redis.call('get', identityKey)
  local identity = raw and cjson.decode(raw) or {userId='', accessVersion=0}
  redis.call('set', key, cjson.encode({v=1, toolCallId=toolCallId, userId=identity.userId, accessVersion=identity.accessVersion}))
end
local function cardId(raw)
  if not raw then return '' end
  local ok, decoded = pcall(cjson.decode, raw)
  if ok and type(decoded) == 'table' and decoded.v == 1 and type(decoded.toolCallId) == 'string' then return decoded.toolCallId end
  return raw
end`;

/** KEYS active, queue, ids, awaiting, identity; ARGV id, item, max, idsTtlMs, newRunId (empty to open none), leaseMs. */
const ENQUEUE = `${APPEND}
${IDENTITY}
if redis.call('sismember', KEYS[3], ARGV[1]) == 1 then return append({'duplicate', ''}, KEYS[2]) end
if redis.call('llen', KEYS[2]) >= tonumber(ARGV[3]) then return append({'full', ''}, KEYS[2]) end
redis.call('rpush', KEYS[2], ARGV[2])
redis.call('sadd', KEYS[3], ARGV[1])
redis.call('pexpire', KEYS[3], ARGV[4])
if ARGV[5] == '' or redis.call('exists', KEYS[1]) == 1 then return append({'queued', ''}, KEYS[2]) end
redis.call('del', KEYS[4])
redis.call('set', KEYS[1], ARGV[5], 'PX', ARGV[6])
remember(KEYS[5], ARGV[2], ARGV[5], ARGV[6])
return append({'start', ARGV[5]}, KEYS[2])`;

/** KEYS active, awaiting, taken, queue, identity; ARGV newRunId, leaseMs. */
const CLAIM = `${IDENTITY}

if redis.call('exists', KEYS[1]) == 1 then return {'running', ''} end
if redis.call('exists', KEYS[2]) == 1 then return {'awaiting', ''} end
if redis.call('llen', KEYS[3]) == 0 and redis.call('llen', KEYS[4]) == 0 then return {'idle', ''} end
redis.call('set', KEYS[1], ARGV[1], 'PX', ARGV[2])
remember(KEYS[5], redis.call('lindex', KEYS[3], 0) or redis.call('lindex', KEYS[4], 0), ARGV[1], ARGV[2])
return {'start', ARGV[1]}`;

/**
 * KEYS active, awaiting, taken, identity; ARGV runId, leaseMs, identity. Busy while a run holds
 * the conversation, or a dead run's taken messages wait: the next claim
 * settles those against the store first.
 */
const RESUME = `${IDENTITY}

if redis.call('exists', KEYS[1]) == 1 or redis.call('llen', KEYS[3]) > 0 then return {'busy', ''} end
local card = cardId(redis.call('get', KEYS[2]))
redis.call('set', KEYS[4], ARGV[3], 'PX', ARGV[2])
redis.call('set', KEYS[1], ARGV[1], 'PX', ARGV[2])
redis.call('del', KEYS[2])
return {'start', card}`;

/** KEYS active, awaiting, taken, queue, identity; ARGV runId, card, newRunId, leaseMs. */
const GIVE_BACK = `${IDENTITY}

if redis.call('get', KEYS[1]) ~= ARGV[1] then return false end
if redis.call('llen', KEYS[3]) > 0 or redis.call('llen', KEYS[4]) > 0 then
  redis.call('set', KEYS[1], ARGV[3], 'PX', ARGV[4])
  remember(KEYS[5], redis.call('lindex', KEYS[3], 0) or redis.call('lindex', KEYS[4], 0), ARGV[3], ARGV[4])
  return ARGV[3]
end
redis.call('del', KEYS[1])
if ARGV[2] ~= '' then keepCard(KEYS[2], ARGV[2], KEYS[5]) end
redis.call('del', KEYS[5])
return false`;

/** KEYS active, taken, queue; ARGV runId. */
const HEAD = `
if redis.call('get', KEYS[1]) ~= ARGV[1] then return {} end
if redis.call('llen', KEYS[2]) > 0 then return redis.call('lrange', KEYS[2], 0, -1) end
local first = redis.call('lpop', KEYS[3])
if not first then return {} end
redis.call('rpush', KEYS[2], first)
return {first}`;

/** KEYS active, taken, queue; ARGV runId. */
const DRAIN = `
if redis.call('get', KEYS[1]) ~= ARGV[1] then return {} end
local items = redis.call('lrange', KEYS[3], 0, -1)
if #items == 0 then return {} end
redis.call('rpush', KEYS[2], unpack(items))
redis.call('del', KEYS[3])
return items`;

/** KEYS active, taken; ARGV runId, then the ids to drop. */
const FORGET = `
if redis.call('get', KEYS[1]) ~= ARGV[1] then return {} end
local drop = {}
for i = 2, #ARGV do drop[ARGV[i]] = true end
local keep = {}
for _, v in ipairs(redis.call('lrange', KEYS[2], 0, -1)) do
  if not drop[cjson.decode(v).id] then table.insert(keep, v) end
end
redis.call('del', KEYS[2])
if #keep > 0 then redis.call('rpush', KEYS[2], unpack(keep)) end
return keep`;

/** KEYS active, taken, queue; ARGV runId, then the ids the stored reply recorded. */
const ACK = `
if redis.call('get', KEYS[1]) ~= ARGV[1] then return 1 end
local recorded = {}
for i = 2, #ARGV do recorded[ARGV[i]] = true end
local back = {}
for _, v in ipairs(redis.call('lrange', KEYS[2], 0, -1)) do
  if not recorded[cjson.decode(v).id] then table.insert(back, v) end
end
for i = #back, 1, -1 do redis.call('lpush', KEYS[3], back[i]) end
redis.call('del', KEYS[2])
return 1`;

/** KEYS queue, taken; ARGV id. */
const REMOVE = `
for _, v in ipairs(redis.call('lrange', KEYS[1], 0, -1)) do
  if cjson.decode(v).id == ARGV[1] then
    redis.call('lrem', KEYS[1], 1, v)
    return 'removed'
  end
end
for _, v in ipairs(redis.call('lrange', KEYS[2], 0, -1)) do
  if cjson.decode(v).id == ARGV[1] then return 'taken' end
end
return 'gone'`;

/** KEYS active, awaiting, queue, identity; ARGV runId, kind, toolCallId, newRunId, leaseMs. */
const SETTLE = `${IDENTITY}

if redis.call('get', KEYS[1]) ~= ARGV[1] then return false end
local kind = ARGV[2]
if kind == 'awaiting' then keepCard(KEYS[2], ARGV[3], KEYS[4]) end
if kind == 'unsaved' or kind == 'awaiting' or kind == 'shutdown' or redis.call('llen', KEYS[3]) == 0 then
  redis.call('del', KEYS[1], KEYS[4])
  return false
end
redis.call('set', KEYS[1], ARGV[4], 'PX', ARGV[5])
remember(KEYS[4], redis.call('lindex', KEYS[3], 0), ARGV[4], ARGV[5])
return ARGV[4]`;

/** KEYS active, awaiting, queue, taken, identity; ARGV userId, exclusive cutoff. */
const DISCARD_BEFORE = `
local function kept(key)
  local keep = {}
  for _, raw in ipairs(redis.call('lrange', key, 0, -1)) do
    local item = cjson.decode(raw)
    local version = item.accessVersion or 0
    if type(version) ~= 'number' or version < 0 or version ~= math.floor(version) then error('Invalid account epoch') end
    if item.userId ~= ARGV[1] or version >= tonumber(ARGV[2]) then table.insert(keep, raw) end
  end
  return keep
end
-- Validate all original records before the first mutation; Redis Lua errors do not roll back writes.
local queued = kept(KEYS[3])
local taken = kept(KEYS[4])
local rawIdentity = redis.call('get', KEYS[5])
local identity = rawIdentity and cjson.decode(rawIdentity) or {userId=ARGV[1], accessVersion=0}
local active = redis.call('get', KEYS[1])
local drop = identity.userId == ARGV[1] and identity.accessVersion < tonumber(ARGV[2]) and (not active or not identity.runId or identity.runId == active)
local rawCard = redis.call('get', KEYS[2])
local dropCard = rawCard and tonumber(ARGV[2]) > 0
if rawCard then
  local ok, card = pcall(cjson.decode, rawCard)
  if ok and type(card) == 'table' and card.v == 1 then
    if type(card.accessVersion) ~= 'number' or card.accessVersion < 0 or card.accessVersion ~= math.floor(card.accessVersion) then error('Invalid card account epoch') end
    dropCard = (card.userId == ARGV[1] or card.userId == '' or card.userId == nil) and card.accessVersion < tonumber(ARGV[2])
  end
end
redis.call('del', KEYS[3], KEYS[4])
for _, raw in ipairs(queued) do redis.call('rpush', KEYS[3], raw) end
for _, raw in ipairs(taken) do redis.call('rpush', KEYS[4], raw) end
if drop then redis.call('del', KEYS[1], KEYS[5]) end
if dropCard then redis.call('del', KEYS[2]) end
return 1`;

/** KEYS active, identity; ARGV runId, leaseMs. */
const RENEW = `
if redis.call('get', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('pexpire', KEYS[1], ARGV[2])
redis.call('pexpire', KEYS[2], ARGV[2])
return 1`;

/** The six keys of one conversation's queue. */
export interface ChatQueueKeys {
  active: string;
  queue: string;
  taken: string;
  ids: string;
  awaiting: string;
  identity: string;
}

/**
 * The key names of one conversation.
 * @param c - Conversation id.
 * @returns Its six keys.
 */
export function chatQueueKeys(c: string): ChatQueueKeys {
  return {
    active: `${env.REDIS_KEY_PREFIX}:server:chat-active:${c}`,
    queue: `${env.REDIS_KEY_PREFIX}:server:chat-queue:${c}`,
    taken: `${env.REDIS_KEY_PREFIX}:server:chat-taken:${c}`,
    ids: `${env.REDIS_KEY_PREFIX}:server:chat-queue-ids:${c}`,
    awaiting: `${env.REDIS_KEY_PREFIX}:server:chat-awaiting:${c}`,
    identity: `${env.REDIS_KEY_PREFIX}:server:chat-account:${c}`,
  };
}

/**
 * The id of the call a conversation's stored card waits on, read as the
 * queue's `cardId` reads it: a card is kept as `{ v: 1, toolCallId, userId,
 * accessVersion }`, or as the bare call id it was kept as before it carried
 * its account.
 * @param raw - The value of the conversation's `awaiting` key.
 * @returns The call id, or null when no card waits.
 * @throws {SyntaxError} When a value that opens as a card is not JSON.
 */
export function awaitingCallIdOf(raw: string | null): string | null {
  if (raw === null || raw === "") return null;
  if (!raw.startsWith("{")) return raw;
  const card = JSON.parse(raw) as { v?: unknown; toolCallId?: unknown };
  return card.v === 1 && typeof card.toolCallId === "string" ? card.toolCallId : raw;
}

/**
 * Parse the stored items of a list.
 * @param raw - JSON strings, as Redis holds them.
 * @returns The items.
 */
function items(raw: readonly string[]): QueueItem[] {
  return raw.map((r) => { const item = JSON.parse(r) as QueueItem; return { ...item, accessVersion: item.accessVersion ?? 0 }; });
}

/**
 * Bind the queue operations to a Redis connection.
 * @param redis - The DB 0 connection to run the scripts on.
 * @returns The operations.
 */
export function createChatQueue(redis: Redis): ChatQueue {
  /**
   * The lease a run holds its conversation for, as a script argument.
   * @returns Milliseconds, as text.
   */
  const leaseMs = (): string => String(getAgentConfig().chat_run_lease_ms);
  /**
   * A fresh run id.
   * @returns A uuid.
   */
  const newRunId = (): string => crypto.randomUUID();
  /**
   * Put a message in the queue.
   * @param c - The conversation.
   * @param item - The message.
   * @param opens - The id of the run it may open, or empty to open none.
   * @returns What the send did.
   */
  const enqueue = async (c: string, item: QueueItem, opens: string): Promise<EnqueueResult> => {
    const k = chatQueueKeys(c);
    const cfg = getAgentConfig();
    const [status, runId, ...queue] = (await redis.eval(
      ENQUEUE,
      5,
      k.active,
      k.queue,
      k.ids,
      k.awaiting,
      k.identity,
      item.id,
      JSON.stringify(item),
      String(cfg.chat_queue_max),
      String(cfg.chat_queue_ids_ttl_ms),
      opens,
      leaseMs(),
    )) as string[];
    if (status === "start") return { status, runId: runId!, queue: items(queue) };
    return { status: status as "queued" | "duplicate" | "full", queue: items(queue) };
  };
  return {
    enqueue: (c, item) => enqueue(c, item, newRunId()),
    leave: (c, item) => enqueue(c, item, ""),
    async claim(c, lease) {
      const k = chatQueueKeys(c);
      const [status, runId] = (await redis.eval(
        CLAIM,
        5,
        k.active,
        k.awaiting,
        k.taken,
        k.queue,
        k.identity,
        newRunId(),
        lease === undefined ? leaseMs() : String(lease),
      )) as string[];
      if (status === "start") return { status, runId: runId! };
      return { status: status as "running" | "awaiting" | "idle" };
    },
    async resume(c, runId, identity) {
      const k = chatQueueKeys(c);
      const [status, card] = (await redis.eval(RESUME, 4, k.active, k.awaiting, k.taken, k.identity, runId, leaseMs(), JSON.stringify({ runId, userId: identity.userId, accessVersion: identity.accessVersion }))) as [string, string];
      return status === "busy" ? { status: "busy" } : { status: "start", awaiting: card === "" ? null : card };
    },
    async giveBack(c, runId, awaiting) {
      const k = chatQueueKeys(c);
      const next = (await redis.eval(GIVE_BACK, 5, k.active, k.awaiting, k.taken, k.queue, k.identity, runId, awaiting ?? "", newRunId(), leaseMs())) as string | null;
      return next ?? null;
    },
    async head(c, runId) {
      const k = chatQueueKeys(c);
      return items((await redis.eval(HEAD, 3, k.active, k.taken, k.queue, runId)) as string[]);
    },
    async drain(c, runId) {
      const k = chatQueueKeys(c);
      return items((await redis.eval(DRAIN, 3, k.active, k.taken, k.queue, runId)) as string[]);
    },
    async forget(c, runId, ids) {
      const k = chatQueueKeys(c);
      return items((await redis.eval(FORGET, 2, k.active, k.taken, runId, ...ids)) as string[]);
    },
    async ack(c, runId, recorded) {
      const k = chatQueueKeys(c);
      await redis.eval(ACK, 3, k.active, k.taken, k.queue, runId, ...recorded);
    },
    async remove(c, id) {
      const k = chatQueueKeys(c);
      return (await redis.eval(REMOVE, 2, k.queue, k.taken, id)) as "removed" | "taken" | "gone";
    },
    async settle(c, runId, ending) {
      const k = chatQueueKeys(c);
      const toolCallId = ending.kind === "awaiting" ? ending.toolCallId : "";
      const next = (await redis.eval(
        SETTLE,
        4,
        k.active,
        k.awaiting,
        k.queue,
        k.identity,
        runId,
        ending.kind,
        toolCallId,
        newRunId(),
        leaseMs(),
      )) as string | null;
      return next ?? null;
    },
    async discardBefore(c, userId, cutoffVersion) {
      const k = chatQueueKeys(c);
      await redis.eval(DISCARD_BEFORE, 5, k.active, k.awaiting, k.queue, k.taken, k.identity, userId, cutoffVersion);
    },
    async renew(c, runId, lease) {
      const k = chatQueueKeys(c);
      return (await redis.eval(RENEW, 2, k.active, k.identity, runId, lease === undefined ? leaseMs() : String(lease))) === 1;
    },
    async clear(c) {
      const k = chatQueueKeys(c);
      await redis.del(k.active, k.queue, k.taken, k.ids, k.awaiting, k.identity);
    },
    async pending(c) {
      return items(await redis.lrange(chatQueueKeys(c).queue, 0, -1));
    },
    async seen(c, id) {
      return (await redis.sismember(chatQueueKeys(c).ids, id)) === 1;
    },
    async peek(c) {
      const k = chatQueueKeys(c);
      const [active, awaiting, queued, taken] = await Promise.all([
        redis.get(k.active),
        redis.exists(k.awaiting),
        redis.llen(k.queue),
        redis.llen(k.taken),
      ]);
      return { active, awaiting: awaiting === 1, work: queued + taken > 0 };
    },
    async awaitingAmong(ids) {
      if (ids.length === 0) return new Set();
      const pipe = redis.pipeline();
      for (const c of ids) pipe.exists(chatQueueKeys(c).awaiting);
      const answers = (await pipe.exec()) ?? [];
      return new Set(ids.filter((_, i) => {
        const [err, n] = answers[i] ?? [null, 0];
        if (err) throw err;
        return n === 1;
      }));
    },
  };
}

let shared: ChatQueue | null = null;

/**
 * The queue operations on the shared DB 0 connection.
 * @returns The operations.
 */
export function chatQueue(): ChatQueue {
  shared ??= createChatQueue(getRedis());
  return shared;
}
