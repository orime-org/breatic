// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Canvas routes — task management.
 *
 * Provides endpoints for creating tasks (enqueued to BullMQ)
 * and listing tasks. Task results are delivered to the frontend
 * via Yjs document sync through the Hocuspocus collab server.
 */

import { randomUUID } from "node:crypto";
import { tasksQueue } from "@server/modules/task/tasks-queue.js";
import { admitGeneration } from "@server/modules/task/admit-generation.service.js";
import {
  currentConsent,
  validate,
  defaultJobOpts,
  getMiniToolsConfig,
  ConflictError,
  ValidationError,
  NotFoundError,
  getUnderstandConfig,
  logger,
} from "@breatic/core";
import { Hono } from "hono";
import { runOnce } from "@server/middleware/run-once.js";

import { z } from "zod";
import {
  idempotencyKeyHeaderSchema,
  taskCreateSchema,
  understandSchema,
  transcribeSchema,
  nodeHistorySnapshotSchema,
  canvasPasteSchema,
  paginationSchema,
} from "@server/routes/schemas.js";
import { requireAuth } from "@server/middleware/auth.js";
import { acceptTransferBody } from "@server/middleware/transfer-body.js";
import type { AuthVariables } from "@server/middleware/auth.js";
import { rateLimitFor } from "@server/middleware/rate-limit.js";
import { modelSecondsRange, userUrlSchema, voiceSampleUrl, nodeHistoryService, nodeTaskService, runningSlotService, runStepService, UNDERSTAND_PINS } from "@breatic/domain";
import {
  getCanvasReferencePoolCap,
  getNodeHistoryPageSize,
} from "@server/config/limits.js";
import {
  taskService,
  estimateTaskCredits,
  sendsUntakenPrompt,
  violatesSourceRequirementForModel,
  violatesReferenceCountForModel,
  modelCatalog,
  violatesTextLengthForModel,
} from "@breatic/domain";
import { assertLlmServable, assertServable, assertTakesInput } from "@server/modules/task/model-servable.js";
import { accountKeys, creditsToHold, mediaRunKeys, runRoute, taskKeyRows } from "@server/modules/task/run-keys.js";
import { catalogEntryOf } from "@breatic/shared/mini-tools";
import {
  holdRowedRun,
  holdRun,
  failOpenedTasks,
  openGenerationTasks,
  settleUnqueuedRun,
  type OpenedTaskRow,
  startRowedRun,
} from "@server/modules/task/generation-task.js";
import { startUrlIngest } from "@server/modules/asset/url-ingest.js";
import { publishCountsQuietly } from "@server/modules/task/publish-counts.js";
import { resolveKeys } from "@breatic/domain";
import {
  assertStorageAllowance,
  pasteAssetsService,
  projectService,
} from "@server/modules";
import { t, GENERATION_TEMPLATES, canvasRunCreateSchema, extractPromptText } from "@breatic/shared";
import { canvasSpaceDocName } from "@breatic/shared";
import type { UnderstandInput } from "@breatic/shared";

const canvas = new Hono<{ Variables: AuthVariables }>();

canvas.use("*", requireAuth);


/**
 * `GET /canvas/limits` — frontend-consumed canvas knobs from
 * `config/limits.yaml` (#1782), `config/understand.yaml` and
 * `config/mini-tools.yaml`.
 *
 * `referencePoolCap`: max entries in one node's reference pool (incoming
 * reference edges) — enforced by the frontend at
 * add time (the pool lives in Yjs; the server never gates collaborative
 * writes). Distinct from the per-model `images.max_items` payload cap
 * enforced at execute time (#1735).
 *
 * `nodeHistoryPageSize`: page size the frontend requests per infinite-scroll
 * page of a node's history (#1619).
 *
 * `understandMaxBytes`: largest file an Understand run will read. The browser
 * refuses a file over it before building anything and says the number, so the
 * number has to reach it — and it comes from the same file the run itself
 * reads, which is what keeps the two from drifting into a refusal the browser
 * allows and the run rejects.
 * `understandLongMediaMaxBytes`: largest audio or video source the long-media
 * path will segment before understanding.
 *
 * `waveformMaxSeconds` / `waveformMaxBytes`: the longest and largest audio the
 * cut band decodes in the browser while its peaks file is missing; past either
 * the band stays plain; a band past either reads its peaks again when the
 * server announces them (#1580).
 *
 * `maxOutputs`: the frames and split `max_outputs`, which the panel checks
 * before creating the nodes (frames-split §10.7).
 * `quoteDebounceMs`: how long a video tool panel's priced inputs hold still before
 * it asks for a quote.
 * `joinMaxClips`: the most clips one join takes, its source included; the
 * join panel's add tile and slot pick stop there (inner#1825 §6.3).
 * @param c - Hono context (auth required, no params)
 * @returns `200` with the canvas knobs the frontend reads.
 */
canvas.get("/limits", (c) => {
  return c.json({
    data: {
      referencePoolCap: getCanvasReferencePoolCap(),
      nodeHistoryPageSize: getNodeHistoryPageSize(),
      understandMaxBytes: getUnderstandConfig().max_media_bytes,
      understandLongMediaMaxBytes: getUnderstandConfig().long_media.max_source_bytes,
      waveformMaxSeconds: getMiniToolsConfig().waveform_max_seconds,
      waveformMaxBytes: getMiniToolsConfig().waveform_max_bytes,
      quoteDebounceMs: getMiniToolsConfig().quote_debounce_ms,
      erase: eraseLimits(),
      expand: expandLimits(),
      maxOutputs: Object.fromEntries((["video.extract-frames", "video.split"] as const).map((tool) => [tool, getMiniToolsConfig().executions[tool].max_outputs])),
      joinMaxClips: getMiniToolsConfig().join_max_clips,
    },
  });
});

/**
 * The erase limits the video panel checks, or null where the deployment offers no erase: the model input's seconds and the
 * grid rate it is timed on (inner#2048).
 * @returns The limits.
 * @throws {never} Never.
 */
function eraseLimits(): { minSeconds: number; maxSeconds: number; maxGridFps: number } | null {
  const erase = getMiniToolsConfig().executions["video.erase"];
  if (erase === undefined) return null;
  // The seconds are the eraser vendor's, from its provider rejects (inner#1306 execution design §11.5).
  const { minSeconds, maxSeconds } = modelSecondsRange(erase.model.name);
  return maxSeconds === null ? null : { minSeconds, maxSeconds, maxGridFps: erase.model.max_grid_fps };
}

/**
 * The expand limits the video panel checks, or null where the deployment offers no expand.
 * @returns The limits.
 * @throws {never} Never.
 */
function expandLimits(): { maxDurationSeconds: number; maxTargetSide: number } | null {
  const expand = getMiniToolsConfig().executions["video.expand"];
  return expand === undefined ? null : { maxDurationSeconds: expand.max_duration_seconds, maxTargetSide: expand.max_target_side };
}

/**
 * `POST /canvas/tasks` — create a task and enqueue it for execution.
 *
 * Creates a task record and adds a BullMQ job for processing.
 * @param c - Hono context with validated `taskCreateSchema` body
 * @returns `201` with `{ task_id, status: "pending" }`
 */
/**
 * What a caller hands over when it has an address and no bytes.
 *
 * It declares neither type nor size, because it has neither: it never opened
 * the thing behind that address. The type comes from the source's own answer,
 * read at the edge, and the size is bounded by what the ticket signs.
 */
const ingestUrlSchema = z
  .object({
    url: userUrlSchema.optional(),
    // A file a generation template brings (inner#1345), named by its path
    // under our hosted-resources address; the address is built here.
    template_resource: z.string().min(1).max(512).optional(),
    project_id: z.string().uuid(),
    space_id: z.string().uuid(),
    // Required, unlike the browser's lane. The outcome of this one is read back
    // off the node's task list, and there is no other way to read it.
    node_id: z.string().uuid(),
  })
  .refine((body) => (body.url === undefined) !== (body.template_resource === undefined), {
    message: "Send url or template_resource, not both",
  });

/**
 * The address of a file a generation template declares.
 * @param path - The path under the hosted-resources address.
 * @returns The address.
 * @throws {ValidationError} 422 for a path no template declares.
 */
function templateResourceUrl(path: string): string {
  const declared = GENERATION_TEMPLATES.some((template) =>
    template.nodes.some((node) => node.role === "source" && node.resource === path),
  );
  if (!declared) throw new ValidationError(t("server.error.validation"));
  return voiceSampleUrl(path);
}

/**
 * `POST /canvas/ingest-url` — take an address and fetch it into storage.
 *
 * The sibling of `POST /assets/upload-ticket`, in the same order: rate, access,
 * storage, then `openUpload` for the grant and the node's row, then hand off.
 *
 * What happens after the answer is the worker's: this route stops at the
 * queue, and the address is fetched by the ingest Worker, never by us.
 * @param c - Hono context; the body names the address and where it lands.
 * @returns `201` with `{ data: { task_id } }`.
 * @throws {AppError} 403 with no access, 507 with no storage left.
 */
canvas.post(
  "/ingest-url",
  rateLimitFor("ingest-url", "user"),
  validate("json", ingestUrlSchema),
  async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    const url = body.template_resource === undefined ? (body.url as string) : templateResourceUrl(body.template_resource);
    const { taskId } = await startUrlIngest({
      url,
      projectId: body.project_id,
      spaceId: body.space_id,
      nodeId: body.node_id,
      userId: user.id,
      accountIdentity: c.get("accountIdentity"),
    });
    return c.json({ data: { task_id: taskId } }, 201);
  },
);

canvas.post(
  "/tasks",
  rateLimitFor("generate", "user"),
  validate("header", idempotencyKeyHeaderSchema),
  validate("json", taskCreateSchema),
  runOnce("generate"),
  async (c) => {
  const user = c.get("user");
  const body = c.req.valid("json");

  const rawNodeIds = body.params.node_ids;
  const nodeIds = Array.isArray(rawNodeIds)
    ? rawNodeIds.filter((x): x is string => typeof x === "string" && x.length > 0)
    : [];
  const projectId = body.project_id;
  const spaceId = body.space_id;
  const mode = body.mode;
  const targetNodeId = body.target_node_id;

  // node_ids without project_id no longer happens because project_id is
  // required in the schema, but keep the assertion as defense in depth
  // — schemas can drift, this branch should never hit at runtime.
  if (nodeIds.length > 0 && !projectId) {
    throw new ValidationError(t("server.error.validation"));
  }

  // Cross-tenant guard: never trust body.project_id. Without this,
  // any logged-in user who knows a victim project UUID can enqueue
  // a task that writes into that project's canvas node and is billed
  // to the attacker's own account. `holdRun` asks it first.
  //
  // #1580 #7 / inner#1611: the run is admitted by holding its estimate under
  // the id its task row will carry, BEFORE that row exists, so a refusal
  // leaves nothing behind. From here until the job is queued, every way out
  // releases the hold; once queued, the worker charges or releases it.
  // The run as it is priced, and asked about before anything is held.
  const estimateInput = { params: body.params, prompt: extractPromptText(body.params.prompt ?? body.params.text) };
  const { taskId, checked: { runKeys: keys, route } } = await holdRun({
    projectId,
    userId: user.id,
    accessVersion: c.get("accountIdentity").accessVersion,
    check: async () => {
      // #1675 execute gate (cross-modality): a model whose modes all need a source
      // input (image / video / audio) must not be submitted without it (e.g. Nano
      // Banana Edit needs an image; a video-edit needs a video). Reject BEFORE
      // enqueue so a doomed submission never creates a task row, burns a worker
      // slot, or leaves the user waiting for a node that can only fail — the client
      // gets an immediate 422 instead. This is NOT a billing guard: billing is
      // post-success (markCompletedAndBill), so a source-less run that reached the
      // worker would fail and never bill anyway — the gate saves the doomed attempt,
      // not the credits. Defence in depth behind the Generate panel's frontend gate;
      // the rule is the same per-mode `sourcesByMode` the frontend reads, applied
      // here to params.
      if (violatesSourceRequirementForModel(body.model, body.params)) {
        // Structured record for security monitoring: a rejection here means the
        // frontend gate was bypassed (crafted request) or drifted — worth a trace.
        logger.warn(
          { userId: user.id, projectId, model: body.model, reason: "missing_source" },
          "execute_gate_rejected",
        );
        throw new ValidationError(
          t("server.canvas.model_requires_source"),
        );
      }

      // A prompt the model takes none of with these settings (Mureka V9.5 Song
      // composing from a melody) fails at the vendor after submission; the panel
      // never sends one, so this is the Agent or a crafted request.
      if (sendsUntakenPrompt(body.model, body.params)) {
        logger.warn(
          { userId: user.id, projectId, model: body.model, reason: "prompt_not_taken" },
          "execute_gate_rejected",
        );
        throw new ValidationError(t("server.canvas.prompt_not_taken"));
      }

      // #1735 reference-count gate: a submission that over-fills a capped list
      // param (e.g. more reference images than the model's `max_items`) is rejected
      // BEFORE enqueue so the user is told, rather than the worker silently
      // truncating (`cleanParams` in handlers/model-params.ts). Same gate location as the source check.
      const countViolation = violatesReferenceCountForModel(body.model, body.params);
      if (countViolation) {
        logger.warn(
          {
            userId: user.id,
            projectId,
            model: body.model,
            reason: "too_many_references",
            field: countViolation.field,
            limit: countViolation.limit,
            actual: countViolation.actual,
          },
          "execute_gate_rejected",
        );
        throw new ValidationError(
          t("server.canvas.too_many_inputs", { limit: countViolation.limit, actual: countViolation.actual }),
        );
      }
      // A model no upstream here can serve, or a route through one it is not offered on, is refused before
      // anything is held or queued.
      const entry = body.model === undefined ? undefined : catalogEntryOf(modelCatalog.getModelCatalog(), body.model);
      // inner#1953: the keys of whoever pays for the Studio, settled once here; the task records their rows.
      const runKeys = entry === undefined ? null : await mediaRunKeys(projectId, entry.name, body.params);
      const route = runKeys === null ? body.route : runRoute(runKeys, body.route);
      const onAccount = runKeys === null ? undefined : accountKeys(runKeys.media);
      if (entry !== undefined) assertServable(entry.name, entry.display_name, route, onAccount);
      // inner#1825 text-length gate: a setting the model needs written, emptied.
      const short = violatesTextLengthForModel(body.model, body.params);
      if (short) {
        logger.warn({ userId: user.id, projectId, model: body.model, reason: "param_too_short", field: short.param }, "execute_gate_rejected");
        throw new ValidationError(t("server.canvas.param_too_short", { name: t(`canvas.generatePanel.param.${short.param}`) }));
      }
      // #1521: a run no upstream here takes (too long a text, too many lines) is refused naming the limit.
      if (entry !== undefined) {
        await assertTakesInput(entry.name, entry.display_name, estimateInput, route, { userId: user.id, projectId }, onAccount);
      }
      return { runKeys, route };
    },
    credits: ({ runKeys, route }) => creditsToHold(runKeys, projectId, user.id, () => estimateTaskCredits(body.model, estimateInput, route)),
  });

  let task: Awaited<ReturnType<typeof taskService.create>>;
  let job: Awaited<ReturnType<ReturnType<typeof tasksQueue>["add"]>>;
  let rows: OpenedTaskRow[] = [];
  try {
    // #89: storage gate, the other soft pre-check. AFTER credits, because
    // refusing for storage tells the studio's admin about it — and a request
    // that was going to be refused for credits anyway should not send anyone
    // mail about storage.
    await assertStorageAllowance(projectId, "generate");

    // The run is held, priced and served on one route: the task row and the job both carry the one the estimate used.
    const runParams = route === undefined ? body.params : { ...body.params, route };
    task = await admitGeneration(
      user.id,
      projectId,
      spaceId,
      body.task_type,
      mode,
      runParams,
      body.model,
      body.source,
      taskId,
      keys === null ? undefined : taskKeyRows(keys),
      c.get("accountIdentity").accessVersion,
    );

    // A node carries several tasks at once (#186), so an overwrite claims
    // nothing: whichever result the user keeps is decided on the node's task
    // list. The schema's `superRefine` guarantees `target_node_id` is present
    // when mode is 'overwrite'; the assertion below is defense in depth.
    if (mode === "overwrite") {
      if (!targetNodeId) {
        // Should never reach here; schema validation rejects this case.
        throw new ValidationError(
          t("server.error.validation"),
        );
      }
    }

    // One task row per node this run will write to (#186, design §4.2), opened
    // before anything is queued. The row is the only path this run's result
    // takes back to its node, so a run that cannot get one is a run that would
    // bill the user for a result nothing can deliver. An append-mode run names
    // no node: its result lands on one the browser creates, so there is no
    // corner to count in yet.
    rows = await openGenerationTasks({
      projectId,
      spaceId,
      nodeIds: targetNodeId ? [targetNodeId] : [],
      startedByUserId: user.id,
      taskId: task.id,
      // What the list shows for this row. The model names it when there is
      // one; the rest name what they are.
      action: "generate",
      label: body.model ?? body.task_type,
    });

    // Per spec §4.2: the worker reads targetNodeIds to settle each node's task
    // row and writes the result back into `project-{projectId}/canvas-{spaceId}`
    // (v10 multi-doc). The job payload carries spaceId so the worker can
    // compute the canvas-{spaceId} doc name without reloading the task row.
    job = await tasksQueue().add(
      "execute-task",
      {
        taskId: task.id,
        userId: user.id,
        // The requesting browser's choice; the worker has no cookie (inner#1442 §4.4.5).
        analyticsConsent: currentConsent(),
        projectId,
        spaceId,
        taskType: body.task_type,
        model: body.model,
        params: runParams,
        source: body.source,
        targetNodeIds: targetNodeId ? [targetNodeId] : [],
        mode,
      },
      defaultJobOpts(),
    );
  } catch (err) {
    // The hold, the task row and any node row opened end here together, as
    // every other rowed entry ends them (inner#1968, design 3.10 L5).
    await settleUnqueuedRun(taskId, projectId, "internal", () => failOpenedTasks(projectId, spaceId, rows, "internal"), "canvas_task");
    throw err;
  }

  await taskService.setJobId(task.id, job.id ?? "");

  return c.json({ data: { task_id: task.id, status: "pending" } }, 201);
});

/**
 * `POST /canvas/runs` — run a proposal card's placed group (inner#2193, design 4.5).
 *
 * Every step's task row and node row are written at once; the steps that take no other step's result are admitted
 * as `POST /canvas/tasks` admits a run, and the rest wait for theirs. A refused step ends on its node with its cause
 * and the request still succeeds: the steps after it end with `upstream_failed`. One press runs once
 * (`Idempotency-Key`); a new press is a new run.
 * @param c - Hono context with a validated `canvasRunCreateSchema` body.
 * @returns `201` with `{ data: { steps: [{ node_id, task_id }] } }`.
 * @throws {AppError} 404 with no role on the Project, 403 below editor.
 */
canvas.post(
  "/runs",
  rateLimitFor("generate", "user"),
  validate("header", idempotencyKeyHeaderSchema),
  validate("json", canvasRunCreateSchema),
  runOnce("generate"),
  async (c) => {
    const user = c.get("user");
    const run = c.req.valid("json");
    const started = await runStepService.startRun({ userId: user.id, accessVersion: c.get("accountIdentity").accessVersion, run });
    for (const { taskId, refusal } of started.refused) {
      if (refusal.reason === "internal") logger.error({ err: refusal.cause, userId: user.id, projectId: run.project_id, taskId }, "run_step_admission_failed");
      else logger.warn({ userId: user.id, projectId: run.project_id, taskId, reason: refusal.reason }, "execute_gate_rejected");
    }
    for (const err of started.failures) logger.error({ err, userId: user.id, projectId: run.project_id }, "run_step_publish_failed");
    return c.json({ data: { steps: started.steps } }, 201);
  },
);

/**
 * `POST /canvas/paste` — a paste or duplicate counts as an upload (inner#1349).
 *
 * Registers every resource the copy names in the project's Studio, writes each
 * copy's history, and answers which address each old one became and what the
 * Studio's ledger holds for each.
 * @param c - Hono context with validated `canvasPasteSchema` body.
 * @returns `200` with `{ data: { map, media } }`.
 * @throws {AppError} 404 with no role on the project, 403 below editor, 507 with no storage left.
 */
canvas.post(
  "/paste",
  rateLimitFor("canvas-paste", "user"),
  acceptTransferBody("canvas_paste"),
  validate("json", canvasPasteSchema),
  async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    await projectService.assertAccess(body.project_id, user.id, "editor");
    const answer = await pasteAssetsService.pasteAssets({
      projectId: body.project_id,
      userId: user.id,
      urls: body.urls,
      pairs: body.pairs,
      history: body.history,
    });
    return c.json({ data: answer }, 200);
  },
);

/**
 * `POST /canvas/node-history/snapshot` — keep a copy of what a node holds.
 *
 * A text node's words live in the canvas document, where the next edit
 * replaces them, and the server never reads that document. So the browser is
 * the only writer of this row, and this is its one way in.
 * @param c - Hono context with validated `nodeHistorySnapshotSchema` body.
 * @returns `201` with `{ id }`.
 */
canvas.post(
  "/node-history/snapshot",
  rateLimitFor("node-history-snapshot", "user"),
  acceptTransferBody("node_history_snapshot"),
  validate("json", nodeHistorySnapshotSchema),
  async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");

    // Cross-tenant guard — see /canvas/tasks rationale. A snapshot writes a
    // row against this project, so it asks what every write to one asks.
    await projectService.assertAccess(body.project_id, user.id, "editor");

    const entry = await nodeHistoryService.recordSnapshot({
      projectId: body.project_id,
      nodeId: body.node_id,
      userId: user.id,
      content: body.text,
    });
    return c.json({ data: { id: entry.id } }, 201);
  },
);

/**
 * Open one reading of a node's media into the text node the browser built:
 * the task, its row on that node, the credit gate and the job.
 *
 * Understanding and transcription (inner#856) are the same reading on the
 * worker; they differ in the row's action, which names the press on the
 * node, and in what the params ask.
 * @param userId - Who pressed.
 * @param body - The press, as either route validated it.
 * @param action - What the row on the node names this run as.
 * @param reading - What this reading asks, beside the media it reads.
 * @param accessVersion - The original authenticated access epoch.
 * @returns The task and what became of it: queued, or refused on its row.
 * @throws {AppError} The refusal itself, when no row was opened to carry it.
 */
async function startReading(
  userId: string,
  body: Omit<UnderstandInput, "prompt" | "source_type"> & { source_type: string },
  action: "understand" | "transcribe",
  reading: Record<string, unknown>,
  accessVersion: number,
): Promise<{ taskId: string; status: Awaited<ReturnType<typeof startRowedRun>> }> {
  // A reading runs on one model, pinned (user 2026-09-19). Naming it here is
  // what puts it on the row the user sees, in the history row this run
  // writes, and against the charge — the three places every other modality
  // names the model it ran on.
  const model = UNDERSTAND_PINS.model;

  // Cross-tenant guard — see /canvas/tasks rationale.
  await projectService.assertAccess(body.project_id, userId, "editor");
  // inner#1953: a reading runs on the OpenRouter key of whoever pays for the Studio when there is one, settled here.
  const keys = await resolveKeys({ projectId: body.project_id }, { kind: "llm" });
  // A deployment with no understanding upstream refuses before the row opens, saying what it is missing.
  assertLlmServable(model, "understand", undefined, accountKeys(keys));

  const params: Record<string, unknown> = {
    source_type: body.source_type,
    source_url: body.source_url,
    // What the ledger judged off the landed bytes, which is what the node
    // carries and what the browser's format gate judged by.
    source_mime_type: body.source_mime_type,
    // Carried between the two ends that know about it: the browser, which is
    // where the user's language is set, and the run, which names that
    // language to the model. Nothing here reads it.
    user_locale: body.user_locale ?? body.reader_locale,
    // Under the pre-#1378 name too, for a worker of the previous release
    // still running while a deploy rolls out. Carries the old name until
    // inner#2130 removes it, in the release that also runs the rename migration
    // again.
    reader_locale: body.user_locale ?? body.reader_locale,
    ...reading,
  };

  const taskId = randomUUID();
  // Understand tasks transcribe / analyze a media URL into a result node;
  // they always produce a new node ('append'), no overwrite semantics.
  // Its estimate is held before its task row is written, so a refusal by
  // credits or a spend limit leaves nothing on the node (inner#1968).
  const task = await holdRowedRun({
    taskId,
    projectId: body.project_id,
    userId,
    accessVersion,
    // What the payer's own key pays for is not held (inner#1953).
    credits: () => (keys.keyId === null ? estimateTaskCredits(model, { params }) : Promise.resolve(null)),
    create: () => admitGeneration(
      userId,
      body.project_id,
      body.space_id,
      "understand",
      "append",
      params,
      model,
      // The column every lane names itself in. Left unsaid it falls to the
      // column's own default, which predates this vocabulary — these rows
      // would then be the only ones it cannot account for.
      "understand",
      taskId,
      { keyId: null, llmKeyId: keys.keyId },
      accessVersion,
    ),
  });

  const status = await startRowedRun({
    taskId: task.id,
    projectId: body.project_id,
    spaceId: body.space_id,
    nodeIds: body.node_ids,
    userId,
    action,
    label: model,
    enqueue: () =>
      tasksQueue().add(
        "execute-task",
        {
          taskId: task.id,
          userId,
          // The requesting browser's choice; the worker has no cookie (inner#1442 §4.4.5).
          analyticsConsent: currentConsent(),
          projectId: body.project_id,
          spaceId: body.space_id,
          taskType: "understand",
          model,
          params,
          // What the activity feed labels this row by. The payload's own
          // vocabulary (`project-activity.ts`) has a word for this lane, and
          // it is the only thing telling a reading apart from a generation in
          // the feed.
          source: "understand",
          targetNodeIds: body.node_ids,
          mode: "append" as const,
        },
        defaultJobOpts(),
      ),
    logTag: action,
  });
  return { taskId: task.id, status };
}

/**
 * `POST /canvas/understand` — create an understand task.
 *
 * Convenience endpoint that wraps the task creation flow with
 * `task_type="understand"`.
 * @param c - Hono context with validated `understandSchema` body
 * @returns `201` with `{ task_id, status }` — `"pending"` once the job is
 * queued, `"failed"` when the run was refused after its node's row opened
 * (the row holds the cause, so the answer says so rather than raising).
 * @throws {AppError} The refusal itself, when no row was opened to carry it —
 * the rejection is then the only way the cause can travel.
 */
canvas.post(
  "/understand",
  rateLimitFor("understand", "user"),
  validate("header", idempotencyKeyHeaderSchema),
  validate("json", understandSchema),
  runOnce("understand"),
  async (c) => {
    const body = c.req.valid("json");
    const { taskId, status } = await startReading(c.get("user").id, body, "understand", {
      prompt: body.prompt,
    }, c.get("accountIdentity").accessVersion);
    return c.json({ data: { task_id: taskId, status } }, 201);
  },
);

/**
 * `POST /canvas/transcribe` — create a transcription task (inner#856).
 *
 * A reading with the fixed transcription question and the panel's filler
 * switch; its row on the node is named a transcription.
 * @param c - Hono context with validated `transcribeSchema` body
 * @returns `201` with `{ task_id, status }`, as `/canvas/understand` answers.
 * @throws {AppError} The refusal itself, when no row was opened to carry it.
 */
canvas.post(
  "/transcribe",
  rateLimitFor("transcribe", "user"),
  validate("header", idempotencyKeyHeaderSchema),
  validate("json", transcribeSchema),
  runOnce("transcribe"),
  async (c) => {
    const body = c.req.valid("json");
    const { taskId, status } = await startReading(c.get("user").id, body, "transcribe", {
      reading: "transcribe",
      keep_fillers: body.keep_fillers,
    }, c.get("accountIdentity").accessVersion);
    return c.json({ data: { task_id: taskId, status } }, 201);
  },
);

/**
 * `GET /canvas/tasks` — list tasks for the current user.
 * @param c - Hono context with optional pagination query params
 * @returns Paginated array of task entities
 */
canvas.get("/tasks", validate("query", paginationSchema), async (c) => {
  const user = c.get("user");
  const { limit, offset } = c.req.valid("query");
  const tasks = await taskService.list(user.id, limit, offset);
  return c.json({ data: tasks });
});

/**
 * `GET /canvas/nodes/:nodeId/history` — list a node's content history.
 *
 * Returns AIGC generation results (success + failed), user uploads, and
 * the copies a user asked to keep, ordered by most recent first. Used by
 * the frontend to show version history and support restore.
 * @param c - Hono context, requires `project_id` query param
 * @returns `{ data: { entries: NodeHistoryEntity[], total: number } }`
 */
const nodeHistoryQuerySchema = z.object({
  project_id: z.string().uuid(),
  limit: z.coerce.number().int().positive().max(100).default(20),
  offset: z.coerce.number().int().nonnegative().default(0),
  status: z.enum(["success", "failed"]).optional(),
});

canvas.get(
  "/nodes/:nodeId/history",
  validate("param", z.object({ nodeId: z.string().uuid() })),
  validate("query", nodeHistoryQuerySchema),
  async (c) => {
    const user = c.get("user");
    // nodeId is a canvas node UUID (node_history.node_id is uuid) — validated
    // here so a malformed id is a 422, not a uuid-cast 500 inside the query.
    const { nodeId } = c.req.valid("param");
    const { project_id, limit, offset, status } = c.req.valid("query");

    // Cross-tenant guard — node history includes every old version
    // of every AIGC / upload for the node, including failed-run
    // error messages. Without this check any logged-in user could
    // enumerate a victim project's history by guessing UUIDs.
    // History is a read; view-or-above is enough.
    await projectService.assertAccess(project_id, user.id, "viewer");

    const result = await nodeHistoryService.listByNode(project_id, nodeId, {
      limit,
      offset,
      status,
    });

    // Envelope: entries + total nested under `data` so the frontend reads it
    // with the single `apiGet` `{ data: T }` unwrap (#1619) — the endpoint is
    // greenfield, so this aligns it with the rest of the list endpoints.
    return c.json({ data: { entries: result.entries, total: result.total } });
  },
);

/**
 * `GET /canvas/nodes/:nodeId/tasks` — the rows behind a node's task counts.
 *
 * The canvas document carries only the counts (#186 design §3.3); the detail
 * comes from here, and only when the user opens the panel. Same cross-tenant
 * guard as the history endpoint above: the rows name who started each task
 * and why one failed.
 *
 * Opening the list also republishes the node's counts (design §4.6.7). The
 * counts on the node and the rows in this table are not kept in lock
 * step — a dropped `node-task:counts` leaves the node showing a number the
 * table no longer holds, and a node that still reads as running cannot be
 * deleted. This is the way back: the user who noticed asks for the truth,
 * and everyone's node follows. The space rides in the query because a
 * document is what the counts are published to, and a node with no rows left
 * still has one.
 * @param c - Hono context; `project_id` and `space_id` in the query, node id
 *   in the path.
 * @returns `{ data: { tasks: NodeTaskRow[] } }`, newest first.
 */
canvas.get(
  "/nodes/:nodeId/tasks",
  validate("param", z.object({ nodeId: z.string().uuid() })),
  validate(
    "query",
    z.object({
      project_id: z.string().uuid(),
      space_id: z.string().uuid(),
    }),
  ),
  async (c) => {
    const user = c.get("user");
    const { nodeId } = c.req.valid("param");
    const { project_id, space_id } = c.req.valid("query");

    await projectService.assertAccess(project_id, user.id, "viewer");

    const { tasks, counts } = await nodeTaskService.harvestAndList({
      projectId: project_id,
      nodeId,
    });

    await publishCountsQuietly(
      canvasSpaceDocName(project_id, space_id),
      nodeId,
      counts,
    );

    return c.json({ data: { tasks } });
  },
);

/**
 * `DELETE /canvas/node-tasks/:taskId` — the user is done with one record.
 *
 * One endpoint for both buttons the list shows. "Finish" and "Clear" are the
 * same request; which one it was is decided by the state the row is already
 * in, and a row still running is neither — the service answers 409.
 *
 * The query carries the caller's own node so the counts can still be
 * recomputed when this table does not hold the row: the user is acting on a
 * projection the server cannot see, and "clear this" means clear it (design
 * §7.4). That case is logged and answered 200, not refused.
 * @param c - Hono context; task id in the path, the caller's project, space
 *   and node in the query.
 * @returns `{ data: { removed: boolean, counts: NodeTaskCounts } }`
 * @throws {AppError} 403 when the caller may not write the project the row
 *   belongs to; 409 when the task has not settled yet.
 */
canvas.delete(
  "/node-tasks/:taskId",
  validate("param", z.object({ taskId: z.string().uuid() })),
  validate(
    "query",
    z.object({
      project_id: z.string().uuid(),
      space_id: z.string().uuid(),
      node_id: z.string().uuid(),
    }),
  ),
  async (c) => {
    const user = c.get("user");
    const { taskId } = c.req.valid("param");
    const { project_id, space_id, node_id } = c.req.valid("query");

    const row = await nodeTaskService.findById(taskId);
    // A 3D Space's own row is cleared through that Space's list.
    if (row !== null && row.nodeId === null) {
      throw new NotFoundError(t("server.error.not_found"));
    }

    // Cross-tenant guard. The path holds a task id and nothing else, so the
    // project to check against is read from the row — never from the query,
    // which the caller controls. With no row there is nothing to read and
    // the caller's own project is all there is; they still have to prove
    // they may write it.
    const projectId = row?.projectId ?? project_id;
    const spaceId = row?.spaceId ?? space_id;
    const nodeId = row?.nodeId ?? node_id;
    await projectService.assertAccess(projectId, user.id, "editor");

    const result = await nodeTaskService.dismiss({
      taskId,
      projectId,
      nodeId,
    });

    if (row === null) {
      logger.warn(
        { taskId, projectId, nodeId, userId: user.id },
        "node_task dismiss: no such row, recounting anyway",
      );
    }

    await publishCountsQuietly(
      canvasSpaceDocName(projectId, spaceId),
      nodeId,
      result.counts,
    );

    return c.json({ data: result });
  },
);

/**
 * `POST /canvas/tasks/:taskId/cancel` — cancel a task that waits for a free
 * running slot and has not started (inner#1968, design 3.9). The id is the
 * task's, or that of one of its rows in a node or 3D task list.
 *
 * Who may cancel is who may clear the task's row: a project editor, the
 * project read from the task row. The task and its credit hold end in one
 * commit under its person's running-slot lock; its rows on the
 * canvas end failed with the reason `cancelled`, and their counts go out.
 * @param c - Hono context; the task id in the path.
 * @returns `{ data: { cancelled: true, counts } }`; `counts` is the node's whose row was named, null when the task's
 *   own id was named or for a 3D Space's own row.
 * @throws {NotFoundError} When there is no such task in a project.
 * @throws {AppError} 403 when the caller may not write that project.
 * @throws {ConflictError} When the task has started or ended already.
 */
canvas.post(
  "/tasks/:taskId/cancel",
  validate("param", z.object({ taskId: z.string().uuid() })),
  async (c) => {
    const user = c.get("user");
    const { taskId: named } = c.req.valid("param");
    // The task lists name their rows, so a row of the node task list stands
    // for the task it runs as (inner#1968).
    const direct = await taskService.getByIdInternal(named);
    const namedRow = direct === null ? await nodeTaskService.findById(named) : null;
    const rowTaskId = namedRow?.taskId ?? null;
    const task = direct ?? (rowTaskId === null ? null : await taskService.getByIdInternal(rowTaskId));
    if (task === null || task.projectId === null) throw new NotFoundError(t("server.error.not_found"));
    const taskId = task.id;
    await projectService.assertAccess(task.projectId, user.id, "editor");
    const result = await runningSlotService.cancelQueued(taskId);
    for (const err of result.publishFailures) logger.error({ err, taskId }, "running_slot_publish_failed");
    if (!result.cancelled) throw new ConflictError(t("canvas.task.alreadyStarted"));
    logger.info({ taskId, projectId: task.projectId, userId: user.id }, "queued_task_cancelled");
    // One run can fill several nodes; the list that asked shows the named row's node.
    const nodeId = namedRow?.nodeId ?? null;
    return c.json({ data: { cancelled: true, counts: nodeId === null ? null : (result.counts.get(nodeId) ?? null) } });
  },
);

/**
 * Take the one upload failure only the browser witnessed (#237).
 *
 * Every finish the server queued settles the task row in its job, so those
 * failures need nothing from the browser. Bytes that never reached
 * the edge are the exception — the finish needs an upload id
 * that only a completed transfer hands back, so it was never asked for and
 * nothing here was ever told. Without this the row runs to its budget and is
 * harvested as expired, which says the wrong thing about what happened.
 *
 * The report is held to one reason on one kind of row. Every other cause in
 * the vocabulary is something only the edge, this server or a worker can know,
 * and a generation row carries a job and money a page knows nothing about.
 * Which project to check is read off the row, never the request: the path
 * carries an id the caller supplied, which proves nothing.
 */
canvas.post(
  "/node-tasks/:taskId/failure",
  validate("param", z.object({ taskId: z.string().uuid() })),
  validate("json", z.object({ reason: z.literal("aborted") })),
  async (c) => {
    const user = c.get("user");
    const { taskId } = c.req.valid("param");
    const { reason } = c.req.valid("json");

    const row = await nodeTaskService.findById(taskId);
    // One answer for both, so the id says nothing back about what it named.
    if (row === null || row.kind !== "upload" || row.nodeId === null) {
      throw new NotFoundError(t("server.error.not_found"));
    }
    await projectService.assertAccess(row.projectId, user.id, "editor");

    const result = await nodeTaskService.settle({
      taskId,
      outcome: "failed",
      errorMessage: reason,
    });

    logger.info(
      {
        taskId,
        projectId: row.projectId,
        nodeId: row.nodeId,
        userId: user.id,
        applied: result.applied,
      },
      result.applied
        ? "upload_transfer_failed"
        : "upload_transfer_failed_late",
    );

    await publishCountsQuietly(
      canvasSpaceDocName(row.projectId, row.spaceId),
      row.nodeId,
      result.counts,
    );

    return c.json({ data: { counts: result.counts } });
  },
);

export { canvas as canvasRoute };
