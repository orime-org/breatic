// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One pickup of a media run through provider's tickets (inner#1743, design §12.2).
 *
 * The run's state is the ticket provider hands back, stored on the task row before every paid request together with
 * a mark that a send is in flight. A pickup goes on from what the row holds: a ticket running upstream is asked
 * about, a send ticket whose mark is set (a send cut by a crash) is recovered, a send ticket is sent, a task left by
 * the code before provider is turned into a ticket, and a new task is planned. Each next step is sent in the same
 * pickup until the run is running upstream, which goes back to the queue, or ends. Every clone an answer made or
 * retired is written back to the studio's cache.
 */

import { logger } from "@breatic/core";
import { assertBeforeDeadline, DeadlinePassed, encodeTaskFailure, redactText } from "@breatic/shared";
import {
  accountKeyFailureIn,
  DeadlinePassed as ProviderDeadlinePassed,
  NoUpstreamAvailable,
  SendNotAccepted,
  UpstreamRequestRejected,
  UpstreamTaskFailed,
  type Cost,
  type KeySet,
  type Route,
  upstreamWordsOf,
} from "@breatic/provider";
import { ticketState, type LegacyRows, type MediaAnswer, type MediaInput, type MediaOutput, type MediaRunner, type MediaTicket } from "@breatic/provider/media";
import type { taskRepo, upstreamCloneRepo } from "@breatic/domain";

import { StillRunning } from "@worker/handlers/still-running.js";

/** The run a task asks for. */
export interface MediaRun {
  taskId: string;
  /** The key provider derives the upstream's client keys from; the task id when absent (inner#2037: one per cell). */
  idempotencyKey?: string;
  /** The studio whose clone cache the run reads and writes; null leaves the cache alone. */
  studioId: string | null;
  model: string;
  /**
   * Our params and prompt, laid out to send (`paramsToSend`). Built only when the run is opened, from what a task
   * from before provider left behind: a step that already went out is not prepared again.
   * @param legacy - What the task left behind; empty for a new task.
   */
  input(legacy: LegacyRows): Promise<MediaInput>;
  route: Route;
  /** What the user knows the model as, for a failure that names it. */
  displayName: string;
  /** The task's deadline, in epoch milliseconds. */
  deadlineAt: number;
  /** How many outputs the task writes: 1 for a canvas generation; absent for a mini-tool, which gets every output back. */
  outputCount?: number;
  /**
   * Whether this is the last try of a send, so provider gives an optional step up on any failure and ends the run on a
   * passing failure of an account's key.
   */
  lastAttempt: boolean;
  /** The account's keys the media steps run on (inner#1953); absent on our keys. */
  keys?: KeySet;
  /** Whose keys make and reuse the run's clones: the account key row the media goes out on, or `deployment` for ours. */
  cloneOwner: upstreamCloneRepo.CloneKeyOwner;
}

/** What a send made by its own job needs of the run (inner#2160). */
export type SyncRun = Pick<MediaRun, "taskId" | "studioId" | "cloneOwner" | "deadlineAt" | "lastAttempt" | "outputCount" | "keys">;

/** What a send made by its own job reads and writes besides provider. */
export type SyncDeps = Pick<MediaRunDeps, "runner" | "tickets" | "clones">;

/** What the run reads and writes besides provider. */
export interface MediaRunDeps {
  runner: MediaRunner;
  tickets: Pick<typeof taskRepo, "getProviderTicket" | "storeTicket" | "markSending" | "clearSending">;
  clones: Pick<typeof upstreamCloneRepo, "liveClonesFor" | "recordClone" | "retireClone">;
  /**
   * The asset behind one of our storage urls: its sha256 and its length in seconds when it has one; null for a url
   * that is not ours.
   * @param url - A source url.
   */
  sourceOf(url: string): Promise<{ sha256: string; durationSeconds: number | null } | null>;
  /**
   * What a task from before the provider layer left behind.
   * @param taskId - The task.
   */
  legacy(taskId: string): Promise<LegacyRows>;
  /**
   * Make a send that is one synchronous upstream call outside this pickup (inner#2160): the queue's provider-sync job
   * sends it while this job waits, holding no place. Absent, the send is made here. It checks the deadline itself
   * before it adds a job, since only it knows whether a job already answered for this ticket.
   * @param ticket - The stored send ticket.
   */
  syncPlace?(ticket: MediaTicket): Promise<MediaAnswer>;
  /** How long a run that cannot store its ticket waits before its next pickup. */
  pollIntervalMs: number;
}

/** A run that finished. */
export interface MediaRunDone {
  /** What it made, up to the outputs the task writes. */
  outputs: MediaOutput[];
  /** What each billed answer of the run cost. */
  costs: Cost[];
  /** The upstream that served it. */
  servedBy: string;
  /** What the optional steps provider gave up cost; failed steps are not charged. */
  passedOverCosts: Cost[];
  /** Set when an optional step was given up, for the user to see. */
  notice?: "rig_failed";
  /** The values the run answered beside its files: our gateway's reference to a Seedance 2.5 draft (inner#2410). */
  values?: string[];
}

/**
 * What the task row and the node hold about a failed run, as a code each viewer reads in their own language: content the
 * model's review refused (inner#2417), in the model's own words when it gave any; a model none of whose upstreams has its
 * key, a run every upstream here with its key refused for its input (#1521), or a run an account's own key failed
 * (inner#1953), naming the model and the variables, the limit or the key's upstream; a tool no longer offered, an upstream
 * no longer offered here (named, inner#2312) or a model that left the catalog (inner#2082) by their own codes; any other
 * failure as the model not finishing (inner#2417), in the upstream's own words when it gave any, and never by the
 * upstream's name.
 * @param reason - provider's reason.
 * @param displayName - What the user knows the model as.
 * @returns What the row stores.
 */
function failureMessage(reason: Error, displayName: string): string {
  // An account's own key failed or is gone (inner#1953): the row names the key's code, the model, the upstream and why.
  const keyFailure = accountKeyFailureIn(reason);
  if (keyFailure !== undefined) return keyFailureStored(keyFailure, { model: displayName });
  if (reason instanceof UpstreamTaskFailed || reason instanceof UpstreamRequestRejected) {
    const words = upstreamWordsOf(reason);
    const said = words === undefined ? undefined : redactText(words);
    return reason.reason === "content_blocked" ? encodeTaskFailure("content_blocked", { said }) : encodeTaskFailure("generation_failed", { model: displayName, said });
  }
  if (reason instanceof ToolNotOffered) return encodeTaskFailure("tool_not_offered");
  // The run ended because its upstream is no longer offered here (inner#2312): running it again picks another. Only the
  // last reason ended it; a withdrawn upstream the run moved off earlier stays before it in the list.
  const last = reason instanceof NoUpstreamAvailable ? reason.reasons.at(-1) : undefined;
  if (last?.kind === "not_offered") return encodeTaskFailure("upstream_not_offered", { model: displayName, upstream: last.upstream });
  // The run's model left the catalog (inner#2082). Its display name has already been read off the replacement model, so
  // the sentence names none.
  if (last?.kind === "model_withdrawn") return encodeTaskFailure("model_retired");
  if (reason instanceof NoUpstreamAvailable && reason.reasons.length > 0 && reason.reasons.every((r) => r.kind === "missing_key")) {
    const envVars = reason.reasons.map((r) => (r.kind === "missing_key" ? r.envVar : ""));
    return encodeTaskFailure("model_not_configured", { model: displayName, envVars });
  }
  if (reason instanceof NoUpstreamAvailable && reason.reasons.every((r) => r.kind !== "failed")) {
    const refused = reason.reasons.find((r) => r.kind === "unsupported_input");
    if (refused !== undefined) {
      const limit = "limit" in refused ? refused.limit : undefined;
      return encodeTaskFailure("input_refused", { model: displayName, ...(limit === undefined ? {} : { limit }) });
    }
  }
  return encodeTaskFailure("generation_failed", { model: displayName });
}

/**
 * What a row holds for a failure of an account's own key (inner#1953): the key's code, the upstream and why, beside what
 * the caller knows (the model, the reading, whose key it was).
 * @param keyFailure - The failure, as accountKeyFailureIn reads it.
 * @param about - The rest the row names.
 * @returns What the row stores.
 */
export function keyFailureStored(keyFailure: NonNullable<ReturnType<typeof accountKeyFailureIn>>, about: Parameters<typeof encodeTaskFailure>[1] = {}): string {
  return encodeTaskFailure(keyFailure.kind, { ...about, upstream: keyFailure.upstream, keyReason: keyFailure.reason });
}

/** A mini-tool run queued for a tool the registry no longer holds (inner#2312). */
export class ToolNotOffered extends Error {
  /**
   * Name the tool.
   * @param toolId - The tool's registry id.
   */
  constructor(readonly toolId: string) {
    super(`mini-tool ${toolId} is no longer offered`);
    this.name = "ToolNotOffered";
  }
}

/** A run provider answered failed: an upstream refused or failed it, or no upstream can take it. */
export class MediaRunFailed extends Error {
  /**
   * Record why, and what the run cost before it failed.
   * @param reason - provider's reason.
   * @param costs - What the billed answers cost.
   * @param displayName - What the user knows the model as.
   * @param stored - What the row stores, when the provider-sync job that made the call worked it out already.
   */
  constructor(
    readonly reason: Error,
    readonly costs: Cost[],
    readonly displayName: string,
    stored: string = failureMessage(reason, displayName),
  ) {
    super(stored, { cause: reason });
    this.name = "MediaRunFailed";
  }
}

/**
 * Every url a run's params carry, for the clone cache's keys.
 * @param params - The run's params.
 * @returns The urls, each once.
 */
function sourceUrls(params: Readonly<Record<string, unknown>>): string[] {
  const urls = new Set<string>();
  for (const value of Object.values(params)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item === "string" && /^https?:\/\//.test(item)) urls.add(item);
    }
  }
  return [...urls];
}

/**
 * Each source param's lengths, as the panel's estimate passes them: a list's only when every entry's length is known,
 * so a param left out is priced and checked as one of unknown length.
 * @param params - The run's params.
 * @param lengths - The length in seconds of each source url that has one.
 * @returns The lengths by param.
 */
function durationsOf(params: Readonly<Record<string, unknown>>, lengths: ReadonlyMap<string, number>): Record<string, number[]> {
  const durations: Record<string, number[]> = {};
  for (const [param, value] of Object.entries(params)) {
    const urls = Array.isArray(value) ? value : [value];
    const known = urls.map((url) => (typeof url === "string" ? lengths.get(url) : undefined));
    if (known.length > 0 && known.every((seconds) => seconds !== undefined)) durations[param] = known;
  }
  return durations;
}

/**
 * The account key set a run hands every call to provider, left out on our keys.
 * @param run - The run.
 * @returns The field.
 */
function keyBounds(run: SyncRun): { keys?: KeySet } {
  return run.keys === undefined ? {} : { keys: run.keys };
}

/**
 * The first answer of a task with no ticket: a ticket from what an older task left, or a fresh plan.
 * @param run - The run.
 * @param deps - Its dependencies.
 * @returns provider's answer.
 */
async function open(run: MediaRun, deps: MediaRunDeps): Promise<MediaAnswer> {
  const legacy = await deps.legacy(run.taskId);
  const input = await run.input(legacy);
  const sourceKeys: Record<string, string> = {};
  const lengths = new Map<string, number>();
  for (const url of sourceUrls(input.params)) {
    const source = await deps.sourceOf(url);
    if (source === null) continue;
    sourceKeys[url] = source.sha256;
    if (source.durationSeconds !== null) lengths.set(url, source.durationSeconds);
  }
  const shas = [...new Set(Object.values(sourceKeys))];
  const clones = run.studioId === null ? [] : await deps.clones.liveClonesFor(run.studioId, shas, run.cloneOwner);
  const options = { idempotencyKey: run.idempotencyKey ?? run.taskId, sourceKeys, clones, durations: durationsOf(input.params, lengths), ...keyBounds(run) };
  const left = (legacy.providerTaskId ?? null) !== null || (legacy.steps ?? []).length > 0;
  return left
    ? deps.runner.ticketFromLegacy(run.model, input, run.route, options, legacy)
    : deps.runner.plan(run.model, input, run.route, options);
}

/**
 * The first answer of this pickup, from what the task holds.
 * @param run - The run.
 * @param deps - Its dependencies.
 * @param held - What the task holds.
 * @returns The answer to go on from.
 */
async function resume(run: MediaRun, deps: MediaRunDeps, held: taskRepo.StoredTicket): Promise<MediaAnswer> {
  if (held.ticket === null) return open(run, deps);
  const ticket = held.ticket as MediaTicket;
  const state = ticketState(ticket);
  if (state.phase === "running") return deps.runner.poll(ticket, { deadlineAt: run.deadlineAt, finalAsk: Date.now() >= run.deadlineAt, ...keyBounds(run) });
  // A synchronous send is made by its own job, which writes the sending mark and recovers a send it cut itself.
  const sync = state.sync === true && deps.syncPlace !== undefined;
  if (held.sendingAt !== null && !sync) return deps.runner.recover(ticket, { deadlineAt: run.deadlineAt, ...keyBounds(run) });
  return { state: "send", ticket, step: { kind: state.step, ...(state.sync && { sync: true as const }) }, clones: [], retiredClones: [], warnings: [] };
}

/**
 * Write back what an answer made or retired, and log what provider asked to be logged.
 * @param run - The run.
 * @param deps - Its dependencies.
 * @param answer - The answer.
 */
export async function absorb(run: SyncRun, deps: SyncDeps, answer: MediaAnswer): Promise<void> {
  for (const warning of answer.warnings) logger.warn({ taskId: run.taskId, ...warning.detail }, warning.code);
  if (run.studioId === null) return;
  for (const clone of answer.clones) await deps.clones.recordClone(run.studioId, clone.upstream, clone.kind, clone.sourceKey, clone.upstreamId, run.cloneOwner);
  for (const clone of answer.retiredClones) await deps.clones.retireClone(run.studioId, clone.upstream, clone.kind, clone.upstreamId, run.cloneOwner);
}

/**
 * Store a ticket over the one the task holds; a run that finds a newer one stored stops and comes back.
 * @param run - The run.
 * @param deps - Its dependencies.
 * @param ticket - The ticket.
 * @param stored - The version the task holds already, when the ticket is that one.
 * @throws {StillRunning} When another run stored a newer ticket.
 */
async function store(run: MediaRun, deps: MediaRunDeps, ticket: MediaTicket, stored: number | undefined): Promise<void> {
  if (stored === ticket.version) return;
  if (!(await deps.tickets.storeTicket(run.taskId, ticket))) {
    logger.warn({ taskId: run.taskId, version: ticket.version }, "media_ticket_superseded");
    throw new StillRunning(Date.now() + deps.pollIntervalMs);
  }
}

/**
 * Send a stored ticket's next step with the sending mark set.
 * @param run - The run.
 * @param deps - Its dependencies.
 * @param ticket - The ticket, stored.
 * @returns provider's answer.
 */
async function sendOnce(run: SyncRun, deps: SyncDeps, ticket: MediaTicket): Promise<MediaAnswer> {
  await deps.tickets.markSending(run.taskId);
  return deps.runner.send(ticket, { deadlineAt: run.deadlineAt, final: run.lastAttempt, ...keyBounds(run) });
}

/**
 * Make a synchronous send in its own job (inner#2160): a send of this ticket that an earlier delivery of the job cut,
 * its mark still on the row, is recovered first, as a pickup recovers one; then the ticket is sent with the mark set.
 * @param run - What the send needs of the run.
 * @param deps - Its dependencies.
 * @param ticket - The stored send ticket.
 * @returns provider's answer; the recovery's own when it found the step running upstream.
 */
export async function sendSyncStep(run: SyncRun, deps: SyncDeps, ticket: MediaTicket): Promise<MediaAnswer> {
  const held = await deps.tickets.getProviderTicket(run.taskId);
  if (held.sendingAt === null) return sendOnce(run, deps, ticket);
  const recovered = await deps.runner.recover(ticket, { deadlineAt: run.deadlineAt, ...keyBounds(run) });
  if (recovered.state !== "send") return recovered;
  // The recovery's warnings (a possible duplicate cost) are logged here; the send's answer goes back to the run.
  await absorb(run, deps, { ...recovered, clones: [], retiredClones: [] });
  return sendOnce(run, deps, recovered.ticket);
}

/**
 * What a finished run hands back: its outputs up to those the task writes (every one when it names no count), and
 * what it cost.
 * @param run - The run.
 * @param answer - provider's done answer.
 * @returns The finished run.
 */
export function doneOf(run: Pick<MediaRun, "outputCount">, answer: Extract<MediaAnswer, { state: "done" }>): MediaRunDone {
  return {
    outputs: answer.outputs.slice(0, run.outputCount),
    costs: answer.costs,
    servedBy: answer.servedBy,
    passedOverCosts: answer.passedOverCosts,
    ...(answer.notice && { notice: answer.notice }),
    ...(answer.values && { values: answer.values }),
  };
}

/**
 * Run one pickup of a media run.
 * @param run - The run.
 * @param deps - Its dependencies.
 * @returns What the run made, its costs and the upstream that served it.
 * @throws {StillRunning} When the run is running upstream.
 * @throws {MediaRunFailed} When provider answered the run failed.
 * @throws {DeadlinePassed} When the deadline passed before a step could be sent, or cut a call.
 * @throws {SendNotAccepted} When the upstream did not take a step; the queue retries it.
 */
export async function runMedia(run: MediaRun, deps: MediaRunDeps): Promise<MediaRunDone> {
  try {
    const held = await deps.tickets.getProviderTicket(run.taskId);
    let storedVersion = held.ticket?.version;
    // Whether a send's mark is on the row, so it is cleared only where one was written.
    let marked = held.sendingAt !== null;
    /**
     * Clear the sending mark when one is on the row.
     */
    const unmark = async (): Promise<void> => {
      if (!marked) return;
      await deps.tickets.clearSending(run.taskId);
      marked = false;
    };
    let answer = await resume(run, deps, held);
    for (;;) {
      await absorb(run, deps, answer);
      switch (answer.state) {
        case "done":
          // The mark of a send that finished the run stays until the caller records the result (design §12.2).
          return doneOf(run, answer);
        case "failed":
          await unmark();
          throw new MediaRunFailed(answer.reason, answer.costs, run.displayName);
        case "running":
          await store(run, deps, answer.ticket, storedVersion);
          await unmark();
          throw new StillRunning(answer.askAgainAt);
        case "send": {
          const { syncPlace } = deps;
          const viaSync = answer.step.sync === true && syncPlace !== undefined;
          const newer = answer.ticket.version !== storedVersion;
          await store(run, deps, answer.ticket, storedVersion);
          storedVersion = answer.ticket.version;
          // A mark belongs to the send of the ticket stored before; one a sync job wrote for this ticket stays its own.
          if (newer || !viaSync) await unmark();
          const ticket = answer.ticket;
          if (viaSync) {
            // The sync job writes the mark; it stays on the row until the answer it gave is stored.
            marked = true;
            answer = await syncPlace(ticket);
            break;
          }
          // Nothing new goes out past the deadline; a step already sent is still asked about.
          assertBeforeDeadline(run.deadlineAt);
          // sendOnce writes the sending mark before it sends.
          marked = true;
          answer = await sendOnce(run, deps, ticket);
          break;
        }
      }
    }
  } catch (error) {
    // A step the upstream did not take is retried as the same ticket by the queue, unmarked; a send that went
    // unanswered keeps its mark, so the next pickup recovers it.
    if (error instanceof SendNotAccepted) await deps.tickets.clearSending(run.taskId);
    // provider's deadline is the task's: the run ends the way every call on the task's chain ends there.
    if (error instanceof ProviderDeadlinePassed) throw new DeadlinePassed(error);
    throw error;
  }
}
