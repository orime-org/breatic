// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Storing a model run's outputs through the ingest Worker (inner#2072).
 *
 * Once the vendor has returned, each output the task writes gets an upload grant (`result.outputGrants`, in output
 * order): a link output is pulled by an ft_ instance, inline bytes are written into the grant and finished by an up_
 * instance, both naming the generation job as their waiter; an output already in our storage needs no grant. The
 * pickup that opens the grants creates the instances. Every later pickup reads the grants: all registered → the
 * outputs are stored; one voided → the task fails in Stage 2; a pending one has its instance read first, as
 * `runGrantInstance` does: complete registers it, running waits, errored voids it, and one the Worker does not hold is
 * created again under the same key before the deadline (inline bytes whose up_ was never created are lost with the
 * process, so their grant is voided). While any is pending the job sleeps until its final check; at or past the
 * deadline a pending grant whose instance is not complete is voided.
 */

import { env, getStorageAdapter, logger } from "@breatic/core";
import {
  aigcOutputState,
  measuredFromMessage,
  openAigcOutputs,
  startAigcOutputFetch,
  startAigcOutputUpload,
  type AigcOutputKind,
  type AigcOutputStore,
  type StoredAsset,
} from "@breatic/domain";
import {
  completionMessageSchema,
  INGEST_NO_ANSWER,
  INGEST_REFUSED_UNNAMED,
  readWorkflowInstanceAtIngest,
  UploadHttpError,
  workflowInstanceId,
  type CompletionWaiter,
  type HalfWidthRoll,
} from "@breatic/shared";

import { registerMeasured } from "@worker/completions/register-measured.js";
import { abortIngest } from "@worker/handlers/abort-ingest.js";
import { resumeAtFor } from "@worker/handlers/final-check.js";
import { storedAsOutput, type PersistedOutput } from "@worker/handlers/persisted-output.js";
import { resolveRegisteredProjectMedia } from "@worker/services/project-media.service.js";

/** One output in the vendor-returned fact: the vendor's link, or a marker for bytes it answered inline. */
export type FactOutput = { url: string } | { inline: true; contentType: string };

/** One output's grant, in output order; null for an output already in our storage. */
export type OutputGrant = { storageKey: string; contentType: string } | null;

/** A model run's outputs to store. */
export interface OutputsToStore {
  taskId: string;
  projectId: string | undefined;
  userId: string;
  /** When the task runs out, epoch ms; the grants last until then. */
  deadlineAt: number;
  /** The generation job, which each instance's message wakes. */
  waiter: CompletionWaiter;
  /** The outputs the task writes, from the vendor-returned fact. */
  outputs: readonly FactOutput[];
  /** What each output is stored as, in output order. */
  kinds: readonly AigcOutputKind[];
  /** The grants already opened, or undefined when none were. */
  grants: readonly OutputGrant[] | undefined;
  /** Record the grants once opened (`result.outputGrants`). */
  recordGrants: (grants: OutputGrant[]) => Promise<unknown>;
  /** Store each output turned half way round (inner#1696). */
  rollHalfWidth?: HalfWidthRoll;
  /** The bytes each inline output answered: held only by the pickup the vendor answered in. */
  inline?: readonly (Blob | undefined)[];
}

/** Where a model run's outputs stand after this pickup. */
export type OutputsStanding = { state: "stored"; outputs: PersistedOutput[] } | { state: "waiting"; resumeAt: number } | { state: "failed" };

/** Where one output stands. */
type OutputStanding = { state: "stored"; output: PersistedOutput } | { state: "waiting" } | { state: "voided" };

/**
 * Open a grant for every output not already in our storage, in output order.
 * @param store - The outputs.
 * @returns One grant per output.
 * @throws {Error} When the task has no project to own its outputs, or a grant cannot be opened.
 */
async function openGrants(store: OutputsToStore): Promise<OutputGrant[]> {
  const adapter = await getStorageAdapter();
  const needed = store.outputs.map((output, i) => ("url" in output && adapter.keyFromUrl(output.url) !== null ? null : store.kinds[i]!));
  const kinds = needed.filter((kind): kind is AigcOutputKind => kind !== null);
  if (kinds.length > 0 && store.projectId === undefined) throw new Error(`task ${store.taskId} has no project to own its outputs`);
  const opened = kinds.length === 0
    ? []
    : await openAigcOutputs({ projectId: store.projectId!, actingUserId: store.userId, taskId: store.taskId, deadlineAt: store.deadlineAt, outputs: kinds });
  let next = 0;
  return needed.map((kind) => {
    if (kind === null) return null;
    const grant = opened[next++]!;
    return { storageKey: grant.storageKey, contentType: grant.contentType };
  });
}

/**
 * Void a grant whose output did not land.
 * @param storageKey - The grant's key.
 * @param reason - Why.
 * @returns Voided.
 */
async function voided(storageKey: string, reason: string): Promise<{ state: "voided" }> {
  await abortIngest(storageKey, reason);
  return { state: "voided" };
}

/**
 * The reason a failed call to the ingest Worker voids a grant with.
 * @param err - What the call threw.
 * @returns The Worker's named refusal, or that nothing answered.
 */
function failureReason(err: unknown): string {
  return err instanceof UploadHttpError ? (err.code ?? INGEST_REFUSED_UNNAMED) : INGEST_NO_ANSWER;
}

/**
 * Read a pending grant's instance: errored or unreadable voids it, complete registers its output (inner#2072).
 * @param store - The outputs.
 * @param output - This output.
 * @param grant - Its grant.
 * @returns Voided, waiting while it runs, registered (the caller reads the grant again), or missing.
 * @throws {Error} When the ledger cannot be written.
 */
async function readInstance(store: OutputsToStore, output: FactOutput, grant: NonNullable<OutputGrant>): Promise<OutputStanding | "registered" | "missing"> {
  const instanceId = await workflowInstanceId("url" in output ? "ft" : "up", grant.storageKey);
  let reading: Awaited<ReturnType<typeof readWorkflowInstanceAtIngest>>;
  try {
    reading = await readWorkflowInstanceAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, instanceId);
  } catch (err) {
    logger.error({ err, taskId: store.taskId, key: grant.storageKey, instanceId }, "aigc_output_instance_read_failed");
    return voided(grant.storageKey, INGEST_NO_ANSWER);
  }
  if (!reading.found) return "missing";
  if (reading.status === "errored") {
    logger.error({ taskId: store.taskId, key: grant.storageKey, instanceId }, "aigc_output_instance_errored");
    return voided(grant.storageKey, INGEST_NO_ANSWER);
  }
  if (reading.status === "complete") {
    const parsed = completionMessageSchema.safeParse(reading.output);
    if (!parsed.success) return voided(grant.storageKey, INGEST_NO_ANSWER);
    await registerMeasured(measuredFromMessage(parsed.data), { instanceId, taskId: store.taskId });
    return "registered";
  }
  return { state: "waiting" };
}

/**
 * Create an output's instance: an ft_ pulling its link, or its bytes written into the grant and an up_ finishing
 * them. A create under the same key meets the first instance; one that still fails voids the grant.
 * @param store - The outputs.
 * @param output - This output.
 * @param grant - Its grant.
 * @param bytes - Its inline bytes, held by this pickup.
 * @returns Waiting, or voided.
 */
async function create(store: OutputsToStore, output: FactOutput, grant: NonNullable<OutputGrant>, bytes: Blob | undefined): Promise<OutputStanding> {
  const to: AigcOutputStore = {
    storageKey: grant.storageKey,
    contentType: grant.contentType,
    waiter: store.waiter,
    deadlineAt: store.deadlineAt,
    ...(store.rollHalfWidth !== undefined && { rollHalfWidth: store.rollHalfWidth }),
  };
  try {
    if ("url" in output) await startAigcOutputFetch(to, output.url);
    else await startAigcOutputUpload(to, bytes!);
  } catch (err) {
    logger.error({ err, taskId: store.taskId, key: grant.storageKey }, "aigc_output_handover_failed");
    return voided(grant.storageKey, failureReason(err));
  }
  return { state: "waiting" };
}

/**
 * Hand a pending output to storage, or find where it stands (as `runGrantInstance` does for a grant's job). The
 * pickup that just opened the grant creates its instance. A later one reads it first: complete registers it, running
 * waits, errored voids it, and one the Worker does not hold is created again before the deadline; inline bytes not
 * held here left with the pickup that held them. At or past the deadline only a complete instance is registered.
 * @param store - The outputs.
 * @param index - Its place in output order.
 * @param grant - Its grant.
 * @param now - Epoch ms.
 * @param opened - Whether this pickup opened the grants.
 * @returns Waiting, voided, or registered (read again by the caller).
 */
async function handOver(store: OutputsToStore, index: number, grant: NonNullable<OutputGrant>, now: number, opened: boolean): Promise<OutputStanding | "registered"> {
  const output = store.outputs[index]!;
  const bytes = store.inline?.[index];
  const creatable = "url" in output || bytes !== undefined;
  if (opened && creatable) return create(store, output, grant, bytes);
  const read = await readInstance(store, output, grant);
  const pastDeadline = now >= store.deadlineAt;
  if (read === "missing") {
    if (creatable && !pastDeadline) return create(store, output, grant, bytes);
    logger.error({ taskId: store.taskId, key: grant.storageKey }, creatable ? "aigc_output_instance_missing" : "aigc_output_bytes_lost");
    return voided(grant.storageKey, INGEST_NO_ANSWER);
  }
  if (read !== "registered" && read.state === "waiting" && pastDeadline) return voided(grant.storageKey, INGEST_NO_ANSWER);
  return read;
}

/**
 * Where one output stands, handing it to storage while its grant is pending.
 * @param store - The outputs.
 * @param index - Its place in output order.
 * @param grant - Its grant, or null for an output already in our storage.
 * @param now - Epoch ms.
 * @param opened - Whether this pickup opened the grants.
 * @returns Stored with its row, waiting, or voided.
 * @throws {Error} When an output of ours cannot be accepted into the project, or the ledger cannot be read.
 */
async function standingOf(store: OutputsToStore, index: number, grant: OutputGrant, now: number, opened: boolean): Promise<OutputStanding> {
  const output = store.outputs[index]!;
  if (grant === null) {
    const url = (output as { url: string }).url;
    if (store.projectId === undefined) return { state: "stored", output: { url } };
    return { state: "stored", output: storedAsOutput(await resolveRegisteredProjectMedia(store.projectId, url)) };
  }
  let read = await aigcOutputState(grant.storageKey);
  if (read.state === "pending") {
    const handed = await handOver(store, index, grant, now, opened);
    if (handed !== "registered") return handed;
    read = await aigcOutputState(grant.storageKey);
  }
  if (read.state === "voided") return { state: "voided" };
  if (read.state === "pending") return { state: "waiting" };
  if (read.state === "intermediate") return { state: "stored", output: { url: read.url } };
  return { state: "stored", output: outputOf(read.stored, output) };
}

/**
 * The output a registered row stands for.
 * @param stored - The row.
 * @param output - What the vendor answered.
 * @returns The output, keeping the vendor's link it came from.
 */
function outputOf(stored: StoredAsset, output: FactOutput): PersistedOutput {
  return { ...storedAsOutput(stored), ...("url" in output && { extra: { url_original: output.url } }) };
}

/**
 * See whether the inline outputs of a handover a pickup left (`pendingRun`, inner#2287) still have their bytes: an
 * inline output whose instance is missing lost them with the process that held them. A link output's missing instance
 * is created again from its link when the outputs are stored, and an instance that cannot be read has its grant voided,
 * so storing the outputs then fails the run.
 * @param store - The outputs, with the grants the handover holds.
 * @returns Kept, or that an inline output's bytes are lost.
 * @throws {Error} When the ledger cannot be read or written.
 */
export async function settleHandoverOutputs(store: OutputsToStore & { grants: readonly OutputGrant[] }): Promise<"kept" | "bytesLost"> {
  for (const [index, grant] of store.grants.entries()) {
    const output = store.outputs[index]!;
    if (grant === null || "url" in output || (await aigcOutputState(grant.storageKey)).state !== "pending") continue;
    if ((await readInstance(store, output, grant)) === "missing") return "bytesLost";
  }
  return "kept";
}

/**
 * Void every grant a handover holds, before its run is sent again: a write still in flight reports to a voided grant
 * and is never registered.
 * @param grants - The grants.
 * @returns Once each is voided.
 */
export async function voidOutputGrants(grants: readonly OutputGrant[]): Promise<void> {
  for (const grant of grants) if (grant !== null) await abortIngest(grant.storageKey, INGEST_NO_ANSWER);
}

/**
 * Store a model run's outputs, or see where storing them stands.
 * @param store - The outputs.
 * @returns Stored, waiting until a moment, or failed with a grant voided.
 * @throws {Error} When a grant cannot be opened or recorded, the ledger cannot be read, or an output of ours cannot be
 *   accepted; the caller settles the task as a Stage 2 failure.
 */
export async function storeOutputsAtIngest(store: OutputsToStore): Promise<OutputsStanding> {
  let grants = store.grants;
  const opened = grants === undefined;
  if (grants === undefined) {
    const fresh = await openGrants(store);
    await store.recordGrants(fresh);
    grants = fresh;
  }
  const now = Date.now();
  const outputs: PersistedOutput[] = [];
  let waiting = false;
  for (const [index, grant] of grants.entries()) {
    const standing = await standingOf(store, index, grant, now, opened);
    if (standing.state === "voided") return { state: "failed" };
    if (standing.state === "waiting") waiting = true;
    else outputs.push(standing.output);
  }
  return waiting ? { state: "waiting", resumeAt: resumeAtFor(store.deadlineAt, now) } : { state: "stored", outputs };
}
