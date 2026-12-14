// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The mini-tool container (inner#888 §8): one Durable Object per job, named
 * by the job id, holding the job's state and driving one container run.
 *
 * Every change to the job goes through `transition()`; what the object does
 * to the container as a result comes back as effects. The container reads its
 * source and writes its outputs through this Worker's outbound handlers, which
 * only ever pass the keys the job named, and reports how it went the same way.
 *
 * One class per instance size, because a container's size is fixed by the
 * class it is bound under.
 */

import { Container } from "@cloudflare/containers";
import type { OutboundHandlerContext, StopParams } from "@cloudflare/containers";
import { workflowInstanceId, sameMiniToolPlanJob, type MiniToolJobReport, type MiniToolJobRequest, type MiniToolPlanJobRequest, type MiniToolPlanJobReport } from "@breatic/shared";

import { callbackStubWithId } from "@ingest/durable-stub.js";
import { noteFailure } from "@ingest/error-monitoring.js";
import { MEDIA_OBJECT_HOST } from "@ingest/media-object-route.js";
import { readContainerReport, type ContainerReportBody, type PlanContainerReportBody } from "@ingest/jobs/container-report.js";
import { RUN_PATH } from "@ingest/jobs/op-args.js";
import { PROBE_PORT } from "@ingest/probe-answer.js";
import { transition, type JobEffect, type JobEvent } from "@ingest/jobs/transition.js";
import { endMessageOf, isPlan, jobObjectsOf, newJob, NO_START_FACTS, reportedJob, reportOf, runBodyOf, type JobObjects } from "@ingest/jobs/mini-tool-job.js";
import { serveJobObjects } from "@ingest/jobs/job-objects.js";
import { cloudflareObjectStore } from "@ingest/platform/cloudflare/object-store.js";
import { JOB_RECORD_KEY, type JobWritten as Written, type StoredMiniToolJob as JobRecord, type PlannedStartFacts } from "@ingest/jobs/job-record.js";
import { recordJobWrite, claimJobWrite } from "@ingest/jobs/job-write.js";
import { cloudflareOutbox } from "@ingest/platform/cloudflare/outbox.js";
import { ANNOUNCE_RETRY_SECONDS, announceChange, retryAnnouncement } from "@ingest/completions/source-announcer.js";
import { createInstance, isAudio } from "@ingest/workflows/steps.js";
import { CLASS_BINDINGS, JOB_REPORT_HOST, type MiniToolClass, type MiniToolEnv } from "@ingest/jobs/mini-tool-classes.js";

export { CLASS_BINDINGS, JOB_REPORT_HOST, type MiniToolClass, type MiniToolEnv };

const RECORD = JOB_RECORD_KEY;

/** The outbound handlers' names. */
const JOB_OBJECTS = "jobObjects";
const JOB_REPORT = "jobReport";

/**
 * What a submit answers. Thrown errors lose their class and name across the Durable Object RPC boundary, so a start that
 * failed (the route answers 503) and a repeated identifier whose immutable request differs (409) are values here.
 */
export type MiniToolSubmitAnswer =
  | { kind: "report"; report: MiniToolJobReport | MiniToolPlanJobReport }
  | { kind: "start_failed"; reason: string }
  | { kind: "conflict" };

/**
 * The shared behaviour of every size's class.
 */
abstract class MiniToolContainer extends Container<MiniToolEnv> {
  defaultPort = PROBE_PORT;

  /** No route out but the handlers below. */
  enableInternet = false;

  /** Carries that refusal to HTTPS as well. */
  interceptHttps = true;

  /**
   * Start a job, or answer the one this object already holds.
   * @param request - The job.
   * @returns Its report; `start_failed` when the container could not be started or would not take the run; `conflict`
   *   when a planned request differs from the one this object holds.
   */
  async submit(request: MiniToolJobRequest | MiniToolPlanJobRequest): Promise<MiniToolSubmitAnswer> {
    const held = await this.load();
    if (held) {
      if ((isPlan(held.request) || isPlan(request)) && (!isPlan(held.request) || !isPlan(request) || !sameMiniToolPlanJob(held.request, request))) {
        return { kind: "conflict" };
      }
      return { kind: "report", report: reportOf(held) };
    }
    const now = Date.now();
    const started = newJob(request, now, crypto.randomUUID());
    const { state } = started;
    if (state.phase === "failed") {
      await this.save(started);
      return { kind: "report", report: reportOf(started) };
    }
    await this.save(started);
    await this.schedule(new Date(request.deadlineAt), "expireJob", { attemptId: state.attemptId });

    const planned = isPlan(request);
    const objects = jobObjectsOf(request, state.attemptId);
    try {
      await this.setOutboundByHosts({
        [MEDIA_OBJECT_HOST]: { method: JOB_OBJECTS, params: objects },
        [JOB_REPORT_HOST]: planned ? { method: JOB_REPORT, params: objects } : JOB_REPORT,
      });
      if (planned) await this.observeStart({ startRequested: true });
      await this.start();
      if (planned) await this.observeStart({ startResolved: true, runningObserved: this.ctx.container?.running === true, runDispatchAttempted: true });
      const answered = await this.containerFetch(
        new Request(`http://job${RUN_PATH}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(runBodyOf(request, state.attemptId)),
        }),
      );
      if (answered.status !== 202) throw new Error(`the run was answered ${answered.status}`);
      if (planned) await this.observeStart({ runAcknowledged: true });
    } catch (err) {
      if (planned) await this.observeStart({ runningObserved: this.ctx.container?.running === true });
      await this.apply(planned ? { type: "reported", ok: false, reason: "internal" } : { type: "startFailed" });
      return { kind: "start_failed", reason: err instanceof Error ? err.message : String(err) };
    }
    const accepted = await this.apply({ type: "accepted" });
    return { kind: "report", report: accepted ? reportOf(accepted) : planned ? { schemaVersion: 2, state: "running" } : { state: "running" } };
  }

  /**
   * The job's report, noticing a running job whose container is gone.
   * @returns The report, or null when this object holds no job.
   */
  async report(): Promise<MiniToolJobReport | MiniToolPlanJobReport | null> {
    let record = await this.load();
    if (record?.state.phase === "running" && this.ctx.container?.running !== true) {
      record = await this.apply({ type: "containerGone" });
    }
    return record ? reportOf(record) : null;
  }

  /**
   * One object the container wrote.
   * @param key - Its storage key.
   * @param written - What the edge measured.
   * @param attemptId - The immutable planned attempt that issued the write.
   * @param claimToken - The durable pre-write owner of the output.
   * @returns Nothing.
   */
  async noteWritten(key: string, written: Written, attemptId?: string, claimToken?: string): Promise<void> {
    await recordJobWrite(this.ctx.storage, key, written, attemptId, claimToken);
  }

  /**
   * Claim a planned key before its outbound handler starts any R2 IO.
   * @param key - The declared output key.
   * @param attemptId - The immutable planned attempt.
   * @returns The durable writer token, or null when refused.
   * @throws {Error} When the durable claim transaction fails.
   */
  async claimOutputWrite(key: string, attemptId: string): Promise<string | null> {
    return claimJobWrite(this.ctx.storage, key, attemptId);
  }

  /**
   * The container's report on its run.
   * @param body - What it said.
   * @returns Nothing.
   */
  async noteReported(body: ContainerReportBody | PlanContainerReportBody): Promise<void> {
    const record = await this.load();
    if (!record) return;
    const reported = reportedJob(record, body);
    if (reported === null) return;
    await this.save(reported.record);
    await this.apply(reported.event);
  }

  /**
   * Try a completion message whose write failed again.
   * @returns Nothing.
   */
  async retryAnnounce(): Promise<void> {
    const settled = await retryAnnouncement(this.ctx.storage, cloudflareOutbox(this.env), { source: this.ctx.id.toString(), scope: "" });
    if (!settled) await this.schedule(ANNOUNCE_RETRY_SECONDS, "retryAnnounce");
  }

  /**
   * The job's deadline.
   * @param payload - Which start the deadline was set for.
   * @param payload.attemptId - That start.
   * @returns Nothing.
   */
  async expireJob(payload: { attemptId: string }): Promise<void> {
    await this.apply({ type: "expired", attemptId: payload.attemptId });
  }

  /**
   * The container stopped.
   * @param _params - How it stopped.
   * @returns Nothing.
   */
  override async onStop(_params: StopParams): Promise<void> {
    await this.apply({ type: "stopped" });
  }

  /**
   * The container failed outside a request.
   * @param error - What went wrong.
   * @returns Nothing.
   */
  override async onError(error: unknown): Promise<void> {
    noteFailure("ingest_mini_tool_container_error", { containerId: this.ctx.id.toString() }, error);
    await this.apply({ type: "stopped" });
  }

  /**
   * Keep a running job's container: the library would stop it once no request
   * has been in flight for a while, and a run makes none while ffmpeg works.
   * @returns Nothing.
   */
  override async onActivityExpired(): Promise<void> {
    const record = await this.load();
    if (record?.state.phase === "running" || record?.state.phase === "starting") return;
    await this.destroy();
  }

  /**
   * Add only positive start observations without resetting claims, identity or terminal state.
   * @param facts - Application facts observed at a durable dispatch boundary.
   * @returns Nothing after the atomic monotonic merge.
   * @throws {Error} When the durable observation cannot be saved.
   */
  private async observeStart(facts: Partial<PlannedStartFacts>): Promise<void> {
    if (!Object.values(facts).some((value) => value === true)) return;
    await this.ctx.storage.transaction(async (transaction) => {
      const record = await transaction.get<JobRecord>(RECORD);
      if (!record || !isPlan(record.request)) return;
      const next = { ...NO_START_FACTS, ...record.startFacts };
      for (const key of Object.keys(facts) as (keyof PlannedStartFacts)[]) if (facts[key] === true) next[key] = true;
      await transaction.put(RECORD, { ...record, startFacts: next });
    });
  }

  /**
   * Apply one event and carry out its effects.
   * @param event - What happened.
   * @returns The job after it.
   */
  private async apply(event: JobEvent): Promise<JobRecord | null> {
    const record = await this.load();
    const next = transition(record?.state ?? null, event, Date.now());
    if (next.state === null) await this.ctx.storage.delete(RECORD);
    else if (record) await this.save({ ...record, state: next.state });
    const run: Record<JobEffect, () => Promise<unknown>> = {
      destroy: () => this.destroy(),
      cancelSchedule: async () => this.deleteSchedules("expireJob"),
      clearOverrides: () => this.setOutboundByHosts({}),
      announce: async () => {
        if (record && next.state !== null) await this.announce({ ...record, state: next.state });
      },
    };
    for (const effect of next.effects) {
      // A refused effect must not replace the event that asked for it, such as a start failure, nor stop the next one.
      await run[effect]().catch((err: unknown) => {
        noteFailure("ingest_mini_tool_effect_failed", { containerId: this.ctx.id.toString(), effect }, err);
      });
    }
    return next.state === null || !record ? null : { ...record, state: next.state };
  }

  /**
   * Tell the job's waiter how it ended (inner#2072 design 4.5); a write that fails
   * is tried again on a schedule.
   * @param record - The ended job.
   * @returns Nothing.
   */
  private async announce(record: JobRecord): Promise<void> {
    const written = await announceChange(this.ctx.storage, cloudflareOutbox(this.env),
      { source: this.ctx.id.toString(), scope: "" },
      endMessageOf(record, this.ctx.id.toString()),
    );
    if (!written) await this.schedule(ANNOUNCE_RETRY_SECONDS, "retryAnnounce");
  }

  /**
   * The stored job.
   * @returns It, or null.
   */
  private async load(): Promise<JobRecord | null> {
    return (await this.ctx.storage.get<JobRecord>(RECORD)) ?? null;
  }

  /**
   * Store the job.
   * @param record - The job.
   * @returns Nothing.
   */
  private async save(record: JobRecord): Promise<void> {
    await this.ctx.storage.put(RECORD, record);
  }
}

/** The standard-1 instance. */
export class MiniToolContainerStd1 extends MiniToolContainer {}

/** The standard-4 instance. */
export class MiniToolContainerStd4 extends MiniToolContainer {}

/** The standard-4 instance of the GL image (`Dockerfile` with `VARIANT=gl`): a transition's overlap windows (frames-split §5.4). */
export class MiniToolContainerGl extends MiniToolContainer {}

/**
 * The job object an outbound handler answers for.
 * @param env - The bindings.
 * @param ctx - The handler's context, naming the class and the object.
 * @returns The object's stub.
 */
function jobObject(env: MiniToolEnv, ctx: OutboundHandlerContext): DurableObjectStub<MiniToolContainer> {
  const binding = CLASS_BINDINGS[ctx.className as MiniToolClass];
  const namespace = env[binding] as unknown as DurableObjectNamespace<MiniToolContainer>;
  return callbackStubWithId(namespace, ctx.containerId);
}

/**
 * Read one of the job's inputs, or write one of its outputs.
 * @param request - What the container asked for.
 * @param env - The bindings.
 * @param ctx - The handler's context, carrying the job's keys.
 * @returns The object, a refusal, or the write's acknowledgement.
 */
async function jobObjects(request: Request, env: MiniToolEnv, ctx: OutboundHandlerContext<JobObjects>): Promise<Response> {
  return serveJobObjects(request, cloudflareObjectStore(env.BUCKET), ctx.params,
    async (key, written, attemptId, token) => {
      await jobObject(env, ctx).noteWritten(key, written, attemptId, token);
      if (isAudio(written.contentType) && ctx.params.budgetMs !== undefined) {
        await startPeaks(env, key, written.contentType, ctx.params.budgetMs);
      }
    },
    (key, attemptId) => jobObject(env, ctx).claimOutputWrite(key, attemptId));
}

/**
 * Start the waveform read of an audio output. Best effort (design 4.5): a
 * create that fails is written down and the job goes on.
 * @param env - The bindings.
 * @param storageKey - The output.
 * @param contentType - Its stored type.
 * @param budgetMs - The budget the read is held to from its own start.
 * @returns Nothing.
 */
async function startPeaks(env: MiniToolEnv, storageKey: string, contentType: string, budgetMs: number): Promise<void> {
  try {
    await createInstance(env.PEAKS_WORKFLOW, await workflowInstanceId("pk", storageKey), { storageKey, contentType, budgetMs });
  } catch (err) {
    noteFailure("ingest_peaks_start_failed", { storageKey }, err);
  }
}

/**
 * Take the container's report on its run.
 * @param request - The report.
 * @param env - The bindings.
 * @param ctx - The handler's context.
 * @returns An acknowledgement.
 */
async function jobReport(request: Request, env: MiniToolEnv, ctx: OutboundHandlerContext<{ attemptId?: string }>): Promise<Response> {
  if (ctx.params?.attemptId !== undefined && new URL(request.url).searchParams.get("attempt") !== ctx.params.attemptId) return new Response("Not this attempt", { status: 403 });
  const body = readContainerReport(await request.json().catch(() => null));
  if (body === null) return new Response("Unreadable report", { status: 400 });
  await jobObject(env, ctx).noteReported(body);
  return new Response(null, { status: 200 });
}

for (const kind of [MiniToolContainerStd1, MiniToolContainerStd4, MiniToolContainerGl]) {
  kind.outboundHandlers = { [JOB_OBJECTS]: jobObjects, [JOB_REPORT]: jobReport };
}
