// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0


export type {
  UserEntity,
  ConversationEntity,
  MessageData,
  MessageInput,
  MessagePart,
  StoredModelOutput,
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
  StoredMessageMetadata,
} from "@shared/types/entities.js";

export { LIVE_PROJECT_SORTS, ARCHIVED_PROJECT_SORTS } from "@shared/types/entities.js";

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
} from "@shared/types/credit.js";

export {
  accountTotal,
  CREDIT_SOURCE_KINDS,
  isPurchased,
  GRANTED_SOURCE_KINDS,
  HELD_LIFECYCLES,
  IN_FLIGHT_REFUND_LIFECYCLES,
} from "@shared/types/credit.js";

export {
  canConnect,
  MAX_NODE_NAME_LEN,
  canGenerate,
  CANVAS_NODES_KEY,
  RETIRED_NODE_FIELDS,
} from "@shared/types/canvas-node.js";
export { SPACE_TASKS_KEY, SPACE_TASKS_TYPES, SPACE_TASKS_VERSION } from "@shared/types/space-tasks.js";
export type { SpaceTasksVersionEvent } from "@shared/types/space-tasks.js";
export type {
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
} from "@shared/types/canvas-node.js";

export type {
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
  GenerationNodeType,
  ParamFill,
} from "@shared/types/model-catalog.js";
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
} from "@shared/types/model-catalog.js";

export { paramValueAllowed, paramValues } from "@shared/types/param-values.js";
export {
  PANEL_EDITOR_PARAM,
} from "@shared/types/generate-panel.js";
export type { ParamOptionValue } from "@shared/types/param-values.js";

export type {
  PromptSegment,
  ProposalNode,
  ProposalLine,
  ProposalShot,
  ProposalNodeType,
  CanvasProposal,
  ProposalRefused,
  ProposalAnswer,
  ProposalPrice,
} from "@shared/types/canvas-proposal.js";
export {
  canvasProposalSchema,
  runsOnRun,
  GENERATION_SETTINGS,
  proposalPriceSchema,
  feedsOf,
  slotEdgesInto,
  layersOf,
  layoutFeedsOf,
  TEMPLATE_GUIDE_KEY,
  markReadsBack,
  markText,
  promptLines,
  styleSegment,
  writtenMark,
  markedSegments,
  marksTypedIn,
  proposalMarkSegments,
  proposalWordRuns,
  promptPlainText,
  promptTextOf,
} from "@shared/types/canvas-proposal.js";

export type { ReadCanvas, ReadCanvasNode, ReadGeneration, ReadRecord } from "@shared/types/read-canvas.js";
export { readCanvasSchema, readRecordOf, withCanvasReads, withoutProposed } from "@shared/types/read-canvas.js";

export type { DocumentProposal, ProposedSettingCard } from "@shared/types/document-proposal.js";
export { documentProposalSchema, hasWords, occurrences } from "@shared/types/document-proposal.js";
export type { SceneGenerationOrigin, SceneGenerationProposal, SceneTaskNotice } from "@shared/types/scene-generation-proposal.js";
export { SCENE_GENERATION_ORIGINS, SCENE_TASK_NOTICES, sceneGenerationProposalSchema } from "@shared/types/scene-generation-proposal.js";

export type {
  ReferenceRefusal,
  ReferenceUsabilityContext,
} from "@shared/types/canvas-reference.js";
export {
  insertRefusal,
  isReferenceMaterial,
} from "@shared/types/canvas-reference.js";

export type { Voice, VoicePage } from "@shared/types/voice.js";
export { sanitizeVoicePage } from "@shared/types/voice.js";

export { ROLE_RANK, hasRoleAtLeast, canEditContent, canComment, isCollaboratorRole, canRequestEditorAccess } from "@shared/types/role.js";
export type { ProjectRole, ProjectMember } from "@shared/types/role.js";

export type {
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
} from "@shared/types/studio.js";

export { STUDIO_ROLE_RANK } from "@shared/types/studio.js";

export type {
  MembershipTier,
  ConfiguredMembershipTier,
  MembershipLimits,
  ComparableMembershipTier,
  SubscribableMembershipTier,
  BillingPeriod,
  PlanKind,
  MembershipOffer,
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
} from "@shared/types/membership.js";

export {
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
} from "@shared/types/membership.js";

export type {
  InvitableProjectRole,
  ProjectInvitationStatus,
  PendingProjectInvitationSummary,
  SignupInvitationPreview,
} from "@shared/types/project-invite.js";

export type { SpaceType, Space } from "@shared/types/space.js";
export { SpaceTypeSchema, spaceContentReadable, spaceTypeNameKey } from "@shared/types/space.js";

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
} from "@shared/types/project-activity.js";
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
} from "@shared/types/project-activity.js";

export {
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
} from "@shared/types/space-rpc.js";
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
} from "@shared/types/space-rpc.js";
export {
  AnnotationRpcRequestSchema,
  AnnotationRpcErrorCodeSchema,
  AnnotationRpcResponseSchema,
  AnnotationThreadTargetSchema,
  AnnotationThreadCreatePayloadSchema,
  ANNOTATION_RPC_PREFIX,
  NOTE_MAX_CHARS,
} from "@shared/types/annotation-rpc.js";
export type {
  AnnotationRpcRequest,
  AnnotationRpcErrorCode,
  AnnotationRpcResponse,
  AnnotationThreadTarget,
  AnnotationThreadCreatePayload,
} from "@shared/types/annotation-rpc.js";

export {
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
} from "@shared/types/redis-events.js";
export type {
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
} from "@shared/types/redis-events.js";
