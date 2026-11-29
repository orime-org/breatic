// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0


export {
  attachTimelineRecord, freezeTimelineRecord, initializeTimelineDocument, readTimelineContent, readTimelineDocument, readTimelineSource, timelineRecordJson,
  timelineDocumentNeedsUpgrade, upgradeTimelineDocument, timelineClipSourceId, missingTimelineSourceIds, restoreTimelineSources,
  reconcileTimelineSources,
  type TimelineDamagedRecords,
} from "@shared/timeline/document.js";
export {
  applyTimelineUpload, TIMELINE_UPLOAD_ORIGIN, type TimelineUploadEvent, type TimelineUploadResult,
} from "@shared/timeline-upload.js";
export { readSpaceMediaReferences, type SpaceMediaReferences } from "@shared/space-media-references.js";
export {
  WEB_ANIMATION_RUNTIME, WebAnimationManifestSchema, matchWebAnimationManifest, encodePreviewToken, decodePreviewToken,
  webAnimationDurationFrames, WEB_ANIMATION_MANIFEST_MAX_BYTES,
  WEB_ANIMATION_FAILED_STATUSES, WEB_ANIMATION_OPEN_STATUSES,
  webAnimationExecutionFailed, WebAnimationAspectSchema, WebAnimationExecutionRequestSchema,
  executionInputOf, WebAnimationRowViewSchema, readWebAnimationAnchor, anchorTimeWithin,
  WebAnimationListGroupSchema, WebAnimationListScopeSchema,
  type WebAnimationManifest, type WebAnimationExpectation, type WebAnimationManifestMismatch,
  type WebAnimationExecutionRequest, type WebAnimationExecutionInput,
  type WebAnimationRowView, type WebAnimationAnchor, type WebAnimationAspect,
  type WebAnimationListGroup, type WebAnimationListScope, type WebAnimationListPage,
} from "@shared/timeline/web-animation.js";
export { WEB_ANIMATION_BRIDGE_SCRIPT } from "@shared/timeline/web-animation-bridge.js";
export { ModelKeysUnreadable, sealModelKeys, openModelKeys } from "@shared/upload/model-keys.js";
