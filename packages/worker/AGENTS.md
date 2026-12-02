# @breatic/worker

The BullMQ task service. These rules apply when you change anything under `packages/worker/`.

Before changing any step of how a task runs in `handlers/dispatch.ts`, read the AIGC task execution order in [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md#%E4%B8%80%E4%B8%AA-aigc-%E4%BB%BB%E5%8A%A1%E7%9A%84%E6%89%A7%E8%A1%8C%E9%A1%BA%E5%BA%8F%E5%92%8C%E4%B8%8D%E5%BD%92%E8%B7%AF) and locate which step you are in: the same failure is safe before step 4 and costly after it.

### No throw after the vendor has returned

**Once the vendor has answered a task's run, any later failure marks the task failed and returns; it never throws.** A throw makes BullMQ rerun the whole task, which calls the vendor again and pays for the same result twice. Before the vendor has answered, a thrown error is the retry path and a rerun resumes from the provider ticket stored on the task row (a task from before provider, from `task_upstream_steps`) without resubmitting. For a model run the boundary is the vendor's answer itself: from then on a storage failure, before or after `result.pendingRun` is written, settles the task failed without a charge (`handOverReturned`). The answer is held with its output grants as `result.pendingRun` until every output's ft_ or up_ instance exists (`handlers/aigc/store-outputs.ts`), and only then turns into the fact `result.runDone` (`handlers/dispatch.ts`); the task sleeps until the instances' completion messages wake it and is billed from `runDone`. A pickup that finds `runDone` never calls the runner again; one that finds `pendingRun` settles it first (`settlePendingRun`): it becomes `runDone` unless an inline output's instance is missing, in which case its grants are voided and the run is sent once more. Once `pendingRun` is written, every write that turns or drops it (`promotePendingRun`, `dropPendingRun`) is a compare-and-set on the value the pickup holds, and a failing pickup checks `holdsPendingRun` first, so a pickup that lost the handover writes nothing more.

Check: does this failure fall before or after the vendor answered?

### An instance drains on SIGTSTP

**`SIGTSTP` pauses every worker of the process and stops the completion pull, `/healthz` reports the drain as `drain`, and `SIGTERM` runs `createShutdown` (`shutdown.ts`) once per process: jobs still running at the 4 s deadline are put back to wait under the lock they hold, bounded by `shutdown_requeue_timeout_ms`, right before the exit (inner#2287).** A deploy stops one instance at a time without losing or stalling the jobs it runs. Every exit goes through `exitProcess` or `exitProcessAfter` in `sentry.ts`; the entry never calls `process.exit`.

### Waiting on upstream throws StillRunning

**A handler that must wait for an upstream result throws `StillRunning` (`handlers/still-running.ts`); it never polls or sleeps.** The running-task gate throws the same class; `dispatch.ts`, `runTimelineExecution` (`handlers/timeline/web-animation-execution.ts`) for a web-animation execution (create, modify or export), the planned video tool run and analysis handlers (`handlers/mini-tool/run-execution-task.ts`, `run-analysis-task.ts`) and `handlers/video-presentation.ts` answer either by moving the job back to the delayed queue with `moveToDelayed` until the error's `resumeAt`, which frees the slot and consumes no retry; work on the ingest Worker names the job as its waiter, and the completion pull loop (`completions/pull-loop.ts`) promotes the job when that work's message arrives. A synchronous upstream call (OpenRouter's image, speech and Lyria) is sent by a child job on the `provider-sync` queue, and the tasks job waits on it with `moveToWaitingChildren`, holding no slot either (`handlers/provider-sync-wait.ts`). A planned run or analysis stops waiting once its reporting window (`planReportingEnd`) has closed and ends expired.

### No local media processing

**Worker does not process media locally: container mini-tools hand the job to the ingest Worker, which runs ffmpeg in a container (`handlers/container/run-container-job.ts`; planned video tools, analyses and presentation preparation through `handlers/mini-tool/advance-plan-job.ts` and `handlers/video-presentation.ts`).** `runtime/` (spawn and temp dirs) exists only for the `voice-samples.ts` maintenance entry, which no deployment runs; `breatic/no-ffmpeg-bindings` blocks bindings but not `spawn`, so this rule is what keeps ffmpeg out of task code.

### Failed-job cleanup runs across processes

**Settling a task row nobody finished is driven by `QueueEvents.on('failed')` from core `createQueueEvents('tasks')` (`handlers/failed-job-cleanup.ts`), never by the in-process `worker.on('failed')`, and a job counts as terminally failed by `job.finishedOn`, never by `attemptsMade`.** A crashed worker cannot run its own callback, while every live instance receives the queue event; a stalled job's death sets `finishedOn` without incrementing `attemptsMade`. A planned video tool run ends itself: failed-job cleanup hands it to `recoverPlannedRun` (`handlers/mini-tool/recover-planned-run.ts`), and `handlers/planned-run-sweep.ts` ends a running run, or a pending run past `planned_run_sweep_grace_ms`, whose job has ended or is gone, and a video analysis the same way, a running one after its unresolved SAM3 tickets are closed, because a crashed process may never emit the queue event.

### Model runs go through provider

**Every model run is a `@breatic/provider` ticket the worker stores on the task row and hands back on each pickup (`handlers/media-run.ts`); the worker sends our params by our names, and only each upstream's binding in `config/provider/media/` names its fields.** A second mapping in the worker would drift from the bindings, and a call the worker made itself would bypass provider's routing and cost readers. Once the vendor-returned fact is written, a run's outputs are stored by `ft_` (a link) and `up_` (bytes) instances on the ingest Worker, and the task sleeps until their completion messages arrive.
