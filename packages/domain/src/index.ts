// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * `@breatic/domain` — AIGC business kernel shared by server + worker.
 *
 * Holds the business logic both server and worker need but collab never
 * touches: the credit "spend" side (credit + `markCompletedAndBill`
 * recording a task's charge request with its completion) / tasks / node history / agent (model · tools) /
 * model-catalog.
 *
 * Dependency direction `shared ← core ← domain ← {server, worker}`:
 * domain may only import `@breatic/core` + `@breatic/shared`, never any
 * application package (`@server` / `@worker` / `@collab` / `@web`), and
 * collab never depends on domain. Both directions are enforced by CI
 * guards. See `AGENTS.md#backend-package-boundaries` + docs/ARCHITECTURE.md for the
 * package-placement decision tree and the three-layer boundary.
 */

// ── Credit (the "spend" side: deduction + balance + ledger) ──────
// The lot-based engine (#11): the only writer of a lot's lifecycle, its
// designation, and what is left on it.
export * as creditSourceRepo from "@domain/credit/creditSource.repo.js";
export * as creditLotService from "@domain/credit/creditLot.service.js";
export * as creditLotInvalidationService from "@domain/credit/creditLotInvalidation.service.js";
export * as creditLotRepo from "@domain/credit/creditLot.repo.js";
export { activityOf, CHARGE_DESCRIPTIONS, taskChargeDescription, textToolChargeDescription } from "@domain/credit/charge-activity.js";
export { modelDisplayName } from "@domain/credit/model-display-name.js";
export { shortfallLine, type ShortfallLine } from "@domain/credit/shortfall-line.js";
export * as creditHoldService from "@domain/credit/creditHold.service.js";
export * as runHoldService from "@domain/credit/run-hold.service.js";
export * as spendLimitRepo from "@domain/credit/spendLimit.repo.js";
export { sumCreditsByOperationKeys } from "@domain/credit/agentUsage.repo.js";
export * as webAnimationSourceRepo from "@domain/timeline/web-animation-source.repo.js";
export * as timelineExecutionRepo from "@domain/timeline/timeline-execution.repo.js";
export * as generationAdmissionControl from "@domain/admission/generation-admission-control.js";
export type { GenerationAdmissionCounts, GenerationAdmissionStatus, ResumeWithReads } from "@domain/admission/generation-admission-control.js";
export * as webAnimationGrantRepo from "@domain/timeline/web-animation-grants.repo.js";
export type { TimelineExecutionEvent, TimelineExecutionTransition } from "@domain/timeline/timeline-execution.repo.js";
export {
  TIMELINE_QUEUE,
  addTimelineExecutionJob,
  type TimelineExecutionJobData,
} from "@domain/timeline/timeline-queue.js";
export { timelineOperationKey } from "@domain/timeline/operation-key.js";
export { cancelWebAnimationJob } from "@domain/timeline/web-animation-cancel.js";
export { sendWebAnimationJobCall } from "@domain/timeline/web-animation-ask.js";
export { SMALLEST_CREDIT, toChargeCredits } from "@domain/credit/credit-math.js";
export {
  containerCostUsd,
  deploymentCloud,
  type ContainerPrices,
  type ContainerSize,
} from "@domain/credit/container-cost.js";
export {
  createUsageRecorder,
  type AwaitedLookup,
  type RecordedOperation,
  type UsageRecorder,
  type UsageRow,
  type UsageFeature,
  type UsageSource,
} from "@domain/credit/usage-recorder.js";
export { usageContextFor } from "@domain/agent/tools/usage-context.js";
export { creditsForUsd } from "@domain/credit/usage-cost.js";
export { agentModelIds } from "@domain/credit/priced-models.js";
export {
  USAGE_LOOKUP_QUEUE,
  handOffLookups,
  type UsageLookupJob,
} from "@domain/credit/generation-lookup.js";
export { watchModelCalls, type ModelCallEnd, type ModelCallWatch } from "@domain/credit/model-call-watch.js";
export type { LotContext, PayerLedgerRow } from "@domain/credit/creditLot.repo.js";

// ── Studio auth (loadStudioRole + studio_members repo; server+worker) ──
export * as studioAuthService from "@domain/auth/studioAuth.service.js";
export * as studioMembersRepo from "@domain/auth/studioMembers.repo.js";

// ── Task (+ markCompletedAndBill: completion and charge request in one commit) ─
export * as taskService from "@domain/task/task.service.js";
export * as taskRepo from "@domain/task/task.repo.js";
export * as miniToolAnalysisService from "@domain/mini-tool/analysis.service.js";
export { readMiniToolExecutionPlan, type MiniToolExecutionPlan } from "@domain/mini-tool/execution-plan.service.js";
export {
  acceptMiniToolExecution,
  quoteMiniToolExecution,
  type AcceptedMiniToolExecution,
  type MiniToolExecutionAdmission,
  type MiniToolExecutionTaskParams,
  type LipSyncExecution,
  type TransitionsExecution,
  type MiniToolModelKeys,
  type MiniToolGlContainerPolicy,
  shareSeconds,
} from "@domain/mini-tool/execution-admission.service.js";
export { presentsTransparent, readPresentation, selectedToolInput } from "@domain/mini-tool/selected-tool-input.js";
export * as miniToolSceneAnalysis from "@domain/mini-tool/scene-analysis.js";
export * as miniToolPeopleAnalysis from "@domain/mini-tool/people-analysis.js";
export type { MiniToolDisplayPeople, MiniToolPeopleAnalysisResult, MiniToolRegisteredAnalysisJob } from "@domain/mini-tool/people-analysis.js";
export type { LipSyncPerson, LipSyncPersonStep, LipSyncSharedStep } from "@domain/mini-tool/lipsync-admission.js";
export { gridFrameCovering, transitionSourceWindow, type TransitionClipPlace } from "@domain/mini-tool/transition-source-window.js";
export { recordMiniToolConsumption, confirmMiniToolConsumption } from "@domain/mini-tool/consumption.service.js";
export { openMiniToolConsumption, completeMiniToolConsumptionSet } from "@domain/mini-tool/consumption-producer.service.js";
export { openMiniToolPlanJob, type OpenMiniToolPlanJobInput, type OpenMiniToolPlanJobResult } from "@domain/mini-tool/planned-job.service.js";
export { claimMiniToolSettlement, deferMiniToolSettlement, listDueMiniToolSettlements, waitingMiniToolSettlement, wakeMiniToolSettlement, type ClaimedMiniToolSettlement, type WokenMiniToolSettlement } from "@domain/mini-tool/settlement-lookup.service.js";
export { settleMiniToolCharge, type MiniToolChargeResult } from "@domain/mini-tool/settlement.service.js";
export { runMiniToolSettlement, type MiniToolSettlementRunResult, type MiniToolSettlementLookup } from "@domain/mini-tool/settlement-runner.service.js";
export {
  miniToolConsumptionRecordSchema,
  miniToolSettlementSchema,
  miniToolSettlementClaimSchema,
  recordMiniToolConsumptionInputSchema,
  openMiniToolConsumptionInputSchema,
  type MiniToolConsumptionRecord,
  type MiniToolContainerPricing,
  type MiniToolSettlement,
  type MiniToolSettlementClaim,
  type RecordMiniToolConsumptionInput,
  type OpenMiniToolConsumptionInput,
  type MiniToolSettlementCursor,
  type DueMiniToolSettlement,
  type DueMiniToolSettlementPage,
  miniToolConsumptionLookupSchema,
  type MiniToolConsumptionLookup,
  type MiniToolConsumptionLookupInput,
} from "@domain/mini-tool/consumption.types.js";
export {
  miniToolAnalysisRequestSchema,
  miniToolFrozenAnalysisSchema,
  type MiniToolAnalysisRequest,
  type MiniToolFrozenAnalysis,
  type MiniToolAnalysisTaskParams,
  type MiniToolAnalysisJob,
  type AcceptedMiniToolAnalysis,
} from "@domain/mini-tool/analysis.service.js";
export * as runningSlotService from "@domain/task/running-slot.service.js";
export * as runStepService from "@domain/task/run-step.service.js";
export { admitGenerationRequest, recordJobId } from "@domain/task/generation-admission.service.js";
export { draftEstimateOf, draftRefOf, RESULT_STEP, storedClipSeconds, type DraftEstimate } from "@domain/task/draft.js";
export { reportRefusal } from "@domain/task/admission-refusal.js";
export { admitGeneration } from "@domain/task/admit-generation.js";
export {
  RowOpenFailed,
  failOpenedRows,
  openGenerationRows,
  settleUnqueuedRun,
  type OpenedTaskRow,
} from "@domain/task/generation-rows.js";
export { RUN_STEP_JOB, tasksQueue } from "@domain/task/tasks-queue.js";
export { creditsToHold, mediaRunKeys } from "@domain/provider/media-run-keys.js";
export { inputRefusalError, unservableError } from "@domain/model-catalog/run-refusals.js";
export {
  INSUFFICIENT_STORAGE,
  accountStorageUsage,
  storageFullError,
  storageLimitReached,
  studioStorageFull,
  type StorageWritePurpose,
} from "@domain/asset/storage-full.js";
export { buildStorageQuotaExceededMail, reportStorageFull } from "@domain/asset/storage-full-notice.js";
export { failureLines, type LogLine } from "@domain/log-line.js";
export * as upstreamStepRepo from "@domain/task/upstreamStep.repo.js";
export * as upstreamCloneRepo from "@domain/task/upstreamClone.repo.js";

// ── Node history (per-node content timeline, append-only) ────────
export * as nodeHistoryService from "@domain/node-history/node-history.service.js";
export * as nodeHistoryRepo from "@domain/node-history/node-history.repo.js";

// ── Asset (physical asset registry: within-studio dedup + attribution + usage) ──
export * as assetService from "@domain/asset/asset.service.js";
export type { InstanceRun } from "@domain/asset/asset.service.js";
export * as assetRepo from "@domain/asset/asset.repo.js";
export * as uploadGrantRepo from "@domain/asset/upload-grant.repo.js";
export { materialFacts, type MaterialFacts, type MaterialTable } from "@domain/asset/material-facts.js";
export * as uploadGrantService from "@domain/asset/upload-grant.service.js";
export { createBusinessProjectMediaBackfillSources } from "@domain/asset/project-media-backfill.service.js";
export * as uploadStatusService from "@domain/asset/upload-status.service.js";
export * as uploadFinishService from "@domain/asset/upload-finish.service.js";
export { measuredFromMessage } from "@domain/asset/measured-message.js";
export {
  UPLOAD_FINISH_QUEUE,
  settleMeasuredUpload,
  type MeasuredUpload,
  type UploadFinishJob,
  type UploadFinishResult,
  type UploadFinishRun,
} from "@domain/asset/upload-finish.service.js";
export * as uploadTicketService from "@domain/asset/upload-ticket.service.js";
export * as backendUploadService from "@domain/asset/backend-upload.service.js";
export { UploadOpenFailed } from "@domain/asset/upload-open-failure.js";
export { openContainerOutputs } from "@domain/asset/container-outputs.service.js";
export {
  aigcOutputState,
  openAigcOutputs,
  startAigcOutputFetch,
  startAigcOutputUpload,
  startDerivedOutputFetch,
  type AigcOutputKind,
  type AigcOutputState,
  type AigcOutputStore,
  type DerivedOutputStore,
} from "@domain/asset/aigc-outputs.service.js";
export * as mediaReadService from "@domain/asset/media-read.service.js";
export { applyMediaRead } from "@domain/asset/media-read-fill.service.js";
export * as videoPresentationService from "@domain/asset/video-presentation.service.js";
export { VIDEO_PRESENTATION_QUEUE, VideoPresentationSourceChanged, type VideoPresentationJob } from "@domain/asset/video-presentation.service.js";
export { extFromUrl, labelForUrl, userUrlSchema, safeExt } from "@domain/asset/source-url.js";
export { isUserLinkFault, TYPE_UNKNOWN, urlIngestFailureLevel } from "@domain/asset/user-source.js";
export type { StoredAsset } from "@domain/asset/backend-upload.service.js";
export type {
  UploadGrant,
  SceneLookTarget,
  SpaceUploadTarget,
  FinalizeClaim,
  FinalizeRefusal,
  UploadLanding,
} from "@domain/asset/upload-grant.repo.js";
export * as uploadLandingService from "@domain/asset/upload-landing.service.js";

// ── Agent (AIGC execution kernel: model / tools / prompt extraction) ──
export { generateTextRetry, streamTextRetry } from "@domain/agent/model-call.js";
export {
  buildToolSet,
  BASELINE_TOOLS,
  TOOL_MAP,
  ASK_USER,
  AWAITS_USER,
  REQUEST_SPACE_CONTENT,
  PROPOSE_CANVAS_ACTION,
  LIST_GENERATION_MODELS,
  GET_CANVAS_CAPABILITIES,
  GET_GENERATION_TEMPLATE,
  GET_MODEL_USAGE,
  GET_PRODUCT_GUIDE,
  GET_SKILL,
  PROPOSE_DOCUMENT_EDIT,
  PROPOSE_SCENE_GENERATION,
  SAVE_IMAGE,
  UNDERSTAND_MEDIA,
  RECORD_TOOL_NAMES,
  MEMORY_TOOL_NAMES,
} from "@domain/agent/tools/index.js";
export { STOPPED_BY_USER } from "@domain/agent/tools/failure.js";
export { SaveRefused, type SavedMaterial, type SaveToStorage } from "@domain/agent/tools/save-image.js";
export { makeWebTools, publisherOf } from "@domain/agent/tools/web-tools.js";
export {
  ReadPagesRefused,
  renderFetchForModel,
  type ReadPages,
  type FetchStatus,
  type FetchedPage,
  type FetchSource,
  type FetchAnswer,
} from "@domain/agent/tools/web-fetch.js";
export { WEB_FETCH } from "@domain/agent/tools/tool-names.js";
export { MAX_TURN_INDEX, RecordsRefused } from "@domain/agent/tools/project-records.js";
export type {
  ProjectRecords,
  RecordsRefusalKind,
  ConversationSummary,
  ConversationListPage,
  MessageHit,
  MessageHitPage,
  StoredMessage,
  ConversationTurns,
  NodeTaskRecord,
  NodeRecords,
  ActivityPage,
} from "@domain/agent/tools/project-records.js";
export { MemoryRefused, countCharacters, memoryContent, memoryTitle } from "@domain/agent/memory-entries.js";
export type {
  AgentMemory,
  MemoryEntry,
  MemoryOrigin,
  MemoryRefusalKind,
  MemoryScope,
  MemorySearchPage,
} from "@domain/agent/memory-entries.js";
export { buildAgentConfig, instructionsForAgentMemory } from "@domain/agent/agent-config.js";
export {
  createAgentPicturePreparer,
  type AgentPictureSource,
  type AgentPictureSourceAsset,
  type AgentPictureFacts,
  type AgentPictureUnavailable,
  type PreparedAgentPicture,
  type PrepareAgentPictures,
  type ToolPictureContext,
  type AgentPicturePreparation,
} from "@domain/agent/prepare-agent-pictures.js";
export { pictureMiddleware } from "@domain/agent/picture-middleware.js";
export {
  projectAgentRequest,
  expandAgentPictures,
  agentPictureOutputOf,
  AGENT_PICTURE_PROJECTION_VERSION,
  AGENT_TOOL_PICTURE_MARKER,
  agentPictureLabelFor,
  type AgentPicture,
  type AgentPicturePolicy,
  type AgentGenerationStep,
  type AgentPictureOutput,
  type AgentRequestProjection,
  type ProjectedAgentRequest,
} from "@domain/agent/project-agent-request.js";
export { cutText, messageText } from "@domain/agent/tools/conversation-text.js";
export { instructionsText } from "@domain/agent/instructions.js";
export { finalizeTurn } from "@domain/agent/turn-finalizer.js";
export type { TurnSteps, TurnStepFailure } from "@domain/agent/turn-finalizer.js";
export type { AgentConfigRequest, ResolvedAgentConfig } from "@domain/agent/agent-config.js";
export type { Instructions } from "@domain/agent/instructions.js";

// ── Model catalog (incl. per-call credit cost: cost_per_call) ────
export * as modelCatalog from "@domain/model-catalog/model-catalog.js";
export { estimateModelCredits, estimateTaskCredits, inputRefusalFor, llmServability, sendsUntakenPrompt, servability, violatesSourceRequirementForModel, violatesReferenceCountForModel, violatesTextLengthForModel, MIN_TASK_CREDIT_COST, getFullModelConfig, type Servability } from "@domain/model-catalog/model-catalog.js";
export type { ReferenceCountViolation } from "@domain/model-catalog/reference-count.js";
export { sourceFactsOf } from "@domain/model-catalog/source-facts.js";
export type { FullModalityConfig, FullModelEntry, FullParamSpec } from "@domain/model-catalog/model-catalog.js";
// Which upstream a model runs on in this deployment. One rule, two callers:
// the worker sends the generation, the voice endpoint lists voices in that
// same upstream's value domain.

// The voices a tts model offers, in one shape whichever vendor answers.
export { listVoices, getVoice } from "@domain/model-catalog/voice-catalog.js";
export { getVoiceSampleConfig, voiceSampleUrl } from "@domain/model-catalog/voice-sample-config.js";
export { typeFromAddress } from "@domain/understand/fetch-media.js";
export type { VoiceSampleConfig } from "@domain/model-catalog/voice-sample-config.js";
export type { Voice, VoicePage, VoiceQuery } from "@domain/model-catalog/voice-catalog.js";

// ── Node tasks (one row per task on a node; the counts the node shows) ──
export * as nodeTaskService from "@domain/node-task/node-task.service.js";
export * as sceneTaskService from "@domain/node-task/scene-task.service.js";
export { emitSceneLookPicture } from "@domain/asset/scene-look-picture.js";
export type { SceneTaskRow } from "@domain/node-task/node-task.repo.js";
export { resolveProjectImageInputs, type ProjectImageInput } from "@domain/asset/project-image-inputs.js";
export {
  planSceneGeneration,
  type SceneGenerationPlan,
  type SceneGenerationProblem,
} from "@domain/model-catalog/scene-generation.js";
export { settleTaskForNode } from "@domain/node-task/settle-for-node.js";
export { failureOutcome } from "@domain/node-task/failure-outcome.js";
export type {
  NodeTaskCounts,
  NodeTaskListRow,
  NodeTaskRow,
  NodeTaskStatus,
  SettleResult,
  DismissResult,
} from "@domain/node-task/node-task.service.js";

// ── Canvas node state write-back (worker finishes a generation, server
//    finishes an upload — one shape, one place) ──
export { emitNodeTaskCounts } from "@domain/canvas-node/node-state-events.js";

// ── The project activity feed's write side (asset registration appends a row,
//    and registration runs in both our server and our worker) ──
export {
  appendProjectActivity,
  type ActivityAppend,
} from "@domain/activity/project-activity.service.js";

// ── Registering what the edge measured (our server finishes the browser's
//    upload, our worker finishes its own — one function, one place) ──
export * as ingestReportService from "@domain/asset/ingest-report.service.js";
export { uploadDeadlineByKey } from "@domain/asset/upload-deadline.js";
export {
  announceSpaceUploadAsset, announceSpaceUploadProcessing, spaceUploadTargetOf, type SpaceUploadDestination,
} from "@domain/asset/space-upload-events.js";
export type {
  IngestReport,
  IngestReportOutcome,
  IngestSideEffects,
} from "@domain/asset/ingest-report.service.js";
export { INGEST_SIDE_EFFECT_EVENTS } from "@domain/asset/ingest-report.service.js";

// ── Reading a piece of media into text (the agent's tool and the canvas's
//    task call the same capability — one order of steps, one classification
//    of failures) ──
export {
  LongMediaProcessingFailed,
  MediaUnavailable,
  UNDERSTAND_PINS,
  UnderstandRefused,
  understandMediaInBatches,
  LongMediaBatchFailureError,
  LongMediaBatchIncompleteError,
  openLongMediaBatchOperation,
  longMediaInputDigest,
  longMediaOperationId,
  advanceLongMediaSegmentation,
  understandMediaAt,
  readingLimitsUntil,
} from "@domain/understand/index.js";
export {
  openUnderstandOperation,
  getUnderstandOperation,
  applyUnderstandOperationEvent,
  claimUnderstandOperationLease,
  renewUnderstandOperationLease,
  releaseUnderstandOperationLease,
  beginUnderstandBatchAttempt,
  markUnderstandBatchAttemptSending,
  markUnderstandBatchAttemptUnknown,
  saveUnderstandBatchAttemptResult,
} from "@domain/understand/operation.repo.js";
export type {
  OpenUnderstandOperationInput,
  UnderstandOperationLease,
  UnderstandOperationLeaseMutation,
} from "@domain/understand/operation.repo.js";
export type {
  LongMediaBatchCheckpoint,
  LongMediaBatchOperation,
  LongMediaBatchOperationInput,
  LongMediaBatchInterval,
  LongMediaBatchStart,
  LongMediaBatchLimits,
  LongMediaSegmentReference,
  MediaKind,
  LongMediaFailureReason,
  RefusalKind,
  UnavailableKind,
  UnderstandAnswer,
  UnderstandAt,
  UnderstandMediaInBatchesRequest,
} from "@domain/understand/index.js";

// ── Mail (notification mail sent by the worker) ──
export { MAIL_QUEUE, enqueueMail, type MailJob } from "@domain/mail/mail-queue.js";
export {
  recordModelStepOutput, type ModelStepOutputMessage, type ModelStepOutputOutcome,
} from "@domain/mini-tool/model-step-output.service.js";
export { recordMiniToolStepResult, type MiniToolStepJson, type MiniToolStepResultParser, type RecordMiniToolStepResultInput } from "@domain/mini-tool/upstream-step.service.js";
export {
  getStepTicket, storeStepTicket, markStepSending,
  endMiniToolModelStep, listUnresolvedMiniToolModelSteps, type EndMiniToolModelStepInput,
} from "@domain/mini-tool/model-step.service.js";
export { modelSecondsRange, type MiniToolModelRoute } from "@domain/mini-tool/model-call-admission.js";
export { retakeLimits } from "@domain/mini-tool/retake-admission.js";
export { miniToolStepStateSchema } from "@domain/mini-tool/upstream-step.types.js";

export * as miniToolExecutionService from "@domain/mini-tool/execution.service.js";
export * as miniToolDeliveryService from "@domain/mini-tool/delivery.service.js";
export type { MiniToolDeliveryOutput, MiniToolDeliveryState, MiniToolDeliveryContext, MiniToolDeliveryAck, MiniToolDeliveryAcknowledgement, MiniToolDeliveryDeferral, MiniToolDeliveryCursor, PendingMiniToolDelivery, PendingMiniToolDeliveryPage } from "@domain/mini-tool/delivery.service.js";
export type { MiniToolExecutionJob, MiniToolExecution, MiniToolExecutionCompletion } from "@domain/mini-tool/execution.service.js";
export { escapeHtml, renderMail, utcInstant, type MailMessage, type MailSpec, type RenderedMail } from "@domain/mail/mail-shell.js";

export * as storageReclaimRepo from "@domain/asset/storage-reclaim.repo.js";
export * as notificationRepo from "@domain/notification/notification.repo.js";
export * as projectTransfersRepo from "@domain/project/projectTransfers.repo.js";
export * as transferExpiryService from "@domain/project/transfer-expiry.service.js";
export * as deadlineSweepService from "@domain/sweep/deadline-sweep.service.js";
export { readDatabaseClock } from "@domain/sweep/database-clock.repo.js";
export { tierLimitRemedy } from "@domain/membership/tier-limit.js";
export { remindExpiringMemberships, buildMembershipExpiringMail } from "@domain/membership/expiry-reminder.service.js";
export { applyRenewalStopReceipt, openNextRenewalStopRound, openRenewalStop, readRenewalStop, sweepRenewalStops } from "@domain/membership/renewal-stop.service.js";
export { mintShareToken } from "@domain/request/share-token.js";

// ── Presentation pins (inner#1306 §7.15) ──
export * as presentationPinService from "@domain/presentation/presentation-pin.service.js";
export { syncPresentationPins } from "@domain/presentation/presentation-pin.service.js";
// ── Provider (every model call goes through it, inner#1743) ──
export { initProvider, provider } from "@domain/provider/instance.js";
export { readProviderConfig } from "@domain/provider/provider-config-loader.js";
export { nextCheckAt, type CompletionWait, type CompletionWaits } from "@domain/agent/completion-waits.js";

// The project and studio tables and the rows a project's lifecycle writes with
// them, written by server and, for a cover or an avatar landing, by worker
// (inner#2072 design 4.6a).
export * as projectRepo from "@domain/project/project.repo.js";
export * as studioRepo from "@domain/studio/studio.repo.js";
// The conversations table, written by server and, for an Agent avatar
// landing, by worker (inner#2250 design 10.1).
export * as conversationRepo from "@domain/agent/conversation.repo.js";
export * as lifecycleOutboxRepo from "@domain/project/lifecycle-outbox.repo.js";
export * as decisionRepo from "@domain/decision/decision.repo.js";
export type { ArchiveOutcome, RestoreOutcome, StudioProjectRow, StudioProjectPageQuery, StudioProjectRowPage } from "@domain/project/project.repo.js";
export type { RequestDetail, ResolvedRequest } from "@domain/decision/decision.repo.js";
export {
  decodeProjectListCursor,
  encodeProjectListCursor,
  nameCollationFor,
  type NameCollation,
  type ProjectListCursor,
} from "@domain/project/project-list-cursor.js";

// ── Which keys a model call runs on (inner#1953) ──
export { resolveKeys, payerKeyPlan, keyOwnerOf, keysById, runCallsLlm, type KeyPayer, type ResolvedKeys } from "@domain/provider/provider-keys.js";
export { accountKeys, runRoute, taskKeyRows, type RunKeys, type TaskKeyRows } from "@domain/provider/run-keys.js";
export { PROMPT_REWRITTEN_MODELS } from "@domain/provider/prompt-rewritten-models.js";
export { choiceHolds, studioKeyPlan, type KeyPurpose, type StudioKeyPlan } from "@domain/provider/account-keys.service.js";
export { accountKeyFailureIn, type AccountKeyFailureFacts } from "@domain/provider/key-failure.js";
export { causeOfFailure, gradeFailure, markTold, ModelStopped, type FailureGrade } from "@domain/provider/grade-failure.js";
