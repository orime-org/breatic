// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0



export {
  Environment,
  TaskStatus,
  DEFAULT_API_PORT,
  DEFAULT_COLLAB_PORT,
  USER_LOOKUP_MAX_IDS,
} from "@shared/constants/index.js";

export type {
  Environment as EnvironmentType,
  TaskStatus as TaskStatusType,
} from "@shared/constants/index.js";

export type {
  DecisionKind,
  DecisionState,
  DecisionView,
  DecisionAction,
  DecisionGrantRole,
  DecisionResult,
  RequestFailedReason,
} from "@shared/types/decision.js";

export type {
  UserEntity,
  ConversationEntity,
  MessageData,
  MessageInput,
  MessagePart,
  StoredModelOutput,
  StoredMessageMetadata,
  TaskEntity,
  NodeHistoryEntity,
  StudioAssetEntity,
  ProjectAssetReferenceEntity,
  ProjectRegisteredAsset,
  ProjectAssetPage,
  ConversationAttachmentEntity,
  ProjectAgentInstructionsEntity,
  AssetKind,
  CreditLotEntity,
  CreditLotLifecycle,
  CreditLedgerEntryEntity,
  CreditLedgerEntryType,
  NotificationEntity,
  NotificationRef,
  NotificationListView,
  ProjectEntity,
  ProjectDetail,
  ProjectSummary,
  StudioProjectSort,
  StudioProjectPage,
  RecentItem,
  MemoryContext,
  AgentMemoryEntity,
  AgentModelChoice,
  ChatConversation,
  NodeType,
  AttachRef,
  AnnotationReply,
  CanvasNodeFields,
  NodeTaskCounts,
  NodeTaskResult,
  DraftInfo,
  NodeMediaNumbers,
  NodeTaskCountsEvent,
  SceneLookPictureEvent,
  AssetMediaEvent,
  AssetMediaFacts,
  NodeEvent,
  SpaceTasksVersionEvent,
  ModelModality,
  ModelTier,
  ParamDescriptor,
  ParamGate,
  ThreeDGenerationMode,
  SceneViewSlot,
  ParamBound,
  ParamForce,
  ParamScalar,
  RemoteParamSource,
  ModelEntry,
  ModelAvailability,
  CameraCommandEntry,
  CameraAngleParams,
  SourceGroup,
  ItemField,
  ModelCatalog,
  SourceType,
  ParamFill,
  ProjectRole,
  ProjectMember,
  Studio,
  StudioType,
  StudioRole,
  StudioMember,
  StudioSummary,
  StudioDetail,
  StudioMemberSummary,
  StudioInvitationStatus,
  PendingInvitationSummary,
  StudioMembersView,
  PersonalStudioRef,
  MembershipTier,
  ConfiguredMembershipTier,
  MembershipLimits,
  ComparableMembershipTier,
  SubscribableMembershipTier,
  SubscriptionSituation,
  SubscriptionActionAvailability,
  MoveOffer,
  CardAction,
  CardActionInput,
  MembershipCard,
  SubscriptionSummary,
  SubscriptionQuote,
  TierOffer,
  TierPrice,
  AccountUsage,
  AccountMembership,
  BillingPeriod,
  PlanKind,
  MembershipOffer,
  InvitableProjectRole,
  ProjectInvitationStatus,
  PendingProjectInvitationSummary,
  SignupInvitationPreview,
  SpaceType,
  Space,
  ActivityNewControlEvent,
  UploadEndedEvent,
  ChatAwaitingReadEvent,
  AssetPeaksReadyControlEvent,
  VideoPresentationChangedControlEvent,
  SceneLookSettledControlEvent,
  ProjectConnectionsCloseEvent,
  SessionsRevokedEvent,
  ProjectConnectionsCloseReason,
  ProjectDuplicatedLifecycleEvent,
  ProjectArchivedLifecycleEvent,
  ProjectRestoredLifecycleEvent,
  ProjectLifecycleEvent,
  Voice,
  VoicePage,
} from "@shared/types/index.js";

export {
  LIVE_PROJECT_SORTS,
  ARCHIVED_PROJECT_SORTS,
  ROLE_RANK,
  hasRoleAtLeast,
  canEditContent,
  canComment,
  isCollaboratorRole,
  canRequestEditorAccess,
  STUDIO_ROLE_RANK,
  MEMBERSHIP_TIERS,
  CONFIGURED_MEMBERSHIP_TIERS,
  tierLimitsSchema,
  COMPARABLE_MEMBERSHIP_TIERS,
  SUBSCRIBABLE_MEMBERSHIP_TIERS,
  SUBSCRIPTION_SITUATIONS,
  ACTIONABLE_SUBSCRIPTION_SITUATIONS,
  holdsActionableSubscription,
  subscriptionActions,
  isComparableMembershipTier,
  BILLING_PERIODS,
  PLAN_KINDS,
  PREPAID_CONFIRM_UNSETTLED_REASON,
  QUOTE_EXPIRED_REASON,
  CHANGE_WENT_THROUGH_REASON,
  DEFAULT_PREPAID_EXPIRY_REMINDER_DAYS,
  daysLeftUntil,
  canMoveTo,
  cardAction,
  canConnect,
  MAX_NODE_NAME_LEN,
  canGenerate,
  CANVAS_NODES_KEY,
  RETIRED_NODE_FIELDS,
  SPACE_TASKS_KEY,
  SPACE_TASKS_TYPES,
  SPACE_TASKS_VERSION,
  activityNewChannel,
  uploadEndedChannel,
  chatAwaitingReadChannel,
  chatAwaitingReadEventSchema,
  assetPeaksReadyChannel,
  videoPresentationChangedChannel,
  sceneLookSettledChannel,
  projectConnectionsCloseChannel,
  allProjectChannelsPattern,
  sessionsRevokedChannel,
  SpaceTypeSchema,
  spaceContentReadable,
  spaceTypeNameKey,
  SPACE_NAME_MAX_LEN,
  MAX_SPACES_PER_PROJECT,
  SpaceRpcRequestSchema,
  SpaceRpcResponseSchema,
  SpaceRpcErrorCodeSchema,
  SpaceCreatePayloadSchema,
  SpaceDeletePayloadSchema,
  SpaceLockPayloadSchema,
  SpaceRenamePayloadSchema,
  DocumentStyleAddPayloadSchema,
  DocumentStyleUpdatePayloadSchema,
  DocumentStyleIdPayloadSchema,
  SpaceRestorePayloadSchema,
  AnnotationRpcRequestSchema,
  AnnotationRpcErrorCodeSchema,
  AnnotationRpcResponseSchema,
  AnnotationThreadTargetSchema,
  AnnotationThreadCreatePayloadSchema,
  ANNOTATION_RPC_PREFIX,
  NOTE_MAX_CHARS,
} from "@shared/types/index.js";

export type {
  SpaceRpcRequest,
  SpaceRpcResponse,
  SpaceRpcErrorCode,
  SpaceCreatePayload,
  SpaceDeletePayload,
  SpaceLockPayload,
  SpaceRenamePayload,
  DocumentStyleAddPayload,
  DocumentStyleUpdatePayload,
  DocumentStyleIdPayload,
  SpaceRestorePayload,
  AnnotationRpcRequest,
  AnnotationRpcErrorCode,
  AnnotationRpcResponse,
  AnnotationThreadTarget,
  AnnotationThreadCreatePayload,
} from "@shared/types/index.js";

export {
  PROJECT_ACTIVITY_TYPES,
  ACTIVITY_NEW_SIGNAL,
  CREDITS_CHANGED_SIGNAL,
  ASSET_PEAKS_READY_SIGNAL,
  VIDEO_PRESENTATION_CHANGED_SIGNAL,
  NOTIFICATIONS_CHANGED_SIGNAL,
  PROJECT_TRANSFER_CHANGED_SIGNAL,
  UPLOAD_ENDED_SIGNAL,
  CHAT_AWAITING_READ_SIGNAL,
  SCENE_LOOK_SETTLED_SIGNAL,
  AssetActivityPayloadSchema,
  GENERATION_SOURCES,
  GenerationActivityPayloadSchema,
  SpaceActivityPayloadSchema,
  MemberActivityPayloadSchema,
  ProjectActivityEntrySchema,
  ProjectActivityPageSchema,
  isMemberLeave,
} from "@shared/types/index.js";
export type { GenerationSource } from "@shared/types/project-activity.js";
export type { GenerationNodeType } from "@shared/types/index.js";
export type {
  ReferenceRefusal,
  ReferenceUsabilityContext,
  PromptSegment,
  ProposalNode,
  ProposalLine,
  ProposalShot,
  ProposalNodeType,
  CanvasProposal,
  DocumentProposal,
  ProposedSettingCard,
  SceneGenerationOrigin,
  SceneTaskNotice,
  SceneGenerationProposal,
  ProposalRefused,
  ProposalAnswer,
  ProposalPrice,
  ReadCanvas,
  ReadCanvasNode,
  ReadGeneration,
  ReadRecord,
} from "@shared/types/index.js";
export type { ParamOptionValue } from "@shared/types/index.js";

export type {
  ProjectActivityType,
  ProjectActivityEntry,
  ProjectActivityPage,
  ActivityNewSignal,
  CreditsChangedSignal,
  AssetPeaksReadySignal,
  VideoPresentationChangedSignal,
  NotificationsChangedSignal,
  ProjectTransferChangedSignal,
  UploadEndedSignal,
  ChatAwaitingReadSignal,
  SceneLookSettledSignal,
} from "@shared/types/index.js";

export {
  modelCatalogSchema,
  RELAXED_MODERATION,
  sanitizeModelCatalog,
  PARAM_FILLS,
  IMAGE_GENERATION_MODES,
  VIDEO_GENERATION_MODES,
  AUDIO_GENERATION_MODES,
  THREE_D_GENERATION_MODES,
  generationModeKey,
  SCENE_VIEW_SLOTS,
  GENERATION_NODE_BUCKETS,
  GENERATION_NODE_MODES,
  isGenerationNodeType,
  paramValueAllowed,
  paramValues,
  PANEL_EDITOR_PARAM,
  insertRefusal,
  isReferenceMaterial,
  canvasProposalSchema,
  runsOnRun,
  GENERATION_SETTINGS,
  readCanvasSchema,
  readRecordOf,
  withCanvasReads,
  withoutProposed,
  proposalPriceSchema,
  documentProposalSchema,
  SCENE_GENERATION_ORIGINS,
  SCENE_TASK_NOTICES,
  sceneGenerationProposalSchema,
  hasWords,
  occurrences,
  feedsOf,
  slotEdgesInto,
  layersOf,
  layoutFeedsOf,
  TEMPLATE_GUIDE_KEY,
  proposalMarkSegments,
  proposalWordRuns,
  markReadsBack,
  markText,
  promptLines,
  styleSegment,
  writtenMark,
  markedSegments,
  marksTypedIn,
  promptPlainText,
  promptTextOf,
  sanitizeVoicePage,
} from "@shared/types/index.js";

export type {
  CreditPage,
  CreditSourceKind,
  PurchaseRow,
  CreditLotView,
  StudioLotView,
  CreditLedgerKind,
  CreditLedgerView,
  StudioLedgerView,
  ProjectCreditsView,
  StudioCreditsView,
  StudioCreditSummary,
  CreditOverview,
} from "@shared/types/index.js";

export {
  accountTotal,
  CREDIT_SOURCE_KINDS,
  isPurchased,
  GRANTED_SOURCE_KINDS,
  HELD_LIFECYCLES,
  IN_FLIGHT_REFUND_LIFECYCLES,
} from "@shared/types/index.js";

export type {
  ApiResponse,
  PaginatedResponse,
  ApiError,
} from "@shared/types/api.js";

// ── Desktop client links (inner#2041) ───────────────────────────────────
export { ASSET_DOWNLOAD_PARAM, APP_ROUTE_PREFIXES, isAppPath } from "@shared/desktop-links.js";
export {
  BASE64URL_32_BYTES,
  desktopSignInReturn,
  isDesktopAppScheme,
  parseDesktopSignInReturn,
  type BrowserSignInResult,
  type DesktopAgentHost,
  type DesktopAgentProgram,
  type DesktopBridge,
  type DesktopDownload,
  type DesktopDownloadList,
  type DesktopLocalAgents,
  type DesktopProgramState,
  type DesktopProject,
  type DesktopProjectFolder,
  type LocalRunEvent,
  type LocalRunStart, type LocalToolResult,
  type LocalToolKind,
} from "@shared/desktop-bridge.js";

// ── API Schemas ─────────────────────────────────────────────────────
export {
  normalizeEmail,
  emailSchema,
  registerSchema,
  googleBeginSchema,
  desktopHandoffSchema,
  desktopExchangeSchema,
  REFERRAL_CODE_INPUT_MAX,
  PROMOTER_CHANNELS_MAX,
  PROMOTER_CHANNEL_INPUT_MAX,
  PROMOTER_PLAN_INPUT_MAX,
  SIGNUP_REFERRAL_SOURCES,
  signupVerifySchema,
  SIGNUP_CODE_REGEX,
  setupStudioSchema,
  createTeamStudioSchema,
  updateStudioSchema,
  SLUG_REGEX,
  RESERVED_STUDIO_SLUGS,
  STUDIO_SLUG_BOUNDS,
  loginSchema,
  chatMessageSchema,
  SELECTED_NODE_NAME_MAX,
  spaceRequestInputSchema,
  sharedSpaceSchema,
  chatDocumentBlockSchema,
  spaceRequestAnswerSchema,
  chatAttachedChipSchema,
  taskCreateSchema,
  understandSchema,
  transcribeSchema,
  nodeHistorySnapshotSchema,
  DOCUMENT_VERSION_NAME_MAX_CHARS,
  documentVersionSaveSchema,
  documentVersionRenameSchema,
  documentVersionListQuerySchema,
  documentVersionScopeSchema,
  canvasPasteSchema,
  pastePairSchema,
  pasteHistoryItemSchema,
  projectCreateSchema,
  checkoutSchema,
  paymentConfirmSchema,
  paymentCancelSchema,
  paymentHistoryQuerySchema,
  subscriptionPlanSchema,
  subscriptionQuoteSchema,
  subscriptionChangeSchema,
  paginationSchema,
  chatConversationsQuerySchema,
  chatOpenSchema,
  chatEarlierMessagesQuerySchema,
  chatCreateConversationSchema,
  chatUpdateConversationSchema,
  chatMoveConversationSchema,
  chatAgentStatusAnswerSchema,
  chatSetModelSchema,
  CHAT_MESSAGE_MAX_CHARS,
  AGENT_INSTRUCTIONS_MAX_CHARS,
  agentInstructionsQuerySchema,
  agentInstructionsSaveSchema,
  chatAgentStatusQuerySchema,
  CONVERSATION_TITLE_MAX_CHARS,
  PROJECT_NAME_MAX_CHARS,
  projectNameSchema,
  sceneGenerationBodySchema,
  AGENT_AVATAR_COLORS,
  AGENT_ROLE_TEMPLATE_KEYS,
  agentAvatarColorAbove,
  AGENT_ROLE_PROMPT_MAX_CHARS,
  AGENT_AVATAR_EMOJI_MAX_CHARS,
  agentAvatarEmojiSchema,
  agentAvatarSchema,
  agentRoleSchema,
  agentProfileSchema,
} from "@shared/schemas/index.js";

export type {
  RegisterInput,
  SignupReferralSource,
  SignupVerifyInput,
  SetupStudioInput,
  CreateTeamStudioInput,
  UpdateStudioInput,
  LoginInput,
  ChatMessageInput,
  ChatSpaceContext,
  SpaceRequestInput,
  SharedSpace,
  SpaceRequestAnswer,
  ChatAttachedChip,
  ChatSpace,
  ChatSelectedNode,
  ChatCanvasDetail,
  ChatDocumentBlock,
  TaskCreateInput,
  UnderstandInput,
  TranscribeInput,
  CanvasPasteInput,
  CanvasPasteAnswer,
  PastePair,
  PasteHistoryItem,
  ProjectCreateInput,
  CheckoutInput,
  PaymentConfirmInput,
  PaymentCancelInput,
  PaymentHistoryQuery,
  PaginationInput,
  ChatConversationsQueryInput,
  ChatCreateConversationInput,
  ChatUpdateConversationInput,
  ChatMoveConversationInput,
  ChatSetModelInput,
  AgentInstructionsSaveInput,
  AgentInstructionsView,
  ChatAgentStatusAnswer,
  ChatPendingItem,
  ChatSendAnswer,
  ChatSyncAnswer,
  ChatStopAnswer,
  ChatQueueRemoveAnswer,
  SceneGenerationAnswer,
  SceneGenerationBody,
  AgentAvatarColor,
  AgentRoleTemplateKey,
  AgentAvatar,
  AgentRole,
  AgentProfile,
} from "@shared/schemas/index.js";

export {
  t,
  tRich,
  setLocale,
  getLocale,
  getActiveLocale,
  getAvailableLocales,
  mergeLocaleMessages,
  setLocaleMessages,
  setEveryLocaleMessages,
  EVERY_LOCALE_KEYS,
  setLocaleResolver,
  onLocaleChange,
  resetLocales,
} from "@shared/i18n/index.js";
export type { Locale } from "@shared/i18n/index.js";
export { directionOf, englishNameOf, INTERFACE_LOCALES, INTERFACE_LOCALE_CODES, matchInterfaceLocale } from "@shared/i18n/interface-locales.js";
export type { InterfaceLocale } from "@shared/i18n/interface-locales.js";
export { firstStrongDirection, isolate } from "@shared/i18n/text-direction.js";
export { officialSiteLocale } from "@shared/official-site.js";
export { modelDescriptionText, modelValueName, setModelWords, switchHintText, voiceDescriptionText } from "@shared/i18n/value-names.js";
export type { ModelWords } from "@shared/i18n/value-names.js";

export {
  projectMetaDocName,
  canvasSpaceDocName,
  documentSpaceDocName,
  timelineSpaceDocName,
  threeDSpaceDocName,
  webAnimationSpaceDocName,
  spaceContentDocName,
  parseDocName,
  isProjectScopedDocName,
  spaceContentRowPattern,
} from "@shared/yjs-doc-names.js";
export type { DocKind, ParsedDocName } from "@shared/yjs-doc-names.js";

export { COLLAB_DOCUMENT_TOO_LARGE_REASON, COLLAB_REAUTH_REASONS, isReauthCloseReason } from "@shared/collab-close-reasons.js";
export { DOC_SIZE_ACK_PARAM, DOC_SIZE_EVENT_BYTES, DocSizeSeenSchema, DocSizeStatusSchema } from "@shared/doc-size.js";
export type { DocSizeSeen, DocSizeStatus } from "@shared/doc-size.js";
export { LOCAL_AGENT_COLLAB_TOKEN, READ_ONLY_COLLAB_TOKEN } from "@shared/collab-tokens.js";
export { readDocumentSchema, type ReadDocument } from "@shared/types/read-document.js";
export { localToolCallSchema } from "@shared/schemas/local-tool-call.js";
export { FOLLOWING_TABLE, followingDeclarationSchema, followingEntrySchema } from "@shared/following-table.js";
export type { FollowingDeclaration, FollowingEntry } from "@shared/following-table.js";
export { COLLAB_CHUNK_ACK, COLLAB_FRAME_MAX_BYTES, collabChunkHeaderSchema, sendInChunks } from "@shared/collab-frame-chunks.js";

export {
  confirmsSync,
  SyncConfirmRequestSchema,
  SyncConfirmedResponseSchema,
} from "@shared/sync-receipt.js";
export type { SyncConfirmRequest, SyncConfirmedResponse } from "@shared/sync-receipt.js";

export { GENERATION_PAUSED_REASON, REQUEST_SHAPE_PARAMS, REQUEST_SHAPE_REASON } from "@shared/api/error-reason.js";
export {
  DOCUMENT_STYLES_MAX,
  DOCUMENT_STYLE_NAME_MAX,
  DOCUMENT_STYLE_TEXT_MAX,
  META_DOCUMENT_STYLES,
  META_DOCUMENT_STYLES_DEFAULT,
  documentStyleEntrySchema,
  readDocumentStyles,
  type DocumentStyle,
  type DocumentStyles,
  SETTING_FIELDS,
  SETTING_KINDS,
  extractElementSchema,
  mergeExtractItems,
  mergeTarget,
  type ExtractItem,
  type ExtractItemOf,
  type MergeEntry,
  type SettingField,
  type SettingKind,
} from "@shared/document-settings.js";
export {
  TEXT_TOOL_INSTRUCTIONS_MAX,
  TEXT_TOOL_LANGUAGES,
  TEXT_TOOL_TONES,
  type TextToolLanguage,
  type TextToolTone,
} from "@shared/text-tools.js";

export {
  addressWithoutQuery,
  errorMonitoringDataCollection,
  errorMonitoringEnvironmentName,
  errorMonitoringRelease,
  eventWithoutSecrets,
  isSentryDsn,
  requestWithoutQuery,
  type ErrorMonitoringDataCollection,
  type ErrorMonitoringEnvironment,
} from "@shared/error-monitoring.js";

export {
  documentBodyFragment,
  documentCommentThreads,
  webAnimationAnnotationThreads,
  encodeInitialSpaceContent,
} from "@shared/document-body.js";

export {
  applyDocumentUpload,
  documentUploadFailure,
  DOCUMENT_MEDIA_BLOCK_TYPES,
  landDocumentUpload,
  UPLOAD_FAILURE_ATTR,
  UPLOAD_HOME_ATTR,
  UPLOAD_RETRYABLE_ATTR,
  UPLOAD_STATE_ATTR,
  type DocumentUploadEvent,
  type DocumentUploadResult,
  type PendingFailureReason,
  type UploadFailure,
} from "@shared/document-upload.js";

export {
  TimelineRateSchema,
  TimelineSettingsSchema,
  TimelineTrackSchema,
  TimelineVideoSourceSchema,
  TimelineImageSourceSchema,
  TimelineAudioSourceSchema,
  TimelineSourceSchema,
  TimelineVideoClipSchema,
  TimelineImageClipSchema,
  TimelineAudioClipSchema,
  TimelineTextClipSchema,
  TimelineWebAnimationClipSchema,
  TimelineUploadClipSchema,
  TimelineClipSchema,
  TimelineDocumentV1Schema,
  TIMELINE_MAIN_TRACK_ID,
  TIMELINE_MAX_GAIN,
  TIMELINE_SCHEMA_VERSIONS,
  isPresentableTimelineClip,
  isTimelineSchemaVersion,
} from "@shared/timeline/schema.js";
export type {
  TimelineRate,
  TimelineSettings,
  TimelineTrack,
  TimelineVideoSource,
  TimelineImageSource,
  TimelineAudioSource,
  TimelineSource,
  TimelineVideoClip,
  TimelineImageClip,
  TimelineAudioClip,
  TimelineTextClip,
  TimelineWebAnimationClip,
  TimelineWebAnimationContentBinding,
  TimelineUploadClip,
  TimelineClip,
  TimelineDocumentV1,
} from "@shared/timeline/schema.js";
// The web-animation contracts are exported from `@breatic/shared/space-content` only: their schemas are built at
// module load from the Timeline schemas, which share a bundle chunk with Yjs, and the main entry is in every page.
export {
  assertTimelineRate, durationToFrames, timelineDurationFraction, timelineSourceRoom, timelineUploadExtent,
} from "@shared/timeline/time.js";
export type { TimelineFraction, TimelineSourceExtent } from "@shared/timeline/time.js";
export { compareTimelineIds, orderedTimelineClips } from "@shared/timeline/order.js";
export {
  TIMELINE_TEXT_FONT_FAMILIES, TIMELINE_TEXT_STYLE, TimelineFontFaceSchema, TimelineFontFacesSchema, TimelineFontGlyphSchema,
  TimelineFontGlyphsSchema, timelineFontFilesMatch,
} from "@shared/timeline/text.js";
export type { TimelineFontGlyph } from "@shared/timeline/text.js";
export type { TimelineFontFace } from "@shared/timeline/font-face.js";
export { MAX_TIMELINE_ASSET_PAGE_SIZE, TIMELINE_PREVIEW_DEFAULTS } from "@shared/timeline/api.js";
export type { TimelineClientLimits, TimelinePreviewSyncLimits } from "@shared/timeline/api.js";
export {
  TIMELINE_LAYER_TRANSFORM_LIMITS,
  clampTimelineScale,
  normalizeTimelineLayerTransform,
  roundTimelineFrameOffset,
  sameTimelineLayerTransform,
  timelineLayerBase,
  timelineLayerContains,
  timelineLayerCorners,
  timelineLayerFrameOffset,
  timelineLayerOffsetPixels,
  timelineLayerStyle,
} from "@shared/timeline/layer-geometry.js";
export type { TimelineLayerBox, TimelineLayerFrame, TimelineLayerStyle, TimelineLayerTransform } from "@shared/timeline/layer-geometry.js";
export { TIMELINE_FRAME_PRESETS, TIMELINE_FRAME_PRESET_KEYS, timelineFramePresetOf } from "@shared/timeline/frame-presets.js";
export type { TimelineFramePreset } from "@shared/timeline/frame-presets.js";

export {
  DOCUMENT_SCHEMA,
  DOCUMENT_SCHEMA_META_KEY,
  DOCUMENT_SCHEMA_VERSION,
  documentSchemaDiffers,
  documentSchemaMatches,
  documentSchemaVersion,
  publishedSchemaVersion,
} from "@shared/document-schema.js";

export type { DocumentSchema } from "@shared/document-schema.js";

export {
  ADJUST_RANGES,
  adjustTerms,
  defaultAdjustValue,
  isAdjustValueNeutral,
  parseAdjustValue,
  buildAdjustVideoFilter,
} from "@shared/adjust-value.js";
export type { AdjustRange, AdjustTerms, AdjustValue } from "@shared/adjust-value.js";
export {
  EQ_BANDS_HZ,
  EQ_GAIN_RANGE,
  EQ_PRESETS,
  eqPresetKey,
  PEAK_LIMITER,
  buildEqFilter,
  defaultEqValue,
  eqValueOfPreset,
} from "@shared/audio-eq.js";
export type { EqPreset, EqValue } from "@shared/audio-eq.js";
export {
  DYNAMICS_PRESETS,
  dynamicsPresetKey,
  DYNAMICS_RANGES,
  buildCompressorFilter,
  defaultDynamicsValue,
  dynamicsValueOfPreset,
} from "@shared/audio-dynamics.js";
export type { DynamicsField, DynamicsPreset, DynamicsSettings, DynamicsValue } from "@shared/audio-dynamics.js";
export { DENOISE_NOISE_FLOOR_DB, denoiseReductionDb } from "@shared/audio-denoise.js";
export { formatBytes } from "@shared/format-bytes.js";


// The confirmation email names the instant the window closes, in the buyer's
// zone and in UTC; the eligibility rule beside it asks whether that instant
// has passed. Both the server and the refunds screen read that rule, and they
// read this one copy of it.
export {
  refundWindowCloses,
  withinRefundWindow,
} from "@shared/refund-window.js";
// Run-once requests: the server keeps a finished answer for the scope's
// retention, the browser stops re-sending before that. Both read this copy.
export {
  IDEMPOTENCY_SCOPES,
  IDEMPOTENCY_RETENTION_SECONDS,
  IDEMPOTENCY_CLIENT_MARGIN_SECONDS,
  idempotencyRetryDeadline,
} from "@shared/idempotency.js";
export type { IdempotencyScope } from "@shared/idempotency.js";
export {
  REFUND_LIFECYCLES,
  refundRefusal,
} from "@shared/refund-eligibility.js";
export type {
  RefundCandidate,
  RefundRefusal,
} from "@shared/refund-eligibility.js";

export { newId, deriveId } from "@shared/ids.js";

// The three gates on a capped list param — the panel while picking, the server
// before enqueue, the worker before mapping to vendor names — read one number,
// so a submission the panel allowed is never the one the worker truncates.
export { completeEntries, itemCap, isPresent, usableUrls } from "@shared/item-cap.js";
export type { CappedParam } from "@shared/item-cap.js";
export { joinSlotFiles, neutralReference } from "@shared/join-slot-files.js";
export { cameraPrompt, paramsToSend, type SendableModel, type SendableParam, type SendableRun } from "@shared/send-params.js";
export type { JoinDeclarations, JoinedRun } from "@shared/join-slot-files.js";
export {
  addShot,
  enterCustom,
  removeShot,
  retotal,
  stepShot,
} from "@shared/storyboard-durations.js";
export { modelLabel, type NamedModel } from "@shared/model-label.js";
export {
  CAMERA_COMMANDS,
  CAMERA_COMMAND_AXES,
  CAMERA_COMMANDS_PER_BRACKET,
  STATIC_SHOT,
  cameraCommandBracket,
  isCameraCommand,
  type CameraCommand,
  type CameraCommandAxis,
} from "@shared/camera-commands.js";
export {
  CAMERA_ANGLE_AXES,
  CAMERA_ANGLE_GRID,
  DEFAULT_CAMERA_ANGLE,
  DEFAULT_LIGHT_ANGLE,
  LIGHT_ANGLE_AXES,
  LIGHT_ANGLE_GRID,
  nearestCameraAngle,
  stepCameraAngle,
  type AngleGrid,
  type CameraAngle,
  type CameraAngleAxis,
} from "@shared/camera-angle.js";
export {
  AUTO_LIGHT_SWATCH,
  LIGHT_COLORS,
  LIGHT_INTENSITIES,
  LIGHT_QUALITIES,
  lightColorOf,
  lightDirectionPhrase,
  type LightColorTerm,
} from "@shared/relight-terms.js";
export { appliesInMode, paramsForMode } from "@shared/param-modes.js";
export {
  effectiveShots,
  storyboardPrompt,
  storyboardSpec,
} from "@shared/storyboard.js";
export type { ShotsChoice, StoryboardShotInput, StoryboardSpec } from "@shared/storyboard.js";
export { missingSources, fitsSomeMode } from "@shared/missing-sources.js";
export { formatCredits } from "@shared/format-credits.js";
export { formatPrice } from "@shared/format-price.js";
export { ceilToCreditCent } from "@shared/credit-cent.js";
export { OUTPUT_COUNTS, OUTPUT_COUNT_TASK_TYPES, outputCountFor, outputCountsFor, requestsFor, type ModelOutputCounts, type OutputCount } from "@shared/output-count.js";
export type { NodeResultCell } from "@shared/types/canvas-node.js";
export { draftInfoSchema, draftOfSchema, finalModelOf, finalParamsOf, type DraftOf } from "@shared/draft.js";
export { POSE_BUILD, POSE_HEIGHT, POSE_MAX_FIGURES, POSE_SIDE, POSE_SIZE, poseSceneOf, poseSceneSchema, type PoseFigure, type PoseScene } from "@shared/canvas/pose.js";
export type { MissingSource, SourceSlot, SourcedModel } from "@shared/missing-sources.js";

// The tab bar belongs to one browser; these are the pure ordering rules the
// reducer and the Space drawer call.
export {
  applyTabMove,
  initialOpenTabIds,
  sameTabOrder,
  spacesNewestFirst,
  type TabOrderEntry,
} from "@shared/tab-order.js";

// How many beats in a row may go missing before the agent chat stream is
// called dead. How often they arrive is `config/agent.yaml`'s, served to the
// browser at `GET /chat/stream-config`.
export { canvasesRead, documentsRead, spaceReadDescription, spacesForModel, summariesOf } from "@shared/agent/space-read.js";
export type { SharedSpaceSummary } from "@shared/agent/space-read.js";
export { SSE_HEARTBEAT_MISSES_ALLOWED } from "@shared/agent/heartbeat.js";
export { cleanTextParams, extractPromptText, type TextParamSpec } from "@shared/agent/extract-prompt.js";
export { applyForces, applyForcesInMode, asFilled, boundsOf, checkParamCombination, gateHolds, gateParams, promptTaken, resolveParams } from "@shared/param-resolution.js";
export { modesOf, picturesOf } from "@shared/scene-generation.js";
export type { AppliedForces, ParamViolation, ResolvableModel, ResolvableParam } from "@shared/param-resolution.js";
export { ASK_AWAITING_DATA_PART, BLOCKED_DATA_PART, FAILED_DATA_PART, INTERRUPTED_DATA_PART, TRUNCATED_DATA_PART, UNFINISHED_TURN_DATA_PARTS, USER_MESSAGE_DATA_PART } from "@shared/agent/turn-parts.js";
export { stripUnicodeTags } from "@shared/agent/strip-unicode-tags.js";
export { dsmlBlockStart, dsmlHeldFrom, stripDsml } from "@shared/agent/dsml.js";
export {
  ATTACHMENT_DATA_PART,
  attachmentMarker,
  attachmentPart,
  attachmentSection,
  attachmentTitle,
  chipOfPart,
  messageLength,
  messageSegments,
  referenceCount,
  resolvedSegments,
  wordsForTitle,
  writeReferences,
} from "@shared/agent/attachments.js";
export type { AttachmentDataPart, MessageSegment, ResolvedSegment } from "@shared/agent/attachments.js";
export {
  answersMismatch,
  ASK_USER_OTHER_MAX_CHARS,
  askUserAnswerSchema,
  askUserInputSchema,
  readQuestionnaire,
} from "@shared/agent/ask-user.js";
export type { AskUserAnswer, AskUserInput, AskUserQuestion, AskUserResult } from "@shared/agent/ask-user.js";
export {
  carrying,
  FAILURE_LINES,
  isUserLine,
  LEGACY_FAILURE_LINES,
  NEVER_RAN,
  NOTHING_SAID_WHY,
  toolFailureOf,
  TURNED_AWAY,
  wireLineOf,
} from "@shared/agent/tool-failure.js";
// The key two spellings of a page share, and the pages the Agent reads (inner#1664).
export { pageLinkKey } from "@shared/agent/page-links.js";
export {
  READ_PAGE_STATUSES,
  READ_PAGE_MAX_URL_CHARS,
  READ_PAGE_MAX_TITLE_CHARS,
  READER_UNREACHABLE_HEADER,
  webPageUrlSchema,
  readPagesRequestSchema,
  readPageResultSchema,
  readPagesAnswerSchema,
  readerServiceAnswerSchema,
  READER_SERVICE_PORT,
  type ReaderServiceAnswer,
  type ReadPageStatus,
  type ReadPagesRequest,
  type ReadPageResult,
  type ReadPagesAnswer,
} from "@shared/agent/read-pages.js";
export type {
  FailureLine,
  LegacyFailureLine,
  StoppedLine,
  ToolFailure,
  ToolFailureKind,
} from "@shared/agent/tool-failure.js";

// The one HTTP transport with retries — backend services and browser alike.
// Anything aimed at OUR OWN backend keeps using the browser's axios singleton;
// anything aimed outward (cloud storage, vendor APIs, arbitrary URLs) comes
// through here, on both sides of the wire (decided 2026-08-02).
//
// Two symbols for what it does, plus one for what it demands of a caller (see
// below). It does eight things — send, judge, wait, cap at three deliveries,
// hand over or throw, hold nothing, stop when the caller says so, abort a send
// that stalls — and no ninth, so there is nothing else worth naming here. Everything the loop needs internally (the judgement, its
// vocabulary, the sleep) stays inside: an export is a promise to somebody, and
// nobody outside this package needs those. Not even the options type: a caller
// writes the object inline and TypeScript's structural typing does the rest,
// so exporting a name nobody spells is surface for nothing.
//
// `exponentialJitterDelay` used to be on that list, on the same reasoning. It
// came off when the reasoning expired rather than because the rule bent:
// core's BullMQ retry strategy now calls it, so "nobody outside this package
// needs it" simply stopped being true. `fullJitter`, which it is built on,
// stays unexported — nobody outside calls that one. See below.
//
// It hands back the platform's own `Response` and holds nothing afterwards.
// Reading it — how long a read may stall, how large it may be, how to parse
// it — belongs to the caller: the HTTP client underneath already times a
// stalled read, and a second timer on top would be a duplicate with worse
// information (decided 2026-08-02). The one thing the transport does still
// answer for after handing over is the seventh item above: a caller who says
// it no longer wants the answer stops that read too, because the signal
// composed into the request stays attached to the body.
//
// The delivery count rides with the failure and never with the response: a
// caller holding a 200 has no use for "and it took two tries", while a caller
// holding a failure has a log line to write.
export { httpRequest, HttpRetryError } from "@shared/http/request.js";
export {
  assertBeforeDeadline,
  DeadlinePassed,
  untilDeadline,
  untilDeadlineIfAhead,
  type UntilDeadline,
} from "@shared/http/deadline.js";
export { readWithin, readBytesWithin, BodyTooLarge, EmptyBody } from "@shared/http/read-within.js";

// Beside the transport because it undoes what the transport did: a request
// that was retried is reported as "failed after N attempts", and which
// failure it was sits underneath that sentence.
export { reasonOf } from "@shared/http/reason.js";

// The ceiling on `timeoutMs`, exported because asking callers to compute their
// own deadline while keeping the range they must land in inside an error
// message is only half a contract. A caller whose deadline comes from config
// (`size / rate`) has to be able to refuse an unusable pair where the operator
// can still read the complaint, rather than at the moment someone uploads.
// This is not one more thing the transport does — it is the bound the second
// parameter already had, said out loud.
export { DEFAULT_TIMEOUT_MS, MAX_TIMER_MS } from "@shared/http/constants.js";
export { originMatches } from "@shared/http/origin-matches.js";
export { isReachableAddress } from "@shared/http/reachable-address.js";
// Text the database can store, which what programs and models write is made into.
export { asStorable, holdsOnlyStorableText, isStorableText, storableText } from "@shared/storable-text.js";

export {
  clearRegisteredSecrets,
  redactErrorInPlace,
  OWN_TOKEN_PREFIXES,
  ownTokenFrom,
  redactErrorText,
  redactRegistered,
  redactText,
  redactValue,
  registerSecret,
  unregisterSecret,
  isRegisteredSecret,
} from "@shared/secret-redaction.js";

// The one backoff function with a consumer outside this package.
// `packages/core/src/infra/retry.ts` held a byte-identical copy of the backoff
// maths, because the transport lives here and `shared` cannot import `core` —
// the dependency runs the other way, so during the migration a second copy was
// the only option. Every caller of core's copy has since moved onto the
// transport except its BullMQ job-retry strategy, which is backend-only
// plumbing and stays where it is; it now calls this instead of a twin.
//
// `fullJitter` is deliberately NOT exported alongside it. It is what this one
// is built on, so the pull to export the pair is real — but the criterion is
// whether something outside the package calls it, and nothing does. Exporting
// a symbol because its neighbour earned it is how a barrel stops meaning
// anything.
//
// Deleting the twin is the point. Two copies of one formula are two things to
// change and one of them will be forgotten — the copy carried a comment
// saying exactly that, and now neither has to.
export { exponentialJitterDelay } from "@shared/backoff.js";

// The upload ticket (#173). Its two consumers sit on opposite sides of a
// runtime boundary: our server mints one, the ingest Worker verifies it, and
// Cloudflare Workers cannot load `@breatic/core` — every backend package below
// this one reaches for a `node:` module somewhere in its import graph. The
// package rule reads "does web use it? no → core", and web does not use this;
// it is here because it is the one package the Worker can load at all, and
// because a second copy of a signature format is how the two sides drift into
// rejecting each other's tickets.
export {
  MIN_PART_SIZE_BYTES,
  signUploadTicket,
  verifyUploadTicket,
  type UploadTicketPayload,
  type UploadTicketRejection,
  type UploadTicketVerification,
} from "@shared/upload/ticket.js";
// The credential a part carries, beside the ticket for the same reason: the
// Worker verifies one on every part, and our server verifies the last one when
// it drives the finish, reading the key out of the signature rather than off
// the request body.
export {
  signSessionToken,
  verifySessionToken,
  type PartLayout,
  type SessionTokenPayload,
} from "@shared/upload/session-token.js";
export {
  UPLOAD_STATUS_MAX_KEYS,
  STUDIO_PAGE_POLL_DEFAULT_MS,
  COPYING_POLL_MAX_IDS,
  type UploadStatus,
  type UploadStatusResult,
} from "@shared/upload/upload-status.js";
export { uprightKeyFor, type UprightCopy } from "@shared/upload/upright.js";
export {
  chooseFrameGridRate, isVariableFrameRate, needsEditFile, sourceDecodeKey,
  SOURCE_DECODE_KEYS,
  type DecodeKeySource, type EditFileFacts, type FrameGridRate, type FrameGridRateInput, type FrameGridRateStep,
  type FrameGridScanReason, type FrameRate, type SourceDecodeKey, type VariableFrameRateFacts,
} from "@shared/upload/frame-grid-rate.js";
export {
  GRID_RULES_VERSION, audioGridEnd, decodePrerollFrames, gridFilterChain, gridLandingLate,
  gridSeekPosition, planFrameGrid, sourceKeyframeStats,
  type AudioLastPacket, type DecodePrerollInput, type FrameGrid, type FrameGridInput, type GridLanding,
  type GridSeekInput, type SeekGrid, type SourceKeyframeStats, type SourcePacket,
} from "@shared/upload/frame-grid.js";
// Why a task failed, as a code rather than a sentence: the writer is a server
// and the user is whoever opens the list, in their own language.
export {
  ACCOUNT_KEY_FAILURE_KINDS,
  ACCOUNT_KEY_FAILURE_REASONS,
  TASK_FAILURE_REASONS,
  encodeTaskFailure,
  readTaskFailure,
  type AccountKeyFailureKind,
  type AccountKeyFailureReason,
  type TaskFailureDetail,
  type TaskFailureReason,
} from "@shared/types/task-failure.js";
// Which media the understanding endpoint takes. Both ends ask it: the browser
// before it builds anything, the backend before it sends bytes.
export {
  AUDIO_FORMAT_NAMES,
  IMAGE_TYPES,
  IMAGE_FORMAT_NAMES,
  VIDEO_FORMAT_NAMES,
  audioFormatOf,
  videoFormatOf,
  type AudioFormat,
  type VideoFormat,
} from "@shared/understand/media-formats.js";
export { UNDERSTAND_MODEL } from "@shared/understand/pinned-model.js";
export { NODE_TASK_ACTIONS } from "@shared/types/node-task.js";
export type { NodeTaskAction, NodeTaskEntry } from "@shared/types/node-task.js";
// The one word each format goes by on screen, asked by both gates that name a
// format while refusing a file.
export {
  formatNameOf,
  formatPhrase,
} from "@shared/media/format-names.js";
// What a stored asset is called, which is the last segment of the address it
// is stored at — read by both ends that name a file while refusing it.
export { assetNameFromUrl } from "@shared/media/asset-name.js";
export {
  bisectMediaCore,
  expandMediaDecodeWindow,
  LongMediaPlanTooLongError,
  planLongMediaSegments,
  type MediaCoreInterval,
  type MediaDecodeWindow,
  type LongMediaInputRange,
  type LongMediaPlanLimits,
  type LongMediaPlannedSegment,
} from "@shared/media/long-media-interval.js";
export {
  MediaInputDescriptorSchema,
  type MediaInputDescriptor,
} from "@shared/media/long-media-schema.js";
export {
  LongMediaProbeReportSchema,
  LongMediaInputSchema,
  readLongMediaProbeReport,
  type LongMediaProbeReport,
} from "@shared/media/long-media-probe.js";
export {
  computeLongMediaInputsDigest,
  LongMediaPlanRequestSchema,
  readLongMediaPlanRequest,
  type LongMediaPlanRequest,
} from "@shared/media/long-media-plan.js";
export {
  computeLongMediaJobRequestDigest,
  LongMediaJobRequestSchema,
  readLongMediaJobRequest,
  verifyLongMediaJobRequest,
  type LongMediaJobPayload,
  type LongMediaJobRequest,
  type LongMediaSourceReference,
} from "@shared/media/long-media-job.js";
// The media fields a result puts on a node, written the same way by collab
// when a task settles and by the canvas when a user restores one.
export {
  fillResultMedia,
  missingNodeMedia,
  NODE_MEDIA_KEYS,
  nodeMediaEntries,
  nodeMediaOf,
  writeNodeMedia,
  type NodeMediaFields,
} from "@shared/canvas/node-media.js";
// Review annotations on media nodes (inner#2222): the thread map's key and the anchor format.
export {
  MEDIA_ANNOTATION_NODE_TYPES,
  MEDIA_ANNOTATION_THREADS_KEY,
  MarkObjectSchema,
  MediaAnnotationAnchorSchema,
  isMediaAnnotationNodeType,
  readMediaAnnotationAnchor,
  type MarkObject,
  type MediaAnnotationAnchor,
  type MediaAnnotationNodeType,
} from "@shared/canvas/media-annotation.js";
export {
  GENERATION_TEMPLATES,
  TEMPLATE_GOALS,
  templateAnchor,
  templateGoalsFor,
  templateNodeWords,
  templateStylePart,
  templatesFor,
  type GenerationTemplate,
  type TemplateEdge,
  type TemplateGenerateNode,
  type TemplateGoal,
  type TemplateInput,
  type TemplateNodeKey,
  type TemplateNodeWords,
  type TemplateResourceNode,
  type TemplateTextNode,
  type TemplateLine,
  type TemplateShot,
  type TemplateTriggers,
} from "@shared/canvas/generation-templates.js";
export {
  TEMPLATE_STYLE_SETS,
  templateStyleKey,
  templateStyleWords,
  templateStyleSet,
  templateStylesOf,
  type TemplateStyle,
  type TemplateStyleSet,
  type TemplateStyleSetId,
  type TemplateStyleIdentity,
} from "@shared/canvas/template-styles.js";
export { matchTemplateStyle, type TemplateNodePlace } from "@shared/canvas/template-style-match.js";
export { readTemplateStyle, setTemplateStyle, storedParagraphWords, TEMPLATE_STYLE_ATTR, templateStyleEdited, templateStyleOf, type TemplateStyleRecord } from "@shared/canvas/template-style-record.js";
export { RETIRED_MODELS, currentModelName, withCurrentModelNames, type NodeModelFields } from "@shared/canvas/retired-models.js";
export { audioBitrates, isRemade, limitsOf, mediaLimitSchema, mediaRefusals, nextLongEdge, pictureLongEdge, type MediaFacts, type MediaLimit, type MediaParam, type MediaRefusal } from "@shared/media-limits.js";
export { inputRefusalText, refusalFacts, type InputLimitShape, type InputRefusalShape, type RefusalShown } from "@shared/input-refusal.js";
export {
  STAND_IN_ON,
  dialogueSideOf,
  dialogueSpeakers,
  dialogueText,
  isStandInOn,
  lineSpeakers,
  planDialogueLines,
  speakersShort,
  standInOf,
  typedSpeaker,
  wireParams,
  withStandInOn,
  type DialogueLine,
  type LinePlan,
  type StandIn,
  type StandInModel,
} from "@shared/canvas/dialogue.js";
export {
  expandTemplate,
  keyStanding,
  matchTemplateInstance,
  templateGuideNode,
  templateMarkTargets,
  templateNodeDefaults,
  templateNodeParams,
  templateSkeleton,
  type TemplateExpansionInput,
  type TemplateExpansionResult,
  type TemplateGraph,
  type TemplateGraphNode,
  type TemplateInstanceMatch,
  type TemplateKeyMatch,
  type TemplateMarkTarget,
  type TemplateSkeleton,
} from "@shared/canvas/template-expansion.js";
// Plain text in and out of a text node's body ships at
// `@breatic/shared/canvas/text-body` — that file says why it is not here.

export {
  agentPictureKeyFor,
  agentPictureSpecSchema,
  type AgentPictureSpec,
  type AgentPictureRead,
  copySourceKey,
} from "@shared/upload/agent-picture.js";
export { modelAudioKeyFor, modelAudioSpecSchema } from "@shared/upload/model-audio.js";
export type { ModelAudioRead, ModelAudioSpec } from "@shared/upload/model-audio-types.js";

// Sending bytes to the ingest Worker. Whoever holds them sends them: the
// browser for a file a person picked, our own backend for what it produced
// itself -- one implementation, so "every asset reaches R2 through the ingest
// Worker" is not a rule each caller is trusted to follow.
export {
  openUploadAtIngest,
  sendBytesToIngest,
  readStoredMediaAtIngest,
  UploadHttpError,
  type UploadClientConfig,
  type IngestTarget,
  type OpenedIngestTarget,
  type MediaLimits,
  type HeldUpload,
  type PartReceipt,
  type IngestMeasurements,
  type IngestRun,
  type MediaNumbers,
  PREVIEW_OUTCOMES,
  type PreviewOutcome,
  type StoredMediaRead,
} from "@shared/upload/ingest-client.js";
// The mini-tool container job protocol, read by the worker and the ingest Worker.
export {
  miniToolJobRequestSchema,
  readMiniToolJob,
  readMiniToolJobReport,
  submitMiniToolJob,
  MINI_TOOL_JOB_MAX_EXTRA_INPUTS,
  MINI_TOOL_JOB_MAX_OUTPUTS,
  type MiniToolJobOutput,
  type MiniToolJobReport,
  type MiniToolJobRequest,
} from "@shared/upload/mini-tool-job.js";
export {
  miniToolPlanRecipeSchema,
  miniToolPlanLimitsSchema,
  miniToolPlanJobRequestSchema,
  miniToolPlanJobReportSchema,
  miniToolPlanColorInputsSchema,
  miniToolPlanGridCountSchema,
  miniToolPlanAccess,
  sameMiniToolPlanJob,
  readMiniToolPlanJobReport,
  type MiniToolPlanRecipe,
  type MiniToolPlanPixelRect,
  type MiniToolPlanFrameCrop,
  type MiniToolPlanExact,
  type MiniToolPlanInterval,
  type MiniToolPlanGrid,
  type MiniToolPlanToolSource,
  type MiniToolPlanFrames,
  type MiniToolPlanChunkRef,
  type MiniToolPlanColorInputs,
  type MiniToolPlanEditEncode,
  type MiniToolPlanEditStitch,
  type MiniToolPlanStemMix,
  type MiniToolPlanLipsyncFaces,
  type MiniToolPlanLipsyncClip,
  type MiniToolPlanLipsyncStem,
  type MiniToolPlanLipsyncComposite,
  type MiniToolPlanDetectorProfile,
  type MiniToolPlanAnalysisTarget,
  type MiniToolPlanTarget,
  type MiniToolPlanFrameTarget,
  type MiniToolPlanJobRequest,
  type MiniToolPlanJobReport,
  type MiniToolPlanAccess,
} from "@shared/upload/mini-tool-plan-job.js";
export { submitMiniToolPlanJob, readMiniToolPlanJob, readMiniToolPlanJobById } from "@shared/upload/mini-tool-plan-client.js";
export { containerUsageSchema, type ContainerUsage } from "@shared/upload/container-usage.js";
// Completion messages the ingest Worker writes and our services pull (inner#2072).
export {
  COMPLETION_KINDS,
  COMPLETION_STATUSES,
  SERVER_INBOX_PREFIX,
  SHARED_COMPLETION_OUTBOX,
  completionAckRequestSchema,
  completionMessageSchema,
  completionOutboxName,
  completionPullRequestSchema,
  completionPullResponseSchema,
  completionWaiterSchema,
  halfWidthRollSchema,
  modelStepOutputSchema,
  storageReportSchema,
  type AssetMediaMessage,
  type CompletionAckRequest,
  type CompletionMessage,
  type HalfWidthRoll,
  type ModelStepOutput,
  type CompletionPullRequest,
  type CompletionWaiter,
  type LeasedCompletion,
  type StorageReport,
} from "@shared/upload/completion.js";
export {
  ReadRequestRunning,
  readRequestFailure,
  ackCompletionsAtIngest,
  cancelMediaReadAtIngest,
  cancelPageReadAtIngest,
  pullCompletionsAtIngest,
  mediaReadResultOf,
  pageReadResultOf,
  readMediaReadAtIngest,
  readPageReadAtIngest,
  readWorkflowInstanceAtIngest,
  startFetchAtIngest,
  startMediaMeasureAtIngest,
  startMediaReadAtIngest,
  startPageReadAtIngest,
  startUploadFinishAtIngest,
  terminateWorkflowInstanceAtIngest,
  type CompletionPullResponse,
  type FetchStart,
  type MediaMeasureStart,
  type ReadRequestRecord,
  type WorkflowInstanceReading,
} from "@shared/upload/completion-client.js";
export {
  WORKFLOW_INSTANCE_PREFIXES,
  workflowInstanceId,
  type WorkflowInstancePrefix,
} from "@shared/upload/workflow-instance-id.js";
// The encoding those credentials use, exported for the session token the
// Worker signs with the same secret. `btoa` refuses anything outside latin1,
// and a storage key's extension comes from a filename we let be any Unicode.
export {
  encodeBase64Utf8,
  decodeBase64Utf8,
  encodeBase64Bytes,
  decodeBase64Bytes,
} from "@shared/upload/base64.js";
// The credential format both halves of an upload use: our server signs the
// ticket and the session token with one secret, and the Worker verifies both.
export {
  signPayload,
  readSignedPayload,
  type SignedPayloadReading,
  type SignedPayloadRejection,
} from "@shared/upload/signed-payload.js";
// The one judgement a declared media type gets, wherever it arrives from: the
// ticket endpoint reads what a browser declares, the ingest Worker reads what
// a source URL's response declares, and both cut the value the same way.
export {
  reduceMediaType,
  canonicalMediaType,
  isUploadableMediaType,
  uploadableSpellings,
  uploadableFormatList,
  hasCoverFrame,
  extensionOfMediaType,
  MEDIA_EXTENSIONS,
} from "@shared/upload/media-type.js";
// A video tool's work object a model reads is keyed with its extension (inner#2048 §12.4).
export { modelReadWorkKeyFor, isWorkKeyOf } from "@shared/upload/model-read-work-key.js";
// Where a stored image's preview lives: one rule for the Worker that writes it
// and every page that shows it.
export {
  PREVIEW_SUFFIX,
  previewKeyFor,
  previewUrlFor,
  originalUrlFor,
  isStoredObjectUrl,
} from "@shared/upload/preview.js";
// Where a stored audio's peaks live and what they hold (inner#1305).
export { AUDIO_PEAK_COUNT, AUDIO_PEAK_MAX } from "@shared/audio-peaks.js";
export {
  PEAKS_SUFFIX,
  audioPeaksSchema,
  peaksKeyFor,
  peaksUrlFor,
  type AudioPeaks,
} from "@shared/upload/peaks.js";
// The type read off the bytes themselves. It lives beside the lists above
// because they answer two halves of one question: what these bytes are, and
// whether we take it.
export {
  sniffMimeType,
  sniffMimeTypeOfStream,
  SNIFF_WINDOW,
} from "@shared/upload/sniff-mime.js";
// A request body too large for the API, carried through storage instead
// (inner#1006): web writes it, the ingest Worker names it, the server reads it.
export {
  TRANSFER_KEY_DIR,
  TRANSFER_MEDIA_TYPE,
  TRANSFER_SIGNATURE,
  TransferDecodeError,
  decodeTransferBody,
  encodeTransferBody,
  type TransferDecodeReason,
} from "@shared/upload/transfer-format.js";
// Why the Worker refused, named on the answer. Four separate failures share
// one status, and a caller that has to tell them apart cannot do it from the
// status alone.
export {
  INGEST_FAILURE_HEADER,
  INGEST_FAILURE_CODES,
  INGEST_REFUSED_UNNAMED,
  INGEST_NO_ANSWER,
  INGEST_TYPE_NOT_REPORTED,
  INGEST_NOT_STARTED,
  INGEST_SETTLEMENT_CODES,
  readIngestFailureCode,
  type IngestFailureCode,
} from "@shared/upload/ingest-failure.js";
// Whether a Generate panel may execute, and what to say when it may not.
// In shared rather than in the panel because the proposal tool has to answer
// the same question about a group it is about to offer: two implementations of
// "would the panel refuse this" is the split #269 removes.
export {
  evaluateExecute,
  isExecuteButtonDisabled,
  refusalToastKey,
  REFUSAL_TOAST_KEY,
  type ExecuteGateInput,
  type ExecuteRefusal,
  type ExecuteVerdict,
} from "@shared/generate-guards.js";
// How many references a model takes, read the same way by the panels that
// draw the pool, the gate that refuses a submit over it, and the tool.
export { positiveCap, referenceCapExceeded } from "@shared/reference-cap.js";
export {
  REFERENCE_KINDS,
  referenceKinds,
  referencePool,
  type PoolPlace,
  type ReferenceKind,
  type ReferencePool,
} from "@shared/reference-pool.js";
export { REQUEST_NOTIFICATION_TYPES, isRequestNotification } from "@shared/request-notifications.js";
export { membershipSubscriptionSettledSchema, membershipSubscriptionSettledProjection } from "@shared/subscription-settled-notice.js";
export type { MembershipSubscriptionSettledNotice, MembershipSettlementProjection } from "@shared/subscription-settled-notice.js";
export {
  CONSENT_COOKIE_NAME,
  CONSENT_MAX_AGE_DAYS,
  ConsentSnapshotSchema,
  CONSENT_REVISION,
  NO_CONSENT,
  revisionInForce,
  requiresOptIn,
  type ConsentSnapshot,
} from "@shared/analytics/consent.js";
export {
  ANALYTICS_EVENT_NAMES,
  sanitizeEventProperties,
  type AnalyticsEventName,
  type AnalyticsProperties,
} from "@shared/analytics/events.js";
export {
  CONSENT_DATA_FIELDS,
  CONSENT_SOURCES,
  parseConsentChoices,
  parseConsentCookie,
  snapshotOf,
  type BrowserChoice,
  type BrowserChoices,
  type ConsentSource,
} from "@shared/analytics/consent-choices.js";
export {
  BrowserAdsSnapshotSchema,
  ReportedConsentSchema,
  adsAllowed,
  browserAdsConsent,
  type BrowserAdsSnapshot,
  type ConsentRecord,
  type ReportedConsent,
  type SeenChoice,
} from "@shared/analytics/ads-consent.js";
export {
  adClickFrom,
  CLICK_WINDOW_MS,
  parseAttribution,
  type AdClick,
  type Attribution,
  type AttributionTouch,
} from "@shared/analytics/attribution.js";

export {
  videoPresentationOriginalSchema,
  videoPresentationKeyFor,
  packedGeometrySchema,
  type PackedGeometry,
  type VideoPresentationOriginal,
  type VideoPresentationRect,
} from "@shared/upload/video-presentation.js";
export {
  classifyVideoSourceLedgerFailure,
  type VideoSourceLedgerFailureClass,
} from "@shared/upload/video-source-ledger.js";
export {
  readAlphaPackedManifest,
  VideoPresentationReadRefused,
} from "@shared/upload/read-alpha-packed-manifest.js";
export {
  videoPresentationVersionSchema,
  videoPresentationDisplaySchema,
  videoPresentationEditReceiptSchema,
  videoPresentationToolSourceSchema,
  sourceKeyframeStatsSchema,
  alphaPackedManifestSchema,
  alphaPackedManifestMatchesVersion,
  videoPresentationPlanSchema,
  videoPresentationRefSchema,
  videoPresentationPlanSha256,
  verifyVideoPresentationPlan,
  videoPresentationToolInputId,
  videoPresentationVersionId,
  type VideoPresentationVersion,
  type VideoPresentationDisplay,
  type VideoPresentationEditReceipt,
  type VideoPresentationToolSource,
  type AlphaPackedManifest,
  type VideoPresentationPlan,
  type VideoPresentationRef,
} from "@shared/upload/video-presentation-version.js";
export {
  videoPresentationSourceBindingSchema,
  videoPresentationResponseSchema,
  type VideoPresentationSourceBinding,
  type VideoPresentationResponse,
} from "@shared/upload/video-presentation-response.js";
export {
  videoPresentationAtIngest,
  prepareVideoPresentationAtIngest,
  readVideoPresentationPrepareAnswer,
  readVideoPresentationIngestSnapshot,
  stepVideoPresentationAtIngest,
  videoPresentationWorkKeyFor,
  videoPresentationObjectURL,
  videoPresentationPrepareAnswerSchema,
  videoPresentationEncodingSchema,
  videoPresentationProbeSchema,
  type VideoPresentationProbeFacts,
  videoPresentationChunkUnitSchema,
  videoPresentationChunkReportSchema,
  videoPresentationOutputReceiptSchema,
  videoPresentationOutputReceiptsSchema,
  videoPresentationDoneReceiptsSchema,
  x264PresetSchema,
  type VideoPresentationPrepareAnswer,
  type VideoPresentationEncoding,
  type VideoPresentationChunkUnit,
  type VideoPresentationChunkReport,
  type VideoPresentationOutputReceipt,
  videoPresentationIngestSnapshotSchema,
  videoPresentationIngestRequestSchema,
  videoPresentationIngestPreparationSchema,
  videoPresentationPricingSchema,
  videoPresentationProcessLimitsSchema,
  type VideoPresentationIngestRequest,
  type VideoPresentationIngestSnapshot,
  type VideoPresentationIngestPricing,
  type VideoPresentationAdmissionPolicy,
  type VideoPresentationIngestSourceBinding,
  type VideoPresentationIngestPreparation,
  type VideoPresentationProcessLimits,
  type VideoPresentationPricing,
  type VideoPresentationUsageFact,
} from "@shared/upload/video-presentation-ingest.js";
export { SCENE_OBJECT_NAME_MAX, SCENE_POSE_KEY_PREFIX, SCENE_POSE_KEY_MAX_LENGTH, SCENE_POSE_MAX_KEYS, SCENE_POSE_HIPS_KEY, SceneVectorSchema, SceneRotationSchema, SceneScaleSchema, SceneModelSchema, ScenePoseSchema, SceneObjectValuesSchema, SceneObjectSchema, gatherScenePose, expandScenePose, isSceneModelMediaType, isSceneLookImageMediaType,
  SCENE_LOOK_KEY_PREFIX, SCENE_LOOK_MAX_PARTS, SCENE_LOOK_DEFAULT_PART, SCENE_LOOK_FIELDS, SCENE_LOOK_PICTURE_COLOR, SCENE_LOOK_EMISSIVE_DEFAULT, SCENE_LOOK_REPEAT_MIN, SCENE_LOOK_REPEAT_MAX, SCENE_LOOK_OFFSET_MAX, SCENE_LOOK_ROTATION_MAX, SceneLookSchema, SceneLookPartSchema, SceneLookMapSchema, isSceneLookPartKey, gatherSceneLook, expandSceneLook,
  SCENE_LIGHT_TYPES, VIEWFINDER_RATIOS, DEFAULT_VIEWFINDER_RATIO, SCENE_FREE_RATIO_MIN, SCENE_FREE_RATIO_MAX, SCENE_FOCAL_LENGTH_MIN, SCENE_FOCAL_LENGTH_MAX, SCENE_FOCAL_LENGTH_DEFAULT,
  SCENE_SPOT_ANGLE_MIN, SCENE_SPOT_ANGLE_MAX, SCENE_SPOT_ANGLE_DEFAULT, SCENE_LIGHT_INTENSITY, SCENE_LIGHT_COLOR_DEFAULT, SCENE_AMBIENT_COLOR_DEFAULT, SCENE_AMBIENT_INTENSITY_DEFAULT, SCENE_AMBIENT_INTENSITY_MAX,
  SceneColorSchema, SCENE_CAMERA_KEYS, SCENE_LIGHT_KEYS, isSceneCamera, isSceneLight, compareDirectorRecords, nextDirectorNumber, isSceneModelFile,
  readSceneRecord, judgeSceneLookPicture, SCENE_LOOK_PICTURE_SETTLEMENTS } from "@shared/scene.js";
export type { SceneVector, SceneRotation, SceneModel, ScenePose, SceneLook, SceneLookPart, SceneLookField, SceneObjectValues, SceneObject, SceneEditableField, SceneImportLimits, SceneControlsConfig, SceneCaptureConfig,
  SceneLightType, ViewfinderRatio, SceneModelFile, SceneCameraObject, SceneLightObject, SceneDirectorConfig,
  SceneLookPictureOutcome, SceneLookPictureRefusal, SceneLookPictureSettlement } from "@shared/scene.js";
export { SCENE_FORMAT_VERSION, getSceneRootMap, initializeSceneDocument } from "@shared/scene-version.js";

export * from "@shared/credit-amount.js";
export { CREDIT_ACTIVITIES, type CreditActivity, purchaseRowSchema, creditLotViewSchema, studioLotViewSchema, creditLedgerViewSchema, studioLedgerViewSchema, studioLedgerPageSchema, projectCreditsViewSchema, studioCreditsViewSchema, studioCreditSummarySchema, creditOverviewSchema, creditLotPageSchema, creditLedgerPageSchema, purchasePageSchema } from "@shared/types/credit.js";

export { TIER_LIMIT_REASON, tierLimitQuestionSchema, tierLimitReachedSchema } from "@shared/types/tier-limit.js";
export type { TierLimit, TierLimitRemedy, TierLimitReached, TierLimitQuestion, TierLimitsAnswer } from "@shared/types/tier-limit.js";
export { projectVisitRequestSchema, projectVisitReceiptSchema, projectVisitOpenedSchema, projectVisitLookupSchema } from "@shared/project-visit-contract.js";
export type { ProjectVisitRequest, ProjectVisitReceipt, ProjectVisitOpened, ProjectVisitLookup } from "@shared/project-visit-contract.js";
export type { AccountActivityEntity, AccountActivityKind, AccountActivityCoverageEntity } from "@shared/types/entities.js";
export type { AccountProviderKey, AccountModelUpstream, ChatKeyFailureReason, ChatKeyRefusal, ProviderKeyBalanceState } from "@shared/types/entities.js";
export type {
  TimelineExecution, TimelineExecutionStatus, TimelineWebResolution, TimelineWebResolutionOrigin, WebAnimationSourceVersion, DocumentVersion,
} from "@shared/types/entities.js";
export { routeSchema, type RunRoute } from "@shared/schemas/route.js";

export { ACCEPTED_AGENT_UPLOADS_PART, acceptedAgentUploadSchema, acceptedAgentUploadsDataSchema, formatAcceptedAgentUploadNote, type AcceptedAgentUpload } from "@shared/agent/accepted-upload.js";

export { canvasRunCreateSchema, FROM_NODE_KEY, fromNodeIdsOf, isFromNode, mapParamValues, type CanvasRunCreateInput } from "@shared/canvas/run-plan.js";

export { annotationRights, type AnnotationRights, type RightsInput } from "@shared/annotation-rights.js";
export { bodyFromMentionText, isUserId, mentionInline, mentionMarkdown, mentionParts, mentionPlainText, mentionTextFromBody, mentionedUserIds, newlyMentioned, type MentionInline } from "@shared/annotation-mention.js";
export { AGENT_REPLIES_KEY, annotationChipSnapshotSchema, assignmentRecord, assignmentRecordKey, type AnnotationChipSnapshot, type AssignmentMark, type AssignmentReplyKind } from "@shared/annotation-assignment.js";
export { ANNOTATION_NOTICE_EXCERPT_MAX, annotationNoticeExcerpt, annotationNoticePayloadSchema, annotationNoticeRequestSchema, annotationSpaceSchema, annotationTargetSchema, type AnnotationNoticePayload, type AnnotationNoticeRequest, type AnnotationTarget } from "@shared/annotation-notice.js";
export {
  AGENT_RUNS_ON,
  LOCAL_ANSWER_DATA_PART,
  LOCAL_ASK_DATA_PART,
  LOCAL_ASK_OPTIONS,
  LOCAL_FAILURE_REASONS,
  localAskSchema,
  localComputerBodySchema,
  localComputerSchema,
  localEventsQuerySchema,
  localPresenceSchema,
  localRunAnswerSchema,
  localRunFinishSchema,
  localRunFramesSchema,
  localRunMessagesSchema,
  localRunTakeSchema,
} from "@shared/schemas/local-agent.js";
export type {
  AgentRunsOn,
  LocalAgentEvent,
  LocalAnswer,
  LocalAsk,
  LocalAskOption,
  LocalComputer,
  LocalFailureReason,
  LocalLentTool,
  LocalRunMessage,
  LocalRunState,
  LocalRunTaken,
} from "@shared/schemas/local-agent.js";
export { USAGE_RANGES, studioStorageViewSchema, studioCreditUsageViewSchema, projectStorageViewSchema, projectCreditUsageViewSchema, ledgerFiltersViewSchema, type UsageRange, type UsageBar, type UsageMember, type StudioStorageView, type StudioCreditUsageView, type ProjectStorageView, type ProjectCreditUsageView, type LedgerFiltersView } from "@shared/types/usage.js";
