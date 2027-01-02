// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * BullMQ Worker entry point.
 *
 * Standalone process that consumes tasks from the "tasks" queue.
 * All shared modules (db, redis, services) come from `@breatic/core`.
 */

// MUST be first: reads process.env + initCore before any env.* read.
import "@worker/bootstrap-config.js";
import type { Worker } from "bullmq";
import { exitProcess, exitProcessAfter, initSentry } from "@worker/sentry.js";
import { createDrainController } from "@worker/drain.js";
import { createShutdown } from "@worker/shutdown.js";
import {
  env,
  initLogger,
  isIgnoredRejection,
  loadLocales,
  createWorker,
  createQueue,
  MINI_TOOL_SETTLEMENT_QUEUE,
  createQueueEvents,
  defaultJobOpts,
  checkInfraReady,
  InfraNotReadyError,
  logger,
  getRedis,
  getPrepaidExpiryReminderScanMinutes,
  getQueueRedis,
  getStreamRedis,
  pingDb,
  pingRedis,
  yjsRawPg,
  startHealthServer,
  getAgentConfig,
  getWorkerConfig,
  getNodeTaskConfig,
  getTimelineConfig,
  assertKnownQueues,
  installDeadlineBoundDispatcher,
  flushServerAnalytics,
  adsConversionState,
  adsConversionIgnoredKeys,
  initServerAnalytics,
  ADS_CONVERSION_QUEUE,
  scheduleAdsUploadSweep,
  unscheduleAdsUploadSweep,
  adsConversionConfig,
  type AdsConversionJob,
  getCommerceConfig,
  activeJobsByQueue,
  pauseAllWorkers,
  requeueActiveJobs,
} from "@breatic/core";
import { onDatabaseWaitTimeout } from "@breatic/core";
import { googleDataManagerSink, runAdsConversion, type AdsConversionSink } from "@worker/handlers/ads-conversion.js";
import {
  modelCatalog,
  USAGE_LOOKUP_QUEUE,
  VIDEO_PRESENTATION_QUEUE,
  MAIL_QUEUE,
  UPLOAD_FINISH_QUEUE,
  initProvider,
  type VideoPresentationJob,
  type MailJob,
  type UploadFinishJob,
  type UsageLookupJob,
  TIMELINE_QUEUE,
  type TimelineExecutionJobData,
} from "@breatic/domain";

// Error monitoring starts before the first log line, so error logs from the
// config checks below are already reported.
const monitoring = initSentry();

initLogger("worker");

// Last-resort process handlers, as collab registers them: a crash is logged
// through the logger, which redacts secrets, and then ends the process for a
// clean restart. Left to Node or the SDK, the raw error (a query's
// parameters, a Redis command's arguments) would be printed to stderr as
// itself (inner#2244).
process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "uncaught_exception");
  void exitProcess(1);
});
process.on("unhandledRejection", (reason) => {
  if (isIgnoredRejection(reason)) {
    logger.warn({ err: reason }, "unhandled_rejection_ignored");
    return;
  }
  logger.fatal({ err: reason }, "unhandled_rejection");
  void exitProcess(1);
});
onDatabaseWaitTimeout((event) => logger.error(event, "db_wait_timeout"));
if (monitoring === "invalid_dsn") logger.error({}, "sentry_dsn_invalid");
const analytics = initServerAnalytics({
  apiKey: env.AMPLITUDE_API_KEY,
  onError: (message) => {
    logger.warn({ message }, "analytics_events_rejected");
  },
});
if (analytics === "invalid") logger.error({}, "amplitude_api_key_invalid");
if (adsConversionState() === "invalid") logger.error({}, "google_ads_config_invalid");
const ignoredAdsKeys = adsConversionIgnoredKeys();
if (ignoredAdsKeys.length > 0) logger.warn({ keys: ignoredAdsKeys }, "google_ads_config_unknown_conversion");
// i18n: register the catalogs before anything can throw. `t()` echoes the key
// back when no catalog is loaded, so without this a failed node reads a
// message key where a sentence belongs.
//
// The sentence is English whoever is looking, and deliberately so. A job has
// no request behind it, so nothing pins a locale the way `localeMiddleware`
// does for the server; and a node's `errorMessage` goes into the Yjs doc every
// collaborator reads, which must not carry one person's language — the same
// rule `CanvasSpace.tsx` states for the upload path. Loading the catalogs buys
// a sentence instead of a key, not a translated one.
loadLocales();


// Route the AI SDK's warnings into our logger. Without this the SDK writes
// them to console, and our logs are JSON on disk — console output lands
// nowhere anyone reads at 3am. Warnings are exactly what matters then: a
// provider silently dropping a parameter, a model ignoring a setting. The
// call still succeeds, so nothing else says so.
globalThis.AI_SDK_LOG_WARNINGS = ({ warnings, provider, model }) => {
  logger.warn({ warnings, provider, model }, "ai_sdk_warning");
};

// Read config/agent.yaml now rather than on the first job: the model calls a
// job makes read their retry count from it (`llm_max_retries`). A file that no
// longer parses would otherwise surface as a job failure BullMQ retries into
// the same wall.
try {
  getAgentConfig();
} catch (err) {
  logger.error({ err }, "agent_config_invalid");
  await exitProcess(1);
}

// Every model call goes through provider (inner#1743); its configuration is
// checked whole when it is built, so a bad upstream, route or binding fails
// here, naming every problem, instead of inside the first call that needs it.
try {
  initProvider();
} catch (err) {
  logger.error({ err }, "provider_config_invalid");
  await exitProcess(1);
}

// Same preflight for config/models/*.yaml (#1966). Every model must declare
// `takes_prompt`, and the catalog is lazy like agent.yaml above —
// lazy here means a missing declaration surfaces inside whichever job first
// resolves a model, which BullMQ then retries into the same wall. Loading it
// here puts that in front of whoever edited the file.
try {
  modelCatalog.getModelCatalog();
} catch (err) {
  logger.error({ err }, "model_catalog_invalid");
  await exitProcess(1);
}

// A default frame outside the presets (#1502) would otherwise throw uncaught from startWorker() when it schedules the
// Timeline sweep, with no named log line.
try {
  getTimelineConfig();
} catch (err) {
  logger.error({ err }, "timeline_config_invalid");
  await exitProcess(1);
}
import { runTask } from "@worker/handlers/dispatch.js";
import { logFailedJob } from "@worker/handlers/log-failed-job.js";
import { reclaimFailedJobById } from "@worker/handlers/failed-job-cleanup.js";
import { runUrlIngest, type UrlIngestJobData } from "@worker/handlers/url-ingest.js";
import { settleStalledIngest } from "@worker/handlers/abort-ingest.js";
import { runUsageLookup } from "@worker/handlers/usage-lookup.js";
import { runVideoPresentation, settleExhaustedVideoPresentation } from "@worker/handlers/video-presentation.js";
import { runUploadFinish } from "@worker/handlers/upload-finish.js";
import { runMail } from "@worker/handlers/mail.js";
import { addMiniToolSettlement, startMiniToolSettlementWorker } from "@worker/handlers/mini-tool/settlement-worker.js";
import { startMiniToolDeliveryRecovery } from "@worker/handlers/mini-tool/delivery-worker.js";
import {
  COMMERCE_LOT_MIRROR_QUEUE,
  CREDIT_CHARGE_SWEEP_QUEUE,
  MEDIA_READ_SWEEP_QUEUE,
  PLANNED_RUN_SWEEP_QUEUE,
  RUN_STEP_SWEEP_QUEUE,
  SLOT_WAIT_SWEEP_QUEUE,
  TIMELINE_SWEEP_QUEUE,
  WORKER_QUEUES,
  removeRetiredSchedulers,
} from "@worker/queues.js";
import { runProviderSync } from "@worker/handlers/provider-sync.js";
import { PROVIDER_SYNC_QUEUE, type ProviderSyncJobData } from "@worker/handlers/provider-sync-wait.js";
import { runTimelineExecution } from "@worker/handlers/timeline/web-animation-execution.js";
import { sweepTimelineExecutions } from "@worker/handlers/timeline/timeline-sweep.js";
import { DEADLINE_SWEEP_QUEUE, sweepDeadlines } from "@worker/handlers/deadline-sweep.js";
import { MEMBERSHIP_EXPIRY_REMINDER_QUEUE, runMembershipExpiryReminders } from "@worker/handlers/membership-expiry-reminder.js";
import { ENTERPRISE_RENEWAL_STOP_SWEEP_QUEUE, runEnterpriseRenewalStopSweep } from "@worker/handlers/enterprise-renewal-stop-sweep.js";
import { reportTimelineJobFailed } from "@worker/handlers/timeline/timeline-failed-job.js";
import { sweepCreditCharges } from "@worker/handlers/credit-charge-sweep.js";
import { sweepMediaReads } from "@worker/handlers/media-read-sweep.js";
import { startCompletionPullLoop } from "@worker/completions/pull-loop.js";
import { routeCompletion, type WakeableJob } from "@worker/completions/route-completion.js";
import { ackCompletionsAtIngest, pullCompletionsAtIngest } from "@breatic/shared";
import { reconcileLotMirror } from "@worker/handlers/commerce-lot-mirror.js";
import { sweepSlotWaiters } from "@worker/handlers/slot-wait-sweep.js";
import { sweepRunSteps } from "@worker/handlers/run-step.js";
import { sweepPlannedRuns } from "@worker/handlers/planned-run-sweep.js";

/** Cap graceful shutdown so a stuck drain can't hold the process. */
const SHUTDOWN_DEADLINE_MS = 4000;
import type { TasksQueueJobData } from "@worker/handlers/dispatch.js";
import type { Job } from "bullmq";

// Health probe port from the validated config (default 9101).
const HEALTH_PORT = env.WORKER_HEALTH_PORT;

/**
 * Settle a failed ingest job whose handler never ran because it stalled; a
 * failure to settle is logged, since a failed listener has no caller to tell.
 * @param job - The failed job, when the queue still has it.
 */
function settleWhenStalled(job: Job<{ storageKey: string }> | undefined): void {
  if (job === undefined) return;
  settleStalledIngest(job).catch((err: unknown) => {
    logger.error(
      { err, queue: job.queueName, jobId: job.id, key: job.data.storageKey },
      "ingest_stalled_settle_failed",
    );
  });
}

/**
 * Start the worker process: install production error logging on the shared
 * Redis singletons, then begin consuming the BullMQ task queue.
 * @returns Once required expense recovery and the ordinary workers are registered.
 * @throws {Error} When required queue registration or discovery scheduling fails.
 */
export async function startWorker(): Promise<void> {
  // Every call this process makes on a task's chain is bounded by the task's
  // own deadline (inner#1367), so undici's 300-second wait for an answer must
  // not cut one first.
  installDeadlineBoundDispatcher();

  // Production error logging for shared Redis singletons. The core
  // `createRedisClient` factory installs a no-op `error` listener so
  // emitted errors don't crash the process; the application entry is
  // responsible for the real logging per the "core and shared must not log" mandate.
  for (const [client, instance] of [
    ["general", getRedis()],
    ["queue", getQueueRedis()],
  ] as const) {
    instance.on("error", (err) => {
      logger.error({ err, client }, "redis_error");
    });
  }

  // A per-queue figure for a queue this process does not run is a typo that
  // would leave the queue it meant at the default.
  assertKnownQueues(WORKER_QUEUES);

  // Schedulers of queues no longer run, removed once (inner#2072).
  void removeRetiredSchedulers().catch((err: unknown) => {
    logger.error({ err }, "retired_scheduler_remove_failed");
  });

  const creditChargeSweepQueue = createQueue(CREDIT_CHARGE_SWEEP_QUEUE);
  const creditChargeSweep = createWorker<Record<string, never>>(CREDIT_CHARGE_SWEEP_QUEUE, () => sweepCreditCharges());
  creditChargeSweep.on("failed", (job, err) => {
    logger.error({ err, jobId: job?.id }, "credit_charge_sweep_failed");
  });
  const creditChargeSweepJob = "credit-charge-sweep";
  void creditChargeSweepQueue.upsertJobScheduler(
    creditChargeSweepJob,
    { every: getWorkerConfig().credit_charge_sweep.interval_ms },
    { name: creditChargeSweepJob, data: {}, opts: defaultJobOpts() },
  ).catch((err: unknown) => {
    logger.error({ err }, "credit_charge_sweep_schedule_failed");
  });

  // Stored files whose size, length or cover no read has found yet (inner#2379).
  const mediaReadSweepQueue = createQueue(MEDIA_READ_SWEEP_QUEUE);
  const mediaReadSweep = createWorker<Record<string, never>>(MEDIA_READ_SWEEP_QUEUE, () => sweepMediaReads());
  mediaReadSweep.on("failed", (job, err) => {
    logger.error({ err, jobId: job?.id }, "media_read_sweep_failed");
  });
  void mediaReadSweepQueue.upsertJobScheduler(
    MEDIA_READ_SWEEP_QUEUE,
    { every: getWorkerConfig().media_read_sweep.interval_ms },
    { name: MEDIA_READ_SWEEP_QUEUE, data: {}, opts: defaultJobOpts() },
  ).catch((err: unknown) => {
    logger.error({ err }, "media_read_sweep_schedule_failed");
  });

  // The daily lot-mirror reconcile exists only where something is sold; a
  // deployment that sells nothing has no billing service to mirror into and
  // never reads config/commerce.yaml.
  let lotMirror: Worker<Record<string, never>> | null = null;
  let renewalStopSweep: Worker<Record<string, never>> | null = null;
  if (env.SELLING) {
    const lotMirrorQueue = createQueue(COMMERCE_LOT_MIRROR_QUEUE);
    lotMirror = createWorker<Record<string, never>>(COMMERCE_LOT_MIRROR_QUEUE, () => reconcileLotMirror());
    lotMirror.on("failed", (job, err) => {
      logger.error({ err, jobId: job?.id }, "commerce_lot_mirror_failed");
    });
    const lotMirrorJob = "commerce-lot-mirror";
    void lotMirrorQueue.upsertJobScheduler(
      lotMirrorJob,
      { pattern: getCommerceConfig().lot_mirror_reconcile_cron, tz: "UTC" },
      { name: lotMirrorJob, data: {}, opts: defaultJobOpts() },
    ).catch((err: unknown) => {
      logger.error({ err }, "commerce_lot_mirror_schedule_failed");
    });

    // Enterprise conversions whose self-service renewal stop got no receipt, or could not be confirmed (inner#2537).
    const renewalStopSweepQueue = createQueue(ENTERPRISE_RENEWAL_STOP_SWEEP_QUEUE);
    renewalStopSweep = createWorker<Record<string, never>>(ENTERPRISE_RENEWAL_STOP_SWEEP_QUEUE, () => runEnterpriseRenewalStopSweep());
    renewalStopSweep.on("failed", (job, err) => {
      logger.error({ err, jobId: job?.id }, "enterprise_renewal_stop_sweep_failed");
    });
    const renewalStopSweepJob = "enterprise-renewal-stop-sweep";
    void renewalStopSweepQueue.upsertJobScheduler(
      renewalStopSweepJob,
      { every: getCommerceConfig().renewal_stop_sweep_seconds * 1000 },
      { name: renewalStopSweepJob, data: {}, opts: defaultJobOpts() },
    ).catch((err: unknown) => {
      logger.error({ err }, "enterprise_renewal_stop_sweep_schedule_failed");
    });
  }

  const miniToolSettlement = await startMiniToolSettlementWorker();
  const worker = createWorker<TasksQueueJobData>("tasks", runTask);
  try {
    await startMiniToolDeliveryRecovery(worker);
  } catch (err) {
    logger.error({ err, ctx: { phase: "delivery-start" } }, "mini_tool_delivery_start_failed");
    await miniToolSettlement.close();
    throw err;
  }

  // The read side of the tasks queue: the stale-waiter sweep below and the
  // failed-job cleanup further down look jobs up through it.
  const tasksQueue = createQueue("tasks");

  // Tasks waiting for a running slot whose job was lost end as failed (inner#1968).
  const slotWaitSweepQueue = createQueue(SLOT_WAIT_SWEEP_QUEUE);
  const slotWaitSweep = createWorker<Record<string, never>>(SLOT_WAIT_SWEEP_QUEUE, () => sweepSlotWaiters(tasksQueue));
  slotWaitSweep.on("failed", (job, err) => {
    logger.error({ err, jobId: job?.id }, "slot_wait_sweep_failed");
  });
  void slotWaitSweepQueue.upsertJobScheduler(
    SLOT_WAIT_SWEEP_QUEUE,
    { every: getWorkerConfig().slot_wait_sweep_interval_ms },
    { name: SLOT_WAIT_SWEEP_QUEUE, data: {}, opts: defaultJobOpts() },
  ).catch((err: unknown) => {
    logger.error({ err }, "slot_wait_sweep_schedule_failed");
  });

  // Proposal card run steps whose upstream ended outside the worker are released here (inner#2193).
  const runStepSweepQueue = createQueue(RUN_STEP_SWEEP_QUEUE);
  const runStepSweep = createWorker<Record<string, never>>(RUN_STEP_SWEEP_QUEUE, () => sweepRunSteps());
  runStepSweep.on("failed", (job, err) => {
    logger.error({ err, jobId: job?.id }, "run_step_sweep_failed");
  });
  void runStepSweepQueue.upsertJobScheduler(
    RUN_STEP_SWEEP_QUEUE,
    { every: getNodeTaskConfig().run_step_sweep_ms },
    { name: RUN_STEP_SWEEP_QUEUE, data: {}, opts: defaultJobOpts() },
  ).catch((err: unknown) => {
    logger.error({ err }, "run_step_sweep_schedule_failed");
  });

  // Planned video tool runs whose job was lost end by their own recovery.
  const plannedRunSweepQueue = createQueue(PLANNED_RUN_SWEEP_QUEUE);
  const plannedRunSweep = createWorker<Record<string, never>>(PLANNED_RUN_SWEEP_QUEUE, () => sweepPlannedRuns(tasksQueue));
  plannedRunSweep.on("failed", (job, err) => {
    logger.error({ err, jobId: job?.id }, "planned_run_sweep_failed");
  });
  void plannedRunSweepQueue.upsertJobScheduler(
    PLANNED_RUN_SWEEP_QUEUE,
    { every: getWorkerConfig().planned_run_sweep_interval_ms },
    { name: PLANNED_RUN_SWEEP_QUEUE, data: {}, opts: defaultJobOpts() },
  ).catch((err: unknown) => {
    logger.error({ err }, "planned_run_sweep_schedule_failed");
  });

  // Timeline web-animation executions (inner#1711). A job waiting on its container goes back to the queue as
  // delayed; one that used up its retries is only logged, and the sweep adds it again under the original deadline.
  const timelineQueue = createQueue(TIMELINE_QUEUE);
  const timelineWorker = createWorker<TimelineExecutionJobData>(TIMELINE_QUEUE, runTimelineExecution);
  timelineWorker.on("failed", (job, err) => {
    logger.error(
      { err, executionId: job?.data.executionId, attemptsMade: job?.attemptsMade, attemptsAllowed: job?.opts?.attempts },
      "timeline_job_failed",
    );
  });
  const timelineEvents = createQueueEvents(TIMELINE_QUEUE);
  timelineEvents.on("failed", ({ jobId, failedReason }) => {
    void reportTimelineJobFailed(timelineQueue, jobId, failedReason).catch((err: unknown) => {
      logger.error({ err, jobId }, "timeline_failed_job_report_error");
    });
  });
  const timelineSweepQueue = createQueue(TIMELINE_SWEEP_QUEUE);
  const timelineSweep = createWorker<Record<string, never>>(TIMELINE_SWEEP_QUEUE, () => sweepTimelineExecutions(timelineQueue));
  timelineSweep.on("failed", (job, err) => {
    logger.error({ err, jobId: job?.id }, "timeline_sweep_failed");
  });
  const timelineSweepJob = "timeline-sweep";
  void timelineSweepQueue.upsertJobScheduler(
    timelineSweepJob,
    { every: getTimelineConfig().web_animation.sweep_interval_ms },
    { name: timelineSweepJob, data: {}, opts: defaultJobOpts() },
  ).catch((err: unknown) => {
    logger.error({ err }, "timeline_sweep_schedule_failed");
  });

  // What came due behind open pages (#1580): notifications, credit holds,
  // Project transfers and 3D rows, told on the same channels as the writes.
  const deadlineSweepQueue = createQueue(DEADLINE_SWEEP_QUEUE);
  const deadlineSweep = createWorker<Record<string, never>>(DEADLINE_SWEEP_QUEUE, () => sweepDeadlines());
  deadlineSweep.on("failed", (job, err) => {
    logger.error({ err, jobId: job?.id }, "deadline_sweep_failed");
  });
  const deadlineSweepJob = "deadline-sweep";
  void deadlineSweepQueue.upsertJobScheduler(
    deadlineSweepJob,
    { every: getWorkerConfig().deadline_sweep.interval_ms },
    { name: deadlineSweepJob, data: {}, opts: defaultJobOpts() },
  ).catch((err: unknown) => {
    logger.error({ err }, "deadline_sweep_schedule_failed");
  });

  // Prepaid membership terms about to end (inner#2158): each end date is reminded once, in the bell and by mail.
  const membershipExpiryReminderQueue = createQueue(MEMBERSHIP_EXPIRY_REMINDER_QUEUE);
  const membershipExpiryReminder = createWorker<Record<string, never>>(MEMBERSHIP_EXPIRY_REMINDER_QUEUE, () => runMembershipExpiryReminders());
  membershipExpiryReminder.on("failed", (job, err) => {
    logger.error({ err, jobId: job?.id }, "membership_expiry_reminder_failed");
  });
  const membershipExpiryReminderJob = "membership-expiry-reminder";
  void membershipExpiryReminderQueue.upsertJobScheduler(
    membershipExpiryReminderJob,
    { every: getPrepaidExpiryReminderScanMinutes() * 60_000 },
    { name: membershipExpiryReminderJob, data: {}, opts: defaultJobOpts() },
  ).catch((err: unknown) => {
    logger.error({ err }, "membership_expiry_reminder_schedule_failed");
  });

  // Its own queue, because `runTask` is a generation: past the dispatch it
  // records a provider result, bills the studio and writes a generation
  // activity row whatever ran, and none of those belong to a pasted link.
  // A pickup creates or reads the ft_ instance under the key and sleeps, so a
  // pickup that runs again meets the same instance.
  // One synchronous upstream call of a media run, made while its tasks job waits on it holding no place (inner#2160).
  // A job that fails is read by its tasks job as a send with no answer.
  const providerSync = createWorker<ProviderSyncJobData>(PROVIDER_SYNC_QUEUE, (job) => runProviderSync(job));

  providerSync.on("failed", (job, err) => {
    logFailedJob(job, err, "provider_sync_job_failed");
  });

  const urlIngest = createWorker<UrlIngestJobData>("url-ingest", runUrlIngest);

  urlIngest.on("failed", (job, err) => {
    logger.error(
      { err, jobId: job?.id, key: job?.data.storageKey },
      "url_ingest_job_failed",
    );
    // Any failure other than a stall is the handler's own settling failing;
    // the node keeps a running row until its deadline.
    settleWhenStalled(job);
  });

  // Finishing a browser upload (inner#1367, inner#2072). A pickup
  // creates or reads the up_ instance under the key and sleeps, so a pickup
  // that runs again meets the same instance.
  const uploadFinish = createWorker<UploadFinishJob>(UPLOAD_FINISH_QUEUE, runUploadFinish);

  uploadFinish.on("failed", (job, err) => {
    logger.error(
      {
        err,
        key: job?.data.storageKey,
        attemptsMade: job?.attemptsMade,
        attemptsAllowed: job?.opts?.attempts,
      },
      "upload_finish_job_failed",
    );
    settleWhenStalled(job);
  });

  // The later lookup of a model call whose cost was not in hand (#296). Its retries are the
  // waiting: the job throws while provider answers the cost pending.
  const usageLookup = createWorker<UsageLookupJob>(USAGE_LOOKUP_QUEUE, (job) => runUsageLookup(job));

  usageLookup.on("failed", (job, err) => {
    logger.warn(
      {
        err,
        lookup: job === undefined ? undefined : "lookup" in job.data ? job.data.lookup : { generationId: job.data.generationId },
        attemptsMade: job?.attemptsMade,
        attemptsAllowed: job?.opts?.attempts,
      },
      "usage_lookup_attempt_failed",
    );
  });

  const videoPresentation = createWorker<VideoPresentationJob>(VIDEO_PRESENTATION_QUEUE, (job, token) => runVideoPresentation(job, token));
  videoPresentation.on('failed', (job, err) => {
    logger.error({ err, ctx: job?.data, attemptsMade: job?.attemptsMade, attemptsAllowed: job?.opts?.attempts }, 'video_presentation_job_failed');
  });
  // Only the worker's job advances a presentation candidate: one that gave up for good is settled from the queue event
  // every live instance receives, so a crashed worker's job is settled too.
  const videoPresentationQueue = createQueue(VIDEO_PRESENTATION_QUEUE);
  const videoPresentationEvents = createQueueEvents(VIDEO_PRESENTATION_QUEUE);
  videoPresentationEvents.on('failed', ({ jobId }) => {
    void settleExhaustedVideoPresentation(videoPresentationQueue, jobId).catch((err: unknown) => {
      logger.error({ err, jobId }, 'video_presentation_settle_failed');
    });
  });

  // Notification mail a request queued instead of waiting on SMTP (#1232).
  // A send that throws retries on the shared options, except one the server
  // refused for good; what is left after that is a mail never sent, and the
  // bell already told the user.
  const mail = createWorker<MailJob>(MAIL_QUEUE, (job) => runMail(job));

  mail.on("failed", (job, err) => {
    logger.error(
      {
        err,
        subject: job?.data.ctx.subject,
        userId: job?.data.ctx.userId,
        attemptsMade: job?.attemptsMade,
        attemptsAllowed: job?.opts?.attempts,
      },
      "mail_send_failed",
    );
  });

  // Ad conversions a request or webhook queued (inner#1442). The sink is
  // built on the first job, so a deployment without Google Ads configured
  // never constructs a client.
  let adsSink: AdsConversionSink | undefined;
  const adsConversion = createWorker<AdsConversionJob>(ADS_CONVERSION_QUEUE, (job) =>
    runAdsConversion(job, (config) => (adsSink ??= googleDataManagerSink(config))),
  );
  // Queues again any upload whose job was lost between the claim and the add.
  (adsConversionConfig() ? scheduleAdsUploadSweep() : unscheduleAdsUploadSweep()).catch((err: unknown) =>
    logger.error({ err }, "ads_conversion_sweep_schedule_failed"),
  );

  adsConversion.on("failed", (job, err) => {
    logger.error(
      {
        err,
        conversion: job?.data.conversion,
        transactionId: job?.data.transactionId,
        attemptsMade: job?.attemptsMade,
        attemptsAllowed: job?.opts?.attempts,
      },
      "ads_conversion_failed",
    );
  });

  worker.on("completed", (job) => {
    logger.info({ jobId: job.id, taskId: "taskId" in job.data ? job.data.taskId : undefined }, "job_completed");
  });

  // Local telemetry only. The node write-back is NOT done here:
  // `worker.on('failed')` is process-local, so it cannot cover the case
  // this net exists for — a worker that hard-crashed runs no callback. The
  // cross-process `QueueEvents` handler below owns the write-back (#1580 #6).
  worker.on("failed", (job, err) => {
    logFailedJob(job, err, "job_failed");
  });

  // #1569 hole ② / #1580 #6 — cross-process failed-job node write-back.
  // `QueueEvents` 'failed' reaches every LIVE instance (a Worker callback
  // dies with its process), so a job whose own worker crashed is still
  // cleaned up here. The event carries only { jobId, failedReason }; we
  // re-fetch the job (retained by `removeOnFail` age) via a read-side Queue
  // for its data + terminal `finishedOn`. Runs once per instance (idempotent
  // #1580 #7); past that, the row waits to be judged against its budget.
  const queueEvents = createQueueEvents("tasks");
  queueEvents.on("failed", ({ jobId, failedReason }) => {
    void reclaimFailedJobById(tasksQueue, getStreamRedis(), jobId, failedReason)
      .then((emitted) => {
        if (emitted > 0) {
          logger.warn(
            { jobId, emitted, reason: "failed_job_node_cleanup" },
            "failed_job_nodes_reclaimed",
          );
        }
      })
      .catch((cleanupErr) => {
        logger.error(
          { err: cleanupErr, jobId },
          "failed_job_node_cleanup_error",
        );
      });
  });


  // The lot-mirror worker runs only where the deployment sells (above).
  const runningQueues = env.SELLING ? WORKER_QUEUES : WORKER_QUEUES.filter((q) => q !== COMMERCE_LOT_MIRROR_QUEUE);
  logger.info(
    {
      queues: runningQueues,
    },
    "BullMQ workers started",
  );

  // The ingest Worker's completion messages (inner#2072): one loop per
  // process, outside the queues. A message wakes the queue job its waiter
  // names, or registers an upload or a pulled link.
  const wakeable: Record<string, ReturnType<typeof createQueue>> = { tasks: tasksQueue, [TIMELINE_QUEUE]: timelineQueue, [VIDEO_PRESENTATION_QUEUE]: videoPresentationQueue };
  const settlementQueue = createQueue(MINI_TOOL_SETTLEMENT_QUEUE);
  const completionPull = startCompletionPullLoop({
    client: {
      pull: (request, signal) => pullCompletionsAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, request, signal),
      ack: (request) => ackCompletionsAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, request),
    },
    route: (body) =>
      routeCompletion(body, {
        getJob: async (queue, jobId): Promise<WakeableJob | undefined> => wakeable[queue]?.getJob(jobId),
        enqueueSettlement: (woken) => addMiniToolSettlement(settlementQueue, woken),
      }),
  });

  // The instance drain a rolling deploy asks for (inner#2287): SIGTSTP stops this instance taking jobs and pulling
  // completion messages while what it runs finishes; `/healthz` reports where it stands, and the deploy stops the
  // container once it reads `drained`.
  const drain = createDrainController({
    pauseAll: pauseAllWorkers,
    stopPull: () => completionPull.stop(),
    activeJobsByQueue,
    now: () => new Date(),
    log: logger,
  });
  process.on("SIGTSTP", () => drain.drain());

  // Health probe - a load balancer or orchestrator replaces the
  // instance after N consecutive 503s when its Redis or Postgres pool
  // has drifted; single-host docker compose does not
  // (AGENTS.md#health-checks).
  const health = startHealthServer({
    port: HEALTH_PORT,
    serviceName: "worker",
    // Forward health-server lifecycle events to our logger. Per
    // AGENTS.md#library-packages-do-not-log, the library
    // emits events; the application entry routes them.
    onEvent: (event) => {
      if (event.type === "listening") {
        logger.info(
          { service: event.serviceName, port: event.port },
          "healthz_listening",
        );
      } else if (event.type === "check_fail") {
        logger.warn(
          { service: event.serviceName, checks: event.checks },
          "healthz_fail",
        );
      } else if (event.type === "handler_unexpected_error") {
        logger.error(
          { service: event.serviceName, err: event.err },
          "healthz_handler_unexpected_error",
        );
      } else if (event.type === "listen_error") {
        logger.fatal(
          { service: event.serviceName, port: event.port, err: event.err },
          "healthz_listen_error",
        );
        void exitProcess(1);
      }
    },
    // The pull loop's last success and last error; it is not a liveness check.
    info: () => ({ completion_pull: completionPull.info(), drain: drain.info() }),
    checks: [
      {
        name: "redis_general",
        // Single PING liveness helper, shared across all services.
        check: () => pingRedis(getRedis()),
      },
      {
        name: "postgres",
        // Single SELECT-1 liveness helper, shared across all services.
        check: () => pingDb(),
      },
      {
        name: "postgres_yjs",
        // Liveness for the separate Yjs-store Postgres DB.
        check: () => pingDb(yjsRawPg),
      },
    ],
  });

  // Graceful shutdown - per AGENTS.md#graceful-shutdown any long-running process drains in-flight work before
  // exiting on SIGTERM; SIGINT (Ctrl+C in dev) follows the same path. Each drain's `close()` resolves once the job it
  // runs has finished, bounded by the shared deadline; jobs still running then go back to wait (inner#2287).
  const shutdown = createShutdown({
    stopHealth: () => health.stop(),
    deadlineMs: SHUTDOWN_DEADLINE_MS,
    requeueTimeoutMs: getWorkerConfig().shutdown_requeue_timeout_ms,
    activeJobsByQueue,
    requeueActiveJobs,
    exitProcess,
    exitProcessAfter,
    log: logger,
    drains: [
      () => completionPull.stop(),
      () => worker.close(),
      () => providerSync.close(),
      () => miniToolSettlement.close(),
      () => timelineWorker.close(),
      () => timelineSweep.close(),
      () => deadlineSweep.close(),
      () => membershipExpiryReminder.close(),
      () => creditChargeSweep.close(),
      () => mediaReadSweep.close(),
      () => lotMirror?.close() ?? Promise.resolve(),
      () => renewalStopSweep?.close() ?? Promise.resolve(),
      () => slotWaitSweep.close(),
      () => runStepSweep.close(),
      () => plannedRunSweep.close(),
      () => timelineEvents.close(),
      () => urlIngest.close(),
      () => uploadFinish.close(),
      () => usageLookup.close(),
      () => videoPresentation.close(),
      () => videoPresentationEvents.close(),
      () => mail.close(),
      () => adsConversion.close(),
      () => flushServerAnalytics(),
    ],
  });
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

// Fail-fast: verify PG + Redis are reachable before consuming jobs.
// `checkInfraReady` throws InfraNotReadyError per the "process lifecycle (forbidden in the library layer)" mandate - application entry catches, logs, exits.
try {
  await checkInfraReady({
    general: getRedis(),
    queue: getQueueRedis(),
    stream: getStreamRedis(),
  });
} catch (err) {
  if (err instanceof InfraNotReadyError) {
    logger.error(
      { component: err.component, hint: err.hint, err: err.cause },
      "infra_not_ready",
    );
  } else {
    logger.error({ err }, "infra_check_unexpected_error");
  }
  await exitProcess(1);
}
try {
  await startWorker();
} catch (err) {
  logger.error({ err, ctx: { phase: "worker-start" } }, "worker_start_failed");
  await exitProcess(1);
}
