// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The ai_ instance: one AIGC run on Cloudflare (#1532 design 4.6, 4.7, 4.9).
 *
 * The generation steps (submit, wait for the callback or check, read the
 * result once, switch upstreams) are `@breatic/provider`'s. What is this
 * Worker's: opening the sealed keys in memory, the callback address, the
 * storage function that writes output i into grant i and measures it, and the
 * result message. Costs are not looked up here: the message carries the costs
 * the upstream's answer held and the `pending` lookups, which our worker
 * service's cost wait looks up. `run` returns the message body, which
 * Workflows keeps as the output the task reads when it wakes on its timer.
 *
 * Until `@breatic/provider` ships its Workers entry (inner#2059), `AigcWorkflow`
 * runs `providerNotShipped`: every ai_ run ends failed as
 * `model_not_configured`, with no vendor call and no cost.
 */

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";

import {
  COMPLETION_TEXT_LIMITS,
  httpRequest,
  openProviderKeys,
  workflowInstanceId,
  type CompletionWaiter,
  type MiniToolJobOutput,
  type ProviderKeyEntry,
} from "@breatic/shared";
import type { Env } from "@ingest/index.js";
import { noteFailure } from "@ingest/error-monitoring.js";
import { providerCallbackUrl, signProviderCallbackToken } from "@ingest/provider-callback.js";
import { SOURCE_USER_AGENT } from "@ingest/source-request.js";
import { finishStored } from "@ingest/stored-finish.js";
import { writeStreamedObject } from "@ingest/stored-object.js";
import { announceStep, createInstance, isAudio, retention, type MessageBody } from "@ingest/workflows/steps.js";

/** What our worker service hands the instance. */
export interface AigcParams {
  taskId: string;
  /** The task's queue job, which the messages wake. */
  waiter: CompletionWaiter;
  /** The provider's launch spec, as it gave it to our worker service. */
  spec: unknown;
  /** The candidates' keys, sealed by our worker service. */
  sealedKeys: string;
  /** One grant per output the task writes, in output order. */
  grants: MiniToolJobOutput[];
  deadlineAt: number;
  /** The origin the create came in on, the callback address's fallback. */
  requestOrigin: string;
  /** How long the outbox keeps the messages unacknowledged. */
  retentionMs?: number;
}

/** A stored output's cover frame, as a step's result carries it. */
export interface AigcStoredCover {
  storageKey: string;
  sha256: string;
  sizeBytes: number;
  contentType: string;
  width?: number | null;
  height?: number | null;
}

/** One stored output's report. */
export interface AigcStoredOutput {
  storageKey: string;
  sha256: string;
  sizeBytes: number;
  contentType: string;
  width?: number | null;
  height?: number | null;
  durationSeconds?: number | null;
  cover?: AigcStoredCover | null;
}

/** What the provider's generation returns (design 4.9). */
export interface AigcGeneration {
  status: "done" | "failed" | "expired";
  reason?: string;
  outputs: AigcStoredOutput[];
  /** In dollars; credits are worked out on our side. */
  costs: unknown[];
  passedOverCosts: unknown[];
  pending: unknown[];
  servedBy?: string;
  notice?: string;
  upstreamMessage?: string;
  clones: unknown[];
  retiredClones: unknown[];
  warnings: unknown[];
}

/** An output as the upstream hands it over. */
export type AigcOutput = { url: string } | { bytes: Uint8Array };

/** What the provider's generation is given. */
export interface AigcGenerateInput {
  step: WorkflowStep;
  spec: unknown;
  /** The opened keys, in memory only. */
  keys: ProviderKeyEntry[];
  /** Where the upstream calls back, or null when this Worker has no public HTTPS origin. */
  callbackUrl: string | null;
  deadlineAt: number;
  grants: MiniToolJobOutput[];
  /**
   * Write one output into one grant and return its storage report. A link
   * output is read with the transport's three sends.
   */
  storeOutput(output: AigcOutput, grant: MiniToolJobOutput): Promise<AigcStoredOutput>;
}

/**
 * The provider's side of an ai_ run. A step that calls the vendor is not
 * retried by the platform (`retries.limit` 0): provider's transport sends each
 * call three times, and a call that still fails comes back as a failed result
 * (design 4.6, 4.9).
 */
export interface AigcProvider {
  generate(input: AigcGenerateInput): Promise<AigcGeneration>;
}

/** How large one written part is, as the mini-tool outputs write theirs. */
const PART_SIZE = 32 * 1024 * 1024;
/** The most parts one output may take. */
const MAX_PARTS = 640;

/**
 * The callback address an instance hands its upstream.
 * @param env - The bindings.
 * @param instanceId - The instance.
 * @param params - Its params.
 * @returns The address, or null without a public HTTPS origin.
 */
async function callbackUrlFor(env: Env, instanceId: string, params: AigcParams): Promise<string | null> {
  const origin = env.PUBLIC_ORIGIN !== undefined && env.PUBLIC_ORIGIN !== "" ? env.PUBLIC_ORIGIN : params.requestOrigin;
  const token = await signProviderCallbackToken({ instanceId, exp: params.deadlineAt }, env.INGEST_SHARED_SECRET);
  return providerCallbackUrl(origin, token);
}

/**
 * Write one output into its grant and measure it (design 4.9 storage
 * function). An audio output starts its waveform read once stored; a create
 * that fails is written down and the store stands.
 * @param env - The bindings.
 * @param output - The output.
 * @param grant - The grant it goes into.
 * @param deadlineAt - The task's deadline.
 * @returns The storage report.
 * @throws {Error} When the output cannot be read, stored or measured.
 */
async function storeOutput(env: Env, output: AigcOutput, grant: MiniToolJobOutput, deadlineAt: number): Promise<AigcStoredOutput> {
  let body: ReadableStream<Uint8Array>;
  if ("bytes" in output) {
    body = new Response(output.bytes).body as ReadableStream<Uint8Array>;
  } else {
    const source = await httpRequest(output.url, { headers: { "user-agent": SOURCE_USER_AGENT } }, { replaySafe: true });
    if (!source.ok || source.body === null) throw new Error(`source_unreachable: the output link answered ${source.status}`);
    body = source.body;
  }
  const written = await writeStreamedObject(env.BUCKET, grant.storageKey, body, {
    contentType: grant.contentType,
    partSize: PART_SIZE,
    maxBytes: PART_SIZE * MAX_PARTS,
  });
  if (written === "over_cap") throw new NonRetryableError("over_cap: the output is larger than an output may be");
  const finished = await finishStored(env, {
    storageKey: grant.storageKey,
    contentType: grant.contentType,
    sizeBytes: written.sizeBytes,
    deadlineAt,
    limits: null,
    ...(grant.coverKey !== undefined && { coverKey: grant.coverKey }),
  });
  if (!finished.ok) throw new Error(`${finished.code}: ${finished.message}`);
  const { upright: _upright, ...measured } = finished.measurements;
  if (isAudio(measured.contentType)) {
    try {
      await createInstance(env.PEAKS_WORKFLOW, await workflowInstanceId("pk", grant.storageKey), {
        storageKey: grant.storageKey,
        contentType: measured.contentType,
        deadlineAt,
      });
    } catch (err) {
      noteFailure("ingest_peaks_start_failed", { storageKey: grant.storageKey }, err);
    }
  }
  return { storageKey: grant.storageKey, ...measured };
}

/**
 * A provider's text cut to a message field's limit.
 * @param text - What the provider returned.
 * @param field - The field it goes in.
 * @returns The text, at most the field's limit long.
 */
function capped(text: string, field: keyof typeof COMPLETION_TEXT_LIMITS): string {
  return text.slice(0, COMPLETION_TEXT_LIMITS[field]);
}

/**
 * The result message body for what the provider returned, its text fields cut
 * to the message's limits so the message stays readable.
 * @param params - The instance's params.
 * @param instanceId - The instance.
 * @param generation - What the provider returned.
 * @returns The body.
 */
function resultBody(params: AigcParams, instanceId: string, generation: AigcGeneration): MessageBody {
  return {
    kind: "aigc_result",
    waiter: params.waiter,
    objectId: params.taskId,
    source: instanceId,
    status: generation.status,
    ...(generation.reason !== undefined && { reason: capped(generation.reason, "reason") }),
    outputs: generation.outputs,
    costs: generation.costs,
    passedOverCosts: generation.passedOverCosts,
    pending: generation.pending,
    ...(generation.servedBy !== undefined && { servedBy: capped(generation.servedBy, "servedBy") }),
    ...(generation.notice !== undefined && { notice: capped(generation.notice, "notice") }),
    ...(generation.upstreamMessage !== undefined && { upstreamMessage: capped(generation.upstreamMessage, "upstreamMessage") }),
    clones: generation.clones,
    retiredClones: generation.retiredClones,
    warnings: generation.warnings,
  };
}

/**
 * Run an ai_ instance.
 * @param env - The bindings.
 * @param event - The instance's params and id.
 * @param step - The step API.
 * @param provider - The provider's side of the run.
 * @returns The result message body.
 * @throws {Error} When the generation fails past the provider's retries, or a
 *   message cannot be written, so the instance errors and its task, reading
 *   that, settles as failed.
 */
export async function runAigc(
  env: Env,
  event: Readonly<WorkflowEvent<AigcParams>>,
  step: WorkflowStep,
  provider: AigcProvider,
): Promise<MessageBody> {
  const params = event.payload;
  const instanceId = event.instanceId;
  // Opened on every run, never inside a step: step results are stored, the
  // keys live only in this isolate's memory.
  const opened = await openProviderKeys(params.sealedKeys, env.PROVIDER_KEY_SEAL_SECRET);
  if (!opened.ok) {
    noteFailure("ingest_aigc_keys_unreadable", { instanceId, reason: opened.reason });
    const failed = resultBody(params, instanceId, {
      status: "failed",
      reason: "keys_unreadable",
      outputs: [],
      costs: [],
      passedOverCosts: [],
      pending: [],
      clones: [],
      retiredClones: [],
      warnings: [],
    });
    await announceStep(step, env, { instanceId, body: failed, ...retention(params) });
    return failed;
  }
  const generation = await provider.generate({
    step,
    spec: params.spec,
    keys: opened.entries,
    callbackUrl: await callbackUrlFor(env, instanceId, params),
    deadlineAt: params.deadlineAt,
    grants: params.grants,
    storeOutput: (output, grant) => storeOutput(env, output, grant, params.deadlineAt),
  });
  const result = resultBody(params, instanceId, generation);
  await announceStep(step, env, { instanceId, body: result, ...retention(params) });
  return result;
}

/**
 * The provider's side until `@breatic/provider` ships its Workers entry.
 *
 * ponytail: temporary. Every ai_ run ends failed as not configured, so no paid
 * call is made and the task settles without a charge; removed when
 * the provider work in inner#2059 ships and this class runs the provider's generation steps.
 */
const providerNotShipped: AigcProvider = {
  generate: () =>
    Promise.resolve({
      status: "failed",
      reason: "model_not_configured",
      upstreamMessage: "The provider's Workers entry has not shipped (inner#2059)",
      outputs: [],
      costs: [],
      passedOverCosts: [],
      pending: [],
      clones: [],
      retiredClones: [],
      warnings: [],
    }),
};

/** The ai_ Workflow class wrangler binds as `AIGC_WORKFLOW`. */
export class AigcWorkflow extends WorkflowEntrypoint<Env, AigcParams> {
  /**
   * Run one instance.
   * @param event - Its params and id.
   * @param step - The step API.
   * @returns The result message body.
   */
  async run(event: Readonly<WorkflowEvent<AigcParams>>, step: WorkflowStep): Promise<MessageBody> {
    return runAigc(this.env, event, step, providerNotShipped);
  }
}
