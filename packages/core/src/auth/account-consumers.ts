// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AccountAccessError, withActorAdmission, type AccountIdentity } from "@core/auth/account-access.js";
import { readAccountAccess } from "@core/auth/account-access.repo.js";
import { CANONICAL_UUID } from "@core/db/canonical-uuid.js";
import { getAccountAccessConfig } from "@core/config/account-access.js";
import { env } from "@core/config/runtime.js";
import { createRedisClient, getStreamRedis } from "@core/infra/redis.js";

/**
 * Why a consumer was stopped. `access_ended`: the account authority says this
 * identity may no longer be used. `interrupted`: this service can no longer
 * vouch for it (shutdown, lost control subscription, expired or unrenewable
 * lease), which says nothing about the account.
 */
export type AccountStopCause = "access_ended" | "interrupted";

/** A protected output or execution that belongs to one admitted identity. */
export interface AccountConsumerInput extends AccountIdentity {
  kind: string;
  stop: (cause: AccountStopCause) => void | Promise<void>;
  onError: (error: unknown) => void;
}

/** A local synchronous send guard and an explicit owner release. */
export interface AccountConsumer {
  isActive(): boolean;
  release(): Promise<void>;
}

/** The immutable identity of an already committed freeze. */
export interface AccountFreezeControl {
  key: string;
  userId: string;
  cutoffVersion: number;
}

/** An instance's lease/controller lifecycle, also used by multiple-instance tests. */
export interface AccountConsumerRuntime {
  start(): Promise<void>;
  register(input: AccountConsumerInput): Promise<AccountConsumer>;
  freeze(control: AccountFreezeControl): Promise<{ status: "pending" | "completed" }>;
  close(): Promise<void>;
}

/** Explicit clocks let tests move the two deadlines independently. */
export interface AccountConsumerRuntimeOptions {
  instanceId?: string;
  bootId?: string;
  clocks?: { wall: () => number; monotonic: () => number };
  onError?: (error: unknown) => void;
}

const identityFields = {
  userId: z.string().regex(CANONICAL_UUID),
  accessVersion: z.number().int().min(0).max(2147483647),
};
const freezeSchema = z.object({
  key: z.string().regex(/^bo-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
  userId: identityFields.userId,
  cutoffVersion: z.number().int().min(1).max(2147483647),
}).strict();
const instanceName = z.string().regex(/^[A-Za-z0-9_.-]{1,255}$/);
const recordSchema = z.object({
  ...identityFields,
  consumerId: z.string().uuid(),
  instanceId: instanceName,
  bootId: instanceName,
  kind: z.string().min(1).max(64),
  state: z.enum(["active", "stopping"]),
}).strict();
const ackSchema = freezeSchema.extend({
  instanceId: instanceName,
  bootId: instanceName,
  completedConsumerIds: z.array(z.string().uuid()),
}).strict();
type ConsumerRecord = z.infer<typeof recordSchema>;

/** The consumer kinds a deployment drain counts (inner#2522); registering and counting both name them from here. */
export const ACCOUNT_CONSUMER_KIND = { agent: "agent", agentAdmission: "agent-admission", text: "text" } as const;

const DRAINED = new Set<string>(Object.values(ACCOUNT_CONSUMER_KIND));

/**
 * The sorted set of one drained kind's live consumers, each scored by its lease expiry on the Redis clock, so one
 * transaction counts every kind at a single instant.
 * @param kind - The consumer kind.
 * @returns Its Redis key.
 */
function liveKey(kind: string): string {
  return `${env.REDIS_KEY_PREFIX}:account-consumer-live:${kind}`;
}

/**
 * Read the Redis server's clock, the one clock every instance and the counting process share.
 * @param redis - The stream Redis connection.
 * @returns Its time in milliseconds.
 * @throws {Error} When Redis cannot be read.
 */
async function redisNow(redis: ReturnType<typeof getStreamRedis>): Promise<number> {
  const [seconds, micros] = await redis.time();
  return Number(seconds) * 1000 + Math.floor(Number(micros) / 1000);
}
type FreezeAck = z.infer<typeof ackSchema>;

/** Local state is never made active again after expiry, release or control. */
interface Entry {
  record: ConsumerRecord;
  key: string;
  input: AccountConsumerInput;
  active: boolean;
  released: boolean;
  wallUntil: number;
  monoUntil: number;
  timer?: ReturnType<typeof setInterval>;
  renewing: boolean;
  stopWork: Promise<void> | null;
}

/**
 * Create one consumer controller scoped to one process boot.
 * @param options - Its identity and application diagnostic boundary.
 * @returns The controller whose lifecycle its service owns.
 * @throws {Error} When identity or runtime configuration is invalid.
 */
export function createAccountConsumerRuntime(options: AccountConsumerRuntimeOptions = {}): AccountConsumerRuntime {
  const instanceId = instanceName.parse(options.instanceId ?? randomUUID());
  const bootId = instanceName.parse(options.bootId ?? randomUUID());
  const config = getAccountAccessConfig();
  const clocks = options.clocks ?? { wall: Date.now, monotonic: () => performance.now() };
  const redis = getStreamRedis();
  const channel = `${env.REDIS_KEY_PREFIX}:account-freeze`;
  const prefix = `${env.REDIS_KEY_PREFIX}:account-consumer:`;
  const entries = new Map<string, Entry>();
  let subscriber: ReturnType<typeof createRedisClient> | null = null;
  let starting: Promise<void> | null = null;
  let listening = false;
  let listeningEpoch = 0;
  let closed = false;

  /**
   * Forward infrastructure diagnostics to the application owning the affected work.
   * @param error - The infrastructure failure.
   * @param entry - The affected consumer, or all consumers for a listener failure.
   */
  function report(error: unknown, entry?: Entry): void {
    if (entry) entry.input.onError(error);
    else {
      options.onError?.(error);
      for (const found of entries.values()) found.input.onError(error);
    }
  }

  /**
   * Remove a finished consumer only after its owner or stop finalizer has finished.
   * @param entry - The completed consumer.
   * @throws {Error} When its registry record cannot be removed.
   */
  async function remove(entry: Entry): Promise<void> {
    if (entry.released) return;
    entry.active = false;
    clearInterval(entry.timer);
    if (DRAINED.has(entry.record.kind)) await redis.multi().del(entry.key).zrem(liveKey(entry.record.kind), entry.record.consumerId).exec();
    else await redis.del(entry.key);
    entry.released = true;
    entries.delete(entry.record.consumerId);
  }

  /**
   * Stop is invoked once, with the first cause; a later control can retry only its registry cleanup.
   * @param entry - The consumer to stop and release.
   * @param cause - Why it stops.
   * @throws {Error} When its stop finalizer or registry removal fails.
   */
  async function stop(entry: Entry, cause: AccountStopCause): Promise<void> {
    if (entry.released) return;
    entry.active = false;
    entry.record.state = "stopping";
    entry.stopWork ??= Promise.resolve().then(() => entry.input.stop(cause));
    await entry.stopWork;
    await remove(entry);
  }

  /**
   * Invalidate synchronously before any asynchronous stop or finalization begins.
   * @param entry - The consumer losing authorization.
   * @param cause - Why it stops.
   */
  function invalidate(entry: Entry, cause: AccountStopCause): void {
    if (!entry.active || entry.released) return;
    entry.active = false;
    void stop(entry, cause).catch((error: unknown) => report(error, entry));
  }

  /**
   * Both request-based local deadlines must still hold at every send or execution step.
   * @param entry - The consumer about to use protected input or output.
   * @returns Whether this exact identity still holds a usable lease.
   */
  function active(entry: Entry): boolean {
    if (entry.released || !entry.active) return false;
    if (closed || !listening || clocks.wall() >= entry.wallUntil || clocks.monotonic() >= entry.monoUntil) {
      invalidate(entry, "interrupted"); return false;
    }
    return true;
  }

  /**
   * A lost subscription stops all local protected work before a reconnect is usable.
   * @param error - Its diagnostic, when the connection reported one.
   */
  function lost(error?: unknown): void {
    listening = false;
    listeningEpoch += 1;
    if (error !== undefined) report(error);
    for (const entry of entries.values()) invalidate(entry, "interrupted");
  }

  /**
   * Keep one dedicated control subscription with an acknowledged startup barrier.
   * @returns Once the dedicated socket has acknowledged its subscription.
   * @throws {Error} When subscription cannot be established or the boot is closed.
   */
  async function start(): Promise<void> {
    if (closed) throw new Error("Account consumer runtime is closed");
    if (listening) return;
    if (starting) return starting;
    if (subscriber === null) {
      subscriber = createRedisClient(env.REDIS_STREAM_URL, { name: `account-control:${instanceId}:${bootId}`, autoResubscribe: false });
      subscriber.on("message", (incoming: string, payload: string) => {
        if (closed || incoming !== channel) return;
        try {
          const control = freezeSchema.parse(JSON.parse(payload));
          void receive(control).catch((error: unknown) => report(error));
        } catch (error) { report(error); }
      });
      subscriber.on("close", () => lost());
      subscriber.on("end", () => lost());
      subscriber.on("error", (error: unknown) => lost(error));
      subscriber.on("ready", () => { if (!closed) void start().catch((error: unknown) => report(error)); });
    }
    const epoch = listeningEpoch;
    starting = subscriber.subscribe(channel).then(() => {
      if (closed || epoch !== listeningEpoch) throw new Error("Account control subscription changed");
      listening = true;
    }).finally(() => { starting = null; });
    return starting;
  }

  /**
   * Write the record, and for a drained kind its place in the kind's live set with it, both lasting one lease.
   * @param entry - The consumer whose lease is written.
   * @throws {Error} When the registry cannot be written.
   */
  async function lease(entry: Entry): Promise<void> {
    if (!DRAINED.has(entry.record.kind)) {
      await redis.set(entry.key, JSON.stringify(entry.record), "PX", config.lease_ms);
      return;
    }
    const now = await redisNow(redis);
    const live = liveKey(entry.record.kind);
    const answers = await redis.multi()
      .set(entry.key, JSON.stringify(entry.record), "PX", config.lease_ms)
      .zremrangebyscore(live, "-inf", now)
      .zadd(live, now + config.lease_ms, entry.record.consumerId)
      .pexpire(live, config.lease_ms * 2)
      .exec();
    const failed = answers?.find(([error]) => error !== null)?.[0];
    if (answers === null || failed) throw failed ?? new Error("Account consumer lease write was aborted");
  }

  /**
   * One registry heartbeat can keep a pending stop visible but cannot authorize output.
   * @param entry - The consumer whose registry lease is renewed.
   */
  async function renew(entry: Entry): Promise<void> {
    if (entry.released || closed || entry.renewing) return;
    entry.renewing = true;
    try {
      if (!entry.active) {
        await lease(entry);
        return;
      }
      if (!active(entry)) return;
      await withActorAdmission(entry.record.userId, async () => {
        if (!active(entry)) throw new AccountAccessError("session_ended");
        const wallUntil = clocks.wall() + config.lease_ms;
        const monoUntil = clocks.monotonic() + config.lease_ms;
        await lease(entry);
        if (!active(entry)) return;
        if (clocks.wall() >= wallUntil || clocks.monotonic() >= monoUntil) { invalidate(entry, "interrupted"); return; }
        entry.wallUntil = wallUntil; entry.monoUntil = monoUntil;
      }, entry.record.accessVersion);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      const accessEnded = code === "account_frozen" || code === "session_ended";
      if (!accessEnded) report(error, entry);
      invalidate(entry, accessEnded ? "access_ended" : "interrupted");
    } finally { entry.renewing = false; }
  }

  /**
   * Establish a complete identity lease under the actor's admission transaction.
   * @param input - Its admitted identity and owner callbacks.
   * @returns Its synchronous input/output guard and explicit release.
   * @throws {Error} When admission, subscription or the initial lease cannot be established.
   */
  async function register(input: AccountConsumerInput): Promise<AccountConsumer> {
    z.object({ ...identityFields, kind: recordSchema.shape.kind }).strict().parse({ userId: input.userId, accessVersion: input.accessVersion, kind: input.kind });
    await start();
    let pending: Entry | null = null;
    try {
      return await withActorAdmission(input.userId, async () => {
        const record: ConsumerRecord = { userId: input.userId, accessVersion: input.accessVersion, kind: input.kind, consumerId: randomUUID(), instanceId, bootId, state: "active" };
        const entry: Entry = { record, key: `${prefix}${input.userId}:${instanceId}:${bootId}:${record.consumerId}`, input, active: false, released: false, wallUntil: clocks.wall() + config.lease_ms, monoUntil: clocks.monotonic() + config.lease_ms, renewing: false, stopWork: null };
        pending = entry;
        entries.set(record.consumerId, entry);
        await lease(entry);
        if (closed || !listening || clocks.wall() >= entry.wallUntil || clocks.monotonic() >= entry.monoUntil) throw new Error("Account consumer lease could not be established");
        entry.active = true;
        entry.timer = setInterval(() => { void renew(entry); }, config.renew_ms);
        entry.timer.unref();
        return { isActive: () => active(entry), release: () => remove(entry) };
      }, input.accessVersion);
    } catch (error) {
      // An initial registration never accepted work, so rejection does not call its stop callback.
      const failed = pending as Entry | null;
      if (failed !== null) {
        try { await remove(failed); } catch (cleanupError) { report(cleanupError, failed); }
      }
      throw error;
    }
  }

  /**
   * The proof names exactly the operation, process boot and consumers actually stopped.
   * @param control - The committed freeze identity.
   * @param owner - The process boot that must acknowledge it.
   * @param owner.instanceId - Its instance identity.
   * @param owner.bootId - Its boot identity.
   * @returns The namespaced acknowledgement key.
   */
  function ackKey(control: AccountFreezeControl, owner: { instanceId: string; bootId: string }): string {
    return `${env.REDIS_KEY_PREFIX}:account-freeze-ack:${control.key}:${owner.instanceId}:${owner.bootId}`;
  }

  /**
   * Read authority before accepting a cross-instance control, including a late old freeze.
   * @param control - The immutable freeze cutoff.
   * @throws {Error} When its cutoff was not committed or authority cannot be read.
   */
  async function checkFreeze(control: AccountFreezeControl): Promise<void> {
    const access = await readAccountAccess(control.userId);
    if (access.accessVersion !== null && access.accessVersion < control.cutoffVersion) throw new Error("Account freeze cutoff is not committed");
  }

  /**
   * Await local stop finalizers before writing a precise boot-scoped acknowledgement.
   * @param control - The committed freeze and its original cutoff.
   * @throws {Error} When stopping or acknowledgement cannot finish.
   */
  async function receive(control: AccountFreezeControl): Promise<void> {
    if (closed) return;
    await checkFreeze(control);
    const targets = [...entries.values()].filter((entry) => entry.record.userId === control.userId && entry.record.accessVersion < control.cutoffVersion);
    for (const entry of targets) { entry.active = false; entry.record.state = "stopping"; }
    await Promise.all(targets.map((entry) => stop(entry, "access_ended")));
    const ack: FreezeAck = { ...control, instanceId, bootId, completedConsumerIds: targets.map((entry) => entry.record.consumerId) };
    await redis.set(ackKey(control, ack), JSON.stringify(ack), "PX", config.lease_ms * 2);
  }

  /**
   * Read all currently leased old identities without capping away a matching consumer.
   * @param control - The account and exclusive version cutoff.
   * @returns Every matching currently leased consumer.
   * @throws {Error} When registry data cannot be read or is invalid.
   */
  async function oldConsumers(control: AccountFreezeControl): Promise<ConsumerRecord[]> {
    const found = new Map<string, ConsumerRecord>();
    let cursor = "0";
    do {
      const [next, keys] = await redis.scan(cursor, "MATCH", `${prefix}${control.userId}:*`, "COUNT", config.scan_batch);
      cursor = next;
      if (keys.length > 0) {
        const rows = await redis.mget(...keys);
        for (const row of rows) {
          if (row === null) continue;
          const record = recordSchema.parse(JSON.parse(row));
          if (record.userId !== control.userId) throw new Error("Account consumer identity mismatch");
          if (record.accessVersion < control.cutoffVersion) found.set(record.consumerId, record);
        }
      }
    } while (cursor !== "0");
    return [...found.values()];
  }

  /**
   * Publish control, read exact acknowledgements, then re-read the live consumer set.
   * @param input - The original committed freeze identity.
   * @returns Whether all currently live old identities are confirmed stopped.
   * @throws {Error} When authority, registry or acknowledgements cannot be established.
   */
  async function freeze(input: AccountFreezeControl): Promise<{ status: "pending" | "completed" }> {
    const control = freezeSchema.parse(input);
    await start(); await checkFreeze(control);
    await redis.publish(channel, JSON.stringify(control));
    void receive(control).catch((error: unknown) => report(error));
    const first = await oldConsumers(control);
    const owners = new Map(first.map((record) => [ackKey(control, record), record]));
    const proofs = new Map<string, FreezeAck>();
    if (owners.size > 0) {
      const keys = [...owners.keys()]; const answers = await redis.mget(...keys);
      for (let i = 0; i < answers.length; i += 1) {
        const answer = answers[i]; if (answer === null || answer === undefined) continue;
        const proof = ackSchema.parse(JSON.parse(answer)); const owner = owners.get(keys[i]!)!;
        if (proof.key !== control.key || proof.userId !== control.userId || proof.cutoffVersion !== control.cutoffVersion || proof.instanceId !== owner.instanceId || proof.bootId !== owner.bootId) throw new Error("Account freeze acknowledgement mismatch");
        proofs.set(keys[i]!, proof);
      }
    }
    const second = await oldConsumers(control);
    return { status: second.every((record) => proofs.get(ackKey(control, record))?.completedConsumerIds.includes(record.consumerId)) ? "completed" : "pending" };
  }

  /**
   * Stop owned work and the dedicated subscriber; another boot's records remain untouched.
   * @throws {Error} When the owned stops or dedicated connection cannot close.
   */
  async function close(): Promise<void> {
    if (closed) return;
    closed = true; listening = false;
    for (const entry of entries.values()) { entry.active = false; clearInterval(entry.timer); }
    const results = await Promise.allSettled([...entries.values()].map((entry) => stop(entry, "interrupted")));
    if (subscriber !== null) { await subscriber.unsubscribe(channel); await subscriber.quit(); }
    const failures = results.filter((result) => result.status === "rejected").map((result) => result.reason as unknown);
    if (failures.length > 0) throw new AggregateError(failures, "Account consumer shutdown failed");
  }

  return { start, register, freeze, close };
}

let defaultRuntime: AccountConsumerRuntime | null = null;
let defaultStopped = false;
let defaultClosing: Promise<void> | null = null;
let backgroundError: ((error: unknown) => void) | undefined;

/**
 * One service process owns one default boot and its explicitly managed lifetime.
 * @returns This service's unique consumer controller.
 * @throws {Error} When the runtime configuration cannot be loaded.
 */
function runtime(): AccountConsumerRuntime {
  if (defaultStopped) throw new Error("Account consumer runtime is stopped");
  defaultRuntime ??= createAccountConsumerRuntime({ onError: (error) => backgroundError?.(error) });
  return defaultRuntime;
}

/**
 * Register one protected consumer through this service process's controller.
 * @param input - The admitted identity and its stop/finalization boundary.
 * @returns Its local send guard and owner release.
 * @throws {Error} When the identity or consumer registry cannot be established.
 */
export async function registerAccountConsumer(input: AccountConsumerInput): Promise<AccountConsumer> {
  return runtime().register(input);
}

/**
 * Start the service's control subscription before accepting protected work.
 * @param onError - The service-level background diagnostic boundary.
 * @throws {Error} When the control subscription cannot be established.
 */
export async function startAccountConsumers(onError: (error: unknown) => void): Promise<void> {
  if (defaultClosing) await defaultClosing;
  defaultStopped = false;
  backgroundError = onError; await runtime().start();
}

/**
 * Publish an already committed freeze and observe exact old-consumer confirmation.
 * @param control - The original freeze operation and exclusive version cutoff.
 * @returns The currently confirmed effect state.
 * @throws {Error} When authority or consumer confirmation cannot be read.
 */
export async function requestAccountConsumerFreeze(control: AccountFreezeControl): Promise<{ status: "pending" | "completed" }> {
  return runtime().freeze(control);
}

/**
 * Count every live consumer of the asked kinds across all users and instances at one instant (inner#2522): all kinds
 * are read in one transaction, so a hand-over that registers the next consumer before releasing the last is never
 * seen as zero. A consumer counts until its lease runs out, so one whose instance died stops counting then; a
 * stopping one still counts, as its work is still finishing.
 * @param kinds - The kinds to count, from `ACCOUNT_CONSUMER_KIND`; any other kind keeps no live set and counts zero.
 * @returns How many live consumers each asked kind has, zero for none.
 * @throws {Error} When the registry cannot be read.
 */
export async function countAccountConsumers(kinds: readonly string[]): Promise<Record<string, number>> {
  const redis = getStreamRedis();
  const now = await redisNow(redis);
  const read = redis.multi();
  for (const kind of kinds) read.zcount(liveKey(kind), `(${now}`, "+inf");
  const answers = await read.exec();
  if (answers === null) throw new Error("Account consumer count was aborted");
  return Object.fromEntries(kinds.map((kind, i) => {
    const [error, value] = answers[i]!;
    if (error !== null) throw error;
    return [kind, Number(value)];
  }));
}

/**
 * Drain this service boot's consumers and close its dedicated subscriber.
 * @throws {Error} When a stop or dedicated connection cannot close.
 */
export async function closeAccountConsumers(): Promise<void> {
  defaultStopped = true;
  const closing = defaultClosing ??= defaultRuntime?.close() ?? Promise.resolve();
  try { await closing; }
  finally {
    if (defaultClosing === closing) { defaultRuntime = null; defaultClosing = null; }
  }
}
