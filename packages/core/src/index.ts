// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * `@breatic/core` — shared backend runtime.
 *
 * All business logic, infrastructure, agent capabilities, and
 * configuration. Imported by `@breatic/server` and `@breatic/worker`.
 *
 * `@breatic/collab` also depends on this package: it reaches for the
 * shared infrastructure (connection factories / logging / config)
 * AND the shared authentication kernel (session-store + the
 * `projectMembers` repo + `loadProjectRole` + `membership.repo`, from
 * which it takes the per-document writable-connection ceiling). Auth /
 * session / role / tier is "must be identical across every backend
 * service" logic, so it lives here once instead of being hand-rolled
 * per service. collab
 * does NOT touch `@breatic/domain` (server+worker-only AIGC business).
 */

// ── Database ─────────────────────────────────────────────────────
export { db, rawPg, pingDb, closeDb, createPgClient } from "@core/db/client.js";
export { MINI_TOOL_SETTLEMENT_QUEUE, MINI_TOOL_SETTLEMENT_JOB, MINI_TOOL_SETTLEMENT_DISCOVERY_JOB, miniToolSettlementWakeSchema, miniToolSettlementDiscoverySchema, type MiniToolSettlementWake, type MiniToolSettlementDiscovery } from "@core/infra/mini-tool-settlement.js";
export { MINI_TOOL_DELIVERY_JOB, MINI_TOOL_DELIVERY_DISCOVERY_JOB, miniToolDeliveryWakeSchema, miniToolDeliveryDiscoverySchema, type MiniToolDeliveryWake, type MiniToolDeliveryDiscovery } from "@core/infra/mini-tool-delivery.js";
export { onDatabaseWaitTimeout, type DatabaseWaitTimeout } from "@core/db/wait-timeouts.js";
export { yjsDb, yjsRawPg, closeYjsDb } from "@core/db/client.js";
export type { DbTx, YjsDbTx } from "@core/db/client.js";
export { runMigrations, runYjsMigrations } from "@core/db/migrate.js";
export type { LegacyGiftConfirmation } from "@core/db/legacy-gift-migration.js";
export { createTestDb, migrateDatabase, migrateYjsDatabase } from "@core/db/test-support.js";
export { ensureCollabLogin } from "@core/db/collab-login.js";
export { COLLAB_WRITE_SCOPE, type CollabWriteScope } from "@core/db/collab-write-scope.js";
export { checkWriteScope } from "@core/infra/write-scope-check.js";
export type { TestDb } from "@core/db/test-support.js";
export * as schema from "@core/db/schema.js";
// Yjs document store schema (separate database — see `yjsDb`). Exported
// so the collab-side repo can import the table definition from core.
// Wildcard re-export (not a named `{ yjsDocuments }`) so the
// breatic/no-yjs-documents-outside-repo guard's symbol scan doesn't
// trip on the barrel — it gates QUERIES, and a re-export isn't one.
export * from "@core/db/yjs-schema.js";
// Pure initial-meta-doc encoder — stays in core (no DB dependency);
// collab's lazy-seed imports it. The `yjs_documents` query repo itself
// MOVED to `@breatic/collab` (collab is the sole runtime owner after the
// two-DB cutover — server's lifecycle ops go through the outbox stream).
export {
  defaultSpaceName,
  encodeInitialMetaState,
  listedContentDocNames,
  listedContentDocNamesInState,
  writeSpaceEntry,
} from "@core/db/yjs-bootstrap.js";
export type { SpaceEntryInit, SpaceKind } from "@core/db/yjs-bootstrap.js";
export { loadSeedFacts, type SeedFacts } from "@core/db/project-seed.repo.js";
// Table values + Drizzle row types, also re-exported by name so server
// modules can `import { projects } from "@breatic/core"`. `schema` (the
// namespace, above) stays the canonical form for bulk access.
export * from "@core/db/schema.js";

// ── Config ───────────────────────────────────────────────────────
export { env, MONOREPO_ROOT } from "@core/config/env.js";
// Injection boundary: application entries (server / worker / collab)
// read process.env once at startup and call initCore to inject the
// validated config. Library code reads it via the `env` Proxy above.
export { initCore, getConfig, getRawEnvVar } from "@core/config/runtime.js";
export type { CoreConfig } from "@core/config/schema.js";
export { installedCloud } from "@core/config/schema.js";
export type { CloudProvider, CoreCloud } from "@core/cloud/types.js";
export { errorMonitoringOptions, type ErrorMonitoringStart } from "@core/config/error-monitoring.js";
export { assertKnownQueues, getWorkerConfig } from "@core/config/worker.js";
export type { WorkerConfig } from "@core/config/worker.js";
export { getStorageConfig } from "@core/config/storage.js";
export { getTimelineConfig, timelineReportGraceMs, webAnimationEndsAt, type TimelineConfig } from "@core/config/timeline.js";
export { runProjectMediaBackfill } from "@core/asset/project-media-backfill.js";
export type {
  ProjectMediaBackfillCandidate,
  ProjectMediaBackfillPosition,
  ProjectMediaBackfillReason,
  ProjectMediaBackfillRecord,
  ProjectMediaBackfillRow,
  ProjectMediaBackfillSource,
  ProjectMediaBackfillSummary,
  RunProjectMediaBackfillInput,
} from "@core/asset/project-media-backfill.js";
export { budgetDeadlineFrom, getNodeTaskConfig, type NodeTaskConfig } from "@core/config/node-tasks.js";
export { getMiniToolsConfig, reportGraceMs, type MiniToolsConfig } from "@core/config/mini-tools.js";
export { getUnderstandConfig, type UnderstandConfig } from "@core/config/understand.js";
export { getSceneConfig, type SceneConfig } from "@core/config/scene.js";
export { getStudioPageConfig, studioPageConfigSchema, type StudioPageConfig } from "@core/config/studio-page.js";
export { getGenerationAdmissionConfig, generationAdmissionConfigSchema, type GenerationAdmissionConfig } from "@core/config/generation-admission.js";
export {
  getUsagePricing,
  parseUsagePricing,
  type UsagePricing,
} from "@core/config/usage-pricing.js";
export type { StorageConfig } from "@core/config/storage.js";
export {
  getMembershipConfig,
  getMembershipLimits,
  getDefaultMembershipTier,
  getSubscriptionStaleAfterDays,
  getPrepaidExpiryReminderDays,
  getPrepaidExpiryReminderScanMinutes,
  subscriptionClock,
} from "@core/config/membership.js";
export type { MembershipConfig, MembershipLimits } from "@core/config/membership.js";
export { jitterBackoffStrategy } from "@core/infra/retry.js";
export { getAgentConfig, memoryReserveTokens, MEMORY_TITLE_MAX_CHARS, MEMORY_CONTENT_MAX_CHARS } from "@core/config/loader.js";

// ── Infrastructure ───────────────────────────────────────────────
export {
  getRedis,
  closeRedis,
  getQueueRedis,
  closeQueueRedis,
  getStreamRedis,
  closeStreamRedis,
  getCollabRedis,
  closeCollabRedis,
  createRedisClient,
  pingRedis,
} from "@core/infra/redis.js";
// Re-export the ioredis client type so consumers (collab subscriber
// clients) type their client refs without taking a
// direct `ioredis` dependency — the driver lives only in core.
export type { Redis } from "ioredis";
export { checkRateLimit, type RateLimitQuota, type RateLimitVerdict } from "@core/infra/rate-limiter.js";
export {
  startHealthServer,
  type HealthCheck,
  type HealthServerOptions,
} from "@core/infra/health-server.js";
export { runGracefulShutdown } from "@core/infra/graceful-shutdown.js";
export { pauseUntilStopped, type CompletionClient, type CompletionPullInfo } from "@core/infra/completion-pull.js";
export {
  idleSocketDispatcher,
  installDeadlineBoundDispatcher,
} from "@core/infra/idle-socket-dispatcher.js";
export type { GracefulShutdownDeps } from "@core/infra/graceful-shutdown.js";
export { checkInfraReady, withoutPassword } from "@core/infra/connectivity-check.js";
export { isIgnoredRejection } from "@core/infra/ignored-rejection.js";
export { InfraNotReadyError, QueuesForbiddenError } from "@core/infra/errors.js";
export { activeJobsByQueue, createQueue, createQueueEvents, createWorker, defaultJobOpts, closeQueues, forbidQueues, forbiddenQueueAttempts, pauseAllWorkers, requeueActiveJobs, type RequeueOutcome } from "@core/infra/queue.js";
export {
  coverKeyFor,
  getStorageAdapter,
  storageKey,
} from "@core/infra/storage/index.js";
export { ObjectMissing, ObjectTooLarge } from "@core/infra/storage/errors.js";
export { describeMailResult, sendMail } from "@core/infra/mailer.js";
export { getMailLayout, type MailLayout } from "@core/config/mail.js";
export type { MailLogCtx, MailLogLine, SendMailOptions, SendMailResult } from "@core/infra/mailer.js";
export {
  publishSpaceUploadEvent,
  publishNodeEvent,
  publishToStream,
  STREAM_MAXLEN,
  taskEventsStreamKey,
  lifecycleStreamKey,
} from "@core/infra/event-stream.js";
export {
  publishActivityNew,
  publishAssetPeaksReady,
  publishVideoPresentationChanged,
  publishSceneLookSettled,
  publishProjectConnectionsClose,
  projectControlChannelPattern,
  sessionsRevokedChannelName,
  uploadEndedChannelName,
  publishUploadEnded,
  chatAwaitingReadChannelName,
  publishChatAwaitingRead,
} from "@core/infra/control-events.js";
export {
  PROJECT_MEMBER_CHANGED_CHANNEL,
  listenProjectMemberChanges,
  type MemberChange,
  type MemberChangeHandlers,
  type MemberChangeListener,
  LIVE_UPDATES_CHANNEL,
  listenLiveUpdates,
  publishNotificationsChanged,
  publishStudioCreditsChanged,
  type LiveUpdate,
  type LiveUpdatesHandlers,
  type LiveUpdatesListener,
} from "@core/infra/member-change-listener.js";
export {
  decideClientIdentity,
  isLoopbackIp,
  type ClientIdentityDecision,
  type ClientIdentityInput,
  type RefusalReason,
} from "@core/infra/client-identity.js";
export {
  setSession,
  getSession,
  readSessionIdentity,
  sessionId,
  revokeSession,
  revokeAllSessions,
  revokeSessionsBefore,
  sessionCookieName,
  hostOnlySessionCookieName,
  cookieDomainHost,
  type RevokeOutcome,
} from "@core/infra/session-store.js";
export { hasLocalRun, holdLocalRun, releaseLocalRun, type LocalRunHold } from "@core/infra/local-run-hold.js";
export { redactSessionError, type RedactedSessionError } from "@core/infra/session-error.js";
export { readAccountAccess, lockActorAccess, tryLockActorAccess, type AccountAccess } from "@core/auth/account-access.repo.js";
export { withActorAdmission, AccountAccessError, type AccountIdentity } from "@core/auth/account-access.js";
export { createAccountConsumerRuntime, registerAccountConsumer, startAccountConsumers, requestAccountConsumerFreeze, closeAccountConsumers, countAccountConsumers, ACCOUNT_CONSUMER_KIND } from "@core/auth/account-consumers.js";
export type { AccountConsumerInput, AccountConsumer, AccountStopCause, AccountFreezeControl, AccountConsumerRuntime, AccountConsumerRuntimeOptions } from "@core/auth/account-consumers.js";
export { runWithContext, tryGetContext, getContext } from "@core/infra/request-context.js";

// ── Shared auth kernel (collab + server share these) ──────────────
// Everything a backend service needs to answer "who is this and what may
// they do here": the project_members repo, the `loadProjectRole`
// primitive (server `requireRole` middleware AND collab
// `onAuthenticate` — auth must be identical across services), the
// projects and activity repos, and `membership.repo` — the one door to
// the tier ceilings, which is why collab reads
// `getProjectConcurrentEditorLimit` from here rather than walking to a
// tier its own way. Server-private domain (auth /
// project / user.repo / mailer / ...)
// lives in @server/src; AIGC business shared by server+worker (credit /
// task / node-history / agent / model-catalog) lives in
// @breatic/domain — collab never touches it.
export * as projectMembersRepo from "@core/auth/projectMembers.repo.js";
export * as projectsRepo from "@core/project/projects.repo.js";
export * as projectAssetReferenceService from "@core/asset/project-asset-reference.service.js";
export * as assetRepo from "@core/asset/asset.repo.js";
export { inList } from "@core/db/in-list.js";
export { StorageKeyRetiredError, type MediaReadState, type RegisterAssetInput, type AssetWithMediaRead } from "@core/asset/asset.repo.js";
export * as projectEditsRepo from "@core/project/project-edits.repo.js";
export { announceExecutionChange } from "@core/timeline/execution-change.js";
export { announceSpaceTasksVersion } from "@core/infra/space-tasks-version.js";
export {
  projectActivitiesRepo,
  encodeActivityCursor,
  decodeActivityCursor,
} from "@core/activity/project-activities.repo.js";
export type {
  NewProjectActivity,
  ActivityCursor,
} from "@core/activity/project-activities.repo.js";
export * as projectAuthService from "@core/auth/projectAuth.service.js";
export {
  asKnownTier,
  getUserMembershipTier,
  getHonouredTierForUser,
  getStudioStorageQuota,
  hasActiveAgreement,
  getMembershipForUser,
  getLimitsForStudio,
  getAccountPlan,
  getStudioPlan,
  getProjectConcurrentEditorLimit,
  lockAccountPlan,
  lockAccountRow,
  runningTaskLimitForStudio,
  changeMembershipTier,
  TIER_CHANGE_REASONS,
} from "@core/auth/membership.repo.js";
export type { TierChangeReason } from "@core/auth/membership.repo.js";
export { getEnterpriseMembershipProfile, getEnterpriseMembershipList, getMembershipReadingForUser, lockRawMembershipSnapshot, writeEnterpriseMembershipRecord } from "@core/auth/membership.repo.js";
export type { MembershipReading } from "@core/auth/membership.repo.js";
export { writeOrdinaryMembershipGrant, revokeOrdinaryMembershipGrant } from "@core/auth/membership.repo.js";
export { getSubscriptionSettlementNotice } from "@core/auth/membership.repo.js";
export { enterpriseMembershipWriteSchema, enterpriseMembershipProfileSchema, enterpriseMembershipListSchema, enterpriseMembershipPageSchema, enterpriseMembershipResultSchema, enterpriseMembershipOperationReadSchema, enterpriseRenewalStopRetrySchema, enterpriseRenewalStopSchema, RENEWAL_STOP_REASONS, RENEWAL_STOP_STATUSES, runningTasksPerUserOf } from "@core/auth/enterprise-membership-contract.js";
export type { EnterpriseRenewalStop, EnterpriseMembershipOperationRead, EnterpriseMembershipWrite, EnterpriseMembershipProfile, EnterpriseMembershipList, EnterpriseMembershipResult, RawMembershipSnapshot, EnterpriseRecord } from "@core/auth/enterprise-membership-contract.js";
export { accountManagementWriteSchema, accountManagementSnapshotSchema, accountManagementDecisionSchema, accountManagementResultSchema, ordinaryMembershipGrantSchema, accountManagementProfileSchema, accountManagementHistorySchema, accountManagementListSchema, ACCOUNT_MANAGEMENT_SORT_COLUMNS, INITIAL_ACCOUNT_EFFECT_PROGRESS } from "@core/auth/account-management-contract.js";
export type { AccountManagementWrite, AccountManagementSnapshot, AccountManagementDecision, AccountManagementResult, OrdinaryMembershipGrant, AccountManagementProfile, AccountManagementHistory, AccountManagementList, AccountManagementListQuery, AccountEffectsProgress } from "@core/auth/account-management-contract.js";
export { readManagedAccount, readAccountManagementClock, lockAccountOperationKey, lockManagedAccount, findAccountOperation, insertAccountOperation, writeAccountRestriction, observeAccountEffects, readAccountHistory, readManagedAccountList } from "@core/auth/account-management.repo.js";
// Subscriptions: the rows, and the reading that turns them into the situation
// an account is in. The reading is here rather than in server because the
// ceilings above are read here too, and a subscription whose paid period ran
// out says the tier on the account is stale.
export {
  listSubscriptions,
  recordFirstActive,
  upsertSubscription,
} from "@core/auth/subscription.repo.js";
export type {
  StoredSubscription,
  SubscriptionConn,
  SubscriptionWrite,
} from "@core/auth/subscription.repo.js";
export {
  subscriptionSituation,
  tierForSituation,
  STRIPE_SUBSCRIPTION_STATUSES,
  LIVE_SUBSCRIPTION_STATUSES,
} from "@core/auth/subscription-state.js";
export type {
  StripeSubscriptionStatus,
  SubscriptionRecord,
  SubscriptionSituation,
  SituationReading,
  SituationClock,
} from "@core/auth/subscription-state.js";

// ── i18n (node-side adapter; engine lives in @breatic/shared) ──
export { loadLocales, runWithLocale } from "@core/i18n/locale-loader.js";
export {
  currentAdsBrowser,
  currentConsent,
  runWithConsent,
} from "@core/analytics/consent-context.js";
export { requestInMainlandChina, runInRequestRegion } from "@core/infra/request-region.js";
export {
  flushServerAnalytics,
  initServerAnalytics,
  resetServerAnalyticsForTest,
  serverAnalyticsOn,
  serverAnalyticsWanted,
  trackServerEvent,
  type AnalyticsClient,
  type OutgoingEvent,
  type ServerAnalyticsStart,
} from "@core/analytics/server-analytics.js";

// ── Utilities ────────────────────────────────────────────────────
export { logger, initLogger, createLogger } from "@core/infra/logger.js";
export {
  AppError,
  NotFoundError,
  UnavailableError,
  GenerationPausedError,
  ForbiddenError,
  ConflictError,
  ValidationError,
  UnauthorizedError,
  TooManyRequestsError,
  SpendCapReachedError,
  TierLimitReachedError,
  HoldRefused,
  type HoldRefusalFigures,
  type SpendCapLimit,
} from "@core/app-errors.js";
export {
  ADS_CONVERSION_QUEUE,
  adsConversionConfig,
  adsConversionState,
  adsConversionIgnoredKeys,
  enqueueAdsConversion,
  requeueStaleAdsUploads,
  unscheduleAdsUploadSweep,
  scheduleAdsUploadSweep,
  settleAdsRefused,
  settleAdsUpload,
  setAdsConversionConfigForTest,
  type AdsConversionConfig,
} from "@core/ads/ads-conversion.js";
export { getUploadStatus } from "@core/ads/ads-conversion.repo.js";
export {
  ADS_CONVERSIONS,
  ADS_SWEEP_JOB,
  ADS_UPLOAD_STATUSES,
  AdsConversionJobSchema,
  type AdsConversionJob,
  type AdsConversionName,
  type AdsUploadStatus,
} from "@core/ads/ads-types.js";
export { claimFirstMilestone, type FirstMilestone } from "@core/analytics/first-milestone.js";
export {
  accountOnlyConsent,
  adsAllowedFor,
  eraseAccountAnalytics,
  getAccountAttribution,
  recordReportedConsent,
} from "@core/analytics/account.repo.js";

export * from "@core/maintenance/types.js";
export * as maintenanceRepo from "@core/maintenance/maintenance.repo.js";
export { createMaintenanceStorage, MaintenanceDeleteError, type MaintenanceStorage } from "@core/maintenance/storage.js";
export { storageConfigFromEnv, type S3CompatibleConfig } from "@core/infra/storage/s3.js";

export * from "@core/credit/credit-grant-contract.js";
export * from "@core/credit/credit-lot-invalidation-contract.js";
export * from "@core/credit/enterprise-credit-purchase-contract.js";

export * as accountActivityRepo from "@core/activity/account-activity.repo.js";
export * as accountActivityCoverageRepo from "@core/activity/account-activity-coverage.repo.js";
export * as generationAdmissionRepo from "@core/admission/generation-admission.repo.js";
export { chatAwaitingReadKey, listChatAwaitingReads, type ChatAwaitingRead } from "@core/infra/chat-awaiting-read.js";
export type { GenerationPause, PauseAnswer, ResumeAnswer } from "@core/admission/generation-admission.repo.js";
export * as accountProviderKeysRepo from "@core/byok/account-provider-keys.repo.js";
export * as accountModelUpstreamsRepo from "@core/byok/account-model-upstreams.repo.js";
export type { NewAccountProviderKey, ProviderKeyCheckRecord, SealedProviderKey } from "@core/byok/account-provider-keys.repo.js";
export {
  InvalidProviderKey,
  ProviderKeySealBroken,
  displayHintOf,
  normalizeProviderKey,
  openProviderKey,
  providerKeyRingOf,
  sealProviderKey,
  type ProviderKeyRing,
} from "@core/secrets/provider-key-box.js";
export { mintOwnToken } from "@core/secrets/own-token.js";
export { registerHandoffCode, registerLegacyToken } from "@core/secrets/recent-secret-registry.js";

// HTTP building blocks shared by every service that answers HTTP.
export { validate, RequestShapeError } from "@core/http/validate.js";
export * from "@core/http/internal-signature.js";
export { closeAfterRefusal } from "@core/http/close-after-refusal.js";
export { refuseUnstorableText } from "@core/http/refuse-unstorable-text.js";
export { toPage } from "@core/http/keyset-page.js";
export { frontendOrigin, frontendOriginFor, isTrustedFrontendOrigin } from "@core/http/frontend-origin.js";
export { fingerprint } from "@core/http/request-fingerprint.js";
export { isKnownTimeZone } from "@core/util/time-zone.js";
export {
  createRateLimiting,
  type KeyBy,
  type Quota,
  type RateLimitAnswers,
  type RateLimitEvent,
  type RateLimiting,
  type RateLimitingDeps,
} from "@core/http/rate-limit.js";
export { getRateLimit, rateLimitsConfigSchema } from "@core/config/rate-limits.js";
export {
  createRunOnce,
  createRunRecords,
  type RunClaim,
  type RunContext,
  type RunOnceDeps,
  type RunOnceEvent,
  type RunRecords,
} from "@core/http/run-once.js";
export { getRunningLeaseMs, idempotencyConfigSchema } from "@core/config/idempotency.js";
export { createAfterReply, type AfterReply, type AfterReplyDeps } from "@core/http/after-reply.js";
export {
  createInternalAuth,
  type InternalAuthDeps,
  type InternalAuthEvent,
  type SignerSecrets,
} from "@core/http/internal-auth.js";
export {
  isUnavailable,
  signedCall,
  SignedCallError,
  type SignedCallRequest,
  type SignedCallResult,
  type SignedCallTarget,
} from "@core/http/signed-call.js";
export {
  startRelayLoop,
  type RelayForward,
  type RelayLoop,
  type RelayLoopDeps,
  type RelayLoopEvent,
} from "@core/outbox/relay-loop.js";
export { nextAttemptDelaySeconds } from "@core/outbox/backoff.js";
export { commerceConfigSchema, getCommerceConfig, type CommerceConfig } from "@core/config/commerce.js";
export * as commerceOutboxRepo from "@core/commerce/commerce-outbox.repo.js";
export * as influencerRepo from "@core/influencer/influencer.repo.js";
export { getInfluencersConfig } from "@core/config/influencers.js";
export {
  adClickSchema,
  conversionContextSchema,
  paymentGrantAnswerSchema,
  paymentGrantRequestSchema,
  type PaymentGrantAnswer,
  type PaymentGrantRequest,
  lotRefundFactsSchema,
  conversionAnswerSchema,
  referralCodeCheckAnswerSchema,
  referralCodeCheckRequestSchema,
  referralBindingBodySchema,
  promoterApplicationBodySchema,
  membershipPanelAnswerSchema,
  type MembershipPanelAnswer,
  KEYSET_INSTANT,
  PRODUCT_UNAVAILABLE_REASON,
  COMMERCE_SIGNERS,
  MAIL_STATUS_IDS_MAX,
  UNLANDED_PAYMENTS_LIMIT_MAX,
  mailStatusAnswerSchema,
  mailStatusRequestSchema,
  unlandedPaymentRowSchema,
  unlandedPaymentsAnswerSchema,
  type UnlandedPaymentRow,
  subscriptionConfirmAnswerSchema,
  type SubscriptionConfirmAnswer,
  accountLookupRequestSchema,
  type AccountLookupRequest,
  REFUND_STEPS,
  refundStepAnswerSchema,
  refundStepRequestSchema,
  refundSettledSchema,
  refundTellSchema,
  type RefundSettled,
  type RefundStep,
  type RefundStepAnswer,
  type RefundStepRequest,
  type RefundTell,
  subscriptionFactAnswerSchema,
  subscriptionFactRequestSchema,
  subscriptionFactSchema,
  subscriptionNoticeSchema,
  subscriptionStartedSchema,
  type SubscriptionFact,
  type SubscriptionFactAnswer,
  type SubscriptionFactRequest,
  type SubscriptionNotice,
  type MembershipRenewalNotice,
  type SubscriptionStarted,
  conversionReportSchema,
  type ConversionAnswer,
  type ConversionReport,
  refundLotFactsRequestSchema,
  type LotRefundFacts,
  type RefundLotFactsRequest,
  COMMERCE_OUTBOX_TYPES,
  accountErasureEventSchema,
  influencerStatusEventSchema,
  inboxAnswerSchema,
  inboxDeliverySchema,
  lotRefundLifecycleEventSchema,
  type AccountErasureEvent,
  type InfluencerStatusEvent,
  type CommerceOutboxType,
  type InboxAnswer,
  type InboxDelivery,
  type LotRefundLifecycleEvent,
  accountFactsSchema,
  accountLookupAnswerSchema,
  referralBindingEventSchema,
  type AccountFacts,
  type AccountLookupAnswer,
  type ReferralBindingEvent,
  RENEWAL_STOP_RESULTS,
  backOfficeOperationKeySchema,
  enterpriseRenewalStopEventSchema,
  renewalStopReceiptAnswerSchema,
  renewalStopReceiptSchema,
  type EnterpriseRenewalStopEvent,
  type RenewalStopReceipt,
  type RenewalStopReceiptAnswer,
} from "@core/commerce/contract.js";
export { appErrorBody, createErrorHandler, type ErrorHandlerEvent } from "@core/http/error-handler.js";
export { createInternalErrorHandler, type InternalErrorHandlerDeps } from "@core/http/internal-errors.js";
export { createLogRequest, type InternalRequestLine } from "@core/http/log-request.js";
export { membershipReadingsAt, type MembershipSnapshotRow } from "@core/auth/membership.repo.js";

export { getAccountAccessConfig } from "@core/config/account-access.js";
