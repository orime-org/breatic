// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import {
  Background,
  BackgroundVariant,
  PanOnScrollMode,
  Position,
  ReactFlow,
  ReactFlowProvider,
  applyEdgeChanges,
  applyNodeChanges,
  useReactFlow,
  useStore,
  useStoreApi,
  type Connection,
  type Edge,
  type EdgeChange,
  type FitViewOptions,
  type Node,
  type NodeChange,
  type OnConnectEnd,
  type OnConnectStart,
  type OnNodeDrag,
  type Viewport,
  ViewportPortal,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { LocateFixed } from 'lucide-react';
import * as React from 'react';
import { createPortal } from 'react-dom';
import { useStore as useStoreOf } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { DirectionRegion } from '@web/components/DirectionRegion';
import { useEditRight, useEditRightLost } from '@web/lib/edit-right';
import { CANVAS_MAX_ZOOM, CANVAS_MIN_ZOOM } from '@web/lib/canvas-zoom';
import { clipboardTextOf, readClipboardItems } from '@web/lib/read-clipboard';
import { renderSlottedText, slotMarker, withNames } from '@web/lib/slotted-text';
import { toast } from '@web/lib/toast';
import { isEditableTarget } from '@web/lib/is-editable-target';
import { regionOwnsKeyboard } from '@web/features/active-region/keyboard-scope';
import { useAnnotationNotices } from '@web/features/annotation-mentions/use-annotation-notices';
import { useTakeAnnotationOpen } from '@web/features/annotation-mentions/annotation-open';
import { claimRegion } from '@web/features/active-region/use-track-active-region';
import { InterfaceToolbar } from '@web/spaces/canvas/_shared/InterfaceToolbar';
import { useEscapeInSpace } from '@web/spaces/canvas/use-escape-in-space';
import { useKeyboardNudge } from '@web/spaces/canvas/use-keyboard-nudge';
import {
  canComment,
  canGenerate,
  getLocale,
  isMediaAnnotationNodeType,
  newId,
  poseSceneOf,
  type CanvasProposal,
  type ModelCatalog,
  type NodeType,
  type PoseScene,
} from '@breatic/shared';
import {
  FRAME_NAME_PREFIX,
  defaultParamsOf,
  isModelTool,
  miniToolById,
  miniToolsFor,
  servedMiniToolsFor,
  type MiniToolAnalysisRecord,
  type MiniToolSnapshot,
  type MiniToolSpec,
  type VideoToolDraft,
  type VideoToolId,
} from '@breatic/shared/mini-tools';
import { sendFileAndFinish } from '@web/data/upload/finish-upload';

import { Button } from '@web/components/ui/button';
import { assetsApi, canvasApi } from '@web/data/api';
import {
  canvasLimitsQuery,
  getCachedReferencePoolCap,
  type NodeHistoryEntry,
} from '@web/data/api/canvas';
import { referencePoolCount } from '@web/spaces/canvas/generate/reference-pool-cap';
import { fillSlot } from '@web/spaces/canvas/generate/slot-write';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import { historyKey } from '@web/spaces/canvas/history/use-node-history';
import { usePrefetchModelCatalog } from '@web/spaces/canvas/generate/use-prefetch-model-catalog';
import { docGeometryView } from '@web/spaces/canvas/doc-geometry-view';
import { batchGroupName, batchLayoutAt } from '@web/spaces/canvas/drop-layout';
import { chromeBoxes, paddingClearOf } from '@web/spaces/canvas/canvas-chrome';
import { documentMediaPaste, documentMediaPayload } from '@web/spaces/canvas/document-media-paste';
import { groupBackgroundFor } from '@web/spaces/canvas/group-background';
import { writeGroup } from '@web/spaces/canvas/group-write';
import {
  FRAME_PAN_MS,
  PROPOSAL_FRAME_MS,
  frameBuiltNode,
  framedBox,
  freshNodesBox,
  viewportForBuilt,
  viewportToInspect,
  viewportToShowPlaced,
} from '@web/spaces/canvas/frame-built-node';
import { cropSourceSelector, ownWidthOf, whenDecoded } from '@web/spaces/canvas/crop/crop-source';
import { exportDrawing } from '@web/spaces/canvas/mini-tool/export-drawing';
import { ExpandFrameOverlay } from '@web/spaces/canvas/mini-tool/ExpandFrameOverlay';
import { CanvasVideoExpandBridge } from '@web/spaces/canvas/video-presentation/CanvasVideoExpandBridge';
import { ANNOTATION_PIN_Z, VIEWPORT_TOP_Z } from '@web/spaces/canvas/viewport-layers';
import { exportExpand } from '@web/spaces/canvas/mini-tool/expand-export';
import {
  addEdge,
  appendNodeSlotItem,
  expandGroup,
  removeEdge,
  removalKind,
  removeElements,
  removeNode,
  resizeGroup,
  runCanvasUndoBatch,
  setGroupBackground,
  isNodeLocked,
  restoreNodeMedia,
  setNodeExtractedText,
  setNodeLocked,
  setNodeName,
  setNodeParent,
  setNodePosition,
  useCanvasSpace,
  type CanvasEdge,
  type CanvasNodeView,
  type CanvasUndoStep,
  readTextBodies,
  readEdges,
  readNodePlacements,
  watchTextBodies,
  nodesLandedBy,
  readCanvasGraph,
  nodeDataMap,
} from '@web/data/yjs/canvas-space';
import { FRAME_PADDING, footprintOf, frameProposal, occupiedRects, shiftToClearSpot, type MeasuredSize, type Padding } from '@web/spaces/canvas/lib/place-flow';
import { docName, getDoc, hasDoc } from '@web/data/yjs/manager';
import { handToAgent, pickReaders } from '@web/spaces/canvas/pick-for-agent';
import { cachedFirstVoiceOf, withFirstVoices } from '@web/spaces/canvas/generate/first-voice-query';
import type { NodeReaders } from '@web/spaces/canvas/attach-nodes';
import { conflictsPressedAgain, editConflicts, type CanvasNow } from '@web/spaces/canvas/edit-conflicts';
import { landingRefusedHere } from '@web/spaces/canvas/proposal-relaxed-region';
import type { KeyPlan } from '@web/data/api/byok';
import { keyPlanKey } from '@web/features/byok/byok-query';
import { useConversationRuntime } from '@web/stores/conversation-runtime';
import { useTranslation } from '@web/i18n/use-translation';
import type { SpaceBodyProps } from '@web/spaces';
import {
  CanvasActionsContext,
  type CanvasActions,
} from '@web/spaces/canvas/canvas-actions';
import { matchDuplicateShortcut } from '@web/spaces/canvas/canvas-duplicate-shortcut';
import { DELETE_KEYS } from '@web/spaces/canvas/shortcuts/canvas-shortcuts';
import { whatToFocus } from '@web/spaces/canvas/lib/after-placing';
import { resultStripFlowDepth } from '@web/spaces/canvas/overlay-scale';
import { FIT_VIEW_OPTIONS } from '@web/spaces/canvas/viewport-config';
import {
  matchGroupShortcut,
  planGroupShortcut,
} from '@web/spaces/canvas/canvas-group-shortcut';
import { matchHistoryShortcut } from '@web/spaces/canvas/canvas-history-shortcut';
import {
  brushSizeStep,
  historyAvailability,
  routeHistoryCommand,
} from '@web/spaces/canvas/mini-tool/drawing-history';
import { BRUSH_SIZE } from '@web/stores/drawing-draft';
import { uploadDerivedImage } from '@web/spaces/canvas/upload-derived-image';
import { PanoramaViewer } from '@web/spaces/canvas/panorama/PanoramaViewer';
import { isPanorama } from '@web/spaces/canvas/panorama/panorama-view';
import { savePanoramaViews } from '@web/spaces/canvas/panorama/save-panorama-views';
import { failUploadIntoNode, startUploadIntoNode } from '@web/spaces/canvas/upload-into-node';
import { useCanvasRevealReceiver } from '@web/spaces/canvas/use-canvas-reveal-receiver';
import {
  fileToNodeSpec,
  checkFileAdmission,
  uploadAcceptFor,
  refusedFormatParams,
  markedSinks,
  fillNodesFromFiles,
  computeDeletedAssetEntries,
  type UploadNodeSpec,
  TEXT_REFUSAL_MARK,
} from '@web/spaces/canvas/canvas-upload';
import { checkAdd, checkWrite, type SpaceRefusal } from '@web/data/yjs/space-write';
import {
  runMediaUpload,
  type UploadFailure,
} from '@web/data/upload/media-upload';
import { hashFile } from '@web/data/upload/hash';
import type { MiniToolUploadTag, NodeUploadTag } from '@web/data/upload/ingest-upload';
import {
  getRetryUpload,
} from '@web/spaces/canvas/upload-retry-files';
import { loadTextFonts } from '@web/spaces/canvas/text-body-box';
import { extractText } from '@web/spaces/canvas/text-extract';
import {
  canConnect,
  resolveClickConnectRejection,
} from '@web/spaces/canvas/lib/connection-rules';
import {
  resolvePanelSelectionAction,
  type PanelSelectionSnapshot,
} from '@web/spaces/canvas/lib/generate-panel-selection';
import { asContentView } from '@web/data/yjs/node-view';
import type { Modality } from '@web/data/yjs/node-view';
import {
  planGroupCreation,
} from '@web/spaces/canvas/group-creation';
import {
  EMPTY_NODE_SIZE,
  MEDIA_FRAME_PX,
  GROUP_MIN_SIZE,
  groupRectForMembers,
  GROUP_PADDING,
  groupResizeBounds,
  planGroupResize,
  type Point,
  type Rect,
} from '@web/spaces/canvas/group-geometry';
import { planDuplicateGroupGrowth } from '@web/spaces/canvas/duplicate-group-growth';
import { topoSortByParent } from '@web/spaces/canvas/group-topology';
import { useStableList } from '@web/spaces/canvas/use-stable-list';
import { createConnectedNode } from '@web/spaces/canvas/create-connected-node';
import {
  SELECTION_ADD_OFFSET_PX,
  boundsOf,
  placedNodes,
  planConnectedNode,
  resolveSelectionAdd,
} from '@web/spaces/canvas/selection-add';
import { SelectionAddButton } from '@web/spaces/canvas/SelectionAddButton';
import { SelectionAddPreview } from '@web/spaces/canvas/SelectionAddPreview';
import {
  canJoinGroup,
  gateBlockedDeletion,
  groupDeletionIds,
  lockedNodeIds,
  selectionDeletionIds,
} from '@web/spaces/canvas/group-membership';
import {
  evaluateNodeGate,
  NODE_GATE_TOAST_KEY,
  type NodeGateReason,
} from '@web/spaces/canvas/node-gate';
import { warnNodeGate } from '@web/spaces/canvas/node-gate-toast';
import { replaceCandidate } from '@web/spaces/canvas/replace-content/replace-candidate';
import { replaceNodeContent } from '@web/spaces/canvas/replace-content/replace-node-content';
import { sourceAnimationOf } from '@web/spaces/canvas/source-animation';
import { useSpaceOpenRequestStore } from '@web/stores/space-open-request';
import { downloadableAsset } from '@web/spaces/canvas/node-download';
import { NodeToolsBar } from '@web/spaces/canvas/NodeToolsBar';
import { clickPicksNode, NODE_DRAG_THRESHOLD, panelsOnNodeClick } from '@web/spaces/canvas/panels-on-select';
import { keepSnapshot } from '@web/spaces/canvas/keep-snapshot';
import {
  startTranscribeRun,
  startUnderstandRun,
  type ReadingRun,
} from '@web/spaces/canvas/start-understand-run';
import { downloadAsset } from '@web/lib/download';
import { pickSessionUi } from '@web/spaces/canvas/pick-purpose-ui';
import { exportMiniToolFile } from '@web/spaces/canvas/mini-tool/export-mini-tool-file';
import { pictureToolBlockedKey } from '@web/spaces/canvas/media-annotation/media-annotation-list';
import { MediaAnnotationDialog } from '@web/spaces/canvas/media-annotation/MediaAnnotationDialog';
import { MiniToolPanelContainer } from '@web/spaces/canvas/mini-tool/MiniToolPanelContainer';
import { useCanvasVideoBindings } from '@web/spaces/canvas/video-presentation/use-canvas-video-bindings';
import { useCanvasAudioBindings } from '@web/spaces/canvas/mini-tool/use-canvas-audio-bindings';
import { useResolvedVideoPresentation } from '@web/spaces/canvas/video-presentation/use-resolved-video-presentation';
import { videoPresentationQuery } from '@web/spaces/canvas/video-presentation/video-presentation-query';
import { useVideoPresentationRepair } from '@web/spaces/canvas/video-presentation/video-presentation-recovery';
import { RecordPanelContainer } from '@web/spaces/canvas/record/RecordPanelContainer';
import { TranscribePanelContainer } from '@web/spaces/canvas/transcribe/TranscribePanelContainer';
import { UnderstandPanelContainer } from '@web/spaces/canvas/understand/UnderstandPanelContainer';
import { exportsBeforeRun } from '@web/spaces/canvas/mini-tool/mini-tool-view';
import { startPlannedVideoRun, type PlannedVideoPress, type PlannedVideoRun } from '@web/spaces/canvas/mini-tool/start-planned-video-run';
import { createVideoToolDraft, videoToolSourceOf } from '@web/spaces/canvas/mini-tool/video/video-tool-edit';
import { toolLayerOpen, useToolLayerArrows } from '@web/spaces/canvas/mini-tool/tool-layer-input';
import {
  startMiniToolRun,
  type BuiltGroup,
  type MiniToolCapture,
  type MiniToolRun,
} from '@web/spaces/canvas/mini-tool/start-mini-tool-run';
import {
  activeMiniToolSlot,
  heldSlotUrls,
  joinOfSelection,
  miniToolSlotCandidate,
  miniToolSlotValue,
  slotCopy,
} from '@web/spaces/canvas/mini-tool/mini-tool-slot-pick';
import { isJoinTool, joinFirstClipOf } from '@web/spaces/canvas/mini-tool/join';
import { pickedSlotUrl } from '@web/spaces/canvas/generate/slot-pick';
import { readSlotPicks, slotForPurpose, slotSpec } from '@web/spaces/canvas/generate/slots';
import { planResizeJoin } from '@web/spaces/canvas/group-reparent';
import {
  canTidyUp,
  computeSelectionToolbar,
  loneGroupOf,
  type NodeGroupInfo,
} from '@web/spaces/canvas/group-toolbar';
import { planFlowArrange, unitLinks } from '@web/spaces/canvas/arrange-flow';
import { arrangeFrame, arrangeUnits, movedNodes, planArrange, planGroupFit, samePlace, type ArrangeLayout } from '@web/spaces/canvas/arrange-layout';
import { downloadEntries, planDownload, zipName } from '@web/spaces/canvas/batch-download';
import { planGroupDrag, type DragNode, type GroupDragOps } from '@web/spaces/canvas/group-drag';
import { useProjectSpaceList } from '@web/data/yjs/project-meta';
import { planCanvasPaste } from '@web/spaces/document/document-canvas-paste';
import { useDocumentCanvasInserts } from '@web/stores/document-canvas-inserts';
import { EDGE_TYPES } from '@web/spaces/canvas/edges/edge-types';
import { CanvasContextMenu } from '@web/spaces/canvas/CanvasContextMenu';
import { CanvasMiniMap } from '@web/spaces/canvas/CanvasMiniMap';
import { ConnectCreateMenu } from '@web/spaces/canvas/ConnectCreateMenu';
import {
  isBlankCanvasRelease,
  resolveReleaseElement,
  resolveConnectCreateIntent,
} from '@web/spaces/canvas/lib/connect-create';
import { CanvasCursorLayer } from '@web/spaces/canvas/CanvasCursors';
import { AnnotationComposer } from '@web/spaces/canvas/annotation/AnnotationComposer';
import { useCanvasOccupants } from '@web/spaces/canvas/use-canvas-occupants';
import { usePeerActivity } from '@web/spaces/canvas/use-peer-activity';
import { fillActionOf } from '@web/spaces/canvas/node-activity';
import { PeerActivityContext } from '@web/spaces/canvas/nodes/_shared/node-peer-activity-context';
import type { FrameMode } from '@web/spaces/canvas/nodes/_shared/MediaPlayer';
import { mergeCanvasNodes } from '@web/spaces/canvas/merge-canvas-nodes';
import { useRemoteGesture } from '@web/spaces/canvas/use-remote-gesture';
import { useGestureBroadcast } from '@web/spaces/canvas/use-gesture-broadcast';
import { planDragStop, toPlacedDragNode } from '@web/spaces/canvas/drag-node';
import { heldIds } from '@web/spaces/canvas/gesture-table';
import { useBufferAccess } from '@web/spaces/canvas/use-buffer-access';
import { useGestureRelease } from '@web/spaces/canvas/use-gesture-release';
import { usePublishPresence } from '@web/spaces/canvas/use-publish-presence';
import { useCanvasFollow } from '@web/spaces/canvas/use-canvas-follow';
import { visibleRect, type FlowRect, type PaneSize } from '@web/features/follow/follow-geometry';
import { useFollowStore } from '@web/stores/follow';
import {
  AnnotationNamesContext,
  everyAnnotationAuthor,
} from '@web/spaces/canvas/annotation/names';
import {
  CanvasContext,
  type CanvasContextValue,
  canvasRootOf,
  useCanvasContext,
  useCanvasSession,
  useCanvasSessionStore,
} from '@web/spaces/canvas/canvas-context';
import { useUserProfiles } from '@web/data/use-user-profiles';
import { useSpaceConnection } from '@web/data/yjs/space-connection';
import { GeneratePanelContainer } from '@web/spaces/canvas/generate/GeneratePanelContainer';
import { AudioGeneratePanelContainer } from '@web/spaces/canvas/generate/AudioGeneratePanelContainer';
import { VideoGeneratePanelContainer } from '@web/spaces/canvas/generate/VideoGeneratePanelContainer';
import { AnnotationPanelContainer } from '@web/spaces/canvas/annotation/AnnotationPanelContainer';
import { PendingStickies } from '@web/spaces/canvas/annotation/PendingStickies';
import { annotationSendGroup, postAnnotation, useAnnotationLanded } from '@web/stores/annotation-send-queue';
import { TextNodeFullscreen } from '@web/spaces/canvas/nodes/TextNodeFullscreen';
import { PIN_ORIGIN } from '@web/spaces/canvas/annotation/pin-geometry';
import { EmptyImagePanelContainer } from '@web/spaces/canvas/empty-image/EmptyImagePanelContainer';
import { NodeHistoryPanelContainer } from '@web/spaces/canvas/history/NodeHistoryPanelContainer';
import { NodeTaskPanelContainer } from '@web/spaces/canvas/tasks/NodeTaskPanelContainer';
import {
  HISTORY_MODALITIES,
  type HistoryModality,
} from '@web/spaces/canvas/history/NodeHistoryRow';
import { resolveRestore } from '@web/spaces/canvas/history/restore-node-content';
import { PosePanelContainer } from '@web/spaces/canvas/pose/PosePanelContainer';
import { freshScene } from '@web/spaces/canvas/pose/pose-figure';
import { posePng } from '@web/spaces/canvas/pose/pose-shapes';
import type { EmptyImageExecuteOpts } from '@web/spaces/canvas/empty-image/EmptyImagePanel';
import { generateBlankPng } from '@web/spaces/canvas/empty-image/generate-blank-png';
import { EdgeContextMenu } from '@web/spaces/canvas/EdgeContextMenu';
import { GroupSelectionToolbar, SELECTION_TOOLBAR_OFFSET_PX } from '@web/spaces/canvas/GroupSelectionToolbar';
import { NodeContextMenu, type NodeMenuTool } from '@web/spaces/canvas/NodeContextMenu';
import { SelectionContextMenu } from '@web/spaces/canvas/SelectionContextMenu';
import {
  mergeMirroredEdgeSelection,
  reconcileGroupNodes,
  reconcilePlainNodes,
  reconcileSelection,
} from '@web/spaces/canvas/mirror-selection';
import {
  captureClipboard,
  clipboardBoundingBox,
  externalParentAbs,
  canvasTakesPaste,
  PASTE_OFFSET_PX,
  pasteOffsetFor,
  parseClipboard,
  serializeClipboard,
  type ClipboardPayload,
} from '@web/spaces/canvas/node-clipboard';
import { snapshotNodeData } from '@web/data/yjs/node-data-snapshot';
import {
  centerToTopLeft,
  isCreatableNodeType,
  type CreatableNodeType,
} from '@web/spaces/canvas/node-factory';
import { FLOW_NODE_TYPES } from '@web/spaces/canvas/nodes/flow-node-types';
import { useNodeCreation, type ExistingNode, type PlacedProposal } from '@web/spaces/canvas/use-node-creation';
import { toCanvasPoint } from '@web/spaces/canvas/canvas-pointers';
import { useCanvasStore } from '@web/stores';
import { canvasGraphs } from '@web/stores/canvas-graph';
import { useCurrentUserStore } from '@web/stores/current-user';
import { readSpaceViewport, writeSpaceViewport } from '@web/lib/project-tabs-storage';
import { useSpaceOperationsStore } from '@web/stores/space-operations';
import { useUploadMarksStore } from '@web/stores/upload-marks';
import { miniToolOpenOn, unusedRecordingNode, warnRecordingInUse } from '@web/stores/canvas-session';

/**
 * File-picker `accept` per modality for the empty-node double-click /
 * Upload-menu fill. Media modalities pick by MIME; a text node uploads a
 * document (txt / md / pdf / docx / xls / xlsx) whose content is extracted locally
 * (`fillNodeFromFile` → `extractText`). Modalities absent here (3d / web) have
 * no picker, so `CanvasSpaceInner`'s activate handler no-ops for them.
 */
//
// The three media modalities read the shared list, so the picker offers what
// the admission gate takes and nothing else. A container's MIME still cannot
// reveal its codec, so an HEVC-in-mp4 passes the picker — the pre-flight
// first-frame extraction is the real codec gate (#1816). Text is not on this
// list at all: its content is extracted in the browser and nothing is stored.
const UPLOAD_ACCEPT: Partial<Record<Modality, string>> = {
  text: '.txt,.md,.pdf,.docx,.xls,.xlsx,text/*',
  image: uploadAcceptFor('image'),
  video: uploadAcceptFor('video'),
  audio: uploadAcceptFor('audio'),
};

/**
 * Operation id for the drop/upload batch prefix in the per-space operation
 * registry (#1617). Registered synchronously when a multi-file drop starts so
 * the tab-close guard blocks a close during the config-fetch + node-creation
 * window, before the per-node upload operations exist. Constant (not per-drop):
 * concurrent drops share it and the reference-counted registry keeps the space
 * busy until every batch's prefix settles.
 */
const UPLOAD_BATCH_OP = 'upload-batch';

/**
 * Background dot grid base. Doubled from the old gap (12) + size (1) so the
 * dots read at 100% zoom the way they used to at 200% — bigger + sparser —
 * while still scaling with zoom (a frozen, non-scaling grid felt disorienting).
 */
const DOT_GAP_PX = 24;
const DOT_SIZE_PX = 2;

/**
 * Snap-to-grid step (#1663), aligned to the visible background dots
 * (`DOT_GAP_PX`) so a snapped node lands on a dot the user can actually see.
 * Module-level for a stable array reference across renders.
 */
const SNAP_GRID: [number, number] = [DOT_GAP_PX, DOT_GAP_PX];

// Footprint assumed for a node ReactFlow has not measured yet (drag hit-test +
// group geometry). Uses the real empty-node size so an unmeasured
// node's center isn't mis-estimated for the one frame before it measures (the
// old 160×96 guess shifted the center ~64px and could flip a borderline
// center-in-group decision).

const GROUP_DRAG_FALLBACK_W = EMPTY_NODE_SIZE.width;
const GROUP_DRAG_FALLBACK_H = EMPTY_NODE_SIZE.height;

/** What an arrange is about to write (inner#2226, inner#1858). */
interface ArrangePlan {
  /** Every node in absolute form, as the document has them. */
  nodes: DragNode[];
  /** How deep the row of results under a node is, by node id. */
  under: ReadonlyMap<string, number>;
  /** Ids a remote gesture is moving. */
  held: ReadonlySet<string>;
  /** The lone selected Group whose members are arranged inside it. */
  group: DragNode | undefined;
  /** The new absolute position of every node to write, notes included; members of a moved Group go with it. */
  moved: Map<string, Point>;
}

/**
 * The bounding box of a Group's members (matched by `parentId`) in GROUP-LOCAL
 * coordinates (members store positions relative to the Group top-left), or
 * `null` when the Group is empty, plus whether every member is measured. Feeds
 * `groupResizeBounds` so each resize control gets a member-derived min. The
 * `allMeasured` flag drives the R1 guard: a member ReactFlow has not measured
 * yet would shrink the box, so the caller blocks shrinking that frame.
 * @param groupId - The Group node id (members are matched by `parentId`).
 * @param nodes - All flow nodes.
 * @returns The members' local bounding box (or `null` when none) + an all-measured flag.
 */
function groupMembersLocalBox(
  groupId: string,
  nodes: ReadonlyArray<Node>,
): { box: Rect | null; allMeasured: boolean } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let found = false;
  let allMeasured = true;
  for (const node of nodes) {
    if (node.parentId !== groupId) continue;
    found = true;
    if (node.measured?.width === undefined || node.measured?.height === undefined) {
      allMeasured = false;
    }
    const w = node.measured?.width ?? GROUP_DRAG_FALLBACK_W;
    const h = node.measured?.height ?? GROUP_DRAG_FALLBACK_H;
    minX = Math.min(minX, node.position.x);
    minY = Math.min(minY, node.position.y);
    maxX = Math.max(maxX, node.position.x + w);
    maxY = Math.max(maxY, node.position.y + h);
  }
  if (!found) return { box: null, allMeasured: true };
  return {
    box: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
    allMeasured,
  };
}

/**
 * Node type → localized display-name key, for the connection-rules rejection
 * toast ("Audio can't connect into Image"). An unknown (corrupt Yjs) type
 * falls back to the raw string at the call site.
 */
const KIND_LABEL_KEY: Record<string, string> = {
  text: 'canvas.connection.kindText',
  image: 'canvas.connection.kindImage',
  audio: 'canvas.connection.kindAudio',
  video: 'canvas.connection.kindVideo',
  '3d': 'canvas.connection.kind3d',
  web: 'canvas.connection.kindWeb',
  annotation: 'canvas.connection.kindAnnotation',
  group: 'canvas.connection.kindGroup',
};

/**
 * Project a Yjs canvas node view into a ReactFlow node. ReactFlow's
 * `node.type` is the stored node type (the `FLOW_NODE_TYPES` lookup key) and
 * `node.data` carries the full narrowed view for the body to render.
 * @param node - The canvas node view from the Yjs binding.
 * @returns The ReactFlow node.
 */
function toFlowNode(node: CanvasNodeView): Node {
  const flow: Node = {
    id: node.id,
    type: node.type,
    position: node.position,
    data: node.data as unknown as Record<string, unknown>,
  };
  // A note's coordinate is its pin's tail tip, which is the point somebody
  // aimed at when they left it (#1881 §8.7.2). xyflow's own per-node origin
  // (`@xyflow/system:274` / `:463`) folds it into `positionAbsolute`, so
  // marquee selection, group geometry and the sticky's anchor all read the
  // point the eye sees — which drawing it with a transform would not give.
  if (node.type === 'annotation') {
    flow.origin = PIN_ORIGIN;
    // Above the content, including a selected one: xyflow adds 1000 to a
    // selected node's z (`@xyflow/system:1716`), and a pin sits ON the thing it
    // is about — selecting that thing hid the note that pointed at it.
    flow.zIndex = ANNOTATION_PIN_Z;
    // The pin's own button is the control, and xyflow's node wrapper is
    // focusable by default (`index.mjs:2230`): with both, Tab stops first on
    // the wrapper, where Enter only selects the node — measured on a board,
    // the sticky stayed shut. Handing the wrapper's focusability away leaves
    // one stop, the button, where Enter opens the note (A25).
    flow.focusable = false;
  }
  // Group containment (group redesign): a member carries its parent
  // Group id so ReactFlow positions it relative to the Group. Only set when
  // present so top-level nodes stay unparented.
  if (node.parentId !== undefined) flow.parentId = node.parentId;
  // A Group with a stored authoritative size hands ReactFlow its width/height
  // (NodeResizer drives them) instead of deriving the box from members. Legacy
  // auto-container groups have no stored size and fall back to derived geometry.
  if (node.type === 'group') {
    const view = node.data as { width?: number; height?: number };
    if (view.width !== undefined && view.height !== undefined) {
      flow.width = view.width;
      flow.height = view.height;
    }
  }
  return flow;
}

/**
 * Project a Yjs canvas edge into a ReactFlow edge.
 * @param edge - The canvas edge from the Yjs binding.
 * @returns The ReactFlow edge.
 */
function toFlowEdge(edge: CanvasEdge): Edge {
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    type: 'scissors',
  };
}

/** One stable empty id list, for a selection that offers no plus. */
const NO_IDS: readonly string[] = [];

/** One stable empty tool list, for a node the tools bar is not on. */
const NO_MENU_TOOLS: readonly NodeMenuTool[] = [];

/**
 * The tools a node of this kind runs, as the right-click Tools submenu and the
 * tools bar list them: a model tool whose pinned model the catalog does not
 * serve is left off, as the generation panel leaves such models off its list,
 * and so is lip-sync on a deployment that offers no lip-sync model.
 * @param type - The node's kind.
 * @param catalog - The served model catalog, absent while it loads.
 * @param offersLipSync - Whether the deployment offers a lip-sync model.
 * @returns The tools, in menu order.
 */
function nodeMenuToolsFor(type: string, catalog: ModelCatalog | undefined, offersLipSync: boolean): NodeMenuTool[] {
  return servedMiniToolsFor(type, catalog).filter((tool) => tool.id !== 'video.lip-sync' || offersLipSync).map((tool) => ({
    id: tool.id,
    labelKey: tool.labelKey,
    icon: tool.icon,
    model: tool.run.kind === 'model',
  }));
}

/**
 * Canvas body — mounts ReactFlow over the Yjs-backed canvas space.
 *
 * Yjs is the single source of truth: `useCanvasSpace` observes the doc and
 * the observed nodes are mirrored into ReactFlow's local render buffer
 * (`flowNodes`) so drag stays smooth. The three frontend-owned mutations
 * are bridged back to Yjs — position on drag stop, deletion, and edge
 * connect. The backend never creates / deletes / moves nodes; it only
 * writes state fields into a node's `data` (see the canvas-space binding).
 * @param root0 - Space body props from the project space outlet.
 * @param root0.projectId - Owning project id.
 * @param root0.spaceId - Canvas space id.
 * @param root0.readOnly - Viewer and commenter read-only mode; blocks node creation.
 * @param root0.myRole - The viewer's project role; decides whose annotations they may delete.
 * @param root0.synced - Whether the socket has finished syncing this document.
 * Closing the socket moves neither side's clock, so a re-send carrying the old
 * one is discarded as already seen and the peers never get this client's
 * presence back; reconnecting has to push a fresh write, and this is the edge
 * that says when.
 * @returns The ReactFlow canvas surface.
 */
function CanvasSpaceInner({
  projectId,
  spaceId,
  readOnly = false,
  myRole = 'viewer',
  synced,
}: SpaceBodyProps & { synced: boolean }): React.JSX.Element {
  const t = useTranslation();
  const {
    nodes,
    edges,
    undo,
    redo,
    canUndo,
    canRedo,
    getLastWriteWasLocal,
    deletedByPeer,
  } =
    useCanvasSpace(
      projectId,
      spaceId,
    );
  // Who is deleting, for the one gate that needs more than the node's own
  // state: an annotation belongs to whoever wrote it (#1881). The id comes
  // from the store, the same place node creation reads it to stamp
  // `createdBy`, so the two sides of that comparison have one source.
  const viewerId = useCurrentUserStore((s) => s.user?.id);
  const deletingViewer = React.useMemo(
    () => ({ userId: viewerId, role: myRole }),
    [viewerId, myRole],
  );
  // The ReactFlow render buffer lives in a dedicated plain zustand store
  // (#1647 step 4), not local state, so discrete consumers can subscribe to
  // just their slice instead of the whole component re-running on every change.
  // One per Space, kept while its tab is open (inner#1235).
  const graphStore = canvasGraphs.of(spaceId);
  const sessionStore = useCanvasSessionStore();
  // Says why a deletion was refused: the recording a node is being held for, or the gate that stopped it.
  const warnBlockedDeletion = React.useCallback((reason: NodeGateReason, asked: readonly { id: string }[]): void => {
    const { recordingHold, panelHostId: host } = sessionStore.getState();
    // Deleting a Group names its members too.
    const hold = reason === 'handling' && asked.some((node) => node.id === host) ? recordingHold : 'none';
    if (hold === 'using') warnRecordingInUse();
    else warnNodeGate(t(hold === 'none' ? NODE_GATE_TOAST_KEY[reason] : 'canvas.record.held'));
  }, [sessionStore, t]);
  const flowNodes = useStoreOf(graphStore, (s) => s.flowNodes);
  const setFlowNodes = useStoreOf(graphStore, (s) => s.setFlowNodes);
  const flowEdges = useStoreOf(graphStore, (s) => s.flowEdges);
  const setFlowEdges = useStoreOf(graphStore, (s) => s.setFlowEdges);
  const containerRef = React.useRef<HTMLDivElement>(null);
  // Presence: one awareness for the space, shared with the carets.
  const { caretProvider } = useCanvasContext();
  const awareness = caretProvider?.awareness ?? null;
  const occupants = useCanvasOccupants(awareness);
  const peerActivity = usePeerActivity(awareness);
  const remoteGesture = useRemoteGesture(awareness);

  // The nodes as the document has them, in the shape the buffer works in. The
  // merge effect and the buffer readings are the two consumers.
  const docPlaces = React.useMemo(() => nodes.map(toFlowNode), [nodes]);
  // Reading the render buffer means picking one of these by name: the buffer
  // itself lives inside the hook, so no path can reach the raw array on its way
  // to a document write (#2010, design §5.7 and invariant 7).
  const buffer = useBufferAccess(flowNodes, docPlaces, remoteGesture);
  // Which Group this end took a resize on, and where the document had it when
  // the pointer went down — the point ReactFlow measures its rect from. Null
  // while no resize this end may write is open. The id rides along because
  // ReactFlow reports a press that produced no size change (`onResizeStart`
  // without `onResizeEnd`, `@xyflow/system:3450` against `:3539`), so a value
  // left here belongs to whichever Group was pressed last.
  const resizeStartRef = React.useRef<{
    groupId: string;
    origin: { x: number; y: number };
  } | null>(null);
  const {
    screenToFlowPosition,
    zoomIn,
    zoomOut,
    fitView,
    zoomTo,
    setCenter,
    setViewport,
    getInternalNode,
    deleteElements,
  } = useReactFlow();

  // ---- Zoom bridge (chrome toolbar ↔ ReactFlow) ----
  // The zoom toolbar lives in chrome, outside this ReactFlowProvider, so it
  // can't read or drive the real zoom. Mirror the live zoom into the canvas
  // store for the toolbar's read-out, and run the toolbar's commands (posted
  // through the store mailbox) against ReactFlow here, where the API exists.
  const setZoom = useCanvasStore((s) => s.setZoom);
  // Minimap visibility (single source, #1548) — toggled by the viewport
  // toolbar, consumed here to mount/unmount the map.
  const minimapVisible = useCanvasStore((s) => s.minimapVisible);
  const snapToGrid = useCanvasStore((s) => s.snapToGrid);
  const openGeneratePanel = useCanvasSession((s) => s.openGeneratePanel);
  const openEmptyImagePanel = useCanvasSession((s) => s.openEmptyImagePanel);
  const closePanelOn = useCanvasSession((s) => s.closePanelOn);
  const openPosePanel = useCanvasSession((s) => s.openPosePanel);
  const poseDraft = useCanvasSession((s) => s.pose);
  const openHistoryPanel = useCanvasSession((s) => s.openHistoryPanel);
  const closeActivePanel = useCanvasSession((s) => s.closeActivePanel);
  const forceClosePanel = useCanvasSession((s) => s.forceClosePanel);
  const openRecordPanel = useCanvasSession((s) => s.openRecordPanel);
  // Wraps an action of more than one step that takes the panel slot, so none of it happens before a recording is let go (inner#1697 §6).
  const guardRecording = useCanvasSession((s) => s.guardRecording);
  const recordingHeld = useCanvasSession((s) => s.recordingHold !== 'none');
  // The text node open full screen (inner#2115), read from the graph mirror,
  // which culling never trims, so a node scrolled out of view keeps it.
  const fullscreenTextNodeId = useCanvasSession((s) => s.fullscreenTextNode);
  const fullscreenTextNode = React.useMemo(() => {
    if (fullscreenTextNodeId === null) return null;
    const node = flowNodes.find((n) => n.id === fullscreenTextNodeId);
    const data = node?.data as { name?: string; locked?: boolean } | undefined;
    return { id: fullscreenTextNodeId, exists: node !== undefined, name: data?.name, locked: data?.locked === true };
  }, [fullscreenTextNodeId, flowNodes]);
  const panelHostId = useCanvasSession((s) => s.panelHostId);
  const panelKind = useCanvasSession((s) => s.panelKind);
  const pickSession = useCanvasSession((s) => s.pickSession);
  const miniToolDraft = useCanvasSession((s) => s.miniTool);
  // The node a pick is running for, or null — stands in
  // for the mechanical "is a pick active / which node" checks that don't care
  // about the purpose. The purpose is read separately where completion /
  // candidate-dimming / banner text branch on it (#1664).
  const pickForNodeId = pickSession?.nodeId ?? null;
  const endPick = useCanvasSession((s) => s.endPick);
  const startReplaceContentPick = useCanvasSession((s) => s.startReplaceContentPick);
  const queryClient = useQueryClient();
  // A replacement settles after its request (inner#2329 design 7.2) and must
  // see the user's rights as they are then, not as they were at the click.
  // Annotations follow the right to comment, not the right to edit: a
  // Commenter reads the canvas but writes notes (inner#2291).
  const mayComment = !readOnly || canComment(myRole);
  const readOnlyRef = React.useRef(readOnly);
  // By the live right as well, before any passive effect: an overlay told of a lost right may commit on close
  // (inner#2291 design 7.2).
  const editRight = useEditRight();
  React.useLayoutEffect(() => {
    readOnlyRef.current = readOnly || editRight === false;
  }, [readOnly, editRight]);
  // Banner Exit (a11y, adversarial round-1): the Exit button unmounts with
  // the banner, dropping keyboard focus to <body>. Hand focus to the panel's
  // pick trigger — still mounted, because the pick keeps the panel open. The
  // trigger is in the DOM right now (setState re-renders later), so the
  // synchronous focus lands before the banner unmounts. WHICH trigger depends
  // on WHICH PANEL is showing it: each panel carries its own tool row, and the
  // tool both rows carry is reference (#1902). The two panels are never
  // mounted together (a node's panel is one kind), so trying the purpose's
  // candidate ids and taking whichever is on screen resolves it without
  // asking the store a second question. Nothing on screen — a pick that
  // outlived its panel — leaves focus where it already is, unless that is a
  // node nobody selected (below).
  // A tool drawing on a node keeps the arrows pressed in it, while that node
  // is culled too (inner#1303 §6.6).
  useToolLayerArrows(useCanvasSession(toolLayerOpen));
  const onExitPick = React.useCallback((): void => {
    const { pickSession: session, miniTool } = sessionStore.getState();
    endPick();
    if (session === null) return;
    // A caret mid-sentence is a live surface: Escape reaches here from the
    // prompt editor, where ending the pick is what the user asked for and
    // moving the caret is not. Focus resting anywhere else goes to the
    // trigger below.
    if (isEditableTarget(document.activeElement)) return;
    for (const testId of pickSessionUi(session, miniTool?.toolId).triggers) {
      const trigger = canvasRootOf(spaceId).querySelector<HTMLElement>(
        `[data-testid="${testId}"]`,
      );
      if (trigger) {
        trigger.focus();
        return;
      }
    }
  }, [sessionStore, endPick, spaceId]);
  // Unified pick-session Esc (user 2026-07-17 #8): EVERY pick purpose
  // exits on Escape.
  useEscapeInSpace(pickSession !== null, onExitPick);
  // A node pressed during a pick took the keyboard without being selected, and
  // xyflow selects such a node on the next Escape, the one meant for the panel.
  // The canvas takes the keyboard back when the pick ends.
  React.useEffect(() => {
    if (pickSession !== null) return;
    if (containerRef.current?.querySelector('.react-flow__node:not(.selected):focus-within')) {
      containerRef.current.focus({ preventScroll: true });
    }
  }, [pickSession]);
  const placingAnnotation = useCanvasSession((s) => s.placingAnnotation);
  const endAnnotationPlacement = useCanvasSession(
    (s) => s.endAnnotationPlacement,
  );
  // Escape puts the annotation tool away without dropping anything. The box
  // that opens after a drop handles its own Escape — by then the tool is
  // already down.
  useEscapeInSpace(placingAnnotation, endAnnotationPlacement);

  // The tool is armed in the chrome and spent here. Hiding this canvas puts it
  // down, as it does a menu (§6.4's last row): coming back finds nothing armed
  // that the user did not just arm.
  React.useEffect(() => () => endAnnotationPlacement(), [endAnnotationPlacement]);

  // Shown again, the canvas library still holds a key that was down when this
  // Space was hidden: its key listeners were off while the key came up, so Cmd
  // went on adding every click to the selection (inner#1235). Its
  // `useKeyPress` (`@xyflow/react` 12.11.2) lets every key go on a window
  // `contextmenu`, which nothing of ours listens for. Runs after the
  // library's listeners are back, since a parent's effects follow its
  // children's on show.
  React.useEffect(() => {
    window.dispatchEvent(new Event('contextmenu'));
  }, []);

  // Track an in-flight front-end operation (upload / extraction)
  // in the per-space operation registry (#1617): register on start, unregister
  // once the work settles — which for these flows is once the browser's half is over:
  // the bytes are delivered and whatever this side writes locally is written.
  // Closing the space tab is blocked while any operation is registered, so that
  // write gets a chance to sync before detach.
  const trackOperation = React.useCallback(
    (operationId: string, work: Promise<unknown>): void => {
      const ops = useSpaceOperationsStore.getState();
      ops.register(spaceId, operationId);
      void work.finally(() => ops.unregister(spaceId, operationId));
    },
    [spaceId],
  );

  // Warm the reference-pool cap knob (#1782) once per canvas mount. A
  // failure leaves the soft cap off (degrade-to-uncapped by design — no
  // client fallback constant that could drift from the yaml value); the
  // next canvas mount retries.
  React.useEffect(() => {
    void canvasApi.fetchLimits().catch(() => undefined);
  }, []);

  // This canvas's own zoom: mirrored for the toolbar below, and it undoes the
  // board's scale on the new-note box, which hangs in the viewport portal while
  // the sticky it turns into holds one screen size (#1881 §8.7.4).
  const rfZoom = useStore((s) => s.transform[2]);
  React.useEffect(() => {
    setZoom(rfZoom);
  }, [rfZoom, setZoom]);

  // ---- Camera, kept for the next visit (#2165) ----
  // Read at mount. A Space switched away from and back to is the same mount,
  // shown again with its camera where it was.
  const [storedViewport] = React.useState(() =>
    readSpaceViewport(viewerId, projectId, spaceId),
  );
  // A canvas opened while following lands on the leader's view instead of
  // framing its nodes. Held at its mount value: xyflow queues a fit whenever
  // the `fitView` prop changes, so following stopping later would frame it.
  const [followingAtMount] = React.useState(() => useFollowStore.getState().targetUserId !== null);
  /** The live ReactFlow store, read for the transform at the moment of a write. */
  const rfStoreApi = useStoreApi();
  // The room the menu and the toolbar need, for every move that frames the
  // canvas; read as it is asked for, since both slide away during a pick.
  const clearPadding = React.useCallback((): Padding => {
    const container = containerRef.current;
    return container === null ? FRAME_PADDING : paddingClearOf(chromeBoxes(container), container.getBoundingClientRect());
  }, []);
  // xyflow runs the opening fit itself, with the options it holds by then.
  const [openingFit, setOpeningFit] = React.useState<FitViewOptions>(FIT_VIEW_OPTIONS);
  React.useLayoutEffect(() => setOpeningFit({ ...FIT_VIEW_OPTIONS, padding: clearPadding() }), [clearPadding]);
  /** Drop the opening fit a canvas with no stored camera still has queued, so it does not frame every node later. */
  const clearOpeningFit = React.useCallback((): void => {
    rfStoreApi.setState({ fitViewQueued: false });
  }, [rfStoreApi]);
  /**
   * Whether the camera has been placed at all since this canvas mounted.
   *
   * Every way the camera moves writes it: the wheel, a drag of the pane, the
   * minimap, the zoom toolbar, locate, and the framing this canvas does on a
   * Space it has nothing stored for. Nothing here asks which one it was — the
   * user's Space looks the way they left it either way, and a Space they
   * want re-framed has "fit to window" in the toolbar. So a Space merely
   * opened and left keeps the camera that framing gave it, and opens on that
   * next time.
   *
   * What this ref excludes is narrower: a canvas with nothing stored opens on
   * the identity transform and stays there until the framing runs, which the
   * library holds back until the nodes have measured — 118ms on a Space with
   * 61 nodes, measured in a browser (`demo/2026-09-17-fit-window-many-nodes`).
   * Storing inside that window would record the identity as a camera the
   * user chose, and a Space with a stored camera is never framed again.
   *
   * `onMove` is what says the camera has been placed. The library reports the
   * whole run — start, move, end — for its own framing as well as for every
   * user gesture, and `onMove` arrives before the end event the library
   * holds back 150ms, so a pan left inside that hold still has something to
   * store. Framing an empty canvas moves nothing and reports nothing, which is
   * why a Space with no content on it stores no camera.
   *
   * Nothing moves the camera on its own: a window resize leaves the transform
   * untouched (measured — 0 changes across two resizes).
   */
  const cameraPlaced = React.useRef(false);
  const noteCameraPlaced = React.useCallback((): void => {
    cameraPlaced.current = true;
  }, []);
  /** Store where the camera sits right now. */
  const storeCamera = React.useCallback((): void => {
    const [x, y, zoom] = rfStoreApi.getState().transform;
    writeSpaceViewport(viewerId, projectId, spaceId, { x, y, zoom });
  }, [rfStoreApi, viewerId, projectId, spaceId]);

  const rememberViewport = React.useCallback((): void => {
    cameraPlaced.current = true;
    storeCamera();
    sessionStore.getState().setSettledZoom(rfStoreApi.getState().transform[2]);
  }, [storeCamera, sessionStore, rfStoreApi]);
  // Panning is a run of wheel events and the library holds the end event back
  // 150ms to join them, so leaving inside that window would otherwise come
  // back to where the pan started. Leaving takes two shapes: moving somewhere
  // else in the app unmounts this canvas, while reloading, closing the tab, or
  // being put into the back/forward cache fires `pagehide` and runs no effect
  // cleanup at all.
  React.useEffect(() => {
    /** Store the camera, once there is one worth storing. */
    const flush = (): void => {
      if (!cameraPlaced.current) return;
      storeCamera();
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [storeCamera]);
  // Panel ⇄ selection binding (user-ratified 2026-07-11) — one state machine,
  // not one-shot effects: while the binding is not yet ESTABLISHED (host never
  // seen selected), keep asserting the host as the sole selection; once
  // established, the host losing selection closes the panel through ANY path
  // (another node clicked, empty canvas clicked, menu-create / paste
  // auto-selecting the new node, grouping…). Round-1 adversarial: a one-shot
  // open effect (keyed on the id changing) missed the canvas-remount and
  // same-host-reopen paths and left the close guard permanently disarmed on
  // an unselected host. Pick mode and a held recording hold the machine;
  // exiting the pick (or reopening the panel, which clears it) or letting the
  // recording go re-asserts the binding. Rationale +
  // rule table live in lib/generate-panel-selection.ts.
  const selectOnlyNode = React.useCallback(
    (nodeId: string): void => {
      setFlowNodes((current) =>
        reconcileSelection(current, (n) => n.id === nodeId),
      );
      // "Sole selection" includes edges: a selected edge left behind would
      // keep its scissors affordance + Delete-key claim under the open panel
      // (native node clicks clear edge selection the same way).
      setFlowEdges((current) => reconcileSelection(current, () => false));
      // A native single node click also clears xyflow's marquee state; the
      // programmatic path must too, or a pre-open marquee's NodesSelection
      // rect shrinks onto the host and swallows clicks (round-2 adversarial).
      rfStoreApi.setState({ nodesSelectionActive: false });
    },
    [setFlowNodes, setFlowEdges, rfStoreApi],
  );
  // Opens a node's panel and leaves only that node selected; with something recorded, not before the user lets it go (inner#1697 §6).
  const openOn = React.useCallback((nodeId: string, open: () => void): void => guardRecording(() => {
    open();
    selectOnlyNode(nodeId);
  }), [guardRecording, selectOnlyNode]);
  // Opening a text node full screen selects it alone, as entering it in place
  // does, so collaborators see who holds it.
  React.useEffect(() => {
    if (fullscreenTextNodeId !== null) selectOnlyNode(fullscreenTextNodeId);
  }, [fullscreenTextNodeId, selectOnlyNode]);
  const hostSelected = React.useMemo((): boolean | null => {
    if (panelHostId == null) return null;
    const host = flowNodes.find((n) => n.id === panelHostId);
    return host ? host.selected === true : null;
  }, [flowNodes, panelHostId]);
  const panelSelectionRef = React.useRef<PanelSelectionSnapshot>({
    panelNodeId: null,
    hostSelected: null,
    picking: false,
  });
  React.useEffect(() => {
    // Kind-agnostic: the Generate and reset-empty panels share ONE host and one
    // lifecycle, so this machine binds whichever panel is open to its host's
    // selection (close on deselect, re-assert sole-select on rebind).
    const prev = panelSelectionRef.current;
    const next = {
      panelNodeId: panelHostId,
      hostSelected,
      picking: pickForNodeId != null,
    };
    panelSelectionRef.current = next;
    // A held recording keeps its panel whatever is selected, and leaves the
    // selection to the user (inner#1697 §3). Once it is let go with the panel
    // still open, this runs again and the unselected host is selected, so the
    // next click elsewhere closes it.
    if (recordingHeld) return;
    const action = resolvePanelSelectionAction(prev, next);
    if (action === 'close') {
      closeActivePanel();
    } else if (action === 'select' && panelHostId != null) {
      selectOnlyNode(panelHostId);
    }
  }, [
    panelHostId,
    hostSelected,
    pickForNodeId,
    recordingHeld,
    closeActivePanel,
    selectOnlyNode,
  ]);

  // The node a panel is open on was deleted: the panel closes, and a
  // collaborator's delete is told (canvas awareness design §5.7.2). One place
  // for every node-anchored panel but the sticky, which has its own wording
  // for a note somebody was writing in. This canvas reads only its own Space,
  // so a host missing from `nodes` is a delete, never a switch of Space.
  const panelHostGone =
    panelHostId !== null &&
    panelKind !== 'annotation' &&
    !nodes.some((n) => n.id === panelHostId);
  React.useEffect(() => {
    if (!panelHostGone || panelHostId === null) return;
    if (deletedByPeer(panelHostId)) {
      toast.warning(t('canvas.panel.hostDeletedByPeer'));
    }
    forceClosePanel();
    // The panel held the keyboard focus and has gone from the page; hand it
    // to the canvas. Focus somewhere else is the user's and stays there.
    if (document.activeElement === document.body) containerRef.current?.focus();
  }, [panelHostGone, panelHostId, deletedByPeer, forceClosePanel, t]);

  // A pick stands only on a node that is there, for a user who can still edit
  // (inner#2329 design 7.3). A panel's pick ends with its panel when the host
  // goes (above); a Replace pick has no panel, so this ends every kind of pick
  // the same way, telling a collaborator's delete as the panel does.
  const pickTargetGone = pickForNodeId !== null && !nodes.some((n) => n.id === pickForNodeId);
  React.useEffect(() => {
    if (pickForNodeId === null || (!pickTargetGone && !readOnly)) return;
    if (pickTargetGone && deletedByPeer(pickForNodeId)) toast.warning(t('canvas.panel.hostDeletedByPeer'));
    endPick();
  }, [pickForNodeId, pickTargetGone, readOnly, deletedByPeer, endPick, t]);

  // A panel edits its node, so it closes on a user who no longer may: an Editor made Commenter or Viewer, or the
  // Project archived (inner#2291 A5). A note and the task list are there to read.
  // The effect covers a Space opened read-only; the loss itself is answered even when the right came back while this
  // Space was hidden (design 7.2).
  const editsNode = panelKind !== null && panelKind !== 'annotation' && panelKind !== 'tasks';
  React.useEffect(() => {
    if (readOnly && editsNode) forceClosePanel();
  }, [readOnly, editsNode, forceClosePanel]);
  useEditRightLost(() => {
    if (pickForNodeId !== null) endPick();
    if (!editsNode) return pickForNodeId !== null;
    forceClosePanel();
    return true;
  });

  const pendingViewportCommand = useCanvasStore(
    (s) => s.pendingViewportCommand,
  );
  const consumeViewportCommand = useCanvasStore(
    (s) => s.consumeViewportCommand,
  );
  React.useEffect(() => {
    if (!pendingViewportCommand) return;
    const command = pendingViewportCommand;
    if (command === 'zoomIn') zoomIn();
    else if (command === 'zoomOut') zoomOut();
    else if (command === 'fit') fitView({ ...FIT_VIEW_OPTIONS, padding: clearPadding() });
    else zoomTo(command.zoomTo);
    consumeViewportCommand();
  }, [
    pendingViewportCommand,
    zoomIn,
    zoomOut,
    fitView,
    clearPadding,
    zoomTo,
    consumeViewportCommand,
  ]);

  // ---- History bridge (chrome toolbar ↔ canvas undo manager) ----
  // The undo / redo buttons live in chrome, outside this provider, same as
  // zoom. Mirror the manager's availability into the store for the toolbar's
  // disabled state, and run the toolbar's posted commands here where the
  // manager lives. Viewport (zoom / pan) is deliberately NOT undoable.
  const setHistoryAvailability = useCanvasStore(
    (s) => s.setHistoryAvailability,
  );
  // While a drawing tool or the pose panel is open the buttons act on what it holds (inner#1302 §6.3, inner#1827); a held recording stops both (inner#1697 §6).
  React.useEffect(() => {
    const shown = historyAvailability(
      miniToolDraft?.drawing ?? poseDraft,
      recordingHeld || (miniToolDraft?.drawing != null && miniToolDraft.exporting),
      canUndo,
      canRedo,
    );
    setHistoryAvailability(shown.canUndo, shown.canRedo);
  }, [canUndo, canRedo, setHistoryAvailability, miniToolDraft, poseDraft, recordingHeld]);

  const pendingHistoryCommand = useCanvasStore((s) => s.pendingHistoryCommand);
  const consumeHistoryCommand = useCanvasStore(
    (s) => s.consumeHistoryCommand,
  );
  React.useEffect(() => {
    if (!pendingHistoryCommand) return;
    if (readOnly) {
      consumeHistoryCommand();
      return;
    }
    if (routeHistoryCommand(sessionStore.getState(), pendingHistoryCommand) === 'canvas') {
      if (pendingHistoryCommand === 'undo') undo();
      else redo();
    }
    consumeHistoryCommand();
  }, [pendingHistoryCommand, readOnly, undo, redo, consumeHistoryCommand, sessionStore]);

  // Keyboard undo / redo — double-platform (Cmd on mac, Ctrl on windows; see
  // matchHistoryShortcut) — and, while a drawing tool is open, [ and ] for the
  // brush size; undo / redo then act on the drawing (routeHistoryCommand).
  // Gated like the clipboard handlers: no-op while a field / node body is
  // being edited (let the input's native undo win) or the user is read-only (viewer, commenter).
  React.useEffect(() => {
    /**
     * Document keydown handler: [ and ] step the brush size while a drawing
     * tool is open; undo / redo act on the drawing then, on the canvas history
     * otherwise.
     * @param event - The keyboard event.
     */
    const onKeyDown = (event: KeyboardEvent): void => {
      if (readOnly || !regionOwnsKeyboard(event.target, 'space')) return;
      // A caret in a field is answered by the field or by the browser, so
      // this key is theirs while one is there.
      if (isEditableTarget(event.target as Element | null)) return;
      const session = sessionStore.getState();
      const step = brushSizeStep(event);
      const drawing = session.miniTool?.drawing;
      if (step !== null && drawing != null) {
        event.preventDefault();
        if (session.miniTool?.exporting) return;
        session.setDrawingSize(Math.min(BRUSH_SIZE.max, Math.max(BRUSH_SIZE.min, drawing.size + step)));
        return;
      }
      const action = matchHistoryShortcut(event);
      if (!action) return;
      event.preventDefault();
      const owner = routeHistoryCommand(session, action);
      if (owner === 'recording') warnNodeGate(t('canvas.record.held'));
      if (owner === 'using') warnRecordingInUse();
      if (owner !== 'canvas') return;
      if (action === 'undo') undo();
      else redo();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [readOnly, undo, redo, sessionStore, t]);

  // Capture reads the whole stored data of every captured node (the targets and
  // the members of any target Group) straight from the document at copy time
  // (inner#1349), so what is copied is what the document
  // says right now, nested bodies and prompts included.
  const captureClipboardFor = React.useCallback(
    (
      targetIds: ReadonlyArray<string>,
      allNodes: Parameters<typeof captureClipboard>[1],
    ): ClipboardPayload => {
      const doc = getDoc(docName.canvasSpace(projectId, spaceId));
      return captureClipboard(
        targetIds,
        allNodes,
        (id) => {
          const data = nodeDataMap(doc, id);
          return data ? snapshotNodeData(data) : {};
        },
        readEdges(doc),
        { projectId, spaceId },
      );
    },
    [projectId, spaceId],
  );

  // An uncopied upstream node keeps its edge into a copy only on the Space the
  // copy was made on, and only while it is still there (design 5.5).
  const keepUpstreamFor = React.useCallback(
    (payload: ClipboardPayload): ((sourceId: string) => boolean) => {
      if (payload.source?.spaceId !== spaceId) return () => false;
      const doc = getDoc(docName.canvasSpace(projectId, spaceId));
      return (sourceId) => nodeDataMap(doc, sourceId) !== null;
    },
    [projectId, spaceId],
  );

  const modelCatalog = useQuery(modelCatalogQuery()).data;
  const {
    createNodeAt,
    createUploadNodeAt,
    pasteTextAt,
    pastePayload,
    stepPaste,
    placeProposalAt,
  } = useNodeCreation(projectId, spaceId, modelCatalog);

  // Once nodes just placed and the generate panel opened on one of them,
  // grown around its prompt, are laid out, the camera moves once so all of
  // it is in front of the user, clear of the menu, toolbar and minimap
  // floating over the canvas, zooming out only as far as that takes
  // (inner#1345): a template applied in a panel, and a proposal landed with
  // its panel open. A node off screen is not mounted, so its position comes
  // from the canvas's own record and its size from the layout until it is
  // measured. Waits for the panel to hold one height for two frames; past
  // that many frames it frames what is there.
  const showPlaced = React.useCallback(
    (placed: PlacedProposal, panelNodeId: string, duration: number): void => {
      let tries = 0;
      let lastHeight = -1;
      /** One frame of waiting for the panel to be laid out. */
      const step = (): void => {
        const container = containerRef.current;
        if (!container) return;
        const panel = container.querySelector<HTMLElement>('[data-canvas-panel]')?.getBoundingClientRect();
        const settled = panel !== undefined && panel.height === lastHeight;
        lastHeight = panel?.height ?? -1;
        if (!settled && tries++ < PLACED_SHOW_FRAMES) {
          requestAnimationFrame(step);
          return;
        }
        const rects = placed.nodeIds.map((id, i): Rect => {
          const laid = placed.rects[i] ?? { x: 0, y: 0, ...EMPTY_NODE_SIZE };
          const node = getInternalNode(id);
          return {
            ...(node?.internals.positionAbsolute ?? laid),
            width: node?.measured?.width ?? laid.width,
            height: node?.measured?.height ?? laid.height,
          };
        });
        const [first, ...rest] = rects;
        const anchor = rects[placed.nodeIds.indexOf(panelNodeId)] ?? first;
        if (first === undefined || anchor === undefined) return;
        const { transform: [x, y, zoom], width, height } = rfStoreApi.getState();
        const origin = container.getBoundingClientRect();
        const chrome = chromeBoxes(container);
        const minimap = container.querySelector('.react-flow__minimap')?.getBoundingClientRect();
        if (minimap) chrome.push({ x: minimap.left - origin.left, y: minimap.top - origin.top, width: minimap.width, height: minimap.height });
        const view = { nodes: [first, ...rest] as [Rect, ...Rect[]], anchor, panel: { width: panel?.width ?? 0, height: panel?.height ?? 0 } };
        const next = viewportToShowPlaced(view, { width, height }, { x, y, zoom }, chrome, CANVAS_MIN_ZOOM);
        if (next === null) return;
        void setViewport(next, { duration: next.zoom === zoom ? duration : PROPOSAL_FRAME_MS, interpolate: 'linear' });
      };
      requestAnimationFrame(step);
    },
    [getInternalNode, rfStoreApi, setViewport],
  );

  // A template picked in a generate panel lands beside that panel's node, or
  // in the places its earlier instance holds (inner#1345 6.5), where its flow
  // puts it, over whatever is there (inner#1846).
  const placeTemplate = React.useCallback(
    (proposal: CanvasProposal, existing: ReadonlyMap<number, ExistingNode>, order: readonly number[]): PlacedProposal | SpaceRefusal => {
      const anchorId = existing.get(0)?.nodeId;
      const placed = placeProposalAt(proposal, TEMPLATE_AIM, [], existing, order);
      // A template the Space has no room for was refused with its own toast.
      if ('ok' in placed) return placed;
      showPlaced(placed, anchorId ?? '', FRAME_PAN_MS);
      return placed;
    },
    [placeProposalAt, showPlaced],
  );

  // Mirror the Yjs-observed nodes into ReactFlow's render buffer. ReactFlow
  // needs a local node array for smooth drag; Yjs stays the source of truth
  // and positions are persisted back on drag stop (onNodeDragStop). Local
  // selection / drag state is per-user (not in Yjs), so carry it forward by
  // id — otherwise any collaborator / backend write would wipe the current
  // user's selection (including a just-created node's auto-selection).
  //
  // One effect, so the arbitration between the document, this client's own
  // gesture and the remotes' has a single place it happens in: `mergeCanvasNodes`
  // decides every node's geometry from all three (#2010, design §5.5). This
  // client's own gesture is state and sits in the dependencies below, so the
  // merge runs once when a gesture takes hold and once when it lets go — the
  // second of which is what unfreezes those nodes.
  const [localGestureIds, setLocalGestureIds] = React.useState<
    ReadonlySet<string>
  >(() => new Set());
  // Bumped when the size cap refuses a move xyflow has already drawn. An
  // arrow-key nudge holds no gesture whose release would rerun the merge, and
  // the unchanged document never does (inner#1790).
  const [refusedMoves, redrawFromDocument] = React.useReducer((n: number): number => n + 1, 0);
  // The nodes this browser is working on before the server has heard of it —
  // the same registry the tab-close guard reads, so the set is the uploads
  // and extractions `trackOperation` registered and the node a recording is held
  // for (inner#1697).
  // The store's inner record is the stable thing to select — building the set
  // inside the selector would hand `useSyncExternalStore` a fresh value every
  // read and never settle.
  const busyRecord = useSpaceOperationsStore(
    React.useCallback(
      (state): Record<string, number> | undefined => state.operations[spaceId],
      [spaceId],
    ),
  );
  const locallyBusyIds = React.useMemo<ReadonlySet<string>>(
    () => new Set(Object.keys(busyRecord ?? {})),
    [busyRecord],
  );
  React.useEffect(() => {
    setFlowNodes((prev) =>
      mergeCanvasNodes(prev, docPlaces, {
        occupants,
        remoteGesture,
        localGestureIds,
        locallyBusyIds,
      }),
    );
  }, [
    docPlaces,
    occupants,
    remoteGesture,
    localGestureIds,
    locallyBusyIds,
    setFlowNodes,
    refusedMoves,
  ]);


  // Mirror the Yjs-observed edges into ReactFlow's render buffer the same way
  // as nodes — a LOCAL edges array + onEdgesChange. Without a local buffer,
  // ReactFlow can't track per-user edge selection: the `selected` flag never
  // reaches the scissors edge (so no scissors appears) and the delete key has
  // no selected edge to remove. Yjs stays the source of truth; the
  // read-only flag rides on each edge's `data` so the scissors hides for
  // viewers and commenters, and local `selected` is carried forward across Yjs re-mirrors.
  React.useEffect(() => {
    setFlowEdges((prev) =>
      mergeMirroredEdgeSelection(
        prev,
        edges.map((edge) => ({ ...toFlowEdge(edge), data: { readOnly } })),
      ),
    );
  }, [edges, readOnly, setFlowEdges]);

  const onNodesChange = React.useCallback(
    (changes: NodeChange[]): void => {
      setFlowNodes((current) => applyNodeChanges(changes, current));
    },
    [setFlowNodes],
  );

  const onEdgesChange = React.useCallback(
    (changes: EdgeChange[]): void => {
      setFlowEdges((current) => applyEdgeChanges(changes, current));
    },
    [setFlowEdges],
  );

  // Drag-attempt toast for locked nodes (A.1, user 2026-07-18): a locked node
  // (or a locked Group's member) renders draggable:false, so ReactFlow fires NO
  // drag events on it — detect the drag GESTURE ourselves. pointerdown on a
  // frozen node's BODY arms a start point; movement past NODE_DRAG_THRESHOLD (the
  // distance xyflow and the click rule call a drag) warns ONCE per gesture; pointerup OR pointercancel disarms
  // (the spec ends an interrupted pointer — touch pan / native drag — with
  // pointercancel, not pointerup, so both must clear the armed origin, else a
  // later stray move from the stale origin would toast). A plain click (no
  // movement) stays silent, so SELECTING a locked node doesn't toast; and a
  // press that starts on a connection HANDLE is a connect gesture (connecting
  // FROM a locked node is allowed — the lock gates the node's own content, not
  // edges out of it), so it never arms. The frozen set is read FRESH from the
  // graph store (not effect deps), so this wires once and never re-attaches as
  // nodes change; warnNodeGate de-dups by a stable id, so even a long drag
  // surfaces a single toast. A viewer or commenter (readOnly) is exempt — nothing is
  // editable, so a lock warning would mislead.
  React.useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let start: { x: number; y: number } | null = null;
    let warned = false;
    /**
     * Arms the detector when a press lands on a frozen (locked) node; a press
     * on anything else (or in a read-only view) disarms it.
     * @param e - The pointerdown event.
     */
    const onDown = (e: PointerEvent): void => {
      const target = e.target as Element | null;
      // A press on a connection handle is a connect gesture, not a move — and
      // connecting FROM a locked node is allowed (onConnect has no lock gate),
      // so it must not arm the lock-drag warning. A press on a `nodrag`
      // overlay (the crop frame, a mini-tool's drawing layer) never moves the
      // node either.
      if (readOnly || target?.closest('.react-flow__handle, .nodrag')) {
        start = null;
        return;
      }
      const id = target
        ?.closest('.react-flow__node[data-id]')
        ?.getAttribute('data-id');
      const frozen = id
        ? lockedNodeIds(graphStore.getState().flowNodes)
        : null;
      start = id && frozen?.has(id) ? { x: e.clientX, y: e.clientY } : null;
      warned = false;
    };
    /**
     * Warns once as soon as the armed press moves past the drag threshold. A
     * move with no button held disarms instead: it cannot be part of a drag, so
     * this is the root safeguard against a stale armed origin — pointerup /
     * pointercancel are not guaranteed to arrive (a mouse released OUTSIDE the
     * window delivers no pointerup to the page, since a non-draggable node takes
     * no pointer capture), and this closes that whole class regardless.
     * @param e - The pointermove event.
     */
    const onMove = (e: PointerEvent): void => {
      if (!start || warned) return;
      if (e.buttons === 0) {
        start = null;
        return;
      }
      if (
        Math.hypot(e.clientX - start.x, e.clientY - start.y) > NODE_DRAG_THRESHOLD
      ) {
        warned = true;
        warnNodeGate(t(NODE_GATE_TOAST_KEY.locked));
      }
    };
    /** Disarms the detector when the press ends or is interrupted. */
    const onUp = (): void => {
      start = null;
    };
    container.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      container.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [graphStore, t, readOnly]);


  // Veto deletions BEFORE ReactFlow touches the local buffer: a locked group's
  // geometry / structure is frozen, so the group node and its members are
  // protected. Edges are logical relations, NOT lock-gated (user 2026-07-20) —
  // an edge only stays out of the deletion when it cascaded in with a vetoed
  // node AND both endpoints survive; an edge to a removed node still goes, and
  // an explicit edge delete is always allowed. onBeforeDelete is the only layer
  // that can stop removal at the source — onDelete fires AFTER ReactFlow has
  // already dropped nodes/edges locally. Read-only viewers and commenters delete nothing.
  const onBeforeDelete = React.useCallback(
    async ({
      nodes: toDelete,
      edges: edgesToDelete,
    }: {
      nodes: Node[];
      edges: Edge[];
    }): Promise<boolean | { nodes: Node[]; edges: Edge[] }> => {
      if (readOnly) return false;
      const { survivors, blocked, reason } = gateBlockedDeletion(
        toDelete,
        edgesToDelete,
        flowNodes,
        deletingViewer,
      );
      // A gate (lock OR a running task) vetoed part (or all) of the deletion —
      // tell the user why instead of silently dropping it (the silent-fail from
      // when lock first shipped). This path covers ReactFlow-initiated deletes
      // (keyboard Delete); the right-click menu Delete shares the same
      // `gateBlockedDeletion` guard via `commitGuardedDelete`, so the protection
      // + toast are one rule, not duplicated per entry point.
      if (blocked && reason) warnBlockedDeletion(reason, toDelete);
      if (survivors.nodes.length === 0 && survivors.edges.length === 0) {
        return false;
      }
      // Judged here, with the kind `removeElements` will write, so a deletion
      // the size cap refuses leaves ReactFlow's own copy whole (inner#1790);
      // `onDelete` makes the write.
      const kind = removalKind(projectId, spaceId, survivors.nodes.map((node) => node.id));
      if (!checkWrite(docName.canvasSpace(projectId, spaceId), { kind }).ok) return false;
      return survivors;
    },
    [readOnly, flowNodes, deletingViewer, warnBlockedDeletion, projectId, spaceId],
  );

  // Activity-feed reporters (ADR 2026-07-04) behind the canvas write-backs.
  // The delete report is fire-and-forget and silent: the deletion already
  // succeeded, and a toast would read as a failed delete.
  const reportDeletedAssets = React.useCallback(
    (deletedNodes: Node[]): void => {
      // The buffer still holds the deleted nodes here (Yjs removal
      // propagates async); computeDeletedAssetEntries excludes them and
      // skips URLs still referenced by a surviving node (pasted copies).
      const entries = computeDeletedAssetEntries(
        deletedNodes,
        buffer.settled(),
        spaceId,
      );
      if (entries.length === 0) return;
      void assetsApi.reportDeleted({ projectId, entries }).catch(() => {
        // Silent: the deletion already succeeded; a toast here would read
        // as a failed delete. The feed misses one audit entry at worst.
      });
    },
    [projectId, spaceId, buffer],
  );

  // Persist the (already lock-filtered, read-only-gated by onBeforeDelete)
  // deletion to Yjs in ONE removeElements transaction — node + edge deletion is a
  // single undo entry, so one undo restores BOTH (the reported bug: node came
  // back but the edge did not).
  const onDelete = React.useCallback(
    ({
      nodes: deletedNodes,
      edges: deletedEdges,
    }: {
      nodes: Node[];
      edges: Edge[];
    }): void => {
      const written = removeElements(
        projectId,
        spaceId,
        deletedNodes.map((node) => node.id),
        deletedEdges.map((edge) => edge.id),
      );
      if (written.ok) reportDeletedAssets(deletedNodes);
    },
    [projectId, spaceId, reportDeletedAssets],
  );

  // Connection rules (spec §9.1): consulted live during a connection drag —
  // ReactFlow styles an invalid target and refuses the drop, so an audio /
  // video output visibly can't wire into an image input. Reads the mirror
  // via getState() (not a render closure) because ReactFlow calls this on
  // every pointer move of an in-flight drag.
  const isValidConnection = React.useCallback(
    (connection: Connection | Edge): boolean => {
      // Self-loop: xyflow's STRICT mode only checks handle types, so a drag
      // from a node's source handle onto its own target handle would show a
      // valid snap and then silently no-op at the addEdge write boundary —
      // reject it here so the gesture reads invalid while still in-flight.
      if (connection.source === connection.target) return false;
      const { flowNodes } = graphStore.getState();
      const sourceKind =
        flowNodes.find((n) => n.id === connection.source)?.type ?? '';
      const targetKind =
        flowNodes.find((n) => n.id === connection.target)?.type ?? '';
      return canConnect(sourceKind, targetKind);
    },
    [graphStore],
  );

  // Localized node-kind display name for the connection-rules toast; an
  // unknown (corrupt Yjs) kind falls back to the raw string.
  const kindLabel = React.useCallback(
    (kind: string): string => {
      const key = KIND_LABEL_KEY[kind];
      return key ? t(key) : kind;
    },
    [t],
  );

  // Drag-to-blank create + connect (batch-2 item 3): armed by onConnectEnd
  // when an output-stub drag releases over the blank pane.
  const [connectCreate, setConnectCreate] = React.useState({
    open: false,
    x: 0,
    y: 0,
    sourceId: '',
    sourceKind: '',
  });

  // Magnetic-handle zone gate (adversarial round-4): xyflow resolves a wire's
  // target via elementFromPoint SYNCHRONOUSLY in the same tick it starts the
  // connection (startConnection → onConnectStart → isValidHandle, all in one
  // onPointerMove). A React class toggled off connection.inProgress commits one
  // frame too late, so the first move still hit-tests the live 36px handle
  // zones and could hijack to a neighbor. onConnectStart runs synchronously
  // BEFORE that first isValidHandle, so adding the class here — which
  // elementFromPoint's own style flush applies immediately — stands every
  // handle's ::before zone down for the whole drag, with no first-frame window,
  // except a lone node's plus zone the drag can end on (`handle-plus-zone`).
  const onConnectDragStart = React.useCallback<OnConnectStart>(() => {
    containerRef.current?.classList.add('canvas-connecting');
  }, []);
  const clearConnectingClass = React.useCallback((): void => {
    containerRef.current?.classList.remove('canvas-connecting');
  }, []);

  // A DRAG-connect refused by the rules gets a WHY (user 2026-07-10):
  // "Audio can't connect into Image". Fired once on release — never during the
  // drag (isValidConnection runs per pointer-move; toasting there would spam).
  // Click-connect has its OWN handler below: xyflow's onClickConnectEnd hands
  // over the DRAG connection state, which a pure tap-tap gesture never
  // populates (round-3 adversarial — reusing this handler there was a no-op).
  const onConnectEnd = React.useCallback<OnConnectEnd>(
    (event, state) => {
      clearConnectingClass();
      // An OUTPUT-stub drag released over BLANK canvas is not a cancel: it
      // opens the create + connect menu at the release point (batch-2 item 3).
      // The release element comes from elementFromPoint at the RELEASE
      // coordinates — event.target lies twice (adversarial round-1): a
      // touchend targets the element the touch STARTED on (the handle), and
      // mouse releases land on invisible hit layers (edge interaction
      // strokes, the NodesSelection rect) the user perceives as blank.
      const point =
        'changedTouches' in event ? event.changedTouches[0] : event;
      // elementsFromPoint (the STACK) + skip the transient connection-line
      // SVG that sits on top during the drag — elementFromPoint (singular)
      // can return that layer instead of the real target (adversarial r2).
      const releaseEl = resolveReleaseElement(
        document.elementsFromPoint(point.clientX, point.clientY),
      );
      const intent = resolveConnectCreateIntent({
        fromNodeId: state.fromNode?.id ?? null,
        fromNodeKind: state.fromNode?.type,
        fromHandleType: state.fromHandle?.type ?? null,
        toNodeId: state.toNode?.id ?? null,
        releasedOnPane: isBlankCanvasRelease(releaseEl),
        readOnly,
      });
      if (intent) {
        setConnectCreate({
          open: true,
          x: point.clientX,
          y: point.clientY,
          sourceId: intent.sourceId,
          sourceKind: intent.sourceKind,
        });
        return;
      }
      if (state.isValid !== false || !state.fromNode || !state.toNode) return;
      // A drag may start from either end — resolve which node is the source.
      const fromIsSource = state.fromHandle?.type === 'source';
      const sourceKind =
        (fromIsSource ? state.fromNode : state.toNode).type ?? '';
      const targetKind =
        (fromIsSource ? state.toNode : state.fromNode).type ?? '';
      // Only explain OUR rule rejections; an invalid drop for any other
      // ReactFlow reason keeps the default silent snap-back.
      if (canConnect(sourceKind, targetKind)) return;
      toast.error(
        t('canvas.connection.rejected', {
          source: kindLabel(sourceKind),
          target: kindLabel(targetKind),
        }),
      );
    },
    [t, kindLabel, readOnly, clearConnectingClass],
  );

  // CLICK-connect rejection toast (round-3 adversarial): reconstruct the
  // tap-tap gesture ourselves — record the armed handle on click-start, and on
  // click-end resolve the second click's node from the event target. The pure
  // resolver decides whether the pair was refused by the rules; cancels /
  // self taps / allowed pairs stay silent (a valid pair writes its edge via
  // onConnect as usual).
  const clickConnectFromRef = React.useRef<{
    nodeId: string;
    handleType: 'source' | 'target';
  } | null>(null);
  const onClickConnectStart = React.useCallback<OnConnectStart>(
    (_event, params) => {
      clickConnectFromRef.current = params.nodeId
        ? {
          nodeId: params.nodeId,
          handleType: params.handleType ?? 'source',
        }
        : null;
      // The zone stand-down is DRAG-only (adversarial round-5): the
      // click-connect path resolves each tap by a LITERAL Handle onClick (no
      // connectionRadius proximity net), so the 36px ::before zone must stay
      // live for a tap in the zone to arm / complete a connection at all —
      // disabling it broke click-connect. And its cleanup fires only on the
      // second tap, so gating here also stuck the class on an abandoned pick.
      // The round-4 hijack is drag-specific (elementFromPoint during the
      // continuous onPointerMove), so only the drag path needs the gate.
    },
    [],
  );
  const onClickConnectEnd = React.useCallback<OnConnectEnd>(
    (event) => {
      const from = clickConnectFromRef.current;
      clickConnectFromRef.current = null;
      const targetEl =
        event.target instanceof Element
          ? event.target.closest('.react-flow__node')
          : null;
      const rejection = resolveClickConnectRejection({
        from,
        toNodeId: targetEl?.getAttribute('data-id') ?? null,
        kindOf: (id) =>
          graphStore.getState().flowNodes.find((n) => n.id === id)
            ?.type,
      });
      if (!rejection) return;
      toast.error(
        t('canvas.connection.rejected', {
          source: kindLabel(rejection.sourceKind),
          target: kindLabel(rejection.targetKind),
        }),
      );
    },
    [graphStore, t, kindLabel],
  );

  const onConnect = React.useCallback(
    (connection: Connection): void => {
      // A connection held while the right to edit goes is released without a further move, which xyflow still hands
      // over; it is dropped, as a node drag is (inner#2291 design 7.2).
      if (readOnlyRef.current) return;
      if (!connection.source || !connection.target) return;
      // Connection-rules backstop (spec §9.1). isValidConnection already
      // blocks an invalid drop in the UI, so this only fires if ReactFlow
      // hands over a connection that bypassed the drag validation — reject
      // silently rather than write a rule-breaking edge.
      const { flowNodes } = graphStore.getState();
      const sourceKind =
        flowNodes.find((n) => n.id === connection.source)?.type ?? '';
      const targetKind =
        flowNodes.find((n) => n.id === connection.target)?.type ?? '';
      if (!canConnect(sourceKind, targetKind)) return;
      // Pool cap (#1782): a connection IS a reference, so a full pool
      // (incoming edges ≥ the knob) blocks the new edge with
      // a guard toast. Null cap = knob not loaded → soft cap stays off.
      const cap = getCachedReferencePoolCap();
      // A re-drag of an EXISTING connection overwrites the same deterministic
      // edge id (idempotent) — it adds nothing to the pool, so it must not
      // trip the cap gate into a false "pool full" rejection (round-3).
      const duplicateEdge = graphStore.getState()
        .flowEdges.some(
          (e) => e.id === `${connection.source}->${connection.target}`,
        );
      if (
        !duplicateEdge &&
        cap !== null &&
        referencePoolCount(
          graphStore.getState().flowEdges,
          flowNodes,
          connection.target,
        ) >= cap
      ) {
        toast.warning(t('canvas.generatePanel.referencePoolFull', { cap }));
        return;
      }
      // Edge validity (self-loop + both endpoints must exist) is enforced at
      // the addEdge write boundary — the only race-free place under collab.
      const edge = {
        id: `${connection.source}->${connection.target}`,
        source: connection.source,
        target: connection.target,
      };
      // Judged here so a Space without room says so once, and is not also
      // reported as a missing endpoint.
      let added = false;
      const written = runCanvasUndoBatch(projectId, spaceId, { kind: 'add' }, () => {
        added = addEdge(projectId, spaceId, edge);
      });
      // Surface a deleted-endpoint race like the reference-pick flow does, so a
      // drag that silently failed doesn't read as a made connection (a self-loop
      // stays silent — ReactFlow shouldn't offer one).
      if (written.ok && !added && connection.source !== connection.target) {
        toast.error(t('canvas.generatePanel.referenceAddFailed'));
      }
    },
    [graphStore, projectId, spaceId, t],
  );

  // Reference-pick mode (Generate panel "add reference from canvas"): while a
  // generative node is picking, each click on a compatible node wires an
  // incoming edge (clicked → target) — a connection IS a reference — and the
  // session CONTINUES (item 7 continuous select; the banner's Exit button is
  // the only way out). Clicks on the target itself, an already-wired node, or
  // a type-incompatible source are no-ops (all dimmed by the overlay).
  const onPickNodeClick = React.useCallback(
    (_event: React.MouseEvent, node: Node): void => {
      // Read the pick session FRESH from the store, not the render closure: if
      // the panel switched to another node between render and this click, the
      // closure would wire the pick to the PREVIOUS node. The purpose decides
      // whether the click wires an i2i reference edge or fills a source slot.
      const session = sessionStore.getState().pickSession;
      if (!session) return;
      const target = session.nodeId;
      // Clicking the target itself is always a no-op (dimmed for both purposes).
      if (node.id === target) return;

      if (session.purpose === 'replaceContent') {
        // Judged by the same rule the dimming uses (inner#2329 design 7.1); the
        // lock is read fresh, as Upload reads it, since a collaborator may have
        // locked the node since the pick began.
        const targetNode = graphStore.getState().flowNodes.find((n) => n.id === target);
        if (targetNode === undefined) return;
        const words = readTextBodies(projectId, spaceId, [target, node.id]);
        if (!replaceCandidate(node, targetNode, words)) return;
        endPick();
        const gateBlock = evaluateNodeGate({ locked: isNodeLocked(projectId, spaceId, target) });
        if (gateBlock) {
          warnNodeGate(t(gateBlock.toastKey));
          return;
        }
        const { startReplacing, endReplacing } = sessionStore.getState();
        startReplacing(target);
        void replaceNodeContent({
          projectId,
          spaceId,
          targetId: target,
          sourceId: node.id,
          readOnly: () => readOnlyRef.current,
          // A history panel open on the node lists rows from before; a
          // replacement is not a run, so it is told here, as a snapshot is.
          onRecorded: () => void queryClient.invalidateQueries({ queryKey: historyKey(projectId, target) }),
        }).finally(() => endReplacing(target));
        return;
      }

      if (session.purpose === 'miniToolSlot') {
        // A mini-tool slot (inner#888 §7.3): the pick writes into the panel's
        // draft, never into a node. A list slot takes one per click until it
        // is full; a one-item slot ends on the first.
        const { miniTool, fillMiniToolSlot } = sessionStore.getState();
        const slot = activeMiniToolSlot(session, miniTool);
        if (slot === undefined || miniTool === null) return;
        const held = heldSlotUrls(miniTool, slot);
        if (!miniToolSlotCandidate(node, target, slot, held)) return;
        const value = miniToolSlotValue(node);
        if (value === null) return;
        fillMiniToolSlot(slot.key, slotCopy(slot, value), slot.many);
        if (!slot.many || (session.capacity !== undefined && held.size + 1 >= session.capacity)) endPick();
        return;
      }

      const pickedSlot = slotSpec(slotForPurpose(session.purpose) ?? '');
      if (pickedSlot) {
        // A source slot on either generative panel (the video panel's first
        // frame, end frame, character image, driving video and driving audio;
        // the audio panel's reference audio): COPY the clicked node's asset
        // onto the generating node — a pick-time snapshot
        // with no relationship to the source, so deleting or regenerating that
        // node never changes what this one generates from.
        //
        // `fillSlot` decides what a slot copies:
        // the asset alone, or the asset plus the node's poster for a slot
        // holding something an `<img>` cannot paint (#1918). The node type it
        // accepts comes off the registry — the same field the candidate
        // dimming reads, so what looks selectable and what a click accepts
        // cannot disagree; a click it refuses is a no-op (dimming already
        // says so, this backstops an insisting click).
        //
        // Dispatched from the slot registry rather than a branch per slot: the
        // branches below carry no exhaustive check, so a missing one does not
        // fail the build — it silently wires an EDGE (the reference
        // fallthrough at the end) instead of filling the slot.
        if (pickedSlot.multiple && session.capacity !== undefined) {
          // A slot holding several (inner#826): each click adds one and the
          // pick runs on until the slot is full or the user exits.
          const url = pickedSlotUrl(node, pickedSlot.accepts);
          if (url === null) return;
          const result = appendNodeSlotItem(projectId, spaceId, target, pickedSlot.field, url, session.capacity);
          if (result === 'full' || result === 'filled') endPick();
          return;
        }
        if (!fillSlot(projectId, spaceId, target, pickedSlot, node)) return;
        // One slot, one pick — the session completes on selection.
        endPick();
        return;
      }

      // Reference purpose: any node ALREADY wired to the target and any
      // type-incompatible source (connection rules, spec §9.1) are dimmed +
      // non-pickable (item 7) — clicking them is a no-op so the user keeps
      // picking (continuous select until they press Exit).
      const alreadyReferenced = flowEdges.some(
        (e) => e.target === target && e.source === node.id,
      );
      if (alreadyReferenced) return;
      const targetNode = graphStore.getState()
        .flowNodes.find((n) => n.id === target);
      const targetKind = targetNode?.type ?? '';
      if (!canConnect(node.type ?? '', targetKind)) {
        // Dimmed by the overlay already; explain WHY on an insisting click
        // (same wording as the drag-connect rejection toast).
        toast.error(
          t('canvas.connection.rejected', {
            source: kindLabel(node.type ?? ''),
            target: kindLabel(targetKind),
          }),
        );
        return;
      }
      // #1797: reference pick is ONE flow for both modes — t2i no longer blocks
      // an image source. Connecting an image in t2i is allowed (drag-connect
      // always was); the t2i inertness lives in the rail dim + @ exclusion +
      // empty payload, not the pick gate. Type compatibility (canConnect above)
      // still applies to both modes.
      // Pool cap (#1782): same guard as drag-connect — a full pool blocks
      // the pick with a toast; the session stays open so the user can
      // remove entries and continue. Null cap = knob not loaded, no gate.
      const cap = getCachedReferencePoolCap();
      if (
        cap !== null &&
        referencePoolCount(
          graphStore.getState().flowEdges,
          graphStore.getState().flowNodes,
          target,
        ) >= cap
      ) {
        toast.warning(t('canvas.generatePanel.referencePoolFull', { cap }));
        return;
      }
      // Wire clicked-source → target as a reference. Self-loop + both-endpoints-
      // still-exist are enforced race-free at the addEdge write boundary (a
      // collaborator may have deleted either node between render and click).
      const edge = { id: `${node.id}->${target}`, source: node.id, target };
      let added = false;
      const written = runCanvasUndoBatch(projectId, spaceId, { kind: 'add' }, () => {
        added = addEdge(projectId, spaceId, edge);
      });
      // Couldn't wire = the node (or target) was deleted mid-pick — surface it;
      // a Space without room already said so. Stay in pick mode either way;
      // Exit is the only way out (item 7).
      if (written.ok && !added) toast.error(t('canvas.generatePanel.referenceAddFailed'));
    },
    [graphStore, sessionStore, projectId, spaceId, flowEdges, t, kindLabel, endPick, queryClient],
  );

  // Where the new note goes, in canvas coordinates, while its box is open.
  // Null means no box — the node itself does not exist until the first words
  // are written (#1881 §8.6).
  const [composerAt, setComposerAt] = React.useState<{
    x: number;
    y: number;
  } | null>(null);

  // Enter on the new-note box: this is the moment the node exists. Everything
  // before it lived in one browser.
  const notifyAnnotation = useAnnotationNotices();
  // The note sent and not yet written whose sticky is open.
  const [pendingSticky, setPendingSticky] = React.useState<string | null>(null);
  const newStickies = annotationSendGroup(docName.canvasSpace(projectId, spaceId), 'new-stickies');
  const openAnnotationPanel = useCanvasSession((s) => s.openAnnotationPanel);
  // The pin whose sticky is open, written: the written sticky opens in its place (design 7.1), whichever mount sent it.
  useAnnotationLanded(newStickies, ({ id }, result) => {
    if (id !== pendingSticky) return;
    setPendingSticky(null);
    openAnnotationPanel((result as { nodeId: string }).nodeId);
  });
  const createAnnotationAt = React.useCallback(
    (at: { x: number; y: number }, content: string): boolean => {
      // Collab writes the note, its id and its author (inner#2291); the page gives where and what, and the note waits in
      // the send queue meanwhile (design 7.1).
      const name = docName.canvasSpace(projectId, spaceId);
      if (!checkAdd(name).ok) return false;
      postAnnotation({
        docName: name,
        group: newStickies,
        write: { type: 'annotation:sticky:create', payload: { name: t('canvas.defaultName.note'), position: { x: at.x, y: at.y }, body: content } },
        text: content,
        failedMessage: t('spaces.document.comment.writeFailed'),
        onLanded: (result) => {
          const { nodeId } = result as { nodeId: string };
          // The people it mentions hear of it (inner#2342).
          notifyAnnotation({ action: 'post', body: content }, { surface: 'canvas-sticky', nodeId }, content);
        },
      });
      return true;
    },
    [projectId, spaceId, newStickies, notifyAnnotation, t],
  );

  // One sticky or node panel is open at a time, a sticky on its way included (inner#2291 design 7.1).
  const openPendingSticky = React.useCallback((id: string | null): void => {
    if (id === null) setPendingSticky(null);
    else guardRecording(() => {
      closeActivePanel();
      setPendingSticky(id);
    });
  }, [closeActivePanel, guardRecording]);
  React.useEffect(() => {
    if (panelHostId !== null) setPendingSticky(null);
  }, [panelHostId]);

  const closeComposer = React.useCallback((): void => setComposerAt(null), []);

  // `<ReactFlow>`'s own element, so the board can be found under it. Its
  // `children` render as siblings of `.react-flow__renderer` (:3736), which is
  // one level too high for what follows.
  const [flowShell, setFlowShell] = React.useState<HTMLDivElement | null>(null);

  // The armed annotation tool takes the next click on the board, wherever it
  // lands. A note is about a place on the board, so a click that happens to be
  // over a node drops it there all the same — on top of that node, not inside
  // it.
  //
  // One listener, in the capture phase, rather than ReactFlow's onNodeClick /
  // onEdgeClick / onPaneClick. Those are the ends of three bubbles, so
  // anything on the way that handled the click for itself decided the answer:
  // the failed-task chip stops it and the note went nowhere while the tool
  // stayed up; a play button lets it through and both happened at once; and
  // the rectangle a marquee selection leaves over the board reaches none of
  // the three, so a whole region of the canvas took no notes at all. Measured,
  // all three. Written as three entry points it was a list to keep in step,
  // and the list grew every time this canvas gained a control.
  //
  // The board is `.react-flow__pane`: the viewport with the nodes and edges in
  // it, and the selection rectangle over them, which `Pane` renders as its own
  // child (@xyflow/react 12.11.2, dist/esm/index.mjs:1630). Everything
  // floating over the board is outside it — `.react-flow__panel` siblings hold
  // the minimap, and `NodeToolbarPortal` (:4983) portals the generate,
  // history, task and group panels into `.react-flow__renderer`, which is the
  // pane's PARENT. Measured on a board: the group toolbar reports
  // `closest('.react-flow__renderer')` non-null and `closest('.react-flow__
  // pane')` null, while a node reports the pane.
  //
  // So while the tool is armed the board wears one transparent sheet, and that
  // sheet is the only thing a press can reach. Stopping the press at a
  // listener instead reached the listeners it was upstream of and nothing
  // else — measured on a board, armed: every gesture d3-drag drives did stop,
  // xyflow's marquee did not (its `onPointerDownCapture` is a React synthetic
  // handler, dispatched at the root container, which is an ancestor of this
  // one), and a press on a picture still started the browser's own image drag,
  // a default action no `stopPropagation` can reach. Being the hit target
  // answers all three at once: nothing below is pressed at all.
  //
  // Inside the pane, on purpose. The pane is `position: absolute; z-index: 1`
  // (base.css), so it is a stacking context and nothing in it can rise over a
  // `NodeToolbar` — those portal into the renderer with `z-index: node.z + 1`
  // (:5074) — or over `.react-flow__panel`, which the minimap uses at
  // `z-index: 5` against the renderer's 4. Within the pane, 10 clears the
  // viewport (2), the multi-selection rect (3) and the marquee (6).
  const board = React.useMemo(
    () => flowShell?.querySelector('.react-flow__pane') ?? null,
    [flowShell],
  );
  const dropLayer =
    placingAnnotation && board !== null
      ? createPortal(
        // What this element answers is "which point on the board", and a
        // keyboard has no point to give — the same reason the canvas takes a
        // drop, a marquee and a connection from the pointer alone. Escape
        // puts the tool away, which is the whole of what a keyboard can say
        // to it, and it is handled where every other Escape on this canvas is
        // (`useEscapeInSpace`), not here.
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
        <div
          className='annotation-drop-layer absolute inset-0 z-10'
          data-testid='annotation-drop-layer'
          onClick={(event) => {
            // The tool is armed in the chrome, where the only gate is a
            // disabled button — an entry gate, and a demotion mid-session
            // walks past it with the flag still up. This is the write entry,
            // so the answer belongs here, the way every other one on this
            // canvas answers it.
            if (!mayComment) {
              endAnnotationPlacement();
              return;
            }
            setComposerAt(
              screenToFlowPosition({ x: event.clientX, y: event.clientY }),
            );
            setPendingSticky(null);
            endAnnotationPlacement();
          }}
          // The sheet is a portal, so React dispatches its events along the
          // React tree and the pane's own `onContextMenu` — which is where
          // the canvas suppresses the browser's page menu — is off that path.
          // Measured on a board: idle, a right-click on the board reported
          // `defaultPrevented true`; armed, it reported false and Chrome's
          // own page menu opened over the canvas. §6.4's row for a press
          // anywhere on the board puts the tool down, and that is what a
          // right-click gets — it creates nothing anywhere else on this
          // canvas either.
          onContextMenu={(event) => {
            event.preventDefault();
            endAnnotationPlacement();
          }}
        />,
        board,
      )
      : null;

  // A right to write taken away mid-session takes both halves of this tool
  // with it: the armed flag, so the lit button never outlives the ability it
  // is advertising, and the box a click already opened. It is the third of a
  // note's three boxes (`note-box-keys.ts`) and owes what the sticky's two
  // owe — left standing, Enter in it wrote a whole new note into the document.
  React.useEffect(() => {
    if (mayComment) return;
    endAnnotationPlacement();
    setComposerAt(null);
  }, [mayComment, endAnnotationPlacement]);

  // Node click: in pick mode delegate to the pick handler. Off pick mode the
  // selection moves natively, and the selection-edge rule closes an open panel
  // whose host lost selection (no per-handler close enumeration).
  // A plain click that leaves the node as the only selection also opens its
  // generation panel and claims the tools bar above it (inner#2253).
  const [toolsBarNodeId, setToolsBarNodeId] = React.useState<string | null>(null);
  // The press behind the next click and the furthest it moved, so the click
  // rule can tell a click from a drag on a node xyflow does not drag.
  const pressRef = React.useRef<{ x: number; y: number; travelled: number } | null>(null);
  React.useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    /**
     * Starts a new press where the pointer went down.
     * @param e - The pointerdown event, seen in the capture phase.
     */
    const onDown = (e: PointerEvent): void => {
      pressRef.current = { x: e.clientX, y: e.clientY, travelled: 0 };
    };
    /**
     * Records how far a held press has moved from where it went down.
     * @param e - The pointermove event.
     */
    const onMove = (e: PointerEvent): void => {
      const press = pressRef.current;
      if (!press || e.buttons === 0) return;
      press.travelled = Math.max(press.travelled, Math.hypot(e.clientX - press.x, e.clientY - press.y));
    };
    container.addEventListener('pointerdown', onDown, true);
    window.addEventListener('pointermove', onMove);
    return () => {
      container.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointermove', onMove);
    };
  }, []);
  const onNodeClick = React.useCallback(
    (event: React.MouseEvent, node: Node): void => {
      const session = sessionStore.getState();
      if (session.pickSession) {
        onPickNodeClick(event, node);
        return;
      }
      const picks = clickPicksNode({
        target: event.target,
        currentTarget: event.currentTarget,
        travelled: pressRef.current?.travelled ?? 0,
      });
      if (!picks) return;
      // xyflow writes this click's selection into the graph store before it
      // calls here, so the store already says whether the node is now the
      // sole selection, read as the selection plus and the group toolbar read
      // it: sticky notes beside it do not count.
      const flowNodes = graphStore.getState().flowNodes;
      const sole = resolveSelectionAdd(
        flowNodes.filter((n) => n.selected).map((n) => n.id),
        flowNodes.map((n) => ({ id: n.id, type: n.type ?? '', parentId: n.parentId })),
      );
      if (sole.kind !== 'single' || sole.nodeId !== node.id) return;
      // Flow nodes carry the document's node type (`toFlowNode`).
      const type = node.type as NodeType;
      const opens = panelsOnNodeClick({
        type,
        readOnly,
        withModifier: event.metaKey || event.ctrlKey || event.shiftKey,
        panelOnNode: session.panelHostId === node.id,
        generatePanelOnSelect: useCanvasStore.getState().generatePanelOnSelect,
      });
      // A click only selects while a recording is held; it does not ask to let the recording go.
      if (opens.openGenerate && session.recordingHold === 'none') openGeneratePanel(node.id, type);
      if (opens.claimToolsBar) setToolsBarNodeId(node.id);
    },
    [sessionStore, onPickNodeClick, graphStore, readOnly, openGeneratePanel],
  );

  // Clicking the empty canvas deselects everything (nodes AND edges — native
  // pane-click semantics); the binding machine then closes an open panel,
  // unless a recording is held (single close path — this handler never closes directly). EXCEPT during a
  // reference pick (spec §9.2): picking spans a large canvas, so a stray
  // click between nodes is a natural misclick and must not abort the session
  // (item 7: Exit is the only way out). reconcileSelection keeps the buffer
  // identity when nothing was selected, so idle misclicks re-render nothing.
  const onPaneClick = React.useCallback(
    (): void => {
      if (sessionStore.getState().pickSession != null) return;
      setFlowNodes((current) => reconcileSelection(current, () => false));
      setFlowEdges((current) => reconcileSelection(current, () => false));
      rfStoreApi.setState({ nodesSelectionActive: false });
      setPendingSticky(null);
    },
    [sessionStore, setFlowNodes, setFlowEdges, rfStoreApi],
  );

  // Recenter the picking node so it stays findable while selecting references
  // across a large canvas (user 2026-07-10 item 7 locate). Pans only — keeps the
  // current zoom.
  const onLocateSource = React.useCallback((): void => {
    const id = sessionStore.getState().pickSession?.nodeId ?? null;
    if (id == null) return;
    // A grouped member stores its position relative to its Group, so
    // `node.position` is NOT canvas-absolute — setCenter expects absolute
    // coordinates. Use the internal node's `positionAbsolute` (ReactFlow folds
    // in every parent offset), which is correct for both top-level and grouped
    // source nodes. `node.position` alone panned toward the origin for a
    // grouped source (adversarial finding 2026-07-10).
    const internal = getInternalNode(id);
    if (!internal) return;
    const abs = internal.internals.positionAbsolute;
    const w = internal.measured?.width ?? internal.width ?? 0;
    const h = internal.measured?.height ?? internal.height ?? 0;
    setCenter(abs.x + w / 2, abs.y + h / 2, {
      zoom: rfZoom,
      duration: FRAME_PAN_MS,
      interpolate: 'linear',
    });
  }, [sessionStore, getInternalNode, setCenter, rfZoom]);

  // The boxes of the nodes xyflow has measured among `ids`, in canvas
  // coordinates and in the order given.
  const measuredRects = React.useCallback(
    (ids: readonly string[]): Rect[] =>
      ids.flatMap((id) => {
        const node = getInternalNode(id);
        const width = node?.measured?.width;
        const height = node?.measured?.height;
        if (node === undefined || width === undefined || height === undefined) return [];
        return [{ ...node.internals.positionAbsolute, width, height }];
      }),
    [getInternalNode],
  );
  // The size xyflow measured for a node, when it has one; what the placement
  // helpers in `lib/place-flow.ts` read beside the document's own sizes.
  const measuredSizeOf = React.useCallback(
    (id: string): MeasuredSize | undefined => {
      const measured = getInternalNode(id)?.measured;
      return measured?.width && measured.height
        ? { width: measured.width, height: measured.height }
        : undefined;
    },
    [getInternalNode],
  );
  // How far right nodes the user gave no point for move to a clear spot, read
  // from the document, so one made a moment ago counts before it has rendered.
  const clearSpotShift = React.useCallback(
    (boxes: readonly Rect[], group: Rect | null): number =>
      shiftToClearSpot(boxes, group, occupiedRects(readNodePlacements(projectId, spaceId), measuredSizeOf)),
    [projectId, spaceId, measuredSizeOf],
  );
  // Slide what an action just made in front of the user, together with what
  // it was made from. Pans only, keeping the user's zoom, the way locate does
  // above; `framedBox` picks what of it to frame and `frameBuiltNode` whether
  // to move at all. Returns whether the canvas moved.
  const panToFrame = React.useCallback(
    (made: readonly Rect[], source: Rect | null): boolean => {
      const { transform: [tx, ty, zoom], width, height } = rfStoreApi.getState();
      if (zoom === 0) return false;
      const view = { x: -tx / zoom, y: -ty / zoom, width: width / zoom, height: height / zoom };
      const built = framedBox(made, view);
      const at = built === null ? null : frameBuiltNode(built, source, view);
      if (at === null) return false;
      // The zoom stays the user's, so a straight slide: the default 'smooth'
      // path zooms out and back in on the way.
      void setCenter(at.x, at.y, { zoom, duration: FRAME_PAN_MS, interpolate: 'linear' });
      return true;
    },
    [rfStoreApi, setCenter],
  );
  // Put what a press built to the right of a node in front of the user
  // (inner#1303): one rule for a tool's result, a grid's group and an
  // Understand node — slide at the user's zoom, and zoom out only when it
  // does not fit.
  const frameBuilt = React.useCallback(
    (built: Rect, source: Rect | null): void => {
      const { transform: [x, y, zoom], width, height } = rfStoreApi.getState();
      const next = viewportForBuilt(built, source, { width, height }, { x, y, zoom }, clearPadding());
      if (next === null) return;
      void setViewport(next, {
        duration: next.zoom === zoom ? FRAME_PAN_MS : PROPOSAL_FRAME_MS,
        interpolate: 'linear',
      });
    },
    [rfStoreApi, setViewport, clearPadding],
  );
  // A collaborator can delete the node being read while the menu stands
  // open. The press still produced a node, so it is still what has to be in
  // front of the user — there is just no second box to frame it with.
  const sourceRectOf = React.useCallback(
    (nodeId: string): Rect | null => measuredRects([nodeId])[0] ?? null,
    [measuredRects],
  );

  // ---- Node creation (library mailbox + right-click) ----
  // Viewers and commenters can't create. The chrome node-library button is already disabled,
  // but the canvas-internal right-click path has no chrome gate, so the canvas
  // gates on the `readOnly` prop (sourced from the project `myRole`). Broader
  // viewer and commenter read-only for drag / delete / edit / rename is a separate,
  // canvas-wide concern.
  const pendingNodeCreate = useCanvasStore((s) => s.pendingNodeCreate);
  const consumePendingNodeCreate = useCanvasStore(
    (s) => s.consumePendingNodeCreate,
  );
  const [selectAfterCreate, setSelectAfterCreate] = React.useState<
    string[] | null
  >(null);
  // Paste and duplicate select their copies and give them the keyboard; other
  // ways of making a node only select it.
  const focusPastedRef = React.useRef<{ ids: string[]; sources: readonly string[] } | null>(null);
  const selectPasted = React.useCallback((ids: string[], sources: readonly string[] = []): void => {
    if (ids.length === 0) return;
    focusPastedRef.current = { ids, sources };
    setSelectAfterCreate(ids);
  }, []);
  // A paste or duplicate puts its copies in front of the user and hands them
  // the keyboard, so the arrow keys move them (inner#1229) through xyflow's own
  // handler on the focused node. Each frame it waits while a menu is still
  // closing (it holds focus until it unmounts) and until xyflow has measured
  // every copy, then slides them into view with `panToFrame` and focuses the
  // first copy shown inside the canvas: xyflow keeps a copy hidden until it has
  // measured it, and renders one that lands out of view once for that measure
  // before culling it. Only copies still selected count, so a newer paste or
  // the user's own pick during the slide keeps the keyboard.
  const focusFirstCopy = React.useCallback(
    (ids: readonly string[], sources: readonly string[]): void => {
      let framed = false;
      /** One frame of the wait; schedules the next until it focuses or gives up. */
      const step = (): void => {
        const container = containerRef.current;
        if (container === null) return;
        if (document.activeElement?.closest('[role="menu"]')) {
          requestAnimationFrame(step);
          return;
        }
        const copies = ids.filter((id) => getInternalNode(id)?.selected === true);
        if (copies.length === 0) return;
        const rects = measuredRects(copies);
        if (rects.length < copies.length) {
          requestAnimationFrame(step);
          return;
        }
        if (!framed) {
          framed = true;
          if (panToFrame(rects, groupRectForMembers(measuredRects(sources), 0))) {
            window.setTimeout(() => requestAnimationFrame(step), FRAME_PAN_MS);
            return;
          }
        }
        const view = container.getBoundingClientRect();
        const shown = copies
          .map((id) => container.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`))
          .find((element) => {
            if (element === null || getComputedStyle(element).visibility === 'hidden') return false;
            const box = element.getBoundingClientRect();
            return box.right > view.left && box.left < view.right && box.bottom > view.top && box.top < view.bottom;
          });
        shown?.focus({ preventScroll: true });
      };
      requestAnimationFrame(step);
    },
    [getInternalNode, measuredRects, panToFrame],
  );
  const [contextMenu, setContextMenu] = React.useState({
    open: false,
    x: 0,
    y: 0,
  });
  const [nodeMenu, setNodeMenu] = React.useState({
    open: false,
    x: 0,
    y: 0,
    nodeId: '',
    locked: false,
    isGroup: false,
    isAnnotation: false,
    // A text node holds words; every other content kind holds an asset. The
    // menu's Download / Understand act on that asset, so they are left off a
    // text node's menu entirely.
    isText: false,
    // Which mini-tools the Tools submenu lists (inner#888 §7.1).
    type: '',
  });
  // The media node whose annotations are open (inner#2222); the dialog goes
  // away with the node.
  const annotatingId = useCanvasSession((s) => s.mediaAnnotationNodeId);
  const annotatingThreadId = useCanvasSession((s) => s.mediaAnnotationThreadId);
  const setAnnotatingId = useCanvasSession((s) => s.setMediaAnnotationNode);
  const annotatingNode = annotatingId === null ? undefined : nodes.find((n) => n.id === annotatingId && isMediaAnnotationNodeType(n.type));
  const closeAnnotations = React.useCallback((): void => setAnnotatingId(null), [setAnnotatingId]);
  // A node deleted while its annotations are open closes them for good: an undo that brings it back does not reopen them.
  React.useEffect(() => {
    if (annotatingId !== null && annotatingNode === undefined) setAnnotatingId(null);
  }, [annotatingId, annotatingNode, setAnnotatingId]);
  const [selectionMenu, setSelectionMenu] = React.useState({
    open: false,
    x: 0,
    y: 0,
  });
  const [edgeMenu, setEdgeMenu] = React.useState({
    open: false,
    x: 0,
    y: 0,
    edgeId: '',
  });

  // Create a node at a flow position and flag it for auto-selection once the
  // Yjs round-trip mirrors it back into the render buffer.
  const createNode = React.useCallback(
    (type: CreatableNodeType, position: { x: number; y: number }): void => {
      setSelectAfterCreate([createNodeAt(type, position)]);
    },
    [createNodeAt],
  );

  // The connect-create menu's pick: create the node CENTERED on the release
  // point and wire source → new node — as ONE undo entry (one gesture, one
  // action; undoing must remove the node and its wire together).
  const onConnectCreatePick = React.useCallback(
    (type: CreatableNodeType): void => {
      // Same convert-at-pick-time convention as the right-click create menu.
      const point = screenToFlowPosition({
        x: connectCreate.x,
        y: connectCreate.y,
      });
      const built = createConnectedNode({
        projectId,
        spaceId,
        type,
        center: point,
        sourceIds: [connectCreate.sourceId],
        createNodeAt,
      });
      if (!built) return;
      const { nodeId, failedSourceIds } = built;
      // Source deleted while the menu was open (collaborator race): the node
      // still lands; surface the missing wire like every failed reference.
      if (failedSourceIds.length > 0) toast.error(t('canvas.generatePanel.referenceAddFailed'));
      setSelectAfterCreate([nodeId]);
    },
    [
      connectCreate.x,
      connectCreate.y,
      connectCreate.sourceId,
      screenToFlowPosition,
      createNodeAt,
      projectId,
      spaceId,
      t,
    ],
  );
  const onConnectCreateOpenChange = React.useCallback(
    (open: boolean): void => {
      setConnectCreate((prev) => ({ ...prev, open }));
    },
    [],
  );

  // ---- Upload (canvas-level: left button / drag-drop / file paste) ----
  // All three entries funnel here: classify each file, drop a `handling` node
  // around `origin` (flow coords), then fill its content.
  // Media (image/video/audio) → ticket → the ingest Worker, and the server
  // writes the node's content through Yjs. Everything else →
  // a text node whose content is read or extracted locally (text/* read
  // directly; pdf/docx/xlsx parsed in-browser). A failure is told to the person
  // who tried, in their language, and never written into the shared document —
  // the media path's ending comes from the task row (#186 §3.7.3) and the local
  // extraction, which has no row, is a toast (inner#888 §7.8).
  // No file is rejected. Created nodes are batch-selected once mirrored back.

  // Whoever is at this browser: stamped on everything created here, which is
  // both the nodes a drop makes and the Group it wraps them in.
  const userId = useCurrentUserStore((s) => s.user?.id) ?? '';

  // Where a failed upload ONTO A NODE is presented for the entries that run in
  // this component: dropping onto the canvas, the video-with-cover path and a
  // browser tool's batch export. Filling an existing node goes through
  // `startUploadIntoNode`, which calls `failUploadIntoNode` itself. What
  // each reason needs (the Retry stash and the wording) is decided in
  // `failUploadIntoNode`.
  const failUploadNode = React.useCallback(
    (outcome: UploadFailure, file: File, tag?: MiniToolUploadTag): void => {
      failUploadIntoNode({ projectId, spaceId }, outcome, file, tag);
    },
    [projectId, spaceId],
  );

  const processFiles = React.useCallback(
    (
      files: File[],
      origin: { x: number; y: number },
      arrival: 'dropped' | 'pasted' | 'picked' = 'dropped',
    ): void => {
      if (readOnly || files.length === 0) return;
      // Register the batch SYNCHRONOUSLY (before the config-fetch await) so the
      // tab-close guard sees the space busy from the drop onward — not only once
      // the per-node uploads start after the await (#1617 pre-registration
      // window). This batch op covers the config-fetch + node-creation prefix;
      // each admitted upload tracks its own lifetime below.
      const batchWork = (async () => {
        // Upload-cap pre-check (#1609 P7): oversize media is refused ON
        // SELECTION with a toast — no node, zero network. A failed config
        // fetch skips the pre-check instead of blocking uploads (the
        // the ticket endpoint's 413 gate stays authoritative). Session-cached after the
        // first call, so this await is normally instant.
        let maxBytes = Infinity;
        try {
          maxBytes = (await assetsApi.fetchUploadConfig()).maxUploadBytes;
        } catch {
          // Server-side 413 remains the authoritative gate.
        }
        // What a file becomes is read once, here, and travels with it: the
        // node is made in one pass and the bytes are sent in another, and both
        // need the same answer.
        const admitted: { file: File; spec: UploadNodeSpec }[] = [];
        for (const file of files) {
          const rejection = checkFileAdmission(file, maxBytes);
          if (rejection !== null) {
            toast.warning(
              withNames(t, `canvas.upload.${rejection}`, {
                filename: file.name,
                ...refusedFormatParams(file),
              }),
            );
          } else {
            admitted.push({ file, spec: fileToNodeSpec(file) });
          }
        }
        // Each admitted file, what it becomes, and the node it got. The node
        // carries the flow shape the Group planner reads — no size, because
        // none is measured yet and `planGroupCreation` falls back to the empty
        // footprint the placement stepped by.
        const jobs: { file: File; spec: UploadNodeSpec; node: Node }[] = [];
        // One drop is one thing to take back, so every node it makes and the
        // Group around them go down as a single undo step.
        let selectAfter: string[] = [];
        // What the drop takes up: its Group's box, or its one node's.
        let arrived: Rect | null = null;
        // One add for the size cap: the empty nodes and their Group. A full
        // Space refuses the whole drop, and nothing is uploaded or read.
        const built = runCanvasUndoBatch(projectId, spaceId, { kind: 'add' }, () => {
          // Two or more files arrive inside a Group, framed the way
          // `planGroupCreation` frames them below.
          const { centres: laid, tops, frame } = batchLayoutAt(origin, admitted.length);
          const boxes = tops.map((top) => ({ ...top, ...EMPTY_NODE_SIZE }));
          // A paste steps the whole batch, its Group included, past nodes
          // already on its spot, so it shows (inner#1235 A20). Files picked
          // with the button name no point, so they take the first clear spot
          // (inner#834). A drop lands where the user let go.
          let step = { dx: 0, dy: 0 };
          if (arrival === 'pasted') step = stepPaste(frame === null ? tops : [...tops, frame]);
          else if (arrival === 'picked') step = { dx: clearSpotShift(boxes, frame), dy: 0 };
          const box = frame ?? boxes[0];
          if (box !== undefined) arrived = { ...box, x: box.x + step.dx, y: box.y + step.dy };
          const centres = laid.map((centre) => ({
            x: centre.x + step.dx,
            y: centre.y + step.dy,
          }));
          admitted.forEach(({ file, spec }, i) => {
            const { id, position } = createUploadNodeAt(
              spec.nodeType,
              centres[i],
            );
            jobs.push({
              file,
              spec,
              node: { id, type: spec.nodeType, position, data: {} },
            });
          });
          const created = jobs.map((job) => job.node);
          // Files handed over together arrive as one thing, so a Group says so:
          // the user can see which ones came in together and take the batch
          // anywhere as one. Whatever Groups already sit under the point they
          // came in at is not our business — joining one of those would assert
          // a relationship the user never asked for.
          const plan = planGroupCreation(
            created,
            created.map((node) => node.id),
            newId(),
          );
          if (plan === null) {
            // One file makes no Group, so what appeared is the node itself.
            selectAfter = created.map((node) => node.id);
            return;
          }
          // A colour and a name, so a Group made at a point another Group is
          // already on is not a box drawn twice. The name says how many files
          // this batch holds.
          writeGroup(
            projectId,
            spaceId,
            plan,
            userId,
            groupBackgroundFor(Math.random()),
            batchGroupName(created.length),
          );
          // The Group is what the user acts on next. Its members were never
          // selected, so there is nothing to clear first: `selectAfterCreate`
          // deselects everything else when the Group mirrors back.
          selectAfter = [plan.groupId];
        });
        if (!built.ok) return;
        if (selectAfter.length > 0) {
          if (arrival === 'pasted') selectPasted(selectAfter);
          else setSelectAfterCreate(selectAfter);
        }
        if (arrival === 'picked' && arrived !== null) frameBuilt(arrived, null);
        // The bytes travel once the canvas holds the nodes they belong to; the
        // uploader sees each node wait until the server answers (inner#1303
        // §6.7).
        for (const { file, spec, node } of jobs) {
          const nodeId = node.id;
          const marks = useUploadMarksStore.getState();
          const op = marks.begin(spaceId, nodeId, fillActionOf(spec));
          if (spec.needsUpload) {
            trackOperation(
              nodeId,
              runMediaUpload(
                file,
                {
                  projectId,
                  nodeId,
                  spaceId,
                },
                {
                  getUploadConfig: assetsApi.fetchUploadConfig,
                  hashFile,
                  requestTicket: assetsApi.requestUploadTicket,
                  sendToIngest: sendFileAndFinish,
                  // The bytes are delivered; the node's content arrives from
                  // the server through Yjs.
                  onSuccess: () => undefined,
                  // A failure before the answer is said on the node; after it,
                  // `failUploadNode` owns what each reason means for the Retry
                  // stash.
                  ...markedSinks(spaceId, nodeId, op, file, failUploadNode),
                },
              ),
            );
          } else {
            trackOperation(
              nodeId,
              extractText(file)
                .then((text) => {
                  // The node's own mark says it when the words do not fit.
                  const written = setNodeExtractedText(projectId, spaceId, nodeId, text, false);
                  if (written.ok) useUploadMarksStore.getState().answer(spaceId, nodeId, op);
                  else useUploadMarksStore.getState().fail(spaceId, nodeId, op, TEXT_REFUSAL_MARK);
                })
                .catch(() =>
                  useUploadMarksStore.getState().fail(spaceId, nodeId, op, {
                    key: 'canvas.upload.extractionFailed',
                    params: { filename: file.name },
                  }),
                ),
            );
          }
        }
      })();
      trackOperation(UPLOAD_BATCH_OP, batchWork);
    },
    [
      readOnly,
      projectId,
      spaceId,
      userId,
      failUploadNode,
      createUploadNodeAt,
      stepPaste,
      clearSpotShift,
      frameBuilt,
      t,
      trackOperation,
      selectPasted,
    ],
  );

  // Upload-button path: chrome posted picked files (the picker must open
  // synchronously inside the button click to keep user-activation, so it
  // lives in chrome and posts here). Drop them at the viewport centre; the
  // canvas owns the viewport. Always clear the mailbox afterward.
  /**
   * The middle of the view, in flow coordinates.
   * @param rect - The canvas container's box on screen.
   * @returns That point.
   */
  const viewCentre = React.useCallback(
    (rect: DOMRect): { x: number; y: number } =>
      screenToFlowPosition({
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      }),
    [screenToFlowPosition],
  );
  const pendingUploadFiles = useCanvasStore((s) => s.pendingUploadFiles);
  const consumePendingUpload = useCanvasStore((s) => s.consumePendingUpload);
  React.useEffect(() => {
    if (!pendingUploadFiles) return;
    const files = pendingUploadFiles;
    const rect = containerRef.current?.getBoundingClientRect();
    if (rect && !readOnly) processFiles(files, viewCentre(rect), 'picked');
    consumePendingUpload();
  }, [
    pendingUploadFiles,
    readOnly,
    viewCentre,
    processFiles,
    consumePendingUpload,
  ]);

  // Drag-drop path: dropping OS files onto the canvas creates nodes at the
  // cursor. onDragOver must preventDefault (and only for file drags) so the
  // browser allows the drop; a node drag inside the canvas carries no Files.
  const onDragOver = React.useCallback(
    (event: React.DragEvent): void => {
      if (readOnly || !event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    },
    [readOnly],
  );
  const onDrop = React.useCallback(
    (event: React.DragEvent): void => {
      if (readOnly) return;
      const files = event.dataTransfer.files;
      if (!files || files.length === 0) return;
      event.preventDefault();
      const point = screenToFlowPosition({
        x: event.clientX,
        y: event.clientY,
      });
      processFiles([...files], point);
    },
    [readOnly, screenToFlowPosition, processFiles],
  );

  // Mailbox path: chrome posted one node type from the library. Chrome has no
  // viewport, so the drop point is decided here: the viewport centre, or the
  // first clear spot right of it (inner#834). Always clear the mailbox afterward.
  React.useEffect(() => {
    if (!pendingNodeCreate) return;
    const intent = pendingNodeCreate;
    const rect = containerRef.current?.getBoundingClientRect();
    if (readOnly || !rect || !isCreatableNodeType(intent)) {
      consumePendingNodeCreate();
      return;
    }
    const centre = viewCentre(rect);
    const aimed = { ...centerToTopLeft(centre, EMPTY_NODE_SIZE), ...EMPTY_NODE_SIZE };
    const dx = clearSpotShift([aimed], null);
    const id = createNodeAt(intent, { x: centre.x + dx, y: centre.y });
    setSelectAfterCreate([id]);
    // A full Space refuses the node; there is then nothing to slide to.
    if (nodeDataMap(getDoc(docName.canvasSpace(projectId, spaceId)), id) !== null) frameBuilt({ ...aimed, x: aimed.x + dx }, null);
    consumePendingNodeCreate();
  }, [pendingNodeCreate, readOnly, consumePendingNodeCreate, viewCentre, clearSpotShift, createNodeAt, frameBuilt, projectId, spaceId]);

  // A proposal card's group for this canvas (inner#2193): taken once this canvas
  // has synced, so its free-spot search reads the nodes already here. The card
  // has no viewport, so the group lands at the viewport centre, stepping right
  // past whatever is there.
  const pendingProposal = useCanvasStore((s) => s.pendingProposalPlacement);
  React.useEffect(() => {
    if (!synced || pendingProposal?.spaceId !== spaceId) return;
    const placement = useCanvasStore.getState().takeProposalPlacement(spaceId);
    if (placement === null) return;
    const { proposal: posted, card, kind, settle } = placement;
    const rect = containerRef.current?.getBoundingClientRect();
    if (readOnly || !rect) {
      // The card is waiting on an answer, and its button stays busy until one comes.
      settle('failed');
      return;
    }
    const middle = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    /**
     * The canvas as a proposal's press finds it.
     * @param readers - What reads its nodes.
     * @returns The canvas now.
     */
    const canvasNow = (readers: NodeReaders): CanvasNow => ({
      graph: readCanvasGraph(projectId, spaceId),
      readers,
      busy: new Set(Object.keys(useSpaceOperationsStore.getState().operations[spaceId] ?? {})),
      recording: unusedRecordingNode(sessionStore.getState()),
    });
    /**
     * Check and write a proposal whose material already has this Project's addresses, in one tick.
     * @param proposal - The proposal.
     * @param models - The model catalog, which a proposal on nodes already here is checked with.
     */
    const write = (proposal: CanvasProposal, models: ModelCatalog | undefined): void => {
      const center = screenToFlowPosition(middle);
      // Checked in the same tick as the write, so nothing changes between the two (inner#2039 design 5.5).
      let landed: ReturnType<typeof nodesLandedBy> = new Map();
      if (proposal.spaceId !== undefined && models !== undefined) {
        const doc = getDoc(docName.canvasSpace(projectId, spaceId));
        const conflicts = editConflicts(proposal, canvasNow(pickReaders(models, doc, cachedFirstVoiceOf(queryClient))));
        landed = nodesLandedBy(projectId, spaceId, card);
        const stopped = landed.size === 0 ? conflicts : conflictsPressedAgain(proposal, conflicts, landed);
        if (stopped.length > 0) {
          const list = new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(stopped.map((_, i) => slotMarker(String(i))));
          toast.warning(renderSlottedText(
            t('chat.proposal.conflicted', { list }),
            Object.fromEntries(stopped.map((one, i) => [i, withNames(t, `chat.proposal.conflict.${one.reason}`, { name: one.name })])),
          ));
          settle('conflict');
          return;
        }
      }
      // A Run asking relaxed moderation from mainland China lands nothing (inner#2429), judged by the requests it sends.
      if (kind === 'run' && models !== undefined
        && landingRefusedHere(proposal, { projectId, spaceId, catalog: models, keyPlan: queryClient.getQueryData<KeyPlan>(keyPlanKey(projectId)), firstVoiceOf: cachedFirstVoiceOf(queryClient) }, landed)) {
        toast.warning(t('canvas.task.failure.relaxed_moderation_region'));
        settle('conflict');
        return;
      }
      if (landed.size > 0) {
        settle({ placed: proposal.nodes.map((node, at) => landed.get(at)?.nodeId ?? node.existing ?? '') });
        return;
      }
      try {
        // Sized as `occupiedRects` describes, from the document and the
        // canvas's measurements together.
        const occupied = occupiedRects(readNodePlacements(projectId, spaceId), measuredSizeOf);
        // The card reports a refusal by the size cap itself, so no toast here.
        const placed = placeProposalAt(proposal, center, occupied, undefined, undefined, false, card);
        if ('ok' in placed) {
          settle(placed);
          return;
        }
        // After Run the server generates every node, so no panel opens: its Generate would start a second run.
        const focus = whatToFocus(proposal, placed, kind === 'run');
        // A Space opened empty and never framed still has its opening fit
        // queued for the first nodes to arrive; the framing below is that one.
        if (placed.bounds) clearOpeningFit();
        // What the press leaves on the canvas, and the first node it put there.
        const stays = proposal.nodes.flatMap((node, i) => (node.remove === true ? [] : [i]));
        const left = { ...placed, nodeIds: stays.map((i) => placed.nodeIds[i] as string), rects: stays.map((i) => placed.rects[i] as Rect) };
        const added = placed.nodeIds[proposal.nodes.findIndex((node) => node.existing === undefined)];
        if (focus.panel && sessionStore.getState().recordingHold === 'none') {
          // The panel that opens under one of them is framed with them once
          // it has landed, in one move.
          openGeneratePanel(focus.panel.nodeId, focus.panel.type);
          showPlaced(left, focus.panel.nodeId, PROPOSAL_FRAME_MS);
        } else if (placed.bounds) {
          // The camera follows what landed: centred on it, zoomed out only as
          // far as it takes to show all of it (inner#1443 A4).
          const zoom = rfStoreApi.getState().transform[2];
          void setViewport(frameProposal(placed.bounds, { width: rect.width, height: rect.height }, zoom, clearPadding()), {
            duration: PROPOSAL_FRAME_MS,
            // A straight slide, like the other framings: the default arc zooms
            // out on the way and back in.
            interpolate: 'linear',
          });
        } else if (added !== undefined) {
          showPlaced(left, added, PROPOSAL_FRAME_MS);
        }
        if (focus.select.length > 0) setSelectAfterCreate(focus.select);
        settle({ placed: placed.nodeIds });
      } catch {
        // `placeProposalAt` takes back whatever it wrote before it threw, so
        // nothing half-placed is left behind -- but the card is still waiting,
        // and a button that stays disabled forever is worse than one that says
        // it did not work.
        settle('failed');
      }
    };
    // The user's material joins this Project the way a paste does before the nodes are written (inner#2171 design
    // §5.2); the write itself stays one synchronous batch, so it runs once the answer is in.
    const name = docName.canvasSpace(projectId, spaceId);
    /**
     * Place a proposal: one on nodes already here is checked against them with each audio node's first voice as the
     * Agent read it (`withFirstVoices`), fetched first, so the check and the write that follows run in one tick on the
     * voices now cached.
     * @param proposal - The proposal.
     * @param models - The model catalog.
     */
    const place = (proposal: CanvasProposal, models: ModelCatalog | undefined): void => {
      if (proposal.spaceId === undefined || models === undefined) {
        write(proposal, models);
        return;
      }
      const doc = getDoc(name);
      void withFirstVoices(queryClient, (firstVoiceOf) =>
        editConflicts(proposal, canvasNow(pickReaders(models, doc, firstVoiceOf))),
      ).then(() => {
        // A Space closed meanwhile is not written, as a paste is not (`pastePayload`).
        if (!hasDoc(name)) { settle('failed'); return; }
        write(proposal, models);
      }, () => {
        settle('failed');
      });
    };
    /**
     * Bring the proposal's material into this Project, then place it.
     * @param models - The model catalog, when there is one.
     */
    const land = (models: ModelCatalog | undefined): void => {
      const materials = [...new Set(posted.nodes.flatMap((node) => (node.material === undefined ? [] : [node.material])))];
      if (materials.length === 0) {
        place(posted, models);
        return;
      }
      void canvasApi.paste({ project_id: projectId, urls: materials, pairs: [], history: [] }).then(({ map, media }) => {
        // A Space closed meanwhile is not written, as a paste is not (`pastePayload`).
        if (!hasDoc(name)) { settle('failed'); return; }
        place({ ...posted, nodes: posted.nodes.map((node) => {
          const copy = node.material === undefined ? undefined : map[node.material];
          // The ledger may have read the file since the proposal was written.
          return typeof copy === 'string' ? { ...node, material: copy, materialMedia: media[copy] ?? node.materialMedia } : node;
        }) }, models);
      }, () => {
        // The card says the proposal failed, once.
        settle('failed');
      });
    };
    // A proposal on nodes already here is checked with the catalog they were read with (inner#2039); taken off the
    // mailbox first, so the wait for the catalog leaves nothing waiting there.
    if (posted.spaceId === undefined || modelCatalog !== undefined) land(modelCatalog);
    else {
      void queryClient.ensureQueryData(modelCatalogQuery()).then((models) => {
        if (!hasDoc(name)) { settle('failed'); return; }
        land(models);
      }, () => {
        settle('failed');
      });
    }
  }, [
    pendingProposal,
    sessionStore,
    synced,
    readOnly,
    screenToFlowPosition,
    placeProposalAt,
    openGeneratePanel,
    projectId,
    spaceId,
    measuredSizeOf,
    rfStoreApi,
    clearOpeningFit,
    setViewport,
    showPlaced,
    modelCatalog,
    queryClient,
    t,
    clearPadding,
  ]);

  // A canvas that goes before it took the proposal waiting for it (closed, or switched away from before it synced)
  // answers that proposal, or its card stays busy. Judged a task later: StrictMode runs this cleanup once on a canvas
  // that stays mounted, and the effect running again in between marks it alive.
  const mountedRef = React.useRef(false);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      setTimeout(() => {
        if (mountedRef.current) return;
        const waiting = useCanvasStore.getState().pendingProposalPlacement;
        if (waiting?.spaceId === spaceId) useCanvasStore.getState().dropProposalPlacement(waiting);
      }, 0);
    };
  }, [spaceId]);

  // A request to open this canvas (inner#2193) is done once it is in front.
  const openRequest = useSpaceOpenRequestStore((state) => state.state);
  React.useEffect(() => {
    if (openRequest.status !== 'opened' || openRequest.spaceId !== spaceId || openRequest.request.type !== 'canvas') return;
    useSpaceOpenRequestStore.getState().dispatch({ type: 'handled' });
  }, [openRequest, spaceId]);


  // Right-click path: open the creatable-node menu at the cursor; the node
  // drops exactly where the user clicked. Suppress the browser menu for
  // everyone, but only editors get the create menu.
  const onPaneContextMenu = React.useCallback(
    (event: React.MouseEvent | MouseEvent): void => {
      event.preventDefault();
      if (readOnly) return;
      // A reference pick owns pointer interactions until Exit (adversarial
      // round-1): the create/paste menu would mutate the pick surface and its
      // creations auto-select mid-session. Fresh store read — closures stale.
      if (sessionStore.getState().pickSession) return;
      setContextMenu({ open: true, x: event.clientX, y: event.clientY });
    },
    [sessionStore, readOnly],
  );

  const onContextMenuPick = React.useCallback(
    (type: CreatableNodeType): void => {
      const position = screenToFlowPosition({
        x: contextMenu.x,
        y: contextMenu.y,
      });
      createNode(type, position);
      setContextMenu((prev) => ({ ...prev, open: false }));
    },
    [contextMenu.x, contextMenu.y, screenToFlowPosition, createNode],
  );

  // Node right-click path: open the per-node action menu (lock / unlock) at the
  // cursor. Suppress the browser menu for everyone, but only editors get the
  // menu — locking is a shared-state edit gated like node creation.
  const onNodeContextMenu = React.useCallback(
    (event: React.MouseEvent, node: Node): void => {
      // R2: a right-click inside an editing text node or an open rename input
      // keeps the browser's native menu (copy / paste / spellcheck) — don't
      // hijack it. Every other canvas surface suppresses it (R1).
      if (isEditableTarget(event.target as Element | null)) return;
      event.preventDefault();
      // Someone who may only read gets a menu on a media node, holding its
      // annotations (inner#2222), and none on any other.
      if (readOnly && !isMediaAnnotationNodeType(node.type ?? '')) return;
      // Pick session gate (adversarial round-1): the node menu's Upload
      // silently no-ops behind the item-12 gate and its Delete would mutate
      // the pick surface — the pick owns node interactions until Exit.
      if (sessionStore.getState().pickSession) return;
      const locked = Boolean((node.data as { locked?: unknown }).locked);
      setNodeMenu({
        open: true,
        x: event.clientX,
        y: event.clientY,
        nodeId: node.id,
        locked,
        isGroup: node.type === 'group',
        isAnnotation: node.type === 'annotation',
        isText: node.type === 'text',
        type: node.type ?? '',
      });
    },
    [sessionStore, readOnly],
  );

  // Selection / edge right-click: ReactFlow leaked the browser menu on these two
  // surfaces (the reported bug). Suppress it + open the matching custom menu at
  // the cursor; viewers and commenters get neither (the readOnly gate — no mutating items).
  const onSelectionContextMenu = React.useCallback(
    (event: React.MouseEvent): void => {
      event.preventDefault();
      if (readOnly) return;
      // Same pick-session gate as the node / pane menus.
      if (sessionStore.getState().pickSession) return;
      setSelectionMenu({ open: true, x: event.clientX, y: event.clientY });
    },
    [sessionStore, readOnly],
  );

  const onEdgeContextMenu = React.useCallback(
    (event: React.MouseEvent, edge: Edge): void => {
      event.preventDefault();
      if (readOnly) return;
      // Same pick-session gate — deleting an edge mid-pick mutates the rail.
      if (sessionStore.getState().pickSession) return;
      setEdgeMenu({
        open: true,
        x: event.clientX,
        y: event.clientY,
        edgeId: edge.id,
      });
    },
    [sessionStore, readOnly],
  );

  const onToggleNodeLock = React.useCallback((): void => {
    setNodeLocked(projectId, spaceId, nodeMenu.nodeId, !nodeMenu.locked);
    setNodeMenu((prev) => ({ ...prev, open: false }));
  }, [projectId, spaceId, nodeMenu.nodeId, nodeMenu.locked]);

  // Select the freshly created / pasted node(s) once the Yjs mirror has them
  // all. Runs once per creation (keyed on the pending ids), not on every
  // collaborator edit. A multi-node paste selects the whole pasted group.
  React.useEffect(() => {
    if (!selectAfterCreate) return;
    if (!selectAfterCreate.every((id) => nodes.some((node) => node.id === id)))
      return;
    const ids = selectAfterCreate;
    // The selection becomes exactly what was made; edges selected before it
    // are dropped, or Delete would take them along. One thing made (a node,
    // or the Group a drop wraps) is selected like a click-selected one,
    // which also clears a marquee's NodesSelection rect that would shrink
    // onto it and take its presses. Several keep the rect, so they move
    // together.
    if (ids.length === 1) {
      selectOnlyNode(ids[0]);
    } else {
      const targets = new Set(ids);
      // reconcileSelection keeps untouched items' references so React.memo
      // bails on the rest of the canvas.
      setFlowNodes((current) =>
        reconcileSelection(current, (node) => targets.has(node.id)),
      );
      setFlowEdges((current) => reconcileSelection(current, () => false));
    }
    // A newer creation may already be waiting; only this run's ids clear.
    setSelectAfterCreate((current) => (current === ids ? null : current));
    const pasted = focusPastedRef.current;
    if (pasted?.ids !== ids) return;
    focusPastedRef.current = null;
    focusFirstCopy(ids, pasted.sources);
  }, [selectAfterCreate, nodes, setFlowNodes, setFlowEdges, selectOnlyNode, focusFirstCopy]);

  // A 3D capture's "View" press (#1411 design 5.4): once loaded and holding
  // the node, centre on it at the user's zoom and select it.
  const hasNode = React.useCallback((id: string): boolean => nodes.some((node) => node.id === id), [nodes]);
  const revealNode = React.useCallback((id: string): void => {
    const internal = getInternalNode(id);
    const at = internal?.internals.positionAbsolute ?? nodes.find((node) => node.id === id)?.position;
    if (at === undefined) return;
    const width = internal?.measured?.width ?? EMPTY_NODE_SIZE.width;
    const height = internal?.measured?.height ?? EMPTY_NODE_SIZE.height;
    // A canvas opened with no stored camera still has its opening fit queued; it would frame
    // every node after this move, the same as for a landed proposal.
    clearOpeningFit();
    void setCenter(at.x + width / 2, at.y + height / 2, { zoom: rfStoreApi.getState().transform[2], duration: FRAME_PAN_MS, interpolate: 'linear' });
    setSelectAfterCreate([id]);
  }, [getInternalNode, nodes, setCenter, rfStoreApi, clearOpeningFit]);
  useCanvasRevealReceiver(spaceId, synced, hasNode, revealNode);

  // A bell notice asked for an annotation on this board (inner#2342): centre on its note and open it.
  const setMediaAnnotationNode = useCanvasSession((s) => s.setMediaAnnotationNode);
  useTakeAnnotationOpen(synced ? spaceId : null, (target) => {
    if (target.surface === 'document') return;
    if (!hasNode(target.nodeId)) {
      toast.warning(t('annotation.mention.threadGone'));
      return;
    }
    revealNode(target.nodeId);
    if (target.surface === 'canvas-sticky') openAnnotationPanel(target.nodeId);
    else setMediaAnnotationNode(target.nodeId, target.threadId);
  });

  // One dispatch for Cmd+V and the menu's Paste (design 5.9): our nodes paste
  // as nodes, media copied in the document body as media nodes (inner#1537),
  // any other words make a text node. `at` is the right-click point; a
  // keyboard paste of nodes lands where `pasteOffsetFor` puts it, the rest at
  // the view centre; then every paste steps past nodes already on its spot
  // (inner#1235 A20).
  const pasteFromText = React.useCallback(
    (text: string, at: { x: number; y: number } | null, html = ''): boolean => {
      const payload = parseClipboard(text);
      if (payload && payload.nodes.length > 0) {
        let offset = { dx: PASTE_OFFSET_PX, dy: PASTE_OFFSET_PX };
        if (at) {
          // Centre the payload's bounding box on the cursor (Bug C).
          const box = clipboardBoundingBox(payload.nodes);
          offset = { dx: at.x - (box.x + box.width / 2), dy: at.y - (box.y + box.height / 2) };
        } else {
          const rect = containerRef.current?.getBoundingClientRect();
          if (rect) {
            const tl = screenToFlowPosition({ x: rect.left, y: rect.top });
            const br = screenToFlowPosition({ x: rect.right, y: rect.bottom });
            offset = pasteOffsetFor(
              payload,
              { x: tl.x, y: tl.y, width: br.x - tl.x, height: br.y - tl.y },
              spaceId,
            );
          }
        }
        void pastePayload(payload, offset, { keepUpstream: keepUpstreamFor(payload) }).then((ids) => {
          if (ids) selectPasted(ids, payload.nodes.map((node) => node.id));
        });
        return true;
      }
      const fromBody = documentMediaPaste(html);
      if (fromBody === null && text.trim().length === 0) return false;
      const rect = containerRef.current?.getBoundingClientRect();
      const point = at ?? (rect ? viewCentre(rect) : null);
      if (!point) return false;
      if (fromBody === null) {
        selectPasted([pasteTextAt(text, point)]);
        return true;
      }
      if (fromBody.notPasted > 0) toast.warning(t('spaces.document.media.stillUploading', { count: fromBody.notPasted }));
      if (fromBody.media.length === 0) return true;
      const media = documentMediaPayload(fromBody.media, point, groupBackgroundFor(Math.random()));
      // Several media arrive as one Group, which is what is selected, as for files.
      void pastePayload(media, { dx: 0, dy: 0 }).then((ids) => {
        if (ids) selectPasted(ids.slice(0, 1));
      });
      return true;
    },
    [pastePayload, pasteTextAt, keepUpstreamFor, screenToFlowPosition, viewCentre, spaceId, selectPasted, t],
  );

  // ---- Clipboard (slice 2b) ----
  // The system clipboard is the single source of truth. Copy serializes the
  // selected nodes (marker-tagged JSON); paste branches on the marker —
  // cloning nodes or, for plain text, creating a text node. Both bail when a
  // field / node body is being edited (browser default) or the user is
  // read-only (viewer, commenter). The copy handler reads the latest selection through a ref so
  // the document listener needn't re-attach on every render.
  React.useEffect(() => {
    /**
     * Document paste handler: clone a marked node payload, else create a text
     * node from plain text. No-op while read-only or editing a field.
     * @param event - The clipboard paste event.
     */
    const onPaste = (event: ClipboardEvent): void => {
      const text = event.clipboardData?.getData('text/plain') ?? '';
      // A tool drawing on a node holds the user's work there (§6.6).
      if (readOnly || toolLayerOpen(sessionStore.getState())) return;
      if (!canvasTakesPaste(event.target, text)) return;
      // A caret in a field is answered by the field or by the browser, so
      // this key is theirs while one is there.
      if (isEditableTarget(event.target as Element | null)) return;
      claimRegion('space');

      // File paste (screenshot / copied file) carries binary in
      // `clipboardData.files` — route it through the upload flow, laid out
      // around the viewport centre like a text paste and stepped past nodes
      // already there. Checked first: a real file paste also has these files
      // (a plain-text paste does not).
      const files = event.clipboardData?.files;
      if (files && files.length > 0) {
        event.preventDefault();
        const rect = containerRef.current?.getBoundingClientRect();
        if (rect) processFiles([...files], viewCentre(rect), 'pasted');
        return;
      }

      if (pasteFromText(text, null, event.clipboardData?.getData('text/html') ?? '')) event.preventDefault();
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [readOnly, pasteFromText, viewCentre, processFiles, sessionStore]);

  React.useEffect(() => {
    /**
     * Document copy handler: serialize the selected nodes to the system
     * clipboard. No-op while read-only, editing a field, or with no selection.
     * @param event - The clipboard copy event.
     */
    const onCopy = (event: ClipboardEvent): void => {
      if (readOnly || toolLayerOpen(sessionStore.getState())) return;
      // Words the user dragged across are the ones they asked for, wherever
      // they sit, so the browser copies those and the nodes stay put. Words
      // left selected in a hidden Space are not on screen to be asked for
      // (inner#1235 A5): a hidden Space keeps its page and its selection.
      const selection = window.getSelection();
      const anchor = selection?.anchorNode ?? null;
      const at = anchor instanceof Element ? anchor : (anchor?.parentElement ?? null);
      if (selection !== null && !selection.isCollapsed && (at?.checkVisibility?.() ?? true)) {
        return;
      }
      // With nothing highlighted, the event's target is wherever the caret was
      // last left and says nothing about this copy, so focus answers the
      // question the other outlets put to `event.target`: an overlay or the
      // top bar is handling this press itself, and otherwise the region does.
      if (!regionOwnsKeyboard(document.activeElement, 'space')) return;
      if (isEditableTarget(document.activeElement)) return;
      const writable = buffer.settled();
      const payload = captureClipboardFor(
        writable.filter((node) => node.selected).map((node) => node.id),
        writable,
      );
      if (payload.nodes.length === 0) return;
      event.clipboardData?.setData('text/plain', serializeClipboard(payload));
      event.preventDefault();
    };
    document.addEventListener('copy', onCopy);
    return () => document.removeEventListener('copy', onCopy);
  }, [readOnly, captureClipboardFor, buffer, sessionStore]);

  // ---- Grouping (selection → group / ungroup) ----
  // Stable references (#1647 step 4): the Yjs mirror hands a fresh `flowNodes`
  // every doc change, so these re-derive a new array each render; `useStableList`
  // collapses identical results to the previous reference so `groupOffer` (and
  // the group toolbar it feeds) only recompute when the selection / group
  // structure actually changes — not on an unrelated position drag or data write.
  const selectedIds = useStableList(
    React.useMemo(
      () => flowNodes.filter((node) => node.selected).map((node) => node.id),
      [flowNodes],
    ),
  );
  React.useEffect(() => {
    if (selectedIds.length > 0) setPendingSticky(null);
  }, [selectedIds]);
  const groupInfos = useStableList(
    React.useMemo<NodeGroupInfo[]>(
      () =>
        flowNodes.map((node) => ({
          id: node.id,
          type: node.type ?? '',
          isGroup: node.type === 'group',
          isNote: !canJoinGroup(node.type) && node.type !== 'group',
          parentId: node.parentId,
          locked: (node.data as { locked?: boolean }).locked,
        })),
      [flowNodes],
    ),
    (info) =>
      `${info.id}:${info.type}:${info.isGroup ? 1 : 0}:${info.isNote === true ? 1 : 0}:${info.parentId ?? ''}:${info.locked ? 1 : 0}`,
  );
  const selectionToolbar = React.useMemo(
    () => computeSelectionToolbar(selectedIds, groupInfos),
    [selectedIds, groupInfos],
  );
  const groupOffer = selectionToolbar.group;
  // xyflow marks nodes selected while a marquee is still being dragged; the
  // chrome a selection brings shows once the marquee is released, as xyflow
  // draws its own selection rect only then.
  const marqueeDragging = useStore((s) => s.userSelectionActive);
  // ---- Selection plus (inner#2216) ----
  // Kinds and membership only (`groupInfos`), so a position drag or a data
  // write never re-derives the offer.
  const selectionAdd = React.useMemo(
    () => resolveSelectionAdd(selectedIds, groupInfos),
    [selectedIds, groupInfos],
  );
  const selectionAddAnchors = useStableList(
    selectionAdd.kind === 'add' ? selectionAdd.anchorIds : NO_IDS,
  );
  const selectionAddSources = useStableList(
    selectionAdd.kind === 'add' ? selectionAdd.sourceIds : NO_IDS,
  );
  const selectionAddSourceKinds = useStableList(
    React.useMemo(() => {
      const typeOf = new Map(groupInfos.map((info) => [info.id, info.type]));
      return selectionAddSources.map((id) => typeOf.get(id) ?? '');
    }, [groupInfos, selectionAddSources]),
  );
  // The node whose handles show the plus: worked out here once per selection
  // and read by every node against its own id. A marquee still being dragged
  // has not decided the selection yet, so no node shows it until release.
  const loneSelectedId =
    selectionAdd.kind === 'single' && !marqueeDragging ? selectionAdd.nodeId : null;
  const setLoneSelectedId = useCanvasSession((s) => s.setLoneSelectedId);
  React.useLayoutEffect(() => {
    setLoneSelectedId(loneSelectedId);
  }, [loneSelectedId, setLoneSelectedId]);
  React.useEffect(() => () => setLoneSelectedId(null), [setLoneSelectedId]);
  // ---- The tools bar a click claims (inner#2253) ----
  const toolsOnSelect = useCanvasStore((s) => s.toolsOnSelect);
  // The bar belongs to the click that showed it: any other selection ends it.
  React.useEffect(() => {
    if (toolsBarNodeId !== null && toolsBarNodeId !== loneSelectedId) setToolsBarNodeId(null);
  }, [toolsBarNodeId, loneSelectedId]);
  const toolsBarNode = React.useMemo(
    () => (toolsBarNodeId === null || toolsBarNodeId !== loneSelectedId ? undefined : nodes.find((n) => n.id === toolsBarNodeId)),
    [toolsBarNodeId, loneSelectedId, nodes],
  );
  const toolsBarSource = React.useMemo(
    () => (toolsBarNode === undefined ? null : downloadableAsset(toolsBarNode)),
    [toolsBarNode],
  );
  // Keyed on the kind, so a write elsewhere on the canvas keeps the same list.
  const toolsBarType = toolsBarSource === null ? undefined : toolsBarNode?.type;
  const offersLipSync = useQuery(canvasLimitsQuery()).data?.lipSync !== null;
  const toolsBarTools = React.useMemo(
    () => (toolsBarType === undefined ? NO_MENU_TOOLS : nodeMenuToolsFor(toolsBarType, modelCatalog, offersLipSync)),
    [toolsBarType, modelCatalog, offersLipSync],
  );
  // A marquee that ends on one node leaves xyflow's NodesSelection active,
  // and its rect lies over the node and takes the presses meant for the
  // node's own controls; a lone node takes its presses like a click-selected
  // one (`selectOnlyNode`). xyflow sets it when the marquee is released,
  // after the selection settled.
  const marqueeRectActive = useStore((s) => s.nodesSelectionActive);
  React.useEffect(() => {
    if (loneSelectedId !== null && marqueeRectActive) rfStoreApi.setState({ nodesSelectionActive: false });
  }, [loneSelectedId, marqueeRectActive, rfStoreApi]);
  // Same concealment as the group toolbar: viewers and commenters cannot create, floating
  // chrome over a reference pick would swallow candidate clicks, and a
  // marquee still being dragged has not decided the selection yet.
  const selectionAddVisible =
    selectionAddAnchors.length > 0 && !readOnly && pickForNodeId == null && !marqueeDragging;
  const [selectionAddMenuOpen, setSelectionAddMenuOpen] = React.useState(false);
  // A different selection is a different set of upstreams, and a plus that
  // went away takes its menu with it: either way the menu closes.
  React.useEffect(() => {
    setSelectionAddMenuOpen(false);
  }, [selectedIds, selectionAddVisible]);
  const selectionAddOpen = selectionAddMenuOpen && selectionAddVisible;
  // Who would go into a new Group. A node a remote gesture is holding is left
  // out: taking it in would write its parent and its position relative to an
  // origin that did not exist a moment ago, while its coordinates are still
  // moving. Ungrouping rewrites each member's position too, from relative to
  // absolute; it stays available on a Group somebody else is dragging because
  // it reads that Group's stored origin, which is the number every client
  // agrees on. A Group's background writes no geometry at all.
  const groupableIds = useStableList(
    React.useMemo(() => {
      const held = heldIds(remoteGesture, docPlaces);
      return selectedIds.filter((id) => !held.has(id));
    }, [selectedIds, remoteGesture, docPlaces]),
  );

  const publishedPoint = React.useCallback(
    (screen: { x: number; y: number }): { x: number; y: number } =>
      toCanvasPoint(screenToFlowPosition, screen),
    [screenToFlowPosition],
  );

  // Following a member (#920): their visible rectangle on this canvas, fitted
  // into this pane once the document has loaded and again when the pane
  // changes size; the user's own moves stop it.
  const leaderUserId = useFollowStore((s) => s.targetUserId);
  const paneWidth = useStore((s) => s.width);
  const paneHeight = useStore((s) => s.height);
  const pane = React.useMemo((): PaneSize => ({ width: paneWidth, height: paneHeight }), [paneWidth, paneHeight]);
  const applyFollowViewport = React.useCallback((next: Viewport): void => {
    void setViewport(next, { duration: 0 });
  }, [setViewport]);
  const frameCanvas = React.useCallback((): void => {
    void fitView({ ...FIT_VIEW_OPTIONS, padding: clearPadding() });
  }, [fitView, clearPadding]);
  const isCameraPlaced = React.useCallback((): boolean => storedViewport !== null || cameraPlaced.current, [storedViewport]);
  const onFollowMoveStart = useCanvasFollow({
    awareness,
    leaderUserId,
    ready: synced,
    pane,
    applyViewport: applyFollowViewport,
    clearOpeningFit,
    isCameraPlaced,
    frameCanvas,
  });
  const readCamera = React.useCallback((): FlowRect | null => {
    const { transform, width, height } = rfStoreApi.getState();
    if (width <= 0 || height <= 0) return null;
    return visibleRect({ x: transform[0], y: transform[1], zoom: transform[2] }, { width, height });
  }, [rfStoreApi]);

  // Presence out: which nodes this client holds, where its pointer is and what
  // part of the canvas it shows. One writer for all of them — awareness resends
  // the whole state per field.
  const publisher = usePublishPresence({
    awareness,
    sources: { selectedIds, pickSession },
    synced,
    containerRef,
    toFlowPosition: publishedPoint,
    readCamera,
  });
  const gesture = useGestureBroadcast(publisher, buffer.onScreen, setLocalGestureIds);
  useGestureRelease(gesture.abandon);


  // Say where a gesture starts, and keep saying where it is. Both read the
  // buffer as it stands, which mid-gesture is the frame before the one xyflow
  // is drawing; the release publishes the settled geometry.
  const onNodeDragStart = React.useCallback<OnNodeDrag<Node>>(
    (_event, node, dragged): void => {
      if (readOnly) return;
      gesture.begin(
        dragged.map((item) => item.id),
        null,
      );
    },
    [readOnly, gesture],
  );
  const onNodeDrag = React.useCallback<OnNodeDrag<Node>>((): void => {
    if (readOnly) return;
    gesture.update();
  }, [readOnly, gesture]);

  // Group drag carries its members natively (ReactFlow `parentId` positions
  // children relative to their Group), so there is no manual member-carry ref or
  // drag-start snapshot — onNodeDragStop alone resolves the whole result
  // (reparent + position + Group auto-expand). See planDragStop.
  /**
   * Write what a move planned as one undo step: reparents, positions and
   * Group growth. A drag release, an arrow-key nudge and an arrange
   * (inner#2226) all end here.
   * @param ops - The planned writes.
   * @param joinStep - The undo step the write joins, when it is still on top.
   * @returns The undo step the write landed in.
   */
  const writeMoveOps = React.useCallback(
    (ops: GroupDragOps, joinStep?: CanvasUndoStep): CanvasUndoStep | undefined => {
      let step: CanvasUndoStep | undefined;
      // An edit for the size cap; a refused move leaves the document as it
      // was, and the nodes are drawn back where it has them.
      const written = runCanvasUndoBatch(
        projectId,
        spaceId,
        { kind: 'edit', joinStep, onStep: (landed) => { step = landed; } },
        () => {
          for (const r of ops.reparents) {
            setNodeParent(projectId, spaceId, r.id, r.parentId, r.position);
          }
          for (const p of ops.positions) {
            setNodePosition(projectId, spaceId, p.id, p.position, p.parentId);
          }
          for (const e of ops.expansions) {
            resizeGroup(projectId, spaceId, e.groupId, e.position, e.width, e.height);
          }
        },
      );
      if (!written.ok) redrawFromDocument();
      return step;
    },
    [projectId, spaceId],
  );

  /**
   * Plan where moved nodes land and write it as one undo step. A drag release
   * and an arrow-key nudge both end here, so a nudge lands exactly where a
   * drag to the same place would.
   * @param dragged - The nodes the user moved, as the render buffer has them.
   * @param joinStep - The undo step the write joins, when it is still on top.
   * @returns The undo step the write landed in.
   */
  const commitMove = React.useCallback(
    (
      dragged: ReadonlyArray<Node>,
      joinStep?: CanvasUndoStep,
    ): CanvasUndoStep | undefined => {
      // A drop is judged against what the user aimed at, so the screen answers
      // for landings and for where a node goes when it leaves a Group. The
      // document answers wherever a stored value will later have somebody
      // else's travel subtracted from it. The two are separate conversions
      // because they disagree by exactly that travel.
      // Which view feeds which planner argument is the whole decision, and it
      // is made in `planDragStop` so a test can hand it two frames that
      // disagree — this component can hand it only the one the canvas is in.
      const ops = planDragStop({
        dragged,
        onScreen: buffer.onScreen() as Node[],
        settled: buffer.settled(),
        heldByRemote: buffer.heldByRemote(),
        resizedByRemote: buffer.resizedByRemote(),
        paintedAt: (id) => getInternalNode(id)?.internals.positionAbsolute,
      });
      // Commit the whole move as ONE atomic undo entry: a reparent fires a
      // parent change AND a position change, plus any Group expansion — without
      // batching, captureTimeout:0 would split them so undo restored a
      // half-applied state. Every member position already reads against the
      // origin an expansion is moving its Group to, so each node takes one
      // write and the Group's own geometry is all the expansion writes.
      return writeMoveOps(ops, joinStep);
    },
    [buffer, getInternalNode, writeMoveOps],
  );

  // Typed by ReactFlow's own `OnNodeDrag` rather than by spelling the
  // parameters out. The hand-written version named `React.MouseEvent`, which
  // was never what arrives: the callback is handed d3's `sourceEvent`, a
  // native one, and it always was — 12.10 and 12.11 dispatch identical code.
  // What 12.11 changed is the TYPE, from `React.MouseEvent` to
  // `MouseEvent | TouchEvent`, which is what made a long-wrong annotation
  // finally fail to compile.
  const onNodeDragStop = React.useCallback<OnNodeDrag<Node>>(
    (_event, _node, dragged): void => {
      // Read-only can turn on mid-gesture (a role change lands over the wire).
      // The field still has to come down — leaving it standing would freeze
      // these nodes on every other screen — but nothing gets written, so drop
      // it with no final value rather than broadcasting a position the
      // document never took.
      if (readOnly) {
        gesture.abandon();
        return;
      }
      gesture.end(() => {
        commitMove(dragged);
      });
    },
    [readOnly, gesture, commitMove],
  );

  // Wrap the loose selection in a new Group (group redesign). The Group
  // stores its own width/height (the members' padded bounding box); members bind
  // back via `parentId` with positions relative to the Group. The new Group is
  // selected once it mirrors back so its toolbar is immediately usable.
  const groupSelection = React.useCallback((): void => {
    if (readOnly || groupOffer.kind !== 'group') return;
    // Fewer nodes than the user picked is a different result from the one they
    // asked for, and too few to make a Group is no result at all. Both are said
    // here, before the gate below, so every entry that runs this — the toolbar,
    // the menu, the chord — answers the same way instead of doing nothing.
    if (groupableIds.length < selectedIds.length) {
      warnNodeGate(t('canvas.gate.remote'));
    }
    if (groupableIds.length < 2) return;
    const groupId = newId();
    // The box is drawn around what is on screen, which is what the user
    // selected, minus whatever a remote gesture is holding.
    const plan = planGroupCreation(buffer.settled(), groupableIds, groupId);
    if (!plan) return;
    writeGroup(projectId, spaceId, plan, userId);
    // #1477: clear the marquee members' selection NOW so the mirror round-trip
    // window holds no stale multi-selection — otherwise ReactFlow routes a
    // right-click to the SELECTION menu instead of the Group menu. The Group
    // itself is selected once it mirrors back (setSelectAfterCreate).
    const wrapped = new Set(groupableIds);
    setFlowNodes((prev) =>
      reconcileSelection(prev, (n) => n.selected === true && !wrapped.has(n.id)),
    );
    setSelectAfterCreate([groupId]);
  }, [
    readOnly,
    groupOffer,
    groupableIds,
    selectedIds,
    t,
    userId,
    projectId,
    spaceId,
    setFlowNodes,
    buffer,
  ]);

  // Dissolve the selected group — delete the group node only; its members are
  // untouched and stay on the canvas (delete-group = release children).
  const ungroupSelection = React.useCallback((): void => {
    if (readOnly || groupOffer.kind !== 'ungroup') return;
    removeNode(projectId, spaceId, groupOffer.groupId);
  }, [readOnly, groupOffer, projectId, spaceId]);

  // ---- Arrange, download, insert into Document (inner#2226) ----
  const projectSpaces = useProjectSpaceList(projectId);
  const insertTargets = React.useMemo(
    () => projectSpaces.filter((space) => space.type === 'document').map((space) => ({ id: space.id, name: space.name })),
    [projectSpaces],
  );
  const spaceName = projectSpaces.find((space) => space.id === spaceId)?.name ?? '';

  // The nodes an arrange lays out, each at the size it takes on the canvas: a
  // node off screen keeps the size it had before its content changed, so the
  // document's own facts come first (`footprintOf`). `under` is the row of
  // results hung under a node, which the next one has to clear; a Group's
  // frame is not fitted to it.
  const arrangeableNodes = React.useCallback((settled: ReadonlyArray<Node>): Pick<ArrangePlan, 'nodes' | 'under'> => {
    const byId = new Map(settled.map((node) => [node.id, node]));
    const placements = new Map(readNodePlacements(projectId, spaceId).map((placement) => [placement.id, placement]));
    const nodes = settled.map((node) => {
      const placed = toPlacedDragNode(node, byId);
      const placement = placements.get(node.id);
      return placement === undefined ? placed : { ...placed, size: footprintOf(placement, measuredSizeOf) };
    });
    return { nodes, under: new Map(nodes.map((node) => [node.id, resultStripFlowDepth(placements.get(node.id)?.results)])) };
  }, [projectId, spaceId, measuredSizeOf]);

  // Words off screen are measured too, by a placement as by an arrange.
  React.useEffect(() => watchTextBodies(projectId, spaceId, loadTextFonts), [projectId, spaceId]);

  // What an arrange of these nodes moves and where to: a toast counting what a
  // lock or a collaborator keeps in place, then each unit in its new place with the
  // notes standing on it. Null when fewer than two units can move.
  const planArrangement = React.useCallback((ids: readonly string[], layout: ArrangeLayout): ArrangePlan | null => {
    const settled = buffer.settled();
    const { nodes, under } = arrangeableNodes(settled);
    const held = buffer.heldByRemote();
    const locked = lockedNodeIds(settled);
    const picked = arrangeUnits(ids, nodes, locked, held, under);
    if (picked.lockedCount > 0) warnNodeGate(t('canvas.gate.lockedStay', { count: picked.lockedCount }));
    else if (picked.heldCount > 0) warnNodeGate(t('canvas.gate.remoteStay', { count: picked.heldCount }));
    if (picked.units.length < 2) return null;
    const group = nodes.find((node) => node.id === picked.groupId);
    // A member that stays holds the frame around it, so the frame's corner says
    // nothing about where the others start: they start from where they stand.
    const origin = group && picked.stays.length === 0
      ? { x: group.absPos.x + GROUP_PADDING, y: group.absPos.y + GROUP_PADDING }
      : undefined;
    const at = layout === 'flow'
      ? planFlowArrange(
        picked.units,
        unitLinks(readEdges(getDoc(docName.canvasSpace(projectId, spaceId))), nodes, new Set([...picked.units, ...picked.stays].map((unit) => unit.id))),
        picked.stays,
        origin,
      )
      : planArrange(picked.units, layout, origin);
    return { nodes, under, held, group, moved: movedNodes(nodes, picked.units, at, held) };
  }, [arrangeableNodes, buffer, projectId, spaceId, t]);

  // Arrange the selection: a lone Group's members inside it, the Group then
  // fitted to them; otherwise each selected node (a Group with its members)
  // as a move would land it. Locked and remotely held units stay put.
  const arrangeSelection = React.useCallback((layout: ArrangeLayout): void => {
    if (readOnly) return;
    const plan = planArrangement(selectedIds, layout);
    if (plan === null) return;
    const { nodes, held, group, moved } = plan;
    if (group !== undefined) {
      const members = new Map<string, Rect>();
      const notes: GroupDragOps['positions'] = [];
      for (const node of nodes) {
        const to = moved.get(node.id);
        if (node.parentId === group.id && canJoinGroup(node.type)) members.set(node.id, { ...(to ?? node.absPos), ...node.size });
        else if (to !== undefined) notes.push({ id: node.id, position: to, parentId: null });
      }
      const fit = planGroupFit(group.id, members);
      const fitted = fit.expansions.every(
        (frame) =>
          samePlace(frame.position.x, group.absPos.x) && samePlace(frame.position.y, group.absPos.y) &&
          samePlace(frame.width, group.size.width) && samePlace(frame.height, group.size.height),
      );
      if (moved.size === 0 && fitted) return;
      writeMoveOps({ ...fit, positions: [...fit.positions, ...notes] });
      return;
    }
    if (moved.size === 0) return;
    const frame = arrangeFrame(nodes, moved);
    writeMoveOps(planGroupDrag(frame.filter((node) => moved.has(node.id)), frame, held, frame, buffer.resizedByRemote(), true));
  }, [readOnly, planArrangement, selectedIds, writeMoveOps, buffer]);

  // Tidy up (inner#1858): the whole canvas along its links, then all of it in
  // view. The camera goes to the bounds worked out here, because what was just
  // written has not been drawn yet; a refused write leaves it where it is.
  const tidyUp = React.useCallback((): void => {
    const plan = planArrangement(
      buffer.settled().filter((node) => node.parentId === undefined).map((node) => node.id),
      'flow',
    );
    if (plan === null) return;
    const { nodes, under, moved } = plan;
    if (moved.size > 0) {
      const positions = [...moved].map(([id, position]) => ({ id, position, parentId: null }));
      if (writeMoveOps({ reparents: [], positions, expansions: [] }) === undefined) return;
    }
    const bounds = groupRectForMembers(
      arrangeFrame(nodes, moved).map((node) => ({
        x: node.absPos.x,
        // A pin's position is its tip, the bottom of what is drawn.
        y: node.type === 'annotation' ? node.absPos.y - node.size.height : node.absPos.y,
        width: node.size.width,
        height: node.size.height + (under.get(node.id) ?? 0),
      })),
      0,
    );
    if (bounds === null) return;
    const { width, height } = rfStoreApi.getState();
    void setViewport(frameProposal(bounds, { width, height }, FIT_VIEW_OPTIONS.maxZoom, clearPadding()), {
      duration: PROPOSAL_FRAME_MS,
      interpolate: 'linear',
    });
  }, [planArrangement, buffer, writeMoveOps, rfStoreApi, setViewport, clearPadding]);

  // The button lives in chrome, as undo and redo do: mirror whether it can
  // run, and run what it posts.
  const setCanTidyUp = useCanvasStore((s) => s.setCanTidyUp);
  const tidyUpOffered = !readOnly && canTidyUp(groupInfos);
  React.useEffect(() => { setCanTidyUp(tidyUpOffered); }, [setCanTidyUp, tidyUpOffered]);
  const pendingTidyUp = useCanvasStore((s) => s.pendingTidyUp);
  const consumeTidyUp = useCanvasStore((s) => s.consumeTidyUp);
  React.useEffect(() => {
    if (!pendingTidyUp) return;
    consumeTidyUp();
    if (!readOnly) tidyUp();
  }, [pendingTidyUp, consumeTidyUp, readOnly, tidyUp]);

  // The selection's media and words as files: one as itself, several in a zip
  // named after the lone Group or this Space.
  const [downloading, setDownloading] = React.useState(false);
  const downloadSelection = React.useCallback((): void => {
    if (readOnly || downloading) return;
    const payload = captureClipboardFor(selectedIds, buffer.settled());
    const loneId = loneGroupOf(selectedIds, groupInfos);
    const lone = loneId === null ? undefined : payload.nodes.find((node) => node.id === loneId);
    const groupName = typeof lone?.data['name'] === 'string' ? lone.data['name'] : '';
    setDownloading(true);
    void downloadEntries(planDownload(payload.nodes), zipName(groupName, spaceName)).finally(() => setDownloading(false));
  }, [readOnly, downloading, captureClipboardFor, selectedIds, groupInfos, buffer, spaceName]);

  // Send the selection to the end of a Document: the project page opens it
  // and the document lands it there (document-canvas-inserts).
  const insertSelection = React.useCallback((targetId: string): void => {
    if (readOnly) return;
    const payload = captureClipboardFor(selectedIds, buffer.settled());
    if (planCanvasPaste(payload).items.length === 0) {
      toast.warning(t('canvas.insertDocument.nothing'));
      return;
    }
    useDocumentCanvasInserts.getState().queue(targetId, serializeClipboard(payload));
  }, [readOnly, captureClipboardFor, selectedIds, buffer, t]);

  // Background-color picker for the selected group (only the ungroup offer has
  // a single group). Its current tint seeds the picker; a pick writes through
  // to Yjs.
  const [bgMenuOpen, setBgMenuOpen] = React.useState(false);
  const selectedGroupBg = React.useMemo<string | undefined>(() => {
    if (groupOffer.kind !== 'ungroup') return undefined;
    const group = flowNodes.find((node) => node.id === groupOffer.groupId);
    return (group?.data as { backgroundColor?: string } | undefined)
      ?.backgroundColor;
  }, [groupOffer, flowNodes]);
  const pickGroupBackground = React.useCallback(
    (color: string | undefined): void => {
      if (readOnly || groupOffer.kind !== 'ungroup') return;
      setGroupBackground(projectId, spaceId, groupOffer.groupId, color);
      setBgMenuOpen(false);
    },
    [readOnly, groupOffer, projectId, spaceId],
  );

  // Keyboard grouping — double-platform (Cmd on mac, Ctrl on windows; see
  // matchGroupShortcut). Gated like undo/redo: no-op while editing a field or
  // read-only, and only swallows the browser shortcut when the action applies.
  React.useEffect(() => {
    /**
     * Document keydown handler: route group / ungroup shortcuts.
     * @param event - The keyboard event.
     */
    const onKeyDown = (event: KeyboardEvent): void => {
      if (readOnly || !regionOwnsKeyboard(event.target, 'space')) return;
      // A caret in a field is answered by the field or by the browser, so
      // this key is theirs while one is there.
      if (isEditableTarget(event.target as Element | null)) return;
      // Always swallow a group / ungroup chord on the canvas so the browser's
      // native Cmd+G (find-again) can't fire — even when it doesn't apply to the
      // current selection (group mixed with loose nodes → no-op, B decision).
      const plan = planGroupShortcut(
        matchGroupShortcut(event),
        groupOffer.kind,
      );
      if (plan.preventDefault) event.preventDefault();
      if (plan.run === 'group') groupSelection();
      else if (plan.run === 'ungroup') ungroupSelection();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [readOnly, groupOffer, groupSelection, ungroupSelection]);

  // ---- Right-click menu actions (context-menu slice) ----
  const requestRename = useCanvasStore((s) => s.requestRename);

  // Every delete entry point (keyboard, node / group / selection / edge menu)
  // funnels through this one guard so the gate protection + read-only gate can't
  // be bypassed by a new menu item (spec R3). It mirrors onBeforeDelete: gate-
  // filter (lock, handling, and whose annotation it is), toast the reason if
  // anything was vetoed (R4), then
  // persist the survivors in one removeElements transaction. Reads the latest
  // nodes through the ref so the callback need not re-create on every mirror.
  const commitGuardedDelete = React.useCallback(
    (nodesToDelete: Node[], edgesToDelete: Edge[]): void => {
      if (readOnly) return;
      const { survivors, blocked, reason } = gateBlockedDeletion(
        nodesToDelete,
        edgesToDelete,
        buffer.settled(),
        deletingViewer,
      );
      if (blocked && reason) warnBlockedDeletion(reason, nodesToDelete);
      if (survivors.nodes.length === 0 && survivors.edges.length === 0) return;
      const written = removeElements(
        projectId,
        spaceId,
        survivors.nodes.map((node) => node.id),
        survivors.edges.map((edge) => edge.id),
      );
      // Only a deletion that ran removed any asset (inner#1790).
      if (written.ok) reportDeletedAssets(survivors.nodes);
    },
    [readOnly, projectId, spaceId, warnBlockedDeletion, reportDeletedAssets, buffer, deletingViewer],
  );

  // The clipboard-portable form of the current selection — Group-aware: a
  // selected Group brings its members and a member resolves to absolute (see
  // captureClipboard). Used by the copy paths (Cmd+C / menu copy).
  const collectSelectedClipboard = React.useCallback((): ClipboardPayload => {
    const writable = buffer.settled();
    return captureClipboardFor(
      writable.filter((node) => node.selected).map((node) => node.id),
      writable,
    );
  }, [captureClipboardFor, buffer]);

  // The clipboard-portable form of the right-clicked node. Used by the node
  // menu's copy.
  const nodeMenuClipboard = React.useCallback(
    (): ClipboardPayload => captureClipboardFor([nodeMenu.nodeId], buffer.settled()),
    [nodeMenu.nodeId, captureClipboardFor, buffer],
  );

  // Copy writes to the SYSTEM clipboard (same target as Cmd+C) so it round-trips
  // with paste here and elsewhere; a permission / browser failure (e.g. Firefox)
  // surfaces a toast rather than failing silently.
  const writeNodesToClipboard = React.useCallback(
    (payload: ClipboardPayload): void => {
      if (payload.nodes.length === 0) return;
      void navigator.clipboard
        .writeText(serializeClipboard(payload))
        .catch(() => toast.error(t('canvas.contextMenu.clipboardError')));
    },
    [t],
  );

  // Duplicate clones the targets +24 down-right of their sources, stepping
  // further past nodes already on that spot, WITHOUT touching the clipboard: a Group brings its members; a lone member rejoins its existing
  // Group (externalParentAbs) and that Group auto-grows to keep 24px around the
  // new clone (R2-A); the clone of a locked source is itself unlocked (R2-F) and
  // a locked target is NOT blocked (R2-E — locked items can still be duplicated).
  // Clones + Group growth commit as ONE undo entry; the clones are selected once
  // mirrored back. Shared by node + group + selection menus + Cmd/Ctrl+D.
  const duplicateTargets = React.useCallback(
    (targetIds: ReadonlyArray<string>): void => {
      if (readOnly || targetIds.length === 0) return;
      const nodes = buffer.settled();
      const payload = captureClipboardFor(targetIds, nodes);
      if (payload.nodes.length === 0) return;
      const ext = externalParentAbs(payload.nodes, nodes);
      void pastePayload(
        payload,
        { dx: PASTE_OFFSET_PX, dy: PASTE_OFFSET_PX },
        {
          externalParentAbs: ext,
          keepUpstream: keepUpstreamFor(payload),
          // Read at write time, against the canvas as it is then.
          afterWrite: (clones, idMap) => {
            const sourceOf = new Map([...idMap].map(([source, clone]) => [clone, source]));
            for (const g of planDuplicateGroupGrowth(sourceOf, clones, buffer.settled())) {
              expandGroup(projectId, spaceId, g.groupId, g.position, g.width, g.height);
            }
          },
        },
      ).then((ids) => {
        if (ids) selectPasted(ids, targetIds);
      });
    },
    [readOnly, projectId, spaceId, captureClipboardFor, keepUpstreamFor, pastePayload, selectPasted, buffer],
  );

  // Join is offered over two or more clips of one medium (inner#1825 §6.5);
  // the clips are read fresh when it is picked.
  const openJoinPanel = useCanvasSession((s) => s.openJoinPanel);
  const joinOffer = React.useMemo(
    () => (readOnly ? undefined : joinOfSelection(flowNodes)?.tool.source),
    [readOnly, flowNodes],
  );
  const joinSelection = React.useCallback((): void => {
    const join = joinOfSelection(buffer.settled());
    const first = join?.clips[0]?.nodeId;
    if (join === null || first === undefined) return;
    openOn(first, () => openJoinPanel(join.tool.id, join.clips));
  }, [buffer, openJoinPanel, openOn]);

  const copySelection = React.useCallback((): void => {
    writeNodesToClipboard(collectSelectedClipboard());
  }, [writeNodesToClipboard, collectSelectedClipboard]);

  // The chat is on its way to another conversation: what is added now would
  // land in the one being left, so the item is held still, as the box is.
  const chatNavigating = useConversationRuntime(
    (s) => s.navigatingByProject[projectId] === true,
  );

  /**
   * Hand the picked piece of the canvas to the agent as one item. Without the
   * catalog nothing is handed over and the user hears why, as the panel
   * says it.
   * @param ids - The picked node ids; a group brings its members.
   */
  const addToAgent = React.useCallback(
    (ids: readonly string[]): void => {
      void handToAgent(queryClient, projectId, getDoc(docName.canvasSpace(projectId, spaceId)), ids, { id: spaceId, name: spaceName }).then((read) => {
        if (read) return;
        toast.error(t('canvas.generatePanel.catalogUnavailable'), {
          id: 'generate-catalog-unavailable',
        });
      });
    },
    [projectId, spaceId, spaceName, queryClient, t],
  );
  const addNodeToAgent = React.useCallback(
    (): void => addToAgent([nodeMenu.nodeId]),
    [addToAgent, nodeMenu.nodeId],
  );
  const addSelectionToAgent = React.useCallback(
    (): void =>
      addToAgent(
        buffer.settled()
          .filter((node) => node.selected)
          .map((node) => node.id),
      ),
    [addToAgent, buffer],
  );

  /**
   * The selection plus's pick (inner#2216): build the picked type one column
   * right of the selection and wire every node it covers that connects into
   * it (the selected nodes and a selected Group's members), skipping the rest; the whole build is refused when they exceed the
   * reference cap, as every reference add is.
   * @param type - The picked node type.
   */
  const onSelectionAddPick = React.useCallback(
    (type: CreatableNodeType): void => {
      const bounds = boundsOf(placedNodes(selectionAddAnchors, getInternalNode));
      if (!bounds) return;
      const plan = planConnectedNode({
        type,
        sources: placedNodes(selectionAddSources, getInternalNode),
        selectionBounds: bounds,
        selectionIds: [...selectionAddAnchors, ...selectionAddSources],
        placements: readNodePlacements(projectId, spaceId),
        measuredOf: measuredSizeOf,
        cap: getCachedReferencePoolCap(),
      });
      if (plan.kind === 'full') {
        toast.warning(t('canvas.generatePanel.referencePoolFull', { cap: plan.cap }));
        return;
      }
      const built = createConnectedNode({
        projectId,
        spaceId,
        type,
        center: plan.center,
        sourceIds: plan.sourceIds,
        createNodeAt,
      });
      if (!built) return;
      const { nodeId, failedSourceIds } = built;
      // An upstream deleted while the menu was open: the rest still land.
      if (failedSourceIds.length > 0) toast.error(t('canvas.generatePanel.referenceAddFailed'));
      setSelectAfterCreate([nodeId]);
      // The column right of the selection is often past the window's edge:
      // slide the new node in front of the user with what it was made from.
      frameBuilt({ ...centerToTopLeft(plan.center, EMPTY_NODE_SIZE), ...EMPTY_NODE_SIZE }, bounds);
    },
    [
      getInternalNode,
      measuredSizeOf,
      selectionAddAnchors,
      selectionAddSources,
      projectId,
      spaceId,
      createNodeAt,
      frameBuilt,
      t,
    ],
  );

  const duplicateSelection = React.useCallback((): void => {
    duplicateTargets(
      buffer.settled()
        .filter((node) => node.selected)
        .map((node) => node.id),
    );
  }, [duplicateTargets, buffer]);

  // Keyboard duplicate — double-platform (Cmd+D on mac, Ctrl+D on windows; see
  // matchDuplicateShortcut). Backs the menu's ⌘D / Ctrl+D hint so the shortcut
  // is real, not decorative. Gated like the other canvas shortcuts: no-op while
  // editing a field / node body or read-only.
  React.useEffect(() => {
    /**
     * Document keydown handler: duplicate the current selection in place.
     * @param event - The keyboard event.
     */
    const onKeyDown = (event: KeyboardEvent): void => {
      if (readOnly || !regionOwnsKeyboard(event.target, 'space')) return;
      // A caret in a field is answered by the field or by the browser, so
      // this key is theirs while one is there.
      if (isEditableTarget(event.target as Element | null)) return;
      if (!matchDuplicateShortcut(event)) return;
      event.preventDefault();
      if (toolLayerOpen(sessionStore.getState())) return;
      duplicateSelection();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [readOnly, duplicateSelection, sessionStore]);

  // The delete key, taken off the library and answered here so the region gate
  // gets a say (#168). `deleteKeyCode={null}` registers no listener at all
  // (useKeyPress wraps its whole effect body in `if (keyCode !== null)`), so
  // the library answers these two keys nowhere. The prompt editor and the
  // document space run their own Backspace / Delete, and a caret in either is
  // editable, so this handler yields there.
  //
  // Carried over from the library: a modifier means this is not a plain delete
  // (`isMatchingKey` filters on `keys.length === pressedKeys.size`, so
  // Cmd+Backspace never matched the single-key `['Backspace']`), and
  // `keyPressed` was a boolean, so holding the key deleted once while every
  // repeat was still prevented. The repeat check sits after `preventDefault`
  // to keep both halves of that.
  React.useEffect(() => {
    /**
     * Document keydown handler: delete the current selection.
     * @param event - The keyboard event.
     */
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!DELETE_KEYS.includes(event.key)) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      if (readOnly || !regionOwnsKeyboard(event.target, 'space')) return;
      // A caret in a field is answered by the field or by the browser, so
      // this key is theirs while one is there.
      if (isEditableTarget(event.target as Element | null)) return;
      event.preventDefault();
      if (event.repeat) return;
      const { nodes, edges } = rfStoreApi.getState();
      void deleteElements({
        nodes: nodes.filter((node) => node.selected),
        edges: edges.filter((edge) => edge.selected),
      });
      rfStoreApi.setState({ nodesSelectionActive: false });
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [readOnly, deleteElements, rfStoreApi, sessionStore]);

  // Selection-menu delete: cascade each selected Group to the WHOLE group (frame
  // + every member, via selectionDeletionIds) — the same cascade the single-node
  // menu uses — so deleting a selection that includes a Group removes its
  // contents, not just the frame. Plus every edge touching any deleted node,
  // routed through the lock guard.
  const deleteSelection = React.useCallback((): void => {
    const settled = buffer.settled();
    const selectedIds = settled
      .filter((node) => node.selected)
      .map((node) => node.id);
    if (selectedIds.length === 0) return;
    const ids = selectionDeletionIds(selectedIds, settled);
    const targets = settled.filter((node) => ids.has(node.id));
    const connected = flowEdges.filter(
      (edge) => ids.has(edge.source) || ids.has(edge.target),
    );
    commitGuardedDelete(targets, connected);
  }, [flowEdges, commitGuardedDelete, buffer]);

  // Node menu delete: the node — or, for a group, the WHOLE group (frame + every
  // member, via groupDeletionIds) — plus every edge touching any deleted node,
  // routed through the lock guard. Deleting a group deletes its contents too;
  // ungroup (onUngroup) is the separate action that keeps the members.
  const deleteNodeFromMenu = React.useCallback((): void => {
    const settled = buffer.settled();
    const ids = groupDeletionIds(nodeMenu.nodeId, settled);
    const targets = settled.filter((node) => ids.has(node.id));
    if (targets.length === 0) return;
    const connected = flowEdges.filter(
      (edge) => ids.has(edge.source) || ids.has(edge.target),
    );
    commitGuardedDelete(targets, connected);
  }, [nodeMenu.nodeId, flowEdges, commitGuardedDelete, buffer]);

  const deleteEdgeFromMenu = React.useCallback((): void => {
    const edge = flowEdges.find((item) => item.id === edgeMenu.edgeId);
    if (edge) commitGuardedDelete([], [edge]);
  }, [flowEdges, edgeMenu.edgeId, commitGuardedDelete]);

  // Pane-menu Paste: reads the SYSTEM clipboard (async, needs the menu click's
  // user-activation), then mirrors the Cmd+V handler but anchored at the right-
  // click point — a marked node payload clones nodes with their bounding box
  // centred on the cursor, plain text makes a text node there; either way the
  // batch then steps past nodes already on that spot (inner#1235 A20).
  const pasteAtCursor = React.useCallback((): void => {
    if (readOnly) return;
    const point = screenToFlowPosition({ x: contextMenu.x, y: contextMenu.y });
    void readClipboardItems()
      .then(async (items) => {
        if (items === null) throw new Error('clipboard read refused');
        // Picture data (a screenshot, an image copied in a browser) uploads at
        // the cursor like a Cmd+V picture; anything else goes through the same
        // dispatch as Cmd+V, with the HTML as a paste event hands it. A file
        // copied in Finder reaches a page only as its name (design §4), so it
        // pastes as text, as it does elsewhere.
        for (const item of items) {
          if (!item.types.includes('image/png')) continue;
          const blob = await item.getType('image/png');
          processFiles([new File([blob], 'image.png', { type: 'image/png' })], point, 'pasted');
          return;
        }
        const { html, plain } = await clipboardTextOf(items);
        pasteFromText(plain, point, html);
      })
      .catch(() => toast.error(t('canvas.contextMenu.clipboardError')));
  }, [readOnly, screenToFlowPosition, contextMenu.x, contextMenu.y, processFiles, pasteFromText, t]);

  // Frontend-owned mutation surfaced to the node bodies through context: a
  // node knows its new name but not the project / space it lives in. The
  // ReactFlow wrapper pre-binds this to each node's id.
  // Empty-node double-click / Upload-menu: ONE hidden file input the canvas
  // triggers for the target node, filling THAT node with the upload (vs creating
  // a new node like the drop path). The target id is held in a ref across the
  // picker's async open; the change handler fills it.
  const uploadInputRef = React.useRef<HTMLInputElement>(null);
  const uploadTargetRef = React.useRef<{
    nodeId: string;
    modality: UploadNodeSpec['nodeType'];
  } | null>(null);
  const activateNodeUpload = React.useCallback(
    (nodeId: string, modality: Modality): void => {
      if (readOnly) return;
      // Node-state gate (bug 4): both the right-click Upload and the
      // empty-node double-click funnel here, so gating this one entry closes
      // both. Fresh Yjs reads so a node a collaborator just locked is caught.
      // Toast the reason instead of silently popping the picker.
      const gateBlock = evaluateNodeGate({
        locked: isNodeLocked(projectId, spaceId, nodeId),
      });
      if (gateBlock) {
        warnNodeGate(t(gateBlock.toastKey));
        return;
      }
      // A reference pick owns node interactions (batch-2 item 12): a
      // double-click on an empty node — or the node-menu Upload, both funnel
      // here — must not pop the file picker over the running pick session.
      // Read fresh from the store; the render closure can be stale.
      if (sessionStore.getState().pickSession) return;
      const accept = UPLOAD_ACCEPT[modality];
      const input = uploadInputRef.current;
      if (!accept || !input) return; // 3d / web have no picker yet
      // Only modalities present in UPLOAD_ACCEPT reach here, so the narrowing
      // cast is safe; the modality rides along for the fill's type gate.
      uploadTargetRef.current = {
        nodeId,
        modality: modality as UploadNodeSpec['nodeType'],
      };
      input.accept = accept;
      input.value = '';
      input.click();
    },
    [sessionStore, readOnly, projectId, spaceId, t],
  );
  // Node menu Upload: open the file picker for the right-clicked node and fill
  // (or replace) its content — the menu form of the empty-node double-click.
  // The node's ReactFlow `type` is its modality (text / image / video / audio /
  // ...); `activateNodeUpload` no-ops for modalities without a picker (3d / web)
  // and for read-only viewers and commenters.
  const uploadNodeFromMenu = React.useCallback((): void => {
    const node = buffer.settled().find(
      (item) => item.id === nodeMenu.nodeId,
    );
    if (node?.type) activateNodeUpload(node.id, node.type as Modality);
  }, [nodeMenu.nodeId, activateNodeUpload, buffer]);
  // Fill an existing node from a File — shared by the picker path
  // (double-click / node-menu Upload) and the error-state Retry (#1609 P4).
  const fillUpload = React.useCallback(
    (
      nodeId: string,
      file: File,
      modality: UploadNodeSpec['nodeType'],
      tag?: NodeUploadTag,
      continuing?: string,
    ): Promise<void> | undefined =>
      startUploadIntoNode({ projectId, spaceId, nodeId }, file, {
        modality,
        ...(tag !== undefined && { tag }),
        ...(continuing !== undefined && { continuing }),
      }),
    [projectId, spaceId],
  );
  // Fill a browser tool's result nodes with its export in one batch upload
  // (inner#1303 §6.5): the same lock gate and busy registration as fillUpload,
  // one ticket request for every file.
  const fillUploads = React.useCallback(
    (entries: { nodeId: string; file: File; markOp: string }[], tag: MiniToolUploadTag): void => {
      fillNodesFromFiles(entries, projectId, {
        getUploadConfig: assetsApi.fetchUploadConfig,
        hashFile,
        requestTicketBatch: assetsApi.requestUploadTicketBatch,
        sendToIngest: sendFileAndFinish,
        spaceId,
        tag,
        isLocked: (nodeId) => isNodeLocked(projectId, spaceId, nodeId),
        onLocked: () => {
          const gateBlock = evaluateNodeGate({ locked: true });
          if (gateBlock) warnNodeGate(t(gateBlock.toastKey));
        },
        track: trackOperation,
        onUploadFailure: (outcome, f) => failUploadNode(outcome, f, tag),
      });
    },
    [projectId, spaceId, t, failUploadNode, trackOperation],
  );
  // Reset an image node to a fresh blank PNG (#1623): the panel's Execute. reset
  // ≡ "upload a new image" (user 2026-07-20), so it rasterises the blank canvas
  // then hands it to the SAME fillUpload pipeline (handling → ticket → write
  // back → node-history 'upload' row). No group-aware gating: a group lock does
  // not freeze member content (#350) — only the node's OWN lock does.
  const resetNodeToEmptyImage = React.useCallback(
    (nodeId: string, opts: EmptyImageExecuteOpts): void => {
      // Gate 2 (execute, D8-②): re-read fresh Yjs so a node a collaborator
      // just locked blocks the write. Either verdict closes the panel.
      const gateBlock = evaluateNodeGate({
        locked: isNodeLocked(projectId, spaceId, nodeId),
      });
      closeActivePanel();
      if (gateBlock) {
        warnNodeGate(t(gateBlock.toastKey));
        return;
      }
      // Rasterise (~1ms), then reuse the upload path — fillUpload re-gates fresh
      // before handing the file off (H1: a lock landing during the raster is caught),
      // and reportUploaded records the history row so the old image stays
      // recoverable (D4). An unconditional toast on raster failure (silent-fail
      // mandate) — the node is untouched.
      void generateBlankPng(opts.width, opts.height, opts.color)
        .then((file) => {
          fillUpload(nodeId, file, 'image');
        })
        .catch(() => toast.error(t('canvas.emptyImage.generateFailed')));
    },
    [projectId, spaceId, t, closeActivePanel, fillUpload],
  );
  // Node menu "reset to empty image": opens the blank-image panel GATE-FREE,
  // like Generate + History — configuring a reset is not a mutation. The gate
  // lives at EXECUTE (resetNodeToEmptyImage re-reads fresh Yjs, and fillUpload
  // re-gates before handing the file off), so a node a collaborator locked / a task
  // started on refuses the WRITE, never the panel (user 2026-07-22: unify with
  // History — right-click never gates on node state, only execution does).
  const resetImageFromMenu = React.useCallback((): void => {
    const nodeId = nodeMenu.nodeId;
    openOn(nodeId, () => openEmptyImagePanel(nodeId));
  }, [nodeMenu.nodeId, openEmptyImagePanel, openOn]);
  // Node menu "pose image" (inner#1827): opens on the figures the node's picture was made from, or on the default
  // one. Gate-free like the reset above; Create reads the lock.
  const poseFromMenu = React.useCallback((): void => {
    const nodeId = nodeMenu.nodeId;
    const scene = poseSceneOf(nodeDataMap(getDoc(docName.canvasSpace(projectId, spaceId)), nodeId)?.get('pose')) ?? freshScene();
    openOn(nodeId, () => openPosePanel(nodeId, scene));
  }, [nodeMenu.nodeId, openPosePanel, openOn, projectId, spaceId]);
  // The pose panel's Create: the picture goes up like any upload and carries its figures. Whatever stops it leaves the
  // panel open, so the poses set up in it are not lost.
  const createPoseImage = React.useCallback(
    async (nodeId: string, scene: PoseScene): Promise<void> => {
      const gateBlock = evaluateNodeGate({ locked: isNodeLocked(projectId, spaceId, nodeId) });
      if (gateBlock) {
        warnNodeGate(t(gateBlock.toastKey));
        return;
      }
      try {
        const file = await posePng(scene);
        if (fillUpload(nodeId, file, 'image', { pose: scene }) !== undefined) closePanelOn(nodeId, 'pose');
      } catch {
        toast.error(t('canvas.emptyImage.generateFailed'));
      }
    },
    [projectId, spaceId, t, closePanelOn, fillUpload],
  );
  // Restore a past result onto the node (#1619): gate 2 (execute, fresh Yjs) +
  // a media-aware, lease-safe write-back that records NO new history row
  // (restore re-points to an existing result). A successful restore CLOSES the
  // panel (the pick is committed — user 2026-07-22, replacing the earlier
  // "stay open to keep picking"); a blocked restore keeps it open so the user
  // can retry or pick another entry.
  const restoreNodeContent = React.useCallback(
    (
      nodeId: string,
      entry: NodeHistoryEntry,
      modality: HistoryModality,
    ): void => {
      // Decision is a pure, unit-tested function (INV-1/2/4/8/9); this callback
      // only reads the FRESH gate state + performs the effects. `isNodeLocked`
      // reads the node's OWN lock (INV-6, not group-aware), matching
      // resetNodeToEmptyImage.
      const decision = resolveRestore({
        readOnly,
        entry,
        modality,
        gateState: {
          locked: isNodeLocked(projectId, spaceId, nodeId),
        },
      });
      if (decision.kind === 'blocked') {
        warnNodeGate(t(decision.toastKey));
        return; // keep the panel open so the user can retry / pick another
      }
      if (decision.kind === 'write') {
        restoreNodeMedia(projectId, spaceId, nodeId, {
          content: decision.content,
          media: decision.media,
          // A row of a run of several brings that run's strip back (inner#2037).
          run: entry.metadata,
        });
        // Keep the panel open after a restore (user 2026-07-23, reversing the
        // 2026-07-22 close-on-restore): users often restore / compare several
        // entries in a row, so closing after each pick is disruptive.
      }
    },
    [readOnly, projectId, spaceId, t],
  );
  // Node menu "history": open the browse panel. Unlike reset, browsing is a
  // read — it opens even on a locked / handling node; only the restore ACTION
  // is gated (in restoreNodeContent), so there is no gate here.
  // History opens the browse + restore panel for editable content nodes
  // (#1619); groups / read-only get no item. Which types have a history is
  // `HISTORY_MODALITIES` — the same set the panel and the task list's Replace
  // read, so a modality cannot be offered a panel one of them refuses to act
  // on. Browsing itself is gate-free (only restore is gated).
  const menuHasHistory =
    !nodeMenu.isGroup && !readOnly && HISTORY_MODALITIES.has(nodes.find((n) => n.id === nodeMenu.nodeId)?.type ?? '');
  const openHistoryFromMenu = React.useCallback((): void => {
    const nodeId = nodeMenu.nodeId;
    openOn(nodeId, () => openHistoryPanel(nodeId));
  }, [nodeMenu.nodeId, openHistoryPanel, openOn]);
  // Replace (inner#2329): pick on the canvas the node whose content this one
  // takes. Refused on a locked node as Upload is, on a fresh read of the lock.
  const replaceFromMenu = React.useCallback((): void => {
    const nodeId = nodeMenu.nodeId;
    const gateBlock = evaluateNodeGate({ locked: isNodeLocked(projectId, spaceId, nodeId) });
    if (gateBlock) {
      warnNodeGate(t(gateBlock.toastKey));
      return;
    }
    startReplaceContentPick(nodeId);
  }, [nodeMenu.nodeId, projectId, spaceId, t, startReplaceContentPick]);
  // A video still showing what a Motion Space exported opens that result (#1490 design §9.3).
  const menuSourceAnimation = React.useMemo(() => {
    const node = nodes.find((n) => n.id === nodeMenu.nodeId);
    return node === undefined ? null : sourceAnimationOf(node);
  }, [nodes, nodeMenu.nodeId]);
  const openSourceAnimationFromMenu = React.useCallback((): void => {
    if (menuSourceAnimation === null) return;
    useSpaceOpenRequestStore.getState().dispatch({
      type: 'request',
      request: { type: 'web_animation', spaceId: menuSourceAnimation.spaceId, select: menuSourceAnimation.executionId },
    });
  }, [menuSourceAnimation]);
  // Node menu "download": the asset the menu's node is showing, or null when
  // it shows none — which is also what decides whether the item is offered at
  // all, so the item and its target come from one answer (#2108).
  const menuDownloadUrl = React.useMemo(
    () =>
      readOnly
        ? null
        : downloadableAsset(nodes.find((n) => n.id === nodeMenu.nodeId)),
    [readOnly, nodes, nodeMenu.nodeId],
  );
  // A read, like history browsing: no node gate, a locked node downloads too.
  // The role term above is what its three neighbours state; a viewer's or commenter's node
  // menu is its read-only form, which holds the panorama viewer and Annotations
  // alone (inner#2222, inner#1696).
  // The browser makes the request itself so the file lands in its download
  // list; nothing here learns how it went.
  const downloadFromMenu = React.useCallback((): void => {
    if (menuDownloadUrl !== null) downloadAsset(menuDownloadUrl);
  }, [menuDownloadUrl]);
  // Whether the menu's node has anything to keep — asked when the menu opens,
  // which is when the item is drawn. The words themselves are read at the
  // press (`keepSnapshot`): the menu can stand open while a collaborator
  // types or a reading lands, and what the user asks to keep is what the
  // node says then. The whole `nodeMenu` is the dependency because its
  // identity changes exactly when the menu opens or closes.
  const menuHasWords = React.useMemo(() => {
    if (readOnly || !nodeMenu.isText) return false;
    const words = readTextBodies(projectId, spaceId, [nodeMenu.nodeId]).get(
      nodeMenu.nodeId,
    );
    return words !== undefined && words.length > 0;
  }, [readOnly, nodeMenu, projectId, spaceId]);
  // Node menu "snapshot": keep a copy of what the node says. A read, not a
  // write to the canvas — the node is untouched, so no gate; a locked node
  // can still be remembered.
  const snapshotFromMenu = React.useCallback((): void => {
    const nodeId = nodeMenu.nodeId;
    void keepSnapshot({
      projectId,
      spaceId,
      nodeId,
      // The row exists now; a panel open on this node is showing a list that
      // predates it. The list's own refetch watches how many runs on the node
      // have settled, and a snapshot is not a run — so it is told here.
      onKept: () => {
        void queryClient.invalidateQueries({
          queryKey: historyKey(projectId, nodeId),
        });
      },
    });
  }, [nodeMenu.nodeId, projectId, spaceId, queryClient]);
  // Tools act on the asset the node is showing, so they are listed exactly
  // when Download is offered (inner#888 §7.1).
  const menuTools = React.useMemo(
    () =>
      menuDownloadUrl === null ? undefined : nodeMenuToolsFor(nodeMenu.type, modelCatalog, offersLipSync),
    [menuDownloadUrl, nodeMenu.type, modelCatalog, offersLipSync],
  );
  const openMiniTool = useCanvasSession((s) => s.openMiniTool);
  // An adjust is judged in fine detail (inner#1303 §6.1): on opening it the
  // camera comes close enough that the node and its panel fill the view, no
  // closer than the picture's or the video's own pixels, so the node loads its
  // full picture and the preview is drawn at that size.
  const inspectNode = React.useCallback(
    (nodeId: string): void => {
      let tries = 0;
      let decoding = false;
      const opened = sessionStore.getState().panelSession;
      /**
       * Whether the adjust this zoom is for is still the open panel; the wait
       * can outlast it.
       * @returns True while it is.
       */
      const stillInspecting = (): boolean => {
        const session = sessionStore.getState();
        return session.panelSession === opened && miniToolOpenOn(nodeId)(session) !== null;
      };
      /** One frame of waiting for the node and the panel to be laid out. */
      const step = (): void => {
        if (!stillInspecting()) return;
        const container = containerRef.current;
        const [node] = measuredRects([nodeId]);
        const panel = container?.querySelector<HTMLElement>('[data-canvas-panel]') ?? null;
        const shell = container?.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(nodeId)}"]`) ?? null;
        const picture = container?.querySelector(cropSourceSelector(nodeId)) ?? null;
        // A picture still decoding is waited for until it has, however long.
        if (!decoding && whenDecoded(picture, step)) {
          decoding = true;
          return;
        }
        const inspected = buffer.settled().find((n) => n.id === nodeId);
        const own = ownWidthOf(picture, inspected?.type === 'video' ? inspected.data['width'] : undefined);
        const media = (node?.width ?? 0) - MEDIA_FRAME_PX;
        if (node === undefined || panel === null || shell === null || own === 0 || media <= 0) {
          if (tries++ < 10) requestAnimationFrame(step);
          return;
        }
        const box = panel.getBoundingClientRect();
        const gap = box.top - shell.getBoundingClientRect().bottom;
        const { transform: [x, y, zoom], width, height } = rfStoreApi.getState();
        const next = viewportToInspect(
          node,
          { height: box.height, gap },
          { width, height },
          { x, y, zoom },
          Math.min(own / media, CANVAS_MAX_ZOOM),
        );
        if (next !== null) void setViewport(next, { duration: PROPOSAL_FRAME_MS, interpolate: 'linear' });
      };
      requestAnimationFrame(step);
    },
    [buffer, measuredRects, rfStoreApi, setViewport, sessionStore],
  );
  const openToolOnNode = React.useCallback(
    (nodeId: string, toolId: string, sourceContent: string): void => {
      const spec = miniToolById(toolId);
      if (spec === undefined) return;
      // A join's list starts with the node it opened on (inner#1825 §6.5).
      const clip = isJoinTool(spec) ? miniToolSlotValue(buffer.settled().find((n) => n.id === nodeId) ?? { id: nodeId }) : null;
      openOn(nodeId, () => {
        if (clip !== null) openJoinPanel(toolId, [clip]);
        else {
          openMiniTool(nodeId, toolId, {
            sourceContent,
            params: defaultParamsOf(spec),
          });
        }
        if (!isModelTool(spec) && spec.params.some((param) => param.kind === 'adjust')) {
          inspectNode(nodeId);
        }
      });
    },
    [inspectNode, openMiniTool, openJoinPanel, buffer, openOn],
  );
  const openToolFromBar = React.useCallback(
    (toolId: string): void => {
      if (toolsBarNodeId !== null && toolsBarSource !== null) openToolOnNode(toolsBarNodeId, toolId, toolsBarSource);
    },
    [toolsBarNodeId, toolsBarSource, openToolOnNode],
  );
  const openToolFromMenu = React.useCallback(
    (toolId: string): void => {
      if (menuDownloadUrl !== null) openToolOnNode(nodeMenu.nodeId, toolId, menuDownloadUrl);
    },
    [menuDownloadUrl, nodeMenu.nodeId, openToolOnNode],
  );
  // Understand is offered on exactly what Download is offered on — the asset
  // the node's body is showing — so it reads the same answer. What happens
  // after its panel's Run is `startUnderstandRun`'s: it settles what the
  // browser can settle, builds the text node and its edge, and asks for the
  // run. Transcribe (inner#856) is the same reading behind its own panel, so
  // both build their run here.
  const readingRunOf = React.useCallback(
    (nodeId: string | null, url: string | null): ReadingRun | null => {
      const host = nodes.find((n) => n.id === nodeId);
      if (
        url === null ||
        host === undefined ||
        (host.type !== 'image' && host.type !== 'video' && host.type !== 'audio')
      ) {
        return null;
      }
      // A node inside a group stores its position relative to that group's
      // origin, and the node this builds is top-level.
      const group =
        host.parentId === undefined
          ? undefined
          : nodes.find((n) => n.id === host.parentId);
      return {
        projectId,
        spaceId,
        userId: viewerId ?? '',
        source: {
          id: host.id,
          name: host.data.name,
          kind: host.type,
          url,
          mimeType: host.data.mimeType,
          sizeBytes: host.data.sizeBytes,
          position: host.position,
          groupOrigin: group?.position ?? null,
        },
        // The node lands a whole step to the right of the one being read, which
        // on a canvas scrolled near its right edge is outside the viewport. Two
        // acts, the way the proposal path does them: selecting says which node
        // this press is about, and framing is what puts it in front of the
        // user — a selection flag moves nothing.
        onBuilt: ({ id, position }) => {
          setSelectAfterCreate([id]);
          frameBuilt(freshNodesBox([{ ...position, ...EMPTY_NODE_SIZE }]), sourceRectOf(host.id));
        },
      };
    },
    [frameBuilt, sourceRectOf, nodes, projectId, spaceId, viewerId],
  );
  const openUnderstandPanel = useCanvasSession((s) => s.openUnderstandPanel);
  const understandFromMenu = React.useCallback((): void => {
    if (menuDownloadUrl === null || nodeMenu.nodeId === null) return;
    openOn(nodeMenu.nodeId, () => openUnderstandPanel(nodeMenu.nodeId));
  }, [menuDownloadUrl, nodeMenu.nodeId, openOn, openUnderstandPanel]);
  const openTranscribePanel = useCanvasSession((s) => s.openTranscribePanel);
  const transcribeFromMenu = React.useCallback((): void => {
    if (menuDownloadUrl === null || nodeMenu.nodeId === null) return;
    openOn(nodeMenu.nodeId, () => openTranscribePanel(nodeMenu.nodeId));
  }, [menuDownloadUrl, nodeMenu.nodeId, openOn, openTranscribePanel]);
  // Record (inner#1697): refused on a locked node as Upload is, on a fresh read of the lock.
  const recordFromMenu = React.useCallback((): void => {
    const nodeId = nodeMenu.nodeId;
    const gateBlock = evaluateNodeGate({ locked: isNodeLocked(projectId, spaceId, nodeId) });
    if (gateBlock) warnNodeGate(t(gateBlock.toastKey));
    else {
      openRecordPanel(nodeId);
      // Not `openOn`, which would ask to discard the recording this node already has.
      if (sessionStore.getState().panelHostId === nodeId) selectOnlyNode(nodeId);
    }
  }, [nodeMenu.nodeId, projectId, spaceId, openRecordPanel, sessionStore, selectOnlyNode, t]);
  // Either panel's Run reads the asset as the node holds it at the press: the
  // menu that opened the panel may be long closed.
  const readingRunFromPanel = React.useCallback(
    (nodeId: string): ReadingRun | null => {
      const run = readingRunOf(
        nodeId,
        readOnly ? null : downloadableAsset(nodes.find((n) => n.id === nodeId)),
      );
      if (run === null) toast.warning(t('canvas.miniTool.panel.sourceMissing'));
      return run;
    },
    [readingRunOf, readOnly, nodes, t],
  );
  const runUnderstand = React.useCallback(
    (nodeId: string, prompt: string): void => {
      const run = readingRunFromPanel(nodeId);
      if (run !== null) void startUnderstandRun({ ...run, prompt });
    },
    [readingRunFromPanel],
  );
  const runTranscribe = React.useCallback(
    (nodeId: string, keepFillers: boolean): void => {
      const run = readingRunFromPanel(nodeId);
      if (run !== null) void startTranscribeRun({ ...run, keepFillers });
    },
    [readingRunFromPanel],
  );
  /**
   * Select and frame the output graph of the still-open mini-tool press.
   * @param sourceId - Original host used by the existing framing owner.
   * @param built - Complete newly created result footprints.
   * @param group - The tool's declared output group, when present.
   * @throws {never} Never.
   */
  const showMiniToolResults = React.useCallback((sourceId: string, built: Parameters<MiniToolRun['onBuilt']>[0], group?: BuiltGroup): void => {
    if (group !== undefined) {
      setSelectAfterCreate([group.id]);
      frameBuilt({ ...group.position, width: group.width, height: group.height }, sourceRectOf(sourceId));
      return;
    }
    setSelectAfterCreate(built.map((node) => node.id));
    const [first, ...rest] = built.map((node) => ({ ...node.position, width: node.width, height: node.height }));
    if (first !== undefined) frameBuilt(freshNodesBox([first, ...rest]), sourceRectOf(sourceId));
  }, [frameBuilt, sourceRectOf]);

  // A mini-tool's Run (inner#888 §7.5): the snapshot was taken by the panel.
  // Whatever the press makes in the browser first (a browser tool's file, a
  // drawing tool's images), the build and the upload are one tracked
  // operation, so a tab close in the middle is held back as an upload's is.
  // The press belongs to the opening of the panel it was made in: a user
  // who closed it and opened another meanwhile keeps that one's state and
  // selection.
  const runMiniTool = React.useCallback(
    (
      nodeId: string,
      spec: MiniToolSpec,
      snapshot: MiniToolSnapshot,
      capture: MiniToolCapture | undefined,
      sourceSize: { width: number; height: number } | undefined,
    ): Promise<unknown> => {
      const host = nodes.find((n) => n.id === nodeId);
      const view = asContentView(host?.data);
      if (host === undefined || view === undefined) return Promise.resolve();
      const group =
        host.parentId === undefined
          ? undefined
          : nodes.find((n) => n.id === host.parentId);
      const session = sessionStore.getState().panelSession;
      const work = startMiniToolRun({
        projectId,
        spaceId,
        userId: viewerId ?? '',
        spec,
        snapshot,
        capture,
        source: {
          id: host.id,
          name: view.name,
          position: host.position,
          groupOrigin: group?.position ?? null,
          mimeType: view.mimeType,
          // The panel reads the size off the shown picture when the node
          // records none.
          width: ('width' in view ? view.width : undefined) ?? sourceSize?.width,
          height: ('height' in view ? view.height : undefined) ?? sourceSize?.height,
        },
        sourceExists: () => buffer.settled().some((n) => n.id === nodeId),
        // A join's list is the draft at the press: its first clip is the
        // source, and every clip still on the canvas is wired (inner#1825 §6.5).
        sourceNodeId: isJoinTool(spec) ? joinFirstClipOf(sessionStore.getState().miniTool) : undefined,
        placementOf: (id) => {
          const settled = buffer.settled();
          const at = settled.find((n) => n.id === id);
          if (at === undefined) return undefined;
          const parent = at.parentId === undefined ? undefined : settled.find((n) => n.id === at.parentId);
          return { position: at.position, groupOrigin: parent?.position ?? null };
        },
        exportFile: exportMiniToolFile,
        fillUpload,
        fillUploads,
        exportDrawing,
        exportExpand,
        uploadImage: (file) => uploadDerivedImage(file, { projectId, spaceId }),
        setExporting: (exporting) => sessionStore.getState().setMiniToolExporting(exporting, session),
        stillOpen: () => sessionStore.getState().panelSession === session,
        onBuilt: (built, group) => showMiniToolResults(nodeId, built, group),
      });
      if (exportsBeforeRun(spec)) trackOperation(newId(), work);
      return work;
    },
    [
      nodes,
      projectId,
      spaceId,
      viewerId,
      buffer,
      fillUpload,
      fillUploads,
      showMiniToolResults,
      trackOperation,
      sessionStore,
    ],
  );

  const onUploadInputChange = React.useCallback(
    (event: React.ChangeEvent<HTMLInputElement>): void => {
      const file = event.target.files?.[0];
      const target = uploadTargetRef.current;
      uploadTargetRef.current = null;
      if (!file || !target) return;
      fillUpload(target.nodeId, file, target.modality);
    },
    [fillUpload],
  );
  // Error-state Retry (#1609 P4): re-run the upload from the session stash.
  // The stash survives repeated failures and is dropped when the user
  // clears that task off the list; a refresh drops it too, and the button
  // then no longer renders.
  const retryNodeUpload = React.useCallback(
    (nodeId: string, taskId: string): Promise<void> | undefined => {
      if (readOnly) return undefined;
      // Retry is an upload entry point too, and a locked node refuses it.
      const gateBlock = evaluateNodeGate({
        locked: isNodeLocked(projectId, spaceId, nodeId),
      });
      if (gateBlock) {
        warnNodeGate(t(gateBlock.toastKey));
        return undefined;
      }
      // The File this task was carrying, held under its own id — a second
      // upload onto the same node has its own (#186 §3.7.2). The failed row
      // stays where it is: re-sending is a new task, and removing the record
      // of the old one is the user's call.
      const upload = getRetryUpload(projectId, spaceId, taskId);
      if (!upload) return undefined;
      // The task row waits on this work (`NodeTaskPanelContainer`).
      return fillUpload(nodeId, upload.file, fileToNodeSpec(upload.file).nodeType, upload.context);
    },
    [readOnly, projectId, spaceId, t, fillUpload],
  );


  const videoHost = miniToolDraft === null ? null : panelHostId;
  const videoNode = nodes.find((node) => node.id === videoHost);
  const videoSource = videoNode && 'content' in videoNode.data ? videoNode.data.content : null;
  const videoURL = videoNode?.type === 'video' && typeof videoSource === 'string' ? videoSource : '';
  // A video expansion keeps the node's own video live while its frame is moved around it (canvas design §4 expand row).
  const videoExpansion = miniToolDraft?.toolId === 'video.expand' && videoHost !== null && typeof videoSource === 'string';
  const videoResolved = useResolvedVideoPresentation(projectId, videoURL, videoURL !== '');
  const { repair: repairVideoSource, repairing: repairingVideoSources } = useVideoPresentationRepair(projectId);
  /**
   * Joins the current source recovery press; closing the tool never cancels it.
   * @throws {never} The repair request reports its own refusal.
   */
  const retryVideoSource = React.useCallback((): void => { repairVideoSource(videoURL); }, [repairVideoSource, videoURL]);
  const videoRetrying = repairingVideoSources.has(videoURL);
  const videoFacts = React.useMemo(() => ({
    response: videoResolved.query.data, readFailed: videoResolved.query.isError, retrying: videoRetrying, onRetry: retryVideoSource, previewSource: videoResolved.source,
  }), [videoResolved.query.data, videoResolved.query.isError, videoResolved.source, videoRetrying, retryVideoSource]);
  const videoRuntime = useCanvasVideoBindings(videoHost, videoURL || null, videoFacts);
  const audioRuntime = useCanvasAudioBindings(videoHost);
  const openAnnotations = React.useCallback((): void => setAnnotatingId(nodeMenu.nodeId), [nodeMenu.nodeId, setAnnotatingId]);
  // The panorama the menu's node shows, for whoever may only look too (inner#1696); null when it is no such picture, or its size is not read yet.
  const menuPanorama = React.useMemo(() => {
    const node = nodes.find((item) => item.id === nodeMenu.nodeId);
    const src = downloadableAsset(node);
    if (node?.type !== 'image' || src === null) return null;
    const { width, height, name } = node.data as { width?: number | null; height?: number | null; name?: string };
    return isPanorama(width, height) ? { nodeId: nodeMenu.nodeId, src, name: name ?? '' } : null;
  }, [nodes, nodeMenu.nodeId]);
  const [panorama, setPanorama] = React.useState<{ nodeId: string; src: string; name: string } | null>(null);
  const viewPanorama = React.useCallback((): void => setPanorama(menuPanorama), [menuPanorama]);
  const closePanorama = React.useCallback((): void => setPanorama(null), []);
  const panoramaNodeId = panorama?.nodeId;
  const savePanorama = React.useCallback(
    async (pictures: Promise<Blob>[]): Promise<void> => {
      if (panoramaNodeId === undefined) return;
      await savePanoramaViews({
        projectId, spaceId, nodeId: panoramaNodeId, userId: viewerId ?? '',
        canEdit: () => !readOnlyRef.current,
        onBuilt: (built, group) => showMiniToolResults(panoramaNodeId, built, group),
      }, pictures);
    },
    [panoramaNodeId, projectId, spaceId, viewerId, showMiniToolResults],
  );
  // The selected version the expand bridge reads the draft against, one value while it names the same version (frames-split §7.13).
  const expansionSource = videoHost === null ? undefined : videoRuntime.presentations.get(videoHost)?.presentationRef?.source;
  const expansionInputId = expansionSource?.toolInputId; const expansionPlan = expansionSource?.planSha256;
  const videoExpansionRef = React.useMemo(() => expansionInputId === undefined || expansionPlan === undefined ? undefined : { source: { toolInputId: expansionInputId, planSha256: expansionPlan } }, [expansionInputId, expansionPlan]);

  /**
   * What every planned press on a video node shares: the node it reads, whether it may still write, and where its results show.
   * @param nodeId - The video host.
   * @returns The facts, or null when the node cannot be run on now, which is said when a lock is why.
   * @throws {never} Never.
   */
  const videoPressOf = React.useCallback((nodeId: string) => {
    if (readOnly) return null;
    const host = nodes.find((node) => node.id === nodeId);
    const view = asContentView(host?.data);
    if (host === undefined || host.type !== 'video' || view === undefined) return null;
    const gate = evaluateNodeGate({ locked: isNodeLocked(projectId, spaceId, nodeId) });
    if (gate !== null) { warnNodeGate(t(gate.toastKey)); return null; }
    const group = host.parentId === undefined ? undefined : nodes.find((node) => node.id === host.parentId);
    const session = sessionStore.getState().panelSession;
    return {
      projectId, spaceId, userId: viewerId ?? '',
      source: { id: host.id, name: view.name, position: host.position, groupOrigin: group?.position ?? null, mimeType: view.mimeType },
      sourceExists: () => buffer.settled().some((node) => node.id === nodeId),
      canWrite: () => !readOnly && !isNodeLocked(projectId, spaceId, nodeId),
      stillOpen: () => sessionStore.getState().panelSession === session,
      onBuilt: (built, outputGroup) => showMiniToolResults(nodeId, built, outputGroup),
    } satisfies Partial<PlannedVideoRun>;
  }, [readOnly, nodes, projectId, spaceId, viewerId, t, sessionStore, buffer, showMiniToolResults]);

  /**
   * Execute the complete video draft from the current source and Canvas session.
   * @param nodeId - The original video host.
   * @param toolId - Its selected planned tool.
   * @param draft - Complete press-frozen editable parameters and inputs.
   * @param analyses - Matching accepted analysis facts.
   * @returns The existing tracked press outcome.
   * @throws {never} The press owns request errors and node marks.
   */
  const runVideoMiniTool = React.useCallback((nodeId: string, toolId: VideoToolId, draft: VideoToolDraft, analyses: readonly MiniToolAnalysisRecord[], plan?: PlannedVideoPress): Promise<unknown> => {
    const press = videoPressOf(nodeId);
    if (press === null) return Promise.resolve();
    // The run is bound to the selected version the panel shows for this host; without one it is not sent (§10.8, §7.12).
    // A quoted press names the inputs, analysis refs and output node its quote named (§97 D27-1).
    const presented = videoRuntime.presentations.get(nodeId);
    const presentationRef = plan?.presentationRef ?? presented?.presentationRef;
    if (presentationRef === undefined) return Promise.resolve();
    return startPlannedVideoRun({
      ...press, toolId, draft, analyses, presentationRef, grid: presented?.grid ?? null,
      ...(presented?.display === undefined ? {} : { display: presented.display }),
      ...(plan === undefined ? {} : { plan: { analysisRefs: plan.analysisRefs, outputNodeIds: plan.outputNodeIds } }),
      source: { ...press.source, width: draft.source.mediaInfo.width, height: draft.source.mediaInfo.height },
    });
  }, [videoPressOf, videoRuntime.presentations]);

  // The version of the menu's video its first and last frame are read from (inner#1697 §8), asked for while the menu is open.
  const menuVideoURL = nodeMenu.type === 'video' ? menuDownloadUrl : null;
  const { data: menuVideo, isError: menuVideoUnread } = useQuery(videoPresentationQuery({ projectId, canonicalURL: menuVideoURL ?? '', active: nodeMenu.open }));
  const menuPresentation = menuVideo?.presentation ?? null;
  /**
   * Take the first or the last frame of the menu's video into an image node connected to it, with no panel;
   * a video that cannot be read yet says why.
   * @param frame - Which frame.
   * @throws {never} The press owns request errors and node marks.
   */
  const frameFromMenu = React.useCallback((frame: 'first' | 'last'): void => {
    const nodeId = nodeMenu.nodeId;
    const press = videoPressOf(nodeId);
    if (press === null) return;
    if (menuVideo === undefined || menuPresentation === null) {
      toast.warning(t(pictureToolBlockedKey({ readFailed: menuVideoUnread, surfaceFailed: false, failure: menuVideo?.preparation?.failure ?? null })));
      return;
    }
    const { display, original, toolInputId, planSha256 } = menuPresentation;
    const registered = menuVideo.sourceBinding.mediaInfo;
    const source = videoToolSourceOf(nodeId, { content: menuVideoURL, mimeType: press.source.mimeType },
      { width: display.width, height: display.height, duration: registered.duration ?? original.duration, mimeType: registered.mimeType });
    if (source === null) { toast.error(t('canvas.miniTool.panel.couldNotStart')); return; }
    const presentationRef = { source: { toolInputId, planSha256 } };
    const draft = createVideoToolDraft('video.extract-frames', source, presentationRef);
    void startPlannedVideoRun({
      ...press, toolId: 'video.extract-frames', draft: { ...draft, params: { ...draft.params, mode: frame } }, analyses: [], presentationRef,
      grid: { fps: display.fps, frameCount: display.frameCount }, press: { namePrefix: FRAME_NAME_PREFIX[frame], row: frame === 'first' ? 0 : 1 },
      source: { ...press.source, width: display.width, height: display.height },
    });
  }, [nodeMenu.nodeId, videoPressOf, menuVideo, menuVideoUnread, menuPresentation, menuVideoURL, t]);

  const actions = React.useMemo<CanvasActions>(
    () => ({
      onVideoBinding: videoRuntime.onVideoBinding,
      onVideoFrame: videoRuntime.onVideoFrame,
      onAudioPlayback: audioRuntime.onAudioPlayback,
      // The camera menu opens Extract frames the way the Tools submenu does (openToolFromMenu), with the chosen mode, which
      // the panel applies to its draft (tools design §4 camera menu).
      openFrameTool: readOnly ? undefined : (nodeId: string, mode: FrameMode): void => {
        // The asset the node shows, read at the press as Download reads it (downloadableAsset).
        const content = nodeDataMap(getDoc(docName.canvasSpace(projectId, spaceId)), nodeId)?.get('content');
        const spec = miniToolById('video.extract-frames');
        if (typeof content !== 'string' || content === '' || spec === undefined) return;
        const url = content;
        const session = sessionStore.getState();
        openOn(nodeId, () => {
          session.openMiniTool(nodeId, spec.id, { sourceContent: url, params: defaultParamsOf(spec) });
          session.setMiniToolParam('frameMode', mode);
        });
      },
      renameNode: (nodeId: string, name: string): void =>
        setNodeName(projectId, spaceId, nodeId, name),
      deleteEdge: (edgeId: string): void => {
        if (readOnly) return;
        removeEdge(projectId, spaceId, edgeId);
      },
      beginGroupResize: (groupId): void => {
        // Every path out of here leaves no write open, so a press this end may
        // not act on cannot inherit the answer the last one got.
        resizeStartRef.current = null;
        if (readOnly) return;
        // ReactFlow takes its starting geometry off the render buffer in this
        // same frame, and while a collaborator drags this Group that buffer
        // holds their in-flight origin — every rect built on it would be
        // measured from a place the document has never had, and their drag can
        // end without writing anything over it. Deciding once here is what
        // makes the answer the same for the whole resize.
        if (buffer.heldByRemote().has(groupId)) {
          // ReactFlow still moves the frame under the pointer, so without this
          // the whole drag looks like it worked and then leaves nothing behind.
          warnNodeGate(t('canvas.gate.remote'));
          return;
        }
        const origin = buffer
          .documentPlaces()
          .find((node) => node.id === groupId)?.position;
        if (origin === undefined) return;
        resizeStartRef.current = { groupId, origin };
        gesture.begin([groupId], groupId);
      },
      reportGroupResize: (): void => {
        // The live right: xyflow keeps the callbacks of the render the press began in.
        if (readOnlyRef.current) return;
        gesture.update();
      },
      commitGroupResize: (groupId, rect): void => {
        // Taken before anything can return, so the answer this end gave on the
        // press is spent here whatever happens next.
        const start = resizeStartRef.current;
        resizeStartRef.current = null;
        // Same as the drag stop: read-only can arrive mid-gesture, and the
        // field comes down without a final value. Read live: xyflow ends the
        // resize with the callbacks of the render the press began in.
        if (readOnlyRef.current) {
          gesture.abandon();
          return;
        }
        // ReactFlow resizes locally whether or not this end took the gesture,
        // so the decision `beginGroupResize` made is what carries to the write.
        // The gesture field is a separate matter: the safety net drops it when
        // a release goes missing, and a resize the user did finish still has a
        // result to record.
        if (start === null || start.groupId !== groupId) return;
        // Bug 11: a resize that grows over a loose (top-level) node whose CENTER
        // now lands inside the Group absorbs it — the same center-in membership
        // rule the drag path uses, extended to resize. Only loose nodes join;
        // existing members are never expelled (the native clamp keeps them ≥
        // padding inside).
        // What this resize actually writes. Everything downstream is anchored
        // on the origin it decides, so the Group, its members, and anything it
        // absorbs all land in one coordinate system.
        const writes = planGroupResize(
          buffer.documentPlaces(),
          groupId,
          start.origin,
          rect,
        );
        // The document dropped this Group mid-resize: with it gone there is no
        // origin to travel from, so this resize has nothing left to say — about
        // its size, its members, or anything it was about to absorb.
        if (writes === null) {
          gesture.abandon();
          return;
        }
        const newRect = {
          x: writes.group.position.x,
          y: writes.group.position.y,
          width: writes.group.width,
          height: writes.group.height,
        };
        const loose = buffer
          .landing()
          .filter(
            (node) =>
              node.parentId === undefined &&
              node.type !== 'group' &&
              node.id !== groupId,
          )
          .map((node) => ({
            id: node.id,
            type: node.type,
            rect: {
              x: node.position.x,
              y: node.position.y,
              width: node.measured?.width ?? node.width ?? GROUP_DRAG_FALLBACK_W,
              height:
                node.measured?.height ?? node.height ?? GROUP_DRAG_FALLBACK_H,
            },
          }));
        const joins = planResizeJoin(groupId, newRect, loose);
        // ReactFlow's native per-control clamp (GroupResizer bounds) already keeps
        // every member ≥ GROUP_PADDING inside — even on a fast release — so the
        // size goes in as measured. One atomic undo entry: the Group's new
        // size/position, its members, PLUS any newly absorbed loose nodes.
        /** Put this resize into the document as one undo entry. */
        const writeDocument = (): void => {
          runCanvasUndoBatch(projectId, spaceId, { kind: 'edit' }, () => {
            // Everything below is measured against the origin this call writes.
            // A collaborator can drop the Group between the frame this resize
            // was planned on and this transaction, and then there is no origin
            // for the members or the joins to be stated against.
            const placed = resizeGroup(
              projectId,
              spaceId,
              groupId,
              writes.group.position,
              writes.group.width,
              writes.group.height,
            );
            if (!placed) return;
            for (const member of writes.members) {
              setNodePosition(
                projectId,
                spaceId,
                member.id,
                member.position,
                member.parentId,
              );
            }
            for (const join of joins) {
              setNodeParent(projectId, spaceId, join.id, join.parentId, join.position);
            }
          });
        };
        if (gesture.isRunning()) gesture.end(writeDocument);
        else writeDocument();
      },
      activateNodeUpload,
      // A split's group is put in front of the user the way a mini-tool's result group is (inner#2037).
      showSplitGroup: (sourceId, group): void => showMiniToolResults(sourceId, [], group),
    }),
    [
      projectId,
      spaceId,
      readOnly,
      activateNodeUpload,
      buffer,
      gesture,
      t,
      videoRuntime.onVideoBinding,
      videoRuntime.onVideoFrame,
      audioRuntime.onAudioPlayback,
      sessionStore,
      openOn,
      showMiniToolResults,
    ],
  );

  // A Group carries its own authoritative width/height (stored in Yjs, fed via
  // toFlowNode), so the render path no longer derives geometry — it only
  // topo-sorts (parent before child) and applies the lock-freeze. Groups paint
  // at zIndex 0 so their members render above them.
  const prevGroupsRef = React.useRef<Node[]>([]);
  const prevRestRef = React.useRef<Node[]>([]);
  const renderNodes = React.useMemo<Node[]>(() => {
    // ReactFlow requires a Group (parent) to precede its members in the array;
    // topo-sort enforces that. A Group carries its own authoritative width/height
    // (set in toFlowNode), so there is no derived-geometry pass — it renders at
    // its stored size and ReactFlow positions members relative to it.
    const ordered = topoSortByParent(flowNodes);
    const groups = ordered.filter((node) => node.type === 'group');
    const rest = ordered.filter((node) => node.type !== 'group');
    // Which members bound a resize. The clamp these bounds drive compares them
    // against the Group's live width, so they are read from the same frame; a
    // member a collaborator is dragging goes back to where the document has it,
    // which is the place the commit states its position against too.
    const boxable = docGeometryView(ordered, docPlaces, remoteGesture);
    // Locked nodes are frozen in place: any locked node (incl. a locked Group as
    // a whole) and the members of a locked Group render non-draggable. Groups
    // sit at zIndex 0 so members paint above them.
    const frozen = lockedNodeIds(ordered);
    const freshGroups = groups.map((node) => {
      // Per-control resize bounds: each of the 8 controls (4 edges + 4 corners)
      // gets a member-derived min so ReactFlow's NATIVE clamp hard-stops it at
      // "members + GROUP_PADDING" (see GroupResizer). Attached to data for the
      // node wrapper to read.
      const { box, allMeasured } = groupMembersLocalBox(node.id, boxable);
      const width = node.width ?? node.measured?.width ?? GROUP_DRAG_FALLBACK_W;
      const height =
          node.height ?? node.measured?.height ?? GROUP_DRAG_FALLBACK_H;
      let bounds = groupResizeBounds(
        box,
        width,
        height,
        GROUP_PADDING,
        GROUP_MIN_SIZE,
      );
        // R1 guard: an unmeasured member would shrink `box` and yield a bound up
        // to GROUP_DRAG_FALLBACK short — block shrinking that frame (min = the
        // current size; growth is still allowed) until the member measures.
      if (!allMeasured) {
        bounds = bounds.map((b) => ({ ...b, minWidth: width, minHeight: height }));
      }
      return {
        ...node,
        data: {
          ...node.data,
          // A read-only viewer or commenter gets NO resize bounds, so GroupResizer renders
          // no handles — ReactFlow's NodeResizeControl works independently of
          // `nodesDraggable`, so without this a viewer or commenter could grab + drag-resize
          // a group locally (the write is blocked, but the affordance must not
          // show — same rule as nodesDraggable / nodesConnectable).
          groupResizeBounds: readOnly ? [] : bounds,
        },
        draggable: !readOnly && !frozen.has(node.id),
        zIndex: 0,
      };
    });
    // #1783: reuse the previous pass's group object when its render inputs are
    // unchanged so GroupNode's React.memo bails — renderNodes otherwise rebuilds
    // every group's data + a fresh bounds array on every canvas mutation, and a
    // change to ANY node would re-render every group.
    const reconciledGroups = reconcileGroupNodes(
      prevGroupsRef.current,
      freshGroups,
    );
    prevGroupsRef.current = reconciledGroups;
    const freshRest = rest.map((node) => {
      // A non-group node's `draggable` is derived here and nowhere else
      // (groups get theirs in the branch above).
      if (!frozen.has(node.id)) return node;
      return { ...node, draggable: false };
    });
    // A flagged node is a fresh object every pass, and a gesture runs this pass
    // every frame — reuse the previous one when nothing about it changed so its
    // `React.memo` still bails.
    const reconciledRest = reconcilePlainNodes(prevRestRef.current, freshRest);
    prevRestRef.current = reconciledRest;
    return [...reconciledGroups, ...reconciledRest];
  }, [flowNodes, docPlaces, remoteGesture, readOnly]);

  // Pick-mode overlay (user 2026-07-10 item 7): the node whose panel is picking
  // + any node ineligible for the active purpose are dimmed + non-pickable;
  // every other node gets a hover glow inviting selection. Off pick mode this
  // returns the same reference (no-op) so nothing re-renders.
  //   - reference: type-incompatible sources (connection rules, spec §9.1 —
  //     e.g. audio/video can't feed an image input) + already-wired nodes.
  //   - a source slot: nodes of another type than the slot accepts + EMPTY
  //     ones (copy semantics — the pick snapshots the asset URL, so a node
  //     with no asset has nothing to copy).
  const pickedNodes = React.useMemo<Node[]>(() => {
    if (pickSession == null) return renderNodes;
    const target = pickSession.nodeId;
    /**
     * Tags every node with its pick class from a per-node dim predicate.
     * @param isDimmed - True when the node is ineligible for the active pick.
     * @returns The nodes with `canvas-pick-dimmed` / `-selectable` appended.
     */
    const paint = (isDimmed: (node: Node) => boolean): Node[] =>
      renderNodes.map((node) => {
        const pickClass = isDimmed(node)
          ? 'canvas-pick-dimmed'
          : 'canvas-pick-selectable';
        return {
          ...node,
          className: [node.className, pickClass].filter(Boolean).join(' '),
        };
      });

    if (pickSession.purpose === 'replaceContent') {
      // Judged by the same rule the click uses (inner#2329 design 7.1).
      const targetNode = renderNodes.find((n) => n.id === target);
      if (targetNode === undefined) return paint(() => true);
      const texts = targetNode.type === 'text' ? renderNodes.filter((n) => n.type === 'text').map((n) => n.id) : [];
      const words = readTextBodies(projectId, spaceId, texts);
      return paint((node) => !replaceCandidate(node, targetNode, words));
    }

    if (pickSession.purpose === 'miniToolSlot') {
      // Judged by the same predicate the click uses (inner#888 §7.3).
      const slot = activeMiniToolSlot(pickSession, miniToolDraft);
      if (slot === undefined || miniToolDraft === null) return paint(() => true);
      const held = heldSlotUrls(miniToolDraft, slot);
      return paint((node) => !miniToolSlotCandidate(node, target, slot, held));
    }

    const paintingSlot = slotSpec(slotForPurpose(pickSession.purpose) ?? '');
    if (paintingSlot) {
      // Every source slot shares the candidate rule: any non-empty node of
      // the type the slot accepts, except the pick target itself (#1896 /
      // #1904). A slot states the type it takes, so a slot for another kind
      // of asset — an audio one for voice cloning (#1960 PR2) — dims the
      // right nodes without another branch here.
      const accepts = paintingSlot.accepts;
      // A slot holding several takes each file once, so what it already holds
      // is no candidate (inner#826).
      const targetData = renderNodes.find((n) => n.id === target)?.data as Record<string, unknown> | undefined;
      const held = new Set(
        paintingSlot.multiple ? readSlotPicks(paintingSlot, targetData?.[paintingSlot.field]).map((p) => p.url) : [],
      );
      return paint((node) => {
        const data = node.data as { content?: unknown; handling?: unknown };
        return (
          node.id === target ||
          node.type !== accepts ||
          typeof data.content !== 'string' ||
          data.content.length === 0 ||
          held.has(data.content)
        );
      });
    }

    const alreadyReferenced = new Set(
      flowEdges.filter((e) => e.target === target).map((e) => e.source),
    );
    const targetNode = renderNodes.find((n) => n.id === target);
    const targetKind = targetNode?.type ?? '';
    // #1797: pick no longer scopes by mode — a t2i target does NOT dim image
    // sources (drag-connect always allowed them; the t2i inertness is the rail
    // dim + @ exclusion + empty payload, not the pick overlay). Only the target
    // itself, already-referenced rows, and type-incompatible sources are dimmed.
    return paint(
      (node) =>
        node.id === target ||
        alreadyReferenced.has(node.id) ||
        !canConnect(node.type ?? '', targetKind),
    );
  }, [renderNodes, pickSession, flowEdges, miniToolDraft, projectId, spaceId]);

  // Arrow keys move the selected nodes through xyflow; this writes each
  // nudge the way a drag release would.
  const commitNudge = React.useCallback(
    (
      moved: ReadonlyArray<string>,
      joinStep: CanvasUndoStep | undefined,
    ): CanvasUndoStep | undefined => {
      const ids = new Set(moved);
      return commitMove(
        buffer.onScreen().filter((node) => ids.has(node.id)),
        joinStep,
      );
    },
    [buffer, commitMove],
  );
  const nudgeKeys = useKeyboardNudge({
    gestureRunning: gesture.isRunning,
    commit: commitNudge,
  });

  // Stable menu-callback references (#1647 step 4E): the context menus are
  // React.memo'd, so their `onOpenChange` / action props must be stable
  // references to let the memo bail — a fresh inline arrow each render would
  // defeat it. The node-menu actions close over the current menu target, so they
  // re-key on `nodeMenu` (open / target change) — exactly when the menu content
  // should update. The two conditional actions (`onRename` / `onUngroup`, which
  // resolve to `undefined` when frozen) use `useMemo` since they memoize a value.
  const onContextMenuOpenChange = React.useCallback(
    (open: boolean) => setContextMenu((prev) => ({ ...prev, open })),
    [],
  );
  const onNodeMenuOpenChange = React.useCallback(
    (open: boolean) => setNodeMenu((prev) => ({ ...prev, open })),
    [],
  );
  const onSelectionMenuOpenChange = React.useCallback(
    (open: boolean) => setSelectionMenu((prev) => ({ ...prev, open })),
    [],
  );
  const onEdgeMenuOpenChange = React.useCallback(
    (open: boolean) => setEdgeMenu((prev) => ({ ...prev, open })),
    [],
  );
  const onNodeMenuRename = React.useMemo(
    () =>
      nodeMenu.locked
        ? undefined
        : () => {
          // Select first: renaming from the menu used to leave the selection
          // untouched, so the whole rename went unseen by everyone else,
          // while renaming by double-click selected as a side effect of the
          // click. Both entries now say the same thing about who is busy
          // with this node.
          selectOnlyNode(nodeMenu.nodeId);
          requestRename(nodeMenu.nodeId);
        },
    [nodeMenu.locked, nodeMenu.nodeId, requestRename, selectOnlyNode],
  );
  const onNodeMenuCopy = React.useCallback(
    () => writeNodesToClipboard(nodeMenuClipboard()),
    [writeNodesToClipboard, nodeMenuClipboard],
  );
  const onNodeMenuDuplicate = React.useCallback(
    () => duplicateTargets([nodeMenu.nodeId]),
    [duplicateTargets, nodeMenu.nodeId],
  );
  const onNodeMenuUngroup = React.useMemo(
    () =>
      nodeMenu.isGroup && !nodeMenu.locked
        ? () => removeNode(projectId, spaceId, nodeMenu.nodeId)
        : undefined,
    [nodeMenu.isGroup, nodeMenu.locked, nodeMenu.nodeId, projectId, spaceId],
  );

  return (
    <CanvasActionsContext.Provider value={actions}>
      <PeerActivityContext.Provider value={peerActivity}>
        <div
          ref={containerRef}
          data-testid='canvas-space'
          data-project-id={projectId}
          data-space-id={spaceId}
          data-readonly={readOnly ? 'true' : undefined}
          // Click-focusable, not tab-reachable; where a tab rename hands the
          // keyboard back.
          tabIndex={-1}
          data-space-focus-root=''
          // canvas-picking scopes the pick-mode stylesheet: it hides xyflow's
          // NodesSelection rect (see index.css) so a marquee mid-pick cannot
          // create a click-swallowing dead zone. The rect is neutralized at the
          // RENDER layer on purpose — round-3 adversarial proved that toggling
          // selectionKeyCode to disable the Shift marquee latches xyflow's
          // internal key state when the flip happens mid-keyhold (useKeyPress
          // detaches its listeners without resetting keyPressed), hijacking
          // every drag until the next Shift press. Keep xyflow's key props
          // CONSTANT; make the marquee harmless instead.
          className={`relative h-full w-full bg-canvas outline-none ${pickForNodeId != null ? 'canvas-picking' : ''}`}
          onDragOver={onDragOver}
          onDrop={onDrop}
        >
          {/* Hidden picker the canvas triggers for an empty node's double-click /
            Upload-menu fill (accept set per modality at trigger time). */}
          <input
            ref={uploadInputRef}
            type='file'
            className='hidden'
            aria-hidden='true'
            tabIndex={-1}
            data-testid='canvas-upload-input'
            onChange={onUploadInputChange}
          />
          {/* The board runs left to right in every language: node positions,
            wires and drags are coordinates. What floats on it is put back to
            the interface's direction (`InterfaceToolbar`). */}
          <DirectionRegion dir='ltr' asChild>
            <ReactFlow
              // The ids the library writes into the page (the dot grid's pattern,
              // edge markers) are built from this; every kept canvas needs its own,
              // or the one on screen draws with a hidden canvas's grid.
              id={`canvas-${spaceId}`}
              ref={setFlowShell}
              onKeyDownCapture={nudgeKeys.onKeyDownCapture}
              onKeyDown={nudgeKeys.onKeyDown}
              onPointerDownCapture={nudgeKeys.onPointerDownCapture}
              nodes={pickedNodes}
              edges={flowEdges}
              nodeTypes={FLOW_NODE_TYPES}
              edgeTypes={EDGE_TYPES}
              // Only mount the nodes / edges intersecting the viewport (#1647 step 5)
              // so a heavy space stays smooth on pan / zoom. Enabled built-in with NO
              // custom guard rail: the historic offscreen-edge bug (xyflow #4516) is
              // fixed in our v12.10.2, so groups + edges are verified in real-browser
              // smoke rather than pre-guarded (a guard rail is added only if smoke
              // shows breakage). NOTE: this does not shrink the INITIAL mount (all
              // nodes render once); it helps pan / zoom after load (xyflow #3883).
              onlyRenderVisibleElements
              // Snap-to-grid (#1663): when the toolbar toggle is on, ReactFlow rounds
              // dragged node positions to SNAP_GRID (aligned to the visible background
              // dots). Read from the canvas store — single source mirroring the
              // minimap (#1548); the toggle was previously a dead local useState that
              // never reached the canvas.
              snapToGrid={snapToGrid}
              snapGrid={SNAP_GRID}
              // Viewer backstop (#1377): a read-only viewer or commenter must not move nodes or
              // draw edges. The real boundary is the collab server (a read-only
              // connection rejects their Yjs sync-update), but gating these
              // here prevents the UI from optimistically moving a node only to have
              // the server reject it and snap it back. elementsSelectable stays on
              // so viewers and commenters can still click a node to inspect it.
              nodesDraggable={!readOnly}
              // A reference pick owns ALL connect gestures (adversarial round-1
              // HIGH): live handles let two candidate hot-zone clicks arm xyflow
              // click-connect and silently write a candidate-to-candidate edge
              // mid-pick. Plain boolean store prop — safe to flip, unlike the
              // key-code props (see web-frontend-traps).
              nodesConnectable={!readOnly && pickForNodeId == null}
              // No node selection during a reference pick (user 2026-07-12 P2c):
              // clicking a candidate wires a reference (onNodeClick → addEdge), it
              // must not ALSO xyflow-select the node — a click on a type-incompatible
              // (dimmed) node still turned its border the selected violet, reading as
              // if the incompatible pick had taken. onNodeClick still fires with
              // selection off, so the pick + rejection-toast paths are untouched.
              // Off pick this stays the default (true) so viewers and commenters can click-inspect.
              elementsSelectable={pickForNodeId == null}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onNodeDragStart={onNodeDragStart}
              onNodeDrag={onNodeDrag}
              onNodeDragStop={onNodeDragStop}
              onDelete={onDelete}
              onBeforeDelete={onBeforeDelete}
              onConnect={onConnect}
              onConnectStart={onConnectDragStart}
              onConnectEnd={onConnectEnd}
              onClickConnectStart={onClickConnectStart}
              onClickConnectEnd={onClickConnectEnd}
              isValidConnection={isValidConnection}
              onPaneContextMenu={onPaneContextMenu}
              onNodeContextMenu={onNodeContextMenu}
              onNodeClick={onNodeClick}
              onPaneClick={onPaneClick}
              onSelectionContextMenu={onSelectionContextMenu}
              onEdgeContextMenu={onEdgeContextMenu}
              // The delete key is handled in the Backspace / Delete effect above,
              // where the region gate gets a say. `null` registers no listener in
              // the library at all.
              deleteKeyCode={null}
              proOptions={{ hideAttribution: true }}
              // Two ways in, one at a time: a Space whose camera this account has
              // aimed opens where they left it, and one they have not opens framing
              // what is on it, unless it opens while following. `fitView` wins
              // when both are given, so only one is.
              defaultViewport={storedViewport ?? undefined}
              fitView={storedViewport === null && !followingAtMount}
              // Clamp the open / fit-to-window auto-zoom to 10%–100% (#1547) so a
              // sparse space doesn't zoom in to the 800% global ceiling; the manual
              // zoom presets still use the full global range below.
              fitViewOptions={openingFit}
              onMove={noteCameraPlaced}
              onMoveStart={onFollowMoveStart}
              onMoveEnd={rememberViewport}
              // 10%–800%, over the library's own 0.5–2. The toolbar and the stored
              // camera are checked against these same two constants, so what the
              // wheel reaches, what the user may type, and what comes back from
              // storage all stop in the same place.
              minZoom={CANVAS_MIN_ZOOM}
              maxZoom={CANVAS_MAX_ZOOM}
              // Two knobs, two halves of one press: what may still be a click on
              // a node, and what is small enough not to write a position. See
              // NODE_DRAG_THRESHOLD — both defaults are against opening a note
              // (#1881 §8.7.3).
              nodeDragThreshold={NODE_DRAG_THRESHOLD}
              nodeClickDistance={NODE_DRAG_THRESHOLD}
              // Figma-like interaction: left-button drag marquee-selects (not
              // pans); two-finger trackpad scroll pans the canvas freely; pinch
              // zooms. With panOnScroll on, a plain wheel / two-finger scroll pans
              // and a ctrl-wheel / pinch zooms (zoomOnPinch, default) — ReactFlow
              // routes the two automatically, so zoomOnScroll stays at its default.
              // Drag-marquee is disabled during a reference pick (round-1
              // adversarial dead zone). The Shift marquee path stays ENABLED on
              // purpose: gating selectionKeyCode dynamically latches xyflow's
              // useKeyPress state when the flip happens mid-Shift-hold (round-3
              // adversarial — listeners detach without resetting keyPressed,
              // hijacking every drag afterwards). A Shift marquee mid-pick is
              // harmless instead: the machine holds, and the canvas-picking CSS
              // hides the NodesSelection rect so no dead zone forms.
              selectionOnDrag={pickForNodeId == null}
              panOnDrag={false}
              panOnScroll
              panOnScrollMode={PanOnScrollMode.Free}
              // Double-click on the empty canvas must NOT zoom (#4): an accidental
              // zoom-in on a misclick is jarring, and the gesture is reserved for a
              // future use. Zoom stays on the viewport-toolbar buttons /
              // Cmd- or Ctrl-wheel / pinch — ReactFlow's default zoomOnDoubleClick is true.
              zoomOnDoubleClick={false}
            >
              {/* Everyone else's pointer. Inside ReactFlow because it portals into
              the viewport, so pan and zoom carry it with the nodes. */}
              {dropLayer}
              <CanvasCursorLayer awareness={awareness} />
              {/* The expand frame reaches past its node, which the canvas
              unmounts while its own box is off screen; drawn here, over every
              node like the new-note box, it stays while any part is visible. */}
              <ViewportPortal>
                <div className='absolute top-0 inset-s-0' style={videoExpansion ? undefined : { zIndex: VIEWPORT_TOP_Z }}>
                  {videoExpansion
                    ? <CanvasVideoExpandBridge nodeId={videoHost} canonicalURL={videoSource} locked={videoNode?.data.locked === true} snapshot={videoRuntime.bindings.get(videoHost)}
                      presentationRef={videoExpansionRef} onNodeContextMenu={onNodeContextMenu} />
                    : <ExpandFrameOverlay onNodeContextMenu={onNodeContextMenu} />}
                </div>
              </ViewportPortal>
              <PendingStickies group={newStickies} zoom={rfZoom} openId={pendingSticky} onOpen={openPendingSticky} />
              {composerAt === null ? null : (
              // Portalled into the viewport, so the box stays over the spot that
              // was clicked through any pan or zoom. The node itself does not
              // exist yet — Enter is what creates it (§8.6).
                <ViewportPortal>
                  {/* `pointer-events-auto` because the viewport does not have it:
                  ReactFlow sets `pointer-events: none` on
                  `.react-flow__viewport` and hands it back per node, so a
                  portal into it inherits the none. Measured on a board without
                  this: `elementFromPoint` over the middle of the box returned
                  the pane, and one click inside — to place the caret, or to
                  select what had been typed — reached the pane instead and
                  threw the words away. */}
                  <div
                    className='pointer-events-auto absolute top-0 inset-s-0'
                    data-testid='annotation-composer-layer'
                    // Counter-scaled so the box being typed into is the size of
                    // the sticky it becomes (§8.7.4). Without it, somebody writing
                    // at 50% zoom types into a half-size box and watches their
                    // words double in size the moment they press Enter. A
                    // transform is the right tool here and the wrong one on the
                    // pin: nothing measures this box, and xyflow measures that one.
                    style={{
                      transform: `translate(${composerAt.x}px, ${composerAt.y}px) scale(${1 / rfZoom})`,
                      transformOrigin: 'top left',
                      zIndex: VIEWPORT_TOP_Z,
                    }}
                  >
                    <DirectionRegion dir='interface'>
                      <AnnotationComposer
                        onCommit={(content) => createAnnotationAt(composerAt, content)}
                        onClose={closeComposer}
                      />
                    </DirectionRegion>
                  </div>
                </ViewportPortal>
              )}
              <Background
                variant={BackgroundVariant.Dots}
                gap={DOT_GAP_PX}
                size={DOT_SIZE_PX}
                color='var(--color-canvas-grid)'
              />
              {/* Bird's-eye minimap (#1548) — toolbar-toggled via the canvas
              store; safe for read-only viewers (viewport navigation only). */}
              {minimapVisible ? <CanvasMiniMap /> : null}
              {/* The clicked node's tools, above it (inner#2253). */}
              <InterfaceToolbar
                nodeId={toolsBarNodeId ?? undefined}
                // Hidden while a tool panel is open on the node: the tool's own
                // layer can reach past the node (the expand frame's handles), and
                // a bar floating over it takes the presses meant for it, as the
                // selection toolbar would over a pick.
                isVisible={
                  toolsOnSelect &&
                toolsBarTools.length > 0 &&
                !readOnly &&
                pickForNodeId == null &&
                !(panelKind === 'miniTool' && panelHostId === toolsBarNodeId)
                }
                position={Position.Top}
                offset={SELECTION_TOOLBAR_OFFSET_PX}
              >
                <NodeToolsBar tools={toolsBarTools} onPick={openToolFromBar} />
              </InterfaceToolbar>
              {/* Floating selection toolbar: arrange, download and insert into
              Document for a Group or a multi-selection (inner#2226), plus group
              a fresh selection or ungroup a selected group (mirrors the
              Cmd/Ctrl+G shortcuts). */}
              <InterfaceToolbar
                nodeId={selectedIds}
                // Hidden during a reference pick (adversarial round-1): floating
                // chrome over the pick surface swallows candidate clicks and its
                // group/ungroup actions mutate mid-session — same concealment
                // rule as the left menu / viewport toolbar (item 13).
                isVisible={
                  (groupOffer.kind !== 'none' || selectionToolbar.actions) &&
              !readOnly &&
              pickForNodeId == null &&
              !marqueeDragging
                }
                position={Position.Top}
                offset={SELECTION_TOOLBAR_OFFSET_PX}
              >
                <GroupSelectionToolbar
                  offer={groupOffer.kind}
                  onGroup={groupSelection}
                  onUngroup={ungroupSelection}
                  bgOpen={bgMenuOpen}
                  onBgOpenChange={setBgMenuOpen}
                  bgValue={selectedGroupBg}
                  onPickBg={pickGroupBackground}
                  actions={selectionToolbar.actions}
                  onArrange={arrangeSelection}
                  onDownload={downloadSelection}
                  downloading={downloading}
                  documents={insertTargets}
                  onInsert={insertSelection}
                />
              </InterfaceToolbar>
              {/* Selection plus (inner#2216): right of a multi-selection or a
              selected group; picking a type builds it wired from the selection. */}
              <InterfaceToolbar
                nodeId={selectionAddAnchors}
                isVisible={selectionAddVisible}
                position={Position.Right}
                align='center'
                offset={SELECTION_ADD_OFFSET_PX}
              >
                <SelectionAddButton
                  sourceKinds={selectionAddSourceKinds}
                  open={selectionAddOpen}
                  onOpenChange={setSelectionAddMenuOpen}
                  onPick={onSelectionAddPick}
                  onAddToAgent={addSelectionToAgent}
                  addToAgentDisabled={chatNavigating}
                />
              </InterfaceToolbar>
              {selectionAddOpen ? (
                <SelectionAddPreview
                  anchorIds={selectionAddAnchors}
                  sourceIds={selectionAddSources}
                />
              ) : null}
              {/* Generate panel: floats below its node via NodeToolbar (no viewport
              change on open); shows nothing until a node's panel is opened. */}
              <GeneratePanelContainer
                nodes={nodes}
                edges={edges}
                projectId={projectId}
                spaceId={spaceId}
                getLastWriteWasLocal={getLastWriteWasLocal}
                placeTemplate={placeTemplate}
              />
              {/* Video Generate panel: its own panel kind, so only one of the two
              is ever open on a node — a video node opens this one. */}
              <VideoGeneratePanelContainer
                nodes={nodes}
                edges={edges}
                projectId={projectId}
                spaceId={spaceId}
                getLastWriteWasLocal={getLastWriteWasLocal}
                placeTemplate={placeTemplate}
              />
              {/* Audio Generate panel: its own panel kind, opened by an audio
              node. It takes `getLastWriteWasLocal` for the same reason the
              video panel does — voice cloning collects a slot pick (#1960
              PR2), and a mode switch that ends a running pick has to say
              whether it was this user's switch or a collaborator's. */}
              <AudioGeneratePanelContainer
                nodes={nodes}
                edges={edges}
                projectId={projectId}
                spaceId={spaceId}
                getLastWriteWasLocal={getLastWriteWasLocal}
                placeTemplate={placeTemplate}
              />
              {/* A mini-tool's parameter panel: the same slot under the node,
              so it and the Generate panels never show together. */}
              <MiniToolPanelContainer
                nodes={nodes}
                getLastWriteWasLocal={getLastWriteWasLocal}
                onRun={runMiniTool}
                onRunVideo={runVideoMiniTool}
                videoPresentation={videoRuntime.presentations}
                videoBindings={videoRuntime.bindings}
                audioBindings={audioRuntime.bindings}
              />
              {/* The transcribe panel (inner#856), in the same slot. */}
              <TranscribePanelContainer nodes={nodes} onRun={runTranscribe} />
              {/* The understand panel (inner#2234), in the same slot. */}
              <UnderstandPanelContainer nodes={nodes} onRun={runUnderstand} />
              {/* The record panel (inner#1697), in the same slot. */}
              <RecordPanelContainer nodes={nodes} />
              {/* An expanded annotation: the fifth panel in that same host +
              lifecycle, floating beside its pin. */}
              <AnnotationPanelContainer nodes={nodes} deletedByPeer={deletedByPeer} />
              {fullscreenTextNode ? (
                <TextNodeFullscreen
                  nodeId={fullscreenTextNode.id}
                  name={fullscreenTextNode.name}
                  exists={fullscreenTextNode.exists}
                  locked={fullscreenTextNode.locked}
                />
              ) : null}
              {/* Reset-empty-image panel: shares the host + lifecycle with Generate
              (panelHostId + panelKind), mutually exclusive, floats below its
              node via NodeToolbar. */}
              <EmptyImagePanelContainer
                nodes={nodes}
                onReset={resetNodeToEmptyImage}
              />
              <PosePanelContainer nodes={nodes} onCreate={createPoseImage} />
              {/* Node-history panel: shares the host + lifecycle with Generate /
              reset (panelHostId + panelKind), mutually exclusive, floats below
              its node via NodeToolbar. */}
              <NodeHistoryPanelContainer
                nodes={nodes}
                projectId={projectId}
                spaceId={spaceId}
                onRestore={restoreNodeContent}
              />
              {/* Node task list: the fourth panel in that same host + lifecycle,
              anchored to the node's right beside its counts column. */}
              <NodeTaskPanelContainer
                nodes={nodes}
                projectId={projectId}
                spaceId={spaceId}
                readOnly={readOnly}
                onRetry={retryNodeUpload}
              />
            </ReactFlow>
          </DirectionRegion>
          {pickForNodeId ? (
            <div
              data-testid='reference-pick-banner'
              // Neutral card chrome (user 2026-07-14, reversing the 2026-07-11
              // item-11 violet tint): the banner reads better in the original
              // black/white/grey; the violet pick GLOW on candidate nodes stays
              // the mode indicator.
              // z-20 and HIT-OPAQUE (round-10, reversing round-9's
              // pointer-events-none): a visually solid card must never let a
              // click mutate hidden content beneath it (reference picks
              // silently wired edges through the banner body).
              className='absolute left-1/2 top-4 z-20 flex -translate-x-1/2 items-center gap-3 rounded-md border border-border bg-card px-4 py-2 text-sm text-foreground shadow-md'
            >
              <span>
                {t(
                  pickSession
                    ? pickSessionUi(pickSession, miniToolDraft?.toolId).banner
                    : 'canvas.generatePanel.selectFromCanvas',
                )}
              </span>
              <Button
                variant={null}
                size={null}
                type='button'
                data-testid='reference-pick-locate'
                aria-label={t('canvas.generatePanel.locateSource')}
                onClick={onLocateSource}
                className='flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground'
              >
                <LocateFixed className='h-4 w-4' aria-hidden='true' />
              </Button>
              <Button
                variant={null}
                size={null}
                type='button'
                data-testid='reference-pick-exit'
                onClick={onExitPick}
                className='rounded-sm px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground'
              >
                {t('canvas.generatePanel.exitSelect')}
              </Button>
            </div>
          ) : null}
          {flowNodes.length === 0 ? (
            <div
              data-testid='canvas-empty'
              className='pointer-events-none absolute inset-0 flex items-center justify-center text-center text-sm leading-relaxed text-muted-foreground'
            >
              <div className='max-w-[360px] rounded-sm border border-dashed border-border bg-card px-6 py-4'>
                <strong className='block text-foreground'>
                  {t('canvas.emptyState.title')}
                </strong>
                <span className='text-xs text-muted-foreground'>
                  {t('canvas.emptyState.hint')}
                </span>
              </div>
            </div>
          ) : null}
          <CanvasContextMenu
            open={contextMenu.open}
            x={contextMenu.x}
            y={contextMenu.y}
            onOpenChange={onContextMenuOpenChange}
            onPick={onContextMenuPick}
            onPaste={pasteAtCursor}
          />
          <ConnectCreateMenu
            open={connectCreate.open}
            x={connectCreate.x}
            y={connectCreate.y}
            sourceKind={connectCreate.sourceKind}
            onOpenChange={onConnectCreateOpenChange}
            onPick={onConnectCreatePick}
          />
          <NodeContextMenu
            open={nodeMenu.open}
            x={nodeMenu.x}
            y={nodeMenu.y}
            locked={nodeMenu.locked}
            target={nodeMenu.isGroup ? 'group' : 'node'}
            onOpenChange={onNodeMenuOpenChange}
            onToggleLock={onToggleNodeLock}
            onAddToAgent={addNodeToAgent}
            addToAgentDisabled={chatNavigating}
            readOnly={readOnly}
            onAnnotate={!nodeMenu.isGroup && isMediaAnnotationNodeType(nodeMenu.type) ? openAnnotations : undefined}
            panoramaOffered={nodeMenu.type === 'image'}
            onViewPanorama={menuPanorama === null ? undefined : viewPanorama}
            // Upload fills / replaces the node's content (node-only; its presence
            // also gates the Generate / Upload / Tools block). A viewer's or commenter's menu
            // holds the panorama viewer and Annotations alone (`readOnly`), and activateNodeUpload
            // no-ops for read-only / pickerless modalities.
            // A sticky holds words, not a file: it is absent from
            // `UPLOAD_ACCEPT`, so the picker never opens and the press answers
            // with nothing at all.
            onUpload={
              nodeMenu.isGroup || nodeMenu.isAnnotation
                ? undefined
                : uploadNodeFromMenu
            }
            // Generate opens on any editable node of a modality that generates
            // (`canGenerate`), the AIGC "generate into
            // self" flow. Which PANEL opens is the opener's decision, not this
            // one's: the store maps the node's modality to a panel kind.
            // INCLUDING a locked or handling node, so the user can open the panel
            // to view / edit the prompt (bug 2). The panel is a read surface for
            // the recipe; EXECUTE is what the gate stops — the arrow stays
            // clickable and `onExecute` answers with a toast saying why, rather
            // than greying out with no explanation. Groups / non-generating
            // modalities / read-only get no handler, and the item is left off.
            onGenerate={(() => {
              const genNode = nodes.find((n) => n.id === nodeMenu.nodeId);
              // Held in a const so the narrowing survives into the closure below,
              // which needs the modality to pick which Generate panel opens
              // (#1896) — image and video have separate panels.
              const genType = genNode?.type;
              return !nodeMenu.isGroup &&
              !readOnly &&
              genType !== undefined &&
              canGenerate(genType)
                ? () => {
                // Open + assert in one gesture: the machine's fresh-binding
                // assert covers id CHANGES, but a same-host reopen (store id
                // unchanged, e.g. re-choosing Generate with the panel already
                // open after Cmd-adding a co-selection) is invisible to it —
                // the action layer asserts unconditionally; both writes are
                // idempotent.
                  openOn(nodeMenu.nodeId, () => openGeneratePanel(nodeMenu.nodeId, genType));
                }
                : undefined;
            })()}
            // Reset-to-empty-image opens the blank-image panel for editable image
            // nodes only (#1623); groups / non-image / read-only get no item.
            onResetImage={(() => {
              const imgNode = nodes.find((n) => n.id === nodeMenu.nodeId);
              return !nodeMenu.isGroup && !readOnly && imgNode?.type === 'image'
                ? resetImageFromMenu
                : undefined;
            })()}
            onPose={
              !readOnly && nodes.some((n) => n.id === nodeMenu.nodeId && n.type === 'image') ? poseFromMenu : undefined
            }
            onOpenHistory={menuHasHistory ? openHistoryFromMenu : undefined}
            // Replace takes its old content back from the history, so it is
            // offered on exactly the nodes History is (inner#2329 design 7.4).
            onReplace={menuHasHistory ? replaceFromMenu : undefined}
            onRecord={!readOnly && nodeMenu.type === 'audio' ? recordFromMenu : undefined}
            // Snapshot is on a text node's menu and nowhere else: every other
            // modality's content is an asset that already has a row of its own.
            // It is there even with nothing to keep, disabled — a user looking
            // for it finds it where it always is, greyed out.
            snapshotOffered={!readOnly && nodeMenu.isText}
            onSnapshot={menuHasWords ? snapshotFromMenu : undefined}
            // Whether this node holds an asset at all, which Download,
            // Understand and Tools each act on. A text node holds words, so it
            // gets none of the three (user 2026-09-20).
            assetActionsOffered={!nodeMenu.isText}
            // Download is offered exactly when the node's body is showing an
            // asset (user 2026-09-18). `downloadableAsset` is that judgement:
            // it says which three modalities carry one and whether the node
            // holds one.
            onDownload={menuDownloadUrl === null ? undefined : downloadFromMenu}
            // The same answer Download reads: both act on the asset the node's
            // body is showing, and a node showing none disables both.
            onUnderstand={
              menuDownloadUrl === null ? undefined : understandFromMenu
            }
            onOpenSourceAnimation={menuSourceAnimation === null ? undefined : openSourceAnimationFromMenu}
            // Transcribe hears speech, which only audio and video carry; it
            // greys on the same answer the two above read.
            transcribeOffered={nodeMenu.type === 'audio' || nodeMenu.type === 'video'}
            onTranscribe={menuDownloadUrl === null ? undefined : transcribeFromMenu}
            framesOffered={nodeMenu.type === 'video'}
            framesPending={menuPresentation === null}
            onFrame={menuVideoURL === null ? undefined : frameFromMenu}
            toolsOffered={miniToolsFor(nodeMenu.type).length > 0}
            tools={menuTools}
            onTool={openToolFromMenu}
            // Rename is frozen on a locked node / group (the name is on-canvas
            // content); hide it rather than offer a silent no-op. A sticky has
            // no name header to rename into (`node-name-header.test.tsx` pins
            // that it renders none), so the item would have nowhere to land.
            onRename={nodeMenu.isAnnotation ? undefined : onNodeMenuRename}
            onDelete={deleteNodeFromMenu}
            // Copy / duplicate work for a node OR a group (R2-D): a group copies /
            // duplicates with its members (capture / clone are Group-aware).
            // Both read `CreatableNodeType` to decide what they may carry
            // (`node-clipboard.ts`), and a sticky is deliberately not one — the
            // comment tool is its only birth (#1881 A21), so both would return
            // at their empty guards having written and cloned nothing.
            onCopy={nodeMenu.isAnnotation ? undefined : onNodeMenuCopy}
            onDuplicate={nodeMenu.isAnnotation ? undefined : onNodeMenuDuplicate}
            // Ungroup releases a group's members; a locked group is frozen.
            onUngroup={onNodeMenuUngroup}
          />
          <SelectionContextMenu
            open={selectionMenu.open}
            x={selectionMenu.x}
            y={selectionMenu.y}
            onOpenChange={onSelectionMenuOpenChange}
            // Group is offered only for an all-loose 2+ selection (same rule as
            // the floating toolbar + Cmd/Ctrl+G).
            onGroup={groupOffer.kind === 'group' ? groupSelection : undefined}
            join={joinOffer === 'video' || joinOffer === 'audio' ? joinOffer : undefined}
            onJoin={joinSelection}
            onCopy={copySelection}
            onDuplicate={duplicateSelection}
            onDelete={deleteSelection}
            onAddToAgent={addSelectionToAgent}
            addToAgentDisabled={chatNavigating}
          />
          <EdgeContextMenu
            open={edgeMenu.open}
            x={edgeMenu.x}
            y={edgeMenu.y}
            onOpenChange={onEdgeMenuOpenChange}
            onDelete={deleteEdgeFromMenu}
          />
          {annotatingNode !== undefined ? (
            <MediaAnnotationDialog
              projectId={projectId}
              spaceId={spaceId}
              node={annotatingNode}
              myRole={myRole}
              viewerId={viewerId}
              readOnly={readOnly}
              initialThreadId={annotatingThreadId}
              onClose={closeAnnotations}
            />
          ) : null}
          {panorama !== null ? (
            <PanoramaViewer src={panorama.src} name={panorama.name} canSave={!readOnly} onSave={savePanorama} onClose={closePanorama} />
          ) : null}
        </div>
      </PeerActivityContext.Provider>
    </CanvasActionsContext.Provider>
  );
}

/**
 * Where a template picked in a panel is aimed. Unused while the panel's node
 * is on the canvas: the template lines up on the nodes already there.
 */
const TEMPLATE_AIM = { x: 0, y: 0 };

/** How many frames placing nodes waits for them and their panel to be laid out before framing them. */
const PLACED_SHOW_FRAMES = 30;

/**
 * Canvas space body. Wraps `CanvasSpaceInner` in a
 * `ReactFlowProvider` so the canvas and any future chrome (viewport
 * toolbar zoom controls) share one ReactFlow store.
 * @param props - Space body props supplied by the project space outlet.
 * @returns The provider-wrapped canvas surface.
 */
export function CanvasSpace(props: SpaceBodyProps): React.JSX.Element {
  // Warm the model catalog now (#1966). The Generate panel refuses to render
  // until it has one, so without this the first Generate of a session pays for
  // the round trip with a blank patch of screen.
  usePrefetchModelCatalog();
  // Resolved once, here, and handed to every collaborative editor on the board
  // — the text nodes and the generation prompt — so there is a single answer
  // to "whose caret is this", instead of one per editor that could drift
  // apart. Read from the connection the Space's tab holds (`OpenSpace`): this
  // body is hidden rather than unmounted on a tab switch, and a subscription
  // of its own would start over unsynced on the way back.
  const { provider: caretProvider, synced } = useSpaceConnection();
  const canvas = React.useMemo<CanvasContextValue>(
    () => ({
      projectId: props.projectId,
      spaceId: props.spaceId,
      readOnly: props.readOnly ?? false,
      myRole: props.myRole ?? 'viewer',
      caretProvider,
      synced,
    }),
    [
      props.projectId,
      props.spaceId,
      props.readOnly,
      props.myRole,
      caretProvider,
      synced,
    ],
  );
  // One request for every name on the board, rather than one per sticky: each
  // sticky names its own author and its repliers, so a sticky asking for its
  // own people is a different id list, a different cache entry and a different
  // request. Read off the graph mirror, which culling never empties, so a
  // sticky panned off screen is still named when it comes back.
  //
  // By content, not by the buffer's identity: that array is replaced on every
  // node change, drag frames included (`applyNodeChanges` returns a new one),
  // and this is the outer shell. The store exists so consumers subscribe to
  // what they read rather than re-running an O(N) derivation on every change
  // (`stores/canvas-graph.ts`), and an author list changes only when the
  // document does.
  const namedOnTheBoard = useStoreOf(
    canvasGraphs.of(props.spaceId),
    useShallow((st) => everyAnnotationAuthor(st.flowNodes)),
  );
  const annotationNames = useUserProfiles(namedOnTheBoard);
  return (
    <CanvasContext.Provider value={canvas}>
      <AnnotationNamesContext.Provider value={annotationNames}>
        <ReactFlowProvider>
          <CanvasSpaceInner {...props} synced={synced} />
        </ReactFlowProvider>
      </AnnotationNamesContext.Provider>
    </CanvasContext.Provider>
  );
}
