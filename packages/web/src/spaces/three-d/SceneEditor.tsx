// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { Lock } from 'lucide-react';

import { getLocale, isSceneCamera, isSceneLight, isSceneModelFile, nextDirectorNumber, SCENE_LIGHT_COLOR_DEFAULT, SCENE_LIGHT_INTENSITY, SCENE_LOOK_MAX_PARTS, SCENE_POSE_MAX_KEYS, type SceneLightType, type SceneObject, type ViewfinderRatio, canEditContent } from '@breatic/shared';
import { DirectionRegion, useInterfaceDirection } from '@web/components/DirectionRegion';
import { Button } from '@web/components/ui/button';
import type { SpaceTask } from '@web/data/api/scene';
import { useSceneControls } from '@web/data/api/use-scene-controls';
import { docName } from '@web/data/yjs/manager';
import { isOlderSceneFormat, isSceneSizeRefusal, type SceneEnvironmentValues } from '@web/data/yjs/scene-document';
import type { ScenePeer, SceneSession, SceneSessionSnapshot } from '@web/data/yjs/scene-session';
import type { SocketState } from '@web/data/yjs/use-socket';
import { useTranslation } from '@web/i18n/use-translation';
import { useEditRightLost } from '@web/lib/edit-right';
import { lazyPart } from '@web/lib/lazy-part';
import { readSceneView, writeSceneView } from '@web/lib/scene-view-storage';
import { toast } from '@web/lib/toast';
import { cn } from '@web/lib/utils';
import type { SpaceBodyProps } from '@web/spaces';
import { useExclusiveOverlay } from '@web/features/exclusive-overlay/use-exclusive-overlay';
import { SceneCreationMenu } from '@web/spaces/three-d/SceneCreationMenu';
import { fillFromTask } from '@web/spaces/three-d/scene-generation';
import { useSceneProposals } from '@web/stores/scene-proposals';
import { useConversationRuntime } from '@web/stores/conversation-runtime';
import { stopFollowing, useFollowStore } from '@web/stores/follow';
import { useProjectSpaceList } from '@web/data/yjs/project-meta';
import { SceneViewfinder, sceneViewfinderSafeArea } from '@web/spaces/three-d/SceneViewfinder';
import { SceneDirectorFields } from '@web/spaces/three-d/SceneDirectorFields';
import { LIGHT_LABEL, SceneDirectorPanel } from '@web/spaces/three-d/SceneDirectorPanel';
import { clampFreeRatio, largestFrame } from '@web/spaces/three-d/viewfinder/viewfinder-geometry';
import { cameraFrameRatio, viewfinderRatioValue } from '@web/spaces/three-d/viewfinder/viewfinder-ratio';
import type { LightsPlan } from '@web/spaces/three-d/viewport/director-lights';
import { INITIAL_VIEWFINDER, cameraViewOf, viewfinderReducer, type ViewfinderAction } from '@web/spaces/three-d/viewfinder/viewfinder-state';
import { SceneField, type SceneFieldDraft } from '@web/spaces/three-d/SceneField';
import { SceneIconButton } from '@web/spaces/three-d/SceneIconButton';
import { SceneObjectList } from '@web/spaces/three-d/SceneObjectList';
import { SceneRightPanel } from '@web/spaces/three-d/SceneRightPanel';
import { SceneViewportToolbar, type ScenePanel } from '@web/spaces/three-d/SceneViewportToolbar';
import { useSpaceTasks } from '@web/spaces/three-d/use-space-tasks';
import { SceneObjectToolbar } from '@web/spaces/three-d/SceneObjectToolbar';
import type { SceneCameraView, SceneFrameCapture, SceneModelAcquire, SceneModelState, ScenePilotControl, SceneSkeletonState, SceneTransformMode, SceneView, SceneViewportProps } from '@web/spaces/three-d/viewport/scene-viewport-props';
import type { SceneLookPictures, SceneLookReport } from '@web/spaces/three-d/viewport/scene-look-runtime';
import { pageLookPictureAccess } from '@web/spaces/three-d/look-picture-size';
import { SceneLookPanel } from '@web/spaces/three-d/SceneLookPanel';
import { getModelImportController } from '@web/spaces/three-d/model-import-controller';
import type { ModelImportController, PreparedModel } from '@web/spaces/three-d/model-import-controller';
import type { ModelSource } from '@web/spaces/three-d/model-source';
import { budgetText, importErrorKey } from '@web/spaces/three-d/model-import-error-text';
import { pageSceneUploads } from '@web/spaces/three-d/scene-uploads';
import { SceneInspectorUnavailable, SceneModelImportUnavailable } from '@web/spaces/three-d/scene-parts-unavailable';
import { SceneTaskList } from '@web/spaces/three-d/SceneTaskList';
import { ModelImportError } from '@web/spaces/three-d/model-import-errors';

// The gap between the object toolbar and the controls, stacked (mb-2) or in one row (ms-2), and below the failed-model
// notice.
const STACK_GAP = 8;
// The minimap's distance above the stage bottom: the bottom controls, 10 + 42, and a 9px gap.
const MAP_BOTTOM = 61;
const MAP_HEIGHT = 142;

const SceneViewport = React.lazy(() => import('@web/spaces/three-d/viewport/SceneViewport'));
const SceneInspector = lazyPart('scene-inspector', async () => ({ default: (await import('@web/spaces/three-d/SceneInspector')).SceneInspector }), SceneInspectorUnavailable);
const SceneModelImportHost = lazyPart('scene-import-dialog', () => import('@web/spaces/three-d/SceneModelImportHost'), SceneModelImportUnavailable);


const lockIcon = <Lock className='size-4' />;
/** The frame a camera saved from the plain view gets (inner#1694 design 3.5). */
const SAVED_CAMERA_FRAME: ViewfinderRatio = '16:9';
const stageStyle = { '--color-background': 'var(--color-canvas)' } as React.CSSProperties;

export interface SceneEditorProps extends SpaceBodyProps {
  userId: string;
  session: SceneSession;
  snapshot: SceneSessionSnapshot;
  connection: Pick<SocketState, 'status' | 'synced'>;
  namedPeers: readonly (ScenePeer & { name: string })[];
  readObjects: () => readonly SceneObject[];
  ownsKeyboard: (target: EventTarget | null) => boolean;
  UnlockIcon: React.ComponentType<{ className?: string }>;
}

/**
 * Render the approved object list, shared scene and property inspector against real services.
 * @param root0 - Scene identity and document bindings supplied by the Space host.
 * @param root0.projectId - Project whose scene is being edited.
 * @param root0.spaceId - Space that owns the current scene.
 * @param root0.myRole - The member's project role, which gates the rail's create entries.
 * @param root0.archived - Whether the project is archived, which the rail's read-only warning names.
 * @param root0.userId - Signed-in account owning this personal view.
 * @param root0.session - Document-scoped editing owner.
 * @param root0.snapshot - Current shared content and local selection projection.
 * @param root0.connection - The open tab's connection status.
 * @param root0.namedPeers - Validated collaborator hints with resolved display names.
 * @param root0.readObjects - Reader of the latest committed object values.
 * @param root0.ownsKeyboard - Shared keyboard and editable-target ownership check.
 * @param root0.UnlockIcon - The host's existing unlocked-state icon.
 * @returns The object list, shared scene, inspector and error feedback.
 */
const SceneEditor = React.memo(function SceneEditor({ projectId, spaceId, myRole, archived, userId, session, snapshot, connection,
  namedPeers, readObjects, ownsKeyboard, UnlockIcon }: SceneEditorProps): React.JSX.Element {
  const t = useTranslation();
  const rtl = useInterfaceDirection() === 'rtl';
  const figureName = t('spaces.threeD.figure');
  const boxName = t('spaces.threeD.box');
  const loadingText = t('spaces.threeD.loading');
  const placeFailedText = t('spaces.threeD.taskList.placeFailed');
  const lockText = t('spaces.threeD.lock');
  const unlockText = t('spaces.threeD.unlock');
  const pictureAccess = pageLookPictureAccess();
  const controls = useSceneControls(projectId, userId);
  const [mode, setMode] = React.useState<SceneTransformMode>('translate');
  const [focusRevision, setFocusRevision] = React.useState(0);
  const [modelRetryRevision, setModelRetryRevision] = React.useState(0);
  const [rendererRevision, setRendererRevision] = React.useState(0);
  const [rendererFailed, setRendererFailed] = React.useState(false);
  // The main area and every monitor card show the same failure.
  const viewFailed = controls.isError || rendererFailed;
  const [modelStates, setModelStates] = React.useState<ReadonlyMap<string, SceneModelState>>(new Map());
  const [modelErrors, setModelErrors] = React.useState<ReadonlyMap<string, Error>>(new Map());
  const [fieldDrafts, setFieldDrafts] = React.useState<ReadonlyMap<string, SceneFieldDraft>>(new Map());
  const [skeletonStates, setSkeletonStates] = React.useState<ReadonlyMap<string, SceneSkeletonState>>(new Map());
  // Each loaded model's parts, how each object's part pictures stand, and the selected object's selected part (inner#1693).
  const [lookReports, setLookReports] = React.useState<ReadonlyMap<string, SceneLookReport | 'loading' | 'failed'>>(new Map());
  const [lookPictures, setLookPictures] = React.useState<ReadonlyMap<string, SceneLookPictures>>(new Map());
  const [selectedPart, setSelectedPart] = React.useState<string | null>(null);
  const onLookReport = React.useCallback((id: string, report: SceneLookReport | 'loading' | 'failed'): void => {
    setLookReports((previous) => previous.get(id) === report ? previous : new Map(previous).set(id, report));
  }, []);
  const onLookPictures = React.useCallback((id: string, pictures: SceneLookPictures | null): void => {
    setLookPictures((previous) => {
      const current = previous.get(id);
      if (pictures === null ? current === undefined : current !== undefined && current.retry === pictures.retry && current.over === pictures.over
        && current.shown.join() === pictures.shown.join()) return previous;
      const next = new Map(previous);
      if (pictures === null) next.delete(id);
      else next.set(id, pictures);
      return next;
    });
  }, []);
  const [jointMode, setJointMode] = React.useState(false);
  const [selectedJoint, setSelectedJoint] = React.useState<string | null>(null);
  const [viewfinder, dispatchViewfinder] = React.useReducer(viewfinderReducer, INITIAL_VIEWFINDER);
  const framing = viewfinder.phase !== 'off';
  // From Capture until Reframe or close the frame holds the still, so the view is locked and the object toolbar is put away.
  const shotTaken = framing && viewfinder.phase !== 'framing';
  const viewfinderPhase = React.useRef(viewfinder.phase);
  viewfinderPhase.current = viewfinder.phase;
  const [frameCapture, setFrameCapture] = React.useState<SceneFrameCapture | null>(null);
  /** Hold the viewport's capture while it lives. */
  const onCapture = React.useCallback((capture: SceneFrameCapture | null): void => setFrameCapture(() => capture), []);
  const projectSpaces = useProjectSpaceList(projectId);
  const spaceName = projectSpaces.find((space) => space.id === spaceId)?.name ?? '';
  const chatSwitching = useConversationRuntime((s) => s.navigatingByProject[projectId] === true);
  /**
   * Turn joint mode on or off; either way no joint is selected yet.
   * @param next - The requested joint mode.
   * @throws {never} Never.
   */
  const changeJointMode = React.useCallback((next: boolean): void => { setJointMode(next); setSelectedJoint(null); }, []);
  /** Leave joint mode (design 5.2): any selection, lock, permission, panel or transform-tool change. */
  const leaveJointMode = React.useCallback((): void => changeJointMode(false), [changeJointMode]);
  /** Remember what the viewport found in a loaded model's skeleton. */
  const onSkeletonState = React.useCallback((id: string, state: SceneSkeletonState): void => {
    setSkeletonStates((previous) => previous.get(id) === state ? previous : new Map(previous).set(id, state));
  }, []);
  /**
   * Retain temporary field input for this Activity's lifetime, outside its floating panel.
   * @throws {never} Never.
   */
  const onFieldDraftChange = React.useCallback((key: string, draft: SceneFieldDraft | undefined): void => {
    setFieldDrafts((previous) => {
      const next = new Map(previous);
      if (draft) next.set(key, draft);
      else next.delete(key);
      return next;
    });
  }, []);
  const pendingFocusIds = React.useRef(new Set<string>());
  /** Placed objects whose model this editor still holds, until the viewport holds them too. */
  const placements = React.useRef(new Map<string,() => void>());
  const reportedCommandError = React.useRef<SceneSessionSnapshot['commandError']>(null);
  const [initialView] = React.useState<SceneView>(() => {
    const stored = readSceneView(userId, projectId, spaceId);
    return stored ? { position: [...stored.position], target: [...stored.target] }
      : { position: [5, 4, 7], target: [0, 1, 0] };
  });
  const view = React.useRef<SceneView>(initialView);
  const selected = snapshot.objects.filter((object) => snapshot.selectedIds.includes(object.id));
  const mutable = snapshot.canEdit && selected.length > 0 && selected.every((object) => !object.locked);
  const allSelectedLocked = selected.length > 0 && selected.every((object) => object.locked);
  // Cameras and lights keep a unit scale and a point light has no direction (design 3.3).
  const canScale = selected.every((object) => isSceneModelFile(object.model));
  const canRotate = selected.every((object) => !(isSceneLight(object) && object.model.type === 'point'));
  React.useEffect(() => {
    if ((mode === 'scale' && !canScale) || (mode === 'rotate' && !canRotate)) setMode('translate');
  }, [mode, canScale, canRotate]);
  // Cameras and lights load no model file, so only models count as loading or failed (design 5).
  const models = snapshot.objects.filter((object) => isSceneModelFile(object.model));
  const failedModels = models.some((object) => modelStates.get(object.id) === 'failed');
  const modelsLoading = models.some((object) => {
    const state = modelStates.get(object.id);
    return state === undefined || state === 'loading';
  });
  const director = controls.data?.director;
  const lookCamera = React.useMemo(() => {
    const source = viewfinder.source;
    const found = source.kind === 'camera' ? snapshot.objects.find((object) => object.id === source.id) : undefined;
    return found && isSceneCamera(found) ? found : null;
  }, [viewfinder.source, snapshot.objects]);
  const nextCameraView = cameraViewOf(viewfinder, lookCamera, snapshot.canEdit);
  const cameraViewKey = JSON.stringify(nextCameraView);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the key holds every field; the value stays the same object while it is unchanged
  const cameraView = React.useMemo<SceneCameraView | null>(() => nextCameraView, [cameraViewKey]);
  const cameraViewRef = React.useRef(cameraView);
  cameraViewRef.current = cameraView;
  const viewFrame = cameraView === null ? null : viewfinder.frame;
  const [ambientDraft, setAmbientDraft] = React.useState<Partial<SceneEnvironmentValues> | null>(null);
  const environment = React.useMemo(() => (ambientDraft ? { ...snapshot.environment, ...ambientDraft } : snapshot.environment), [ambientDraft, snapshot.environment]);
  const ambientDraftRef = React.useRef(ambientDraft);
  // The ambient light has no session gesture: this flag is its press, opened only with edit access, and once Escape,
  // an undo or a loss of focus or edit access ends its drag, the press's later changes are ignored (design 3.8, 6.2).
  const ambientHeld = React.useRef(false);
  const [lightPlan, setLightPlan] = React.useState<LightsPlan | null>(null);
  const [monitors, setMonitors] = React.useState<ReadonlyMap<string, HTMLCanvasElement>>(new Map());
  const pilotControl = React.useRef<ScenePilotControl | null>(null);
  /**
   * End an ambient press without writing it; its later changes are ignored until the next press starts.
   * @returns Whether its drag was still open: a release then writes it, and an Escape stops there.
   */
  const dropAmbient = React.useCallback((): boolean => {
    const open = ambientHeld.current;
    ambientHeld.current = false;
    ambientDraftRef.current = null;
    setAmbientDraft(null);
    return open;
  }, []);
  // Counts ambient presses, so a control can end the press it opened and leave a later one alone.
  const ambientPresses = React.useRef(0);
  /**
   * Start an ambient press from the stored values, whatever an earlier press left (its release may have come outside
   * the browser).
   * @returns The press.
   * @throws {never} Never.
   */
  const beginAmbient = React.useCallback((): number => {
    dropAmbient();
    ambientHeld.current = session.getSnapshot().canEdit;
    ambientPresses.current += 1;
    return ambientPresses.current;
  }, [session, dropAmbient]);
  /**
   * End an ambient press without writing it: the open one, or, given a press, that one only while it is still open.
   * @param press - The press to end.
   * @throws {never} Never.
   */
  const cancelAmbient = React.useCallback((press?: number): void => {
    if (press === undefined || press === ambientPresses.current) dropAmbient();
  }, [dropAmbient]);
  /**
   * Apply a personal history step (design 3.8): a pending pilot wheel step is written first, and every press in
   * progress ends without writing it.
   * @param step - Undo or redo.
   * @throws {never} Never.
   */
  const onHistory = React.useCallback((step: 'undo' | 'redo'): void => {
    pilotControl.current?.flush();
    dropAmbient();
    session.historyStep(step);
  }, [session, dropAmbient]);
  const failures = snapshot.objects.flatMap((object) => {
    const error = modelStates.get(object.id) === 'failed' ? modelErrors.get(object.id) : undefined;
    return error ? [error] : [];
  });
  // A model whose content was refused fails again on retry; only transport failures can succeed.
  const cause = failures.find((error): error is ModelImportError => error instanceof ModelImportError);
  const modelRetryable = !failures.length || failures.some((error) => !(error instanceof ModelImportError));
  const shownFailures = snapshot.objects.flatMap((object) => lookPictures.get(object.id) ?? []);
  const lookRetry = shownFailures.some((failure) => failure.retry);
  const lookOver = shownFailures.some((failure) => failure.over);

  React.useEffect(() => {
    session.setVisible(true);
    /** Re-evaluate focus and page visibility from the browser's current facts. */
    const syncFocus = (): void => {
      const focused = document.hasFocus() && document.visibilityState === 'visible';
      if (!focused) dropAmbient();
      session.setFocused(focused);
    };
    syncFocus();
    window.addEventListener('focus', syncFocus);
    window.addEventListener('blur', syncFocus);
    document.addEventListener('visibilitychange', syncFocus);
    return (): void => {
      session.setVisible(false);
      if (!writeSceneView(userId, projectId, spaceId, view.current)) toast.error(t('spaces.threeD.viewFailed'));
      window.removeEventListener('focus', syncFocus);
      window.removeEventListener('blur', syncFocus);
      document.removeEventListener('visibilitychange', syncFocus);
    };
  }, [session, userId, projectId, spaceId, t, dropAmbient]);

  // A tab following a member publishes no camera for anyone to follow (#920):
  // following is one level deep. It publishes its own again once following
  // stops.
  const following = useFollowStore((s) => s.targetUserId !== null);
  const latestFollowing = React.useRef(following);
  latestFollowing.current = following;
  // The field of view the viewport last reported with the view; null until it
  // has shown one, and nothing is published before then.
  const fov = React.useRef<number | null>(null);
  React.useEffect(() => {
    session.setCamera(following || fov.current === null ? null : { ...view.current, fov: fov.current });
  }, [session, following]);

  React.useEffect(() => {
    const error = snapshot.commandError;
    // A size refusal is reported by its own warning.
    if (error && !isSceneSizeRefusal(error.reason) && error !== reportedCommandError.current) {
      if (error.reason === 'lightLimit') toast.warning(t('spaces.threeD.director.lightLimit', { max: director?.maxLights ?? 0 }));
      else if (error.reason === 'lookPartLimit') toast.warning(t('spaces.threeD.look.partLimit', { max: SCENE_LOOK_MAX_PARTS }));
      else if (error.reason === 'poseBoneLimit') toast.warning(t('spaces.threeD.pose.boneLimit', { max: SCENE_POSE_MAX_KEYS }));
      else toast.error(t('spaces.threeD.commandFailed'));
    }
    reportedCommandError.current = error;
  }, [snapshot.commandError, director, t]);

  React.useEffect(() => {
    if (director) session.setLimits({ maxLights: director.maxLights });
  }, [session, director]);

  // A camera deleted while it is the source: framing closes, a still stays with a free source (design 6.1).
  const lookSourceId = viewfinder.source.kind === 'camera' ? viewfinder.source.id : null;
  React.useEffect(() => {
    if (lookSourceId === null || lookCamera !== null || snapshot.status !== 'ready') return;
    dispatchViewfinder({ type: 'cameraDeleted', id: lookSourceId });
    toast.info(t('spaces.threeD.director.cameraDeleted'));
  }, [lookSourceId, lookCamera, snapshot.status, t]);

  const couldEdit = React.useRef(snapshot.canEdit);
  React.useEffect(() => {
    if (couldEdit.current && !snapshot.canEdit) { dispatchViewfinder({ type: 'permissionLost' }); dropAmbient(); }
    couldEdit.current = snapshot.canEdit;
  }, [snapshot.canEdit, dropAmbient]);

  /** Create independent selected copies of committed objects, including locked sources. */
  const duplicate = React.useCallback((): void => {
    const copies = session.getSnapshot().selectedIds.map((sourceId) => ({ sourceId, id: crypto.randomUUID() }));
    copies.forEach((copy) => pendingFocusIds.current.add(copy.id));
    const result = session.execute({ type: 'duplicate', copies });
    if (!result.ok) copies.forEach((copy) => pendingFocusIds.current.delete(copy.id));
  }, [session]);

  React.useEffect(() => {
    /**
     * Route Space shortcuts while preserving text editing and portal keyboard ownership.
     * @param event - Keyboard event routed through the active region and editing target.
     */
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || !ownsKeyboard(event.target) || event.isComposing || event.keyCode === 229) return;
      if (session.getSnapshot().status !== 'ready') return;
      const modifier = event.metaKey || event.ctrlKey;
      // A keydown the browser sends when it fills a field names no key.
      const key = event.key?.toLowerCase();
      if (event.key === 'Escape') {
        if (event.repeat) return;
        event.preventDefault();
        // One step per press: cancel the drag, then step the viewfinder back (#1411 design 3.7; its
        // canvas list closes itself), then clear the selection. Joint mode lives only while the
        // properties panel is open, and the panel's own Escape leaves it first.
        if (session.getSnapshot().gestureActive) session.endGesture(false);
        else if (pilotControl.current?.escape()) return;
        else if (viewfinderPhase.current === 'picking') return;
        else if (viewfinderPhase.current !== 'off') dispatchViewfinder({ type: 'escape' });
        else session.select(null, false);
        return;
      }
      if (!modifier && !event.altKey && key === 'f') { event.preventDefault(); stopFollowing(); setFocusRevision((value) => value + 1); return; }
      if (modifier && !event.altKey && key === 'z') { event.preventDefault(); onHistory(event.shiftKey ? 'redo' : 'undo'); return; }
      if (event.ctrlKey && !event.metaKey && !event.altKey && key === 'y') { event.preventDefault(); onHistory('redo'); return; }
      if (modifier && !event.altKey && !event.shiftKey && key === 'd') { event.preventDefault(); if (!event.repeat) duplicate(); return; }
      if (!modifier && !event.altKey && !event.shiftKey && (event.key === 'Delete' || event.key === 'Backspace')) {
        event.preventDefault();
        if (!event.repeat) session.execute({ type: 'delete', ids: session.getSnapshot().selectedIds });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return (): void => window.removeEventListener('keydown', onKeyDown);
  }, [session, duplicate, ownsKeyboard, onHistory]);

  /** Persist the personal camera and publish it for followers; it never enters shared content. */
  const onViewChange = React.useCallback((next: SceneView, nextFov: number): void => {
    view.current = next;
    fov.current = nextFov;
    session.setCamera(latestFollowing.current ? null : { ...next, fov: nextFov });
    if (!writeSceneView(userId, projectId, spaceId, next)) toast.error(t('spaces.threeD.viewFailed'));
  }, [session, userId, projectId, spaceId, t]);

  /** Show model failures and finish a placement's requested focus after asynchronous loading. */
  const onModelStateChange = React.useCallback((id: string, state: SceneModelState, error?: Error): void => {
    setModelStates((previous) => previous.get(id) === state ? previous : new Map(previous).set(id, state));
    setModelErrors((previous) => {
      if (state === 'failed' && error) return new Map(previous).set(id, error);
      if (!previous.has(id)) return previous;
      const next = new Map(previous);
      next.delete(id);
      return next;
    });
    // Only the user's own duplicate, add and place queue a frame, so it moves their camera.
    if (state === 'ready' && pendingFocusIds.current.delete(id)) { stopFollowing(); setFocusRevision((value) => value + 1); }
    // The viewport holds the placed model itself now, or never will.
    if (state !== 'loading') {
      placements.current.get(id)?.();
      placements.current.delete(id);
    }
  }, []);

  /**
   * Place one built-in source through the scene create command.
   * @param kind - Built-in figure or stage-block source to place.
   */
  const addBuiltin = React.useCallback((kind: 'figure' | 'box'): void => {
    const id = crypto.randomUUID();
    pendingFocusIds.current.add(id);
    const object: SceneObject = { id, model: { kind: 'builtin', id: kind },
      name: kind === 'figure' ? figureName : boxName,
      position: [session.getSnapshot().objects.length * 1.6, kind === 'box' ? 0.5 : 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], locked: false };
    if (!session.execute({ type: 'create', objects: [object] }).ok) pendingFocusIds.current.delete(id);
  }, [session, figureName, boxName]);

  const stage = React.useRef<HTMLDivElement>(null);
  const rightPanel = React.useRef<HTMLDivElement>(null);
  const automaticPanel = React.useRef(false);
  const returnTarget = React.useRef<HTMLElement | null>(null);
  const [panel, setPanel] = React.useState<ScenePanel>('properties');
  const [rightOpen, setRightOpen] = useExclusiveOverlay(`scene:${spaceId}:right`);
  const { running: runningTasks } = useSpaceTasks(projectId, spaceId);
  const [importOpen, setImportOpen] = useExclusiveOverlay(`scene:${spaceId}:model-import`);
  const [importController, setImportController] = React.useState<ModelImportController | null>(null);
  const importLimits = controls.data?.import;
  /** Inspect in an operation-owned worker and validate a real native preview. */
  const prepareImport = React.useCallback(async (files: readonly ModelSource[], entry: string | undefined, signal: AbortSignal): Promise<PreparedModel> => {
    if (!importLimits) throw new Error('Scene model import configuration is unavailable');
    const { prepareSceneModel } = await import('@web/spaces/three-d/model-import-preparation');
    signal.throwIfAborted();
    return prepareSceneModel(files, entry, signal, importLimits);
  }, [importLimits]);
  const uploads = React.useMemo(pageSceneUploads, []);
  /** Start the page-held upload of a checked model under its name. */
  const startImport = React.useCallback((file: File, name: string) => uploads.start({ projectId, spaceId, file, label: name }), [uploads, projectId, spaceId]);
  React.useEffect(() => {
    if (!importLimits) return;
    setImportController(getModelImportController(session.doc, docName.threeDSpace(projectId, spaceId), { prepare: prepareImport, start: startImport }));
    return (): void => { setImportOpen(false); };
  }, [session, projectId, spaceId, importLimits, prepareImport, startImport, setImportOpen]);
  /** Open the import dialog. */
  const showImport = React.useCallback((): void => setImportOpen(true), [setImportOpen]);
  const [handedOff, setHandedOff] = React.useState<string | null>(null);
  const [focusTaskId, setFocusTaskId] = React.useState<string | null>(null);
  /** Take the new upload's row from the import dialog; it is shown once this Space is on screen. */
  const importStarted = React.useCallback((taskId: string): void => setHandedOff(taskId), []);
  React.useEffect(() => {
    // Effects stay down while the tab's Activity is hidden, so a hand-off answered then claims the shared overlay slot on return.
    if (handedOff === null) return;
    returnTarget.current = null;
    automaticPanel.current = false;
    setPanel('tasks');
    setRightOpen(true);
    setFocusTaskId(handedOff);
    setHandedOff(null);
  }, [handedOff, setRightOpen]);
  /** The handed row has been shown; a later reopening of the task list starts where the user left it. */
  const taskFocused = React.useCallback((): void => setFocusTaskId(null), []);
  /** Open the generation dialog filled from a generation row's Retry (design 4.6). */
  const retryGeneration = React.useCallback((task: SpaceTask): void => useSceneProposals.getState().request(fillFromTask(task)), []);
  const [filterHost, setFilterHost] = React.useState<HTMLSpanElement | null>(null);

  // Drafts kept for a hidden Space, and a model import not yet confirmed, go with the right to edit (inner#2291
  // design 7.2); an import already starting is left to finish. Says whether anything was held.
  useEditRightLost(() => {
    const imported = importController?.getSnapshot();
    const importing = imported !== undefined && imported.phase !== 'starting' && imported.phase !== 'disposed'
      && (imported.phase !== 'idle' || imported.name !== '');
    const held = fieldDrafts.size > 0 || importing;
    if (fieldDrafts.size > 0) setFieldDrafts(new Map());
    if (importing) importController?.reset();
    return held;
  });

  // A placement holds its model through the viewport's own cache until the
  // viewport holds the placed object too, so the model is loaded once.
  const acquireModel = React.useRef<SceneModelAcquire | null>(null);
  const acquireWaiters = React.useRef<((acquire: SceneModelAcquire) => void)[]>([]);
  /** Take the viewport's model holder, or let it go when the viewport goes. */
  const onResources = React.useCallback((acquire: SceneModelAcquire | null): void => {
    acquireModel.current = acquire;
    if (acquire) acquireWaiters.current.splice(0).forEach((resolve) => resolve(acquire));
    else placements.current.clear();
  }, []);
  React.useEffect(() => {
    const present = new Set(snapshot.objects.map((object) => object.id));
    for (const [id, release] of [...placements.current]) {
      if (present.has(id)) continue;
      release();
      placements.current.delete(id);
    }
  }, [snapshot.objects]);
  const keepTasksPanel = React.useRef(false);
  /**
   * Put one finished model into the scene at the personal view's centre, on the ground.
   * @param task - The finished row.
   * @returns Once placed or refused.
   */
  const placeTask = React.useCallback(async (task: SpaceTask): Promise<void> => {
    // The row carries the model's address, type and size, which the object stores (inner#2171 design §4).
    const file = task.modelFile;
    if (file === null) return;
    const model = { kind: 'asset' as const, ...file };
    const acquire = acquireModel.current ?? await new Promise<SceneModelAcquire>((resolve) => { acquireWaiters.current.push(resolve); });
    const lease = acquire(model);
    let bounds;
    try {
      bounds = await lease.bounds;
    } catch (error) {
      lease.release();
      // The viewport went (its Space closed or was hidden) and took the load with it: the press is cancelled, whatever shape the abort took.
      if (acquireModel.current !== acquire) return;
      // A refused model says why, as the viewport's failure notice does; a transport failure has nothing to add.
      toast.error(error instanceof ModelImportError ? `${placeFailedText} ${t(importErrorKey(error.code))}` : placeFailedText);
      return;
    }
    const id = crypto.randomUUID();
    const result = session.execute({ type: 'create', objects: [{ id, name: task.label, model,
      position: [view.current.target[0] - bounds.center[0], -bounds.min[1], view.current.target[2] - bounds.center[2]],
      rotation: [0, 0, 0, 1], scale: [1, 1, 1], locked: false }] });
    // A refused command is reported by the session's own command feedback.
    if (!result.ok) {
      lease.release();
      return;
    }
    placements.current.set(id, lease.release);
    pendingFocusIds.current.add(id);
    keepTasksPanel.current = true;
    session.select(id, false);
  }, [session, placeFailedText, t]);

  const placedModelUrls = React.useMemo(() => new Set(snapshot.objects.flatMap((object) => (object.model.kind === 'asset' ? [object.model.url] : []))), [snapshot.objects]);
  /**
   * Select the scene's objects of one model and frame them all, keeping the task list open.
   * @param url - The model's address.
   */
  const locateAsset = React.useCallback((url: string): void => {
    const ids = snapshot.objects.filter((object) => object.model.kind === 'asset' && object.model.url === url).map((object) => object.id);
    if (ids.length === 0) return;
    keepTasksPanel.current = true;
    ids.forEach((id, index) => session.select(id, index > 0));
    stopFollowing();
    setFocusRevision((value) => value + 1);
  }, [snapshot.objects, session]);

  const wasRightOpen = React.useRef(false);
  React.useEffect(() => {
    if (wasRightOpen.current && !rightOpen) setFieldDrafts(new Map());
    wasRightOpen.current = rightOpen;
  }, [rightOpen]);
  const [minimap, setMinimap] = React.useState(true);
  const [stageSize, setStageSize] = React.useState({ width: 0, height: 0 });
  React.useEffect(() => {
    const element = stage.current;
    if (!element) return;
    /**
     * Follow the stage's size for the viewfinder's safe area.
     * @returns Nothing.
     */
    const measure = (): void => setStageSize((previous) => previous.width === element.clientWidth && previous.height === element.clientHeight
      ? previous : { width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const [overviewHost, setOverviewHost] = React.useState<HTMLDivElement | null>(null);
  const [bottomRow, setBottomRow] = React.useState<HTMLDivElement | null>(null);
  const [modelNotice, setModelNotice] = React.useState<HTMLDivElement | null>(null);
  const [chrome, setChrome] = React.useState({ stacked: false, lift: 0, noticeBottom: 0 });
  React.useLayoutEffect(() => {
    // A still keeps the measure it was framed with, so putting the object toolbar away for it leaves the frame where it was.
    if (shotTaken) return undefined;
    /**
     * Measure the bottom row and the failed-model notice: the object toolbar stacks above the bottom-right controls
     * when the two do not fit in one row, and an open right panel starts below the notice.
     */
    const measure = (): void => {
      const objectBar = bottomRow?.querySelector<HTMLElement>('[data-testid="scene-object-menu"]') ?? null;
      const controls = bottomRow?.querySelector<HTMLElement>('[data-testid="scene-viewport-toolbar"]') ?? null;
      const stacked = bottomRow !== null && objectBar !== null && controls !== null
        && bottomRow.offsetWidth < objectBar.offsetWidth + STACK_GAP + controls.offsetWidth;
      const next = { stacked, lift: stacked && objectBar ? objectBar.offsetHeight + STACK_GAP : 0,
        noticeBottom: modelNotice ? modelNotice.offsetTop + modelNotice.offsetHeight : 0 };
      setChrome((previous) => (previous.stacked === next.stacked && previous.lift === next.lift && previous.noticeBottom === next.noticeBottom ? previous : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [bottomRow, modelNotice, ...(bottomRow ? Array.from(bottomRow.children) : [])]) if (element) observer.observe(element);
    return () => observer.disconnect();
  }, [bottomRow, modelNotice, selected.length, shotTaken]);
  const [viewfinderHost, setViewfinderHost] = React.useState<HTMLDivElement | null>(null);
  const selection = JSON.stringify([...snapshot.selectedIds].sort());
  const lastSelection = React.useRef('[]');
  React.useEffect(() => {
    if (selection === lastSelection.current) return;
    lastSelection.current = selection;
    setFieldDrafts(new Map());
    setSelectedPart(null);
    leaveJointMode();
    if (keepTasksPanel.current) {
      // A model placed from the task list is selected there; the list stays open for the next one.
      keepTasksPanel.current = false;
    } else if (viewfinderPhase.current !== 'off' || (panel === 'director' && rightOpen)) {
      // While framing or with the director console open, the panel follows only its own buttons (#1411 design 3.2, inner#1694 design 3.2).
    } else if (snapshot.selectedIds.length > 0 && !importOpen) {
      // An open import dialog keeps the overlay slot; a collaborator's change to the selection must not close it.
      automaticPanel.current = true;
      returnTarget.current = stage.current?.querySelector('canvas') ?? null;
      setPanel('properties'); setRightOpen(true);
    } else if (panel === 'properties') setRightOpen(false);
  }, [selection, snapshot.selectedIds.length, panel, rightOpen, setRightOpen, importOpen, leaveJointMode]);
  React.useEffect(() => {
    if (!mutable || panel !== 'properties' || !rightOpen) leaveJointMode();
  }, [mutable, panel, rightOpen, leaveJointMode]);
  React.useEffect(() => (): void => {
    // Activity hiding releases the overlay while the editor retains unfinished input.
    wasRightOpen.current = false;
    setRightOpen(false);
  }, [setRightOpen]);
  /**
   * Run a viewfinder action; opening it closes the right panel so the frame has the whole view.
   * @param action - The action.
   */
  const viewfinderAction = React.useCallback((action: ViewfinderAction): void => {
    if (action.type === 'open') setRightOpen(false);
    dispatchViewfinder(action);
  }, [setRightOpen]);
  /**
   * Switch a right panel while recording a valid keyboard return target.
   * @param next - The requested right panel.
   * @throws {never} Never directly.
   */
  const showPanel = React.useCallback((next: ScenePanel): void => {
    automaticPanel.current = false;
    if (panel !== next || rightOpen) setFieldDrafts(new Map());
    returnTarget.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (panel === next && rightOpen) { setRightOpen(false); return; }
    setPanel(next); setRightOpen(true);
  }, [panel, rightOpen, setRightOpen]);
  /**
   * Take the panel's Escape for the first press or mode in progress: a held ambient press, a session gesture (a light's
   * press or a native transform), the camera pilot, a viewfinder step during a camera view, then joint mode.
   * @returns Whether one of them took this Escape; false lets the panel close.
   * @throws {never} Cancellation uses the existing session owner.
   */
  const cancelGesture = React.useCallback((): boolean => {
    if (dropAmbient()) return true;
    if (session.getSnapshot().gestureActive) session.endGesture(false);
    else if (pilotControl.current?.escape()) return true;
    // During a camera view the viewfinder steps back first and the panel stays (design 3.8); its canvas list closes itself.
    else if (cameraViewRef.current !== null) { if (viewfinderPhase.current !== 'picking') dispatchViewfinder({ type: 'escape' }); }
    else if (jointMode) changeJointMode(false);
    else return false;
    return true;
  }, [session, jointMode, changeJointMode, dropAmbient]);
  /**
   * Keep keyboard ownership in the persistent panel before its selected row unmounts.
   * @throws {never} Never directly.
   */
  const showSelectedProperties = React.useCallback((): void => {
    if (session.getSnapshot().selectedIds.length === 0) return;
    rightPanel.current?.focus();
    setPanel('properties');
  }, [session]);
  /**
   * Toggle the current selection's explicit document lock through the shared command owner.
   * @throws {never} Command refusals are reported by the session owner.
   */
  const toggleSelectionLock = React.useCallback((): void => {
    const current = session.getSnapshot();
    const objects = current.objects.filter((object) => current.selectedIds.includes(object.id));
    if (objects.length === 0) return;
    session.execute({ type: 'lock', ids: current.selectedIds, locked: !objects.every((object) => object.locked) });
  }, [session]);

  /**
   * Select against the current document session.
   * @throws {never} Never.
   */
  const onSelect = React.useCallback<SceneViewportProps['onSelect']>((id, additive) => session.select(id, additive), [session]);
  /**
   * A part picked in the scene: highlight it and show it in the properties panel, which opens unless the viewfinder
   * or the director console holds the panel (inner#1693 design 3.2).
   * @param part - The picked part.
   */
  const onSelectPart = React.useCallback((part: string): void => {
    setSelectedPart(part);
    if (viewfinderPhase.current !== 'off' || (panel === 'director' && rightOpen)) return;
    // Opened from the scene like a selection: focus stays on the scene and returns there.
    automaticPanel.current = true;
    returnTarget.current = stage.current?.querySelector('canvas') ?? null;
    setPanel('properties'); setRightOpen(true);
  }, [panel, rightOpen, setRightOpen]);
  const lookInputs = React.useMemo(() => (controls.data ? { reports: lookReports, pictures: lookPictures, selectedPart, onSelectPart: setSelectedPart, projectId, limits: controls.data.import } : undefined),
    [controls.data, lookReports, lookPictures, selectedPart, projectId]);
  /**
   * Begin the personal native transform draft.
   * @throws {never} Never.
   */
  const onGestureStart = React.useCallback<SceneViewportProps['onGestureStart']>(() => session.beginGesture(), [session]);
  /**
   * Preview complete transform fields without committing.
   * @throws {never} Never.
   */
  const onGestureChange = React.useCallback<SceneViewportProps['onGestureChange']>((patches) => session.previewGesture(patches), [session]);
  /**
   * Finish or cancel the current personal draft.
   * @throws {never} Never.
   */
  const onGestureEnd = React.useCallback<SceneViewportProps['onGestureEnd']>((commit) => session.endGesture(commit), [session]);
  /**
   * Present native renderer failure through the editor.
   * @throws {never} Never.
   */
  const onError = React.useCallback((): void => setRendererFailed(true), []);
  /**
   * Toggle the personal minimap.
   * @throws {never} Never.
   */
  const toggleMinimap = React.useCallback((): void => setMinimap((value) => !value), []);
  /**
   * Release the current draft before switching tools.
   * @throws {never} Never.
   */
  const onMode = React.useCallback((next: SceneTransformMode): void => { session.endGesture(false); setMode(next); leaveJointMode(); }, [session, leaveJointMode]);
  /**
   * Frame the current selection.
   * @throws {never} Never.
   */
  const onFocus = React.useCallback((): void => { stopFollowing(); setFocusRevision((value) => value + 1); }, []);
  /**
   * Delete the latest selection rather than a captured snapshot.
   * @throws {never} Never.
   */
  const onDelete = React.useCallback((): void => { session.execute({ type: 'delete', ids: session.getSnapshot().selectedIds }); }, [session]);
  /**
   * Save what the user sees as a new camera (design 3.5): the pose of the still on screen, a copy of the camera being
   * looked through live, the open free frame, or the largest 16:9 frame of the plain view.
   */
  const saveView = React.useCallback(async (): Promise<void> => {
    const current = session.getSnapshot();
    const number = nextDirectorNumber(current.objects, 'camera');
    const base = { id: crypto.randomUUID(), name: t('spaces.threeD.director.cameraName', { n: number }), model: { kind: 'camera' as const },
      scale: [1, 1, 1] as [number, number, number], locked: false, number };
    if (viewfinder.frozen === null && lookCamera !== null) {
      pilotControl.current?.flush();
      const record = session.getSnapshot().objects.find((object) => object.id === lookCamera.id);
      if (!record || !isSceneCamera(record)) return;
      session.execute({ type: 'create', objects: [{ ...base, position: record.position, rotation: record.rotation,
        focalLength: record.focalLength, frame: record.frame, freeRatio: record.freeRatio } satisfies SceneObject] });
      return;
    }
    const { cameraFromStill, cameraFromView } = await import('@web/spaces/three-d/viewfinder/camera-from-frame');
    if (viewfinder.frozen !== null) {
      const still = cameraFromStill(viewfinder.frozen);
      session.execute({ type: 'create', objects: [{ ...base, ...still, freeRatio: clampFreeRatio(still.freeRatio) } satisfies SceneObject] });
      return;
    }
    const freeOpen = viewfinder.phase !== 'off';
    const frame = freeOpen ? viewfinder.frame : largestFrame(viewfinderRatioValue(SAVED_CAMERA_FRAME) ?? 1, sceneViewfinderSafeArea(stageSize, rightOpen, chrome.lift, rtl));
    if (frame.width <= 0 || frame.height <= 0) return;
    const pose = cameraFromView(view.current, frame, stageSize);
    const ratio = freeOpen ? viewfinder.ratio : SAVED_CAMERA_FRAME;
    session.execute({ type: 'create', objects: [{ ...base, ...pose, frame: ratio,
      ...(ratio === 'Free' ? { freeRatio: clampFreeRatio(frame.width / frame.height) } : {}) } satisfies SceneObject] });
  }, [session, t, lookCamera, viewfinder, stageSize, rightOpen, chrome.lift, rtl]);
  const onSaveView = React.useCallback((): void => { void saveView(); }, [saveView]);
  /**
   * Add a light of one type aimed at the orbit centre (design 3.6); through a camera, or on its still, the centre and
   * the viewer are that camera's.
   * @param type - The light type.
   */
  const addLight = React.useCallback(async (type: SceneLightType): Promise<void> => {
    const { newLightPose } = await import('@web/spaces/three-d/viewfinder/camera-from-frame');
    const current = session.getSnapshot();
    const number = nextDirectorNumber(current.objects, 'light');
    const anchor = pilotControl.current?.lightAnchor() ?? null;
    const pose = newLightPose(anchor?.centre ?? view.current.target, anchor?.viewer ?? view.current.position);
    session.execute({ type: 'create', objects: [{ id: crypto.randomUUID(), model: { kind: 'light', type }, number,
      name: t('spaces.threeD.director.lightName', { type: t(`spaces.threeD.director.${LIGHT_LABEL[type]}`), n: number }),
      position: pose.position, rotation: type === 'point' ? [0, 0, 0, 1] : pose.rotation, scale: [1, 1, 1], locked: false,
      color: SCENE_LIGHT_COLOR_DEFAULT, intensity: SCENE_LIGHT_INTENSITY[type].initial, castShadow: true } satisfies SceneObject] });
  }, [session, t]);
  const onAddLight = React.useCallback((type: SceneLightType): void => { void addLight(type); }, [addLight]);
  /**
   * Look through a camera with the frame of its ratio.
   * @param id - The camera.
   */
  const onLook = React.useCallback((id: string): void => {
    const camera = session.getSnapshot().objects.find((object) => object.id === id);
    if (!camera || !isSceneCamera(camera)) return;
    pilotControl.current?.flush();
    dispatchViewfinder({ type: 'look', id, view: view.current, frame: largestFrame(cameraFrameRatio(camera), sceneViewfinderSafeArea(stageSize, rightOpen, chrome.lift, rtl)) });
  }, [session, stageSize, rightOpen, chrome.lift, rtl]);
  /**
   * Follow a monitor card's canvas.
   * @param id - The camera.
   * @param canvas - Its canvas, or null when it unmounts.
   */
  const onMonitor = React.useCallback((id: string, canvas: HTMLCanvasElement | null): void => {
    setMonitors((previous) => {
      if ((previous.get(id) ?? null) === canvas) return previous;
      const next = new Map(previous);
      if (canvas) next.set(id, canvas); else next.delete(id);
      return next;
    });
  }, []);
  const onAmbientPreview = React.useCallback((values: Partial<SceneEnvironmentValues>): boolean => {
    if (!ambientHeld.current) return false;
    // The ref leads the state so a commit queued right after this change reads it before React renders.
    ambientDraftRef.current = { ...ambientDraftRef.current, ...values };
    setAmbientDraft(ambientDraftRef.current);
    return true;
  }, []);
  const onAmbientCommit = React.useCallback((): void => {
    const draft = ambientDraftRef.current;
    if (dropAmbient() && draft) session.execute({ type: 'environment', set: draft });
  }, [session, dropAmbient]);
  /**
   * Write a typed ambient colour as a command of its own.
   * @param ambientColor - The colour.
   * @throws {never} Never.
   */
  const onAmbientWrite = React.useCallback((ambientColor: string): void => { session.execute({ type: 'environment', set: { ambientColor } }); }, [session]);
  /**
   * Change the frame of the camera being looked through.
   * @param frame - The new frame or free ratio.
   */
  const onCameraFrame = React.useCallback((frame: { frame?: ViewfinderRatio; freeRatio?: number }): void => {
    if (lookCamera) session.execute({ type: 'patch', patches: [{ id: lookCamera.id, ...frame }] });
  }, [session, lookCamera]);
  const onPilotPreview = React.useCallback<NonNullable<SceneViewportProps['onPilotPreview']>>((id, position, rotation) => session.previewPilot(id, position, rotation), [session]);
  const onPilotEnd = React.useCallback((commit: boolean): void => session.endPilot(commit), [session]);
  // Unlocking would not let a read-only user move it, so the lock is not why.
  const onPilotLocked = React.useCallback((): void => {
    if (session.getSnapshot().canEdit) toast.warning(t('spaces.threeD.director.cameraLocked'));
  }, [session, t]);
  const onPilotControl = React.useCallback((control: ScenePilotControl | null): void => { pilotControl.current = control; }, []);
  const unlockedIcon = React.useMemo(() => <UnlockIcon className='size-4' />, [UnlockIcon]);
  const panelActions = React.useMemo(() => panel === 'properties' && selected.length > 0
    ? <SceneIconButton label={allSelectedLocked ? unlockText : lockText} data-testid='scene-selection-lock'
      aria-pressed={allSelectedLocked} disabled={!snapshot.canEdit} onClick={toggleSelectionLock}>
      {allSelectedLocked ? lockIcon : unlockedIcon}
    </SceneIconButton> : panel === 'tasks' ? <span ref={setFilterHost} className='inline-flex' /> : null,
  [panel, selected.length, allSelectedLocked, unlockText, lockText, snapshot.canEdit, toggleSelectionLock, unlockedIcon]);
  const inspectorFallback = React.useMemo(() => <p className='p-4 text-sm text-muted-foreground'>{loadingText}</p>, [loadingText]);
  const viewportFallback = React.useMemo(() => <div className='grid h-full place-items-center text-sm'>{loadingText}</div>, [loadingText]);
  const panelContent = React.useMemo(() => panel === 'properties'
    ? <React.Suspense fallback={inspectorFallback}>
      <SceneInspector session={session} snapshot={snapshot} readObjects={readObjects} namedPeers={namedPeers} spaceId={spaceId} Field={SceneField} DirectorFields={SceneDirectorFields} LookPanel={SceneLookPanel}
        fieldDrafts={fieldDrafts} onFieldDraftChange={onFieldDraftChange}
        skeletonStates={skeletonStates} jointMode={jointMode} onJointModeChange={changeJointMode} look={lookInputs} />
    </React.Suspense>
    : panel === 'director' ? <SceneDirectorPanel session={session} snapshot={snapshot} spaceId={spaceId} Field={SceneField} fieldDrafts={fieldDrafts}
      onFieldDraftChange={onFieldDraftChange} lightPlan={lightPlan} maxLights={director?.maxLights} lookingAt={lookCamera?.id ?? null}
      environment={environment} onSaveView={onSaveView} onAddLight={onAddLight} onLook={onLook} onMonitor={onMonitor}
      onAmbientPreview={onAmbientPreview} onAmbientCommit={onAmbientCommit} onAmbientCancel={cancelAmbient} onAmbientPressStart={beginAmbient} onAmbientWrite={onAmbientWrite} viewFailed={viewFailed} />
      : panel === 'objects' ? <SceneObjectList session={session} snapshot={snapshot} modelStates={modelStates} onSelect={showSelectedProperties} />
        : <SceneTaskList projectId={projectId} spaceId={spaceId} userId={userId} canEdit={snapshot.canEdit} canGenerate={canEditContent(myRole)} uploads={uploads}
          remoteUploads={snapshot.remoteUploads} onPlace={placeTask} focusTaskId={focusTaskId} onFocused={taskFocused}
          onRetryGeneration={retryGeneration} placedModelUrls={placedModelUrls} onLocate={locateAsset} filterHost={filterHost} />,
  [panel, inspectorFallback, session, snapshot, readObjects, namedPeers, spaceId, fieldDrafts, onFieldDraftChange, skeletonStates, jointMode, changeJointMode, lookInputs, modelStates, showSelectedProperties,
    projectId, userId, myRole, uploads, placeTask, focusTaskId, taskFocused, retryGeneration, placedModelUrls, locateAsset, filterHost,
    lightPlan, director, lookCamera, environment, onSaveView, onAddLight, onLook, onMonitor, onAmbientPreview, onAmbientCommit, cancelAmbient, beginAmbient, onAmbientWrite, viewFailed]);
  // An older-format scene is never opened, so no editing chrome is shown around its message.
  if (snapshot.status === 'unsupported' && isOlderSceneFormat(snapshot.version)) {
    return <div ref={stage} className='relative isolate h-full min-h-0 min-w-0 bg-canvas' data-testid='three-d-space'>
      <div className='flex h-full items-center justify-center p-4 text-sm' data-testid='scene-stage'><p>{t('spaces.threeD.unsupportedOld')}</p></div>
    </div>;
  }
  return <div ref={stage} className='relative isolate h-full min-h-0 min-w-0 bg-canvas' data-testid='three-d-space'>
    <div className='absolute inset-0' data-testid='scene-stage' style={stageStyle}>
      {snapshot.status === 'unsupported' ? <div className='flex h-full flex-col items-center justify-center gap-3 p-4 text-sm'>
        <p>{t('spaces.threeD.unsupported')}</p><Button onClick={() => window.location.reload()}>{t('spaces.threeD.reload')}</Button></div>
        : snapshot.status === 'loading' ? <div className='grid h-full place-items-center p-4 text-sm'>{connection.status === 'authFailed' ? t('spaces.threeD.refused') : t('spaces.threeD.loading')}</div>
          : viewFailed ? <div className='flex h-full flex-col items-center justify-center gap-3 p-4 text-sm'><p>{t('spaces.threeD.loadFailed')}</p><Button onClick={() => {
            setRendererFailed(false); setRendererRevision((value) => value + 1); void controls.refetch();
          }}>{t('spaces.threeD.retry')}</Button></div>
            : controls.isPending ? <div className='grid h-full place-items-center text-sm'>{t('spaces.threeD.loading')}</div>
              : <DirectionRegion dir='ltr' className='contents'><React.Suspense fallback={viewportFallback}>
                <SceneViewport key={`${userId}:${spaceId}:${rendererRevision}`} objects={snapshot.objects} selectedIds={snapshot.selectedIds}
                  overviewHost={overviewHost} mode={mode} readOnly={!mutable} view={view.current} focusRevision={focusRevision} cancelRevision={snapshot.cancelRevision}
                  remotePeers={snapshot.remotePeers} scaleSensitivity={controls.data.scaleSensitivity} importLimits={controls.data.import} modelRetryRevision={modelRetryRevision}
                  jointMode={jointMode} selectedJoint={selectedJoint} onJointSelect={setSelectedJoint} onSkeletonState={onSkeletonState}
                  selectedPart={selectedPart} onSelectPart={onSelectPart} lookPictures={pictureAccess} onLookReport={onLookReport} onLookPictures={onLookPictures}
                  onSelect={onSelect} onGestureStart={onGestureStart}
                  onGestureChange={onGestureChange} onGestureEnd={onGestureEnd}
                  onViewChange={onViewChange} onUserCameraMove={stopFollowing} onError={onError} onModelStateChange={onModelStateChange} onResources={onResources}
                  onCapture={onCapture} viewLocked={shotTaken} cameraView={cameraView} viewFrame={viewFrame} environment={environment} director={director}
                  onPilotPreview={onPilotPreview} onPilotEnd={onPilotEnd} onPilotLocked={onPilotLocked} onPilotControl={onPilotControl}
                  onLightPlan={setLightPlan} monitors={monitors} />
              </React.Suspense></DirectionRegion>}
      {/* The notice spans to the stage margin and an open right panel starts below it; the frame may reach the stage's
        top, so the notice is put away while the viewfinder is open, as the minimap is. */}
      {(failedModels || lookRetry || lookOver) && !framing ? <div ref={setModelNotice} data-testid='scene-model-notice'
        className='absolute inset-s-20 top-3 flex max-w-[calc(100%_-_5rem_-_var(--space-5))] items-center justify-between gap-2 rounded-chrome border border-border bg-background p-2 text-xs'>
        <span className='min-w-0'>{failedModels ? <>{t('spaces.threeD.modelFailed')}{cause && <> {t(importErrorKey(cause.code))}{cause.budget && <> {budgetText(t, cause.budget, getLocale())}</>}{cause.detail && <span className='block break-all text-muted-foreground'><bdi dir='ltr'>{cause.detail}</bdi></span>}</>}</> : null}
          {lookRetry ? <span className='block' data-testid='scene-look-image-failed'>{t('spaces.threeD.look.imageFailed')}</span> : null}
          {lookOver ? <span className='block' data-testid='scene-look-image-over-limit'>{t('spaces.threeD.look.imageOverLimit')}</span> : null}</span>
        {((failedModels && modelRetryable) || lookRetry) && <Button size='sm' variant='ghost' onClick={() => setModelRetryRevision((value) => value + 1)}>{t('spaces.threeD.retry')}</Button>}
      </div> : null}
    </div>
    {framing ? null : <SceneCreationMenu projectId={projectId} spaceId={spaceId} myRole={myRole} archived={archived} canEdit={snapshot.canEdit && importController !== null} onAdd={addBuiltin} onImport={showImport}
      onGenerated={importStarted} />}
    {importController && importLimits && <React.Suspense fallback={null}><SceneModelImportHost projectId={projectId} controller={importController}
      open={importOpen} onOpenChange={setImportOpen} canEdit={snapshot.canEdit} archived={archived} maxInputBytes={importLimits.maxInputBytes} onStarted={importStarted} /></React.Suspense>}
    <SceneRightPanel top={chrome.noticeBottom > 0 ? chrome.noticeBottom + STACK_GAP : null} bottom={`calc(${MAP_BOTTOM + MAP_HEIGHT + chrome.lift}px + var(--space-5))`} open={rightOpen} onOpenChange={setRightOpen} automatic={automaticPanel} stage={stage} returnTarget={returnTarget} cancelGesture={cancelGesture} contentRef={rightPanel}
      title={panel === 'properties' ? t('spaces.threeD.properties') : panel === 'objects' ? t('spaces.threeD.objects') : panel === 'director' ? t('spaces.threeD.director.open') : t('spaces.threeD.tasks')}
      actions={panelActions}>
      {panelContent}
    </SceneRightPanel>
    <div className='absolute inset-e-[var(--space-5)] z-10' data-testid='scene-map-holder' style={{ bottom: MAP_BOTTOM + chrome.lift }}>
      {minimap && !framing ? <DirectionRegion dir='ltr' ref={setOverviewHost} data-testid='scene-map' style={{ height: MAP_HEIGHT }} className='w-[202px] overflow-hidden rounded-overlay border border-border bg-popover shadow' /> : null}
    </div>
    {/* One bottom row: the object toolbar is centred while it fits, yields to the controls on the right, and stacks
        above them when the two do not fit side by side. */}
    <div ref={setBottomRow} data-testid='scene-bottom-row' className='pointer-events-none absolute inset-x-[var(--space-5)] bottom-0 z-10 grid grid-cols-[1fr_auto_1fr] items-end'>
      {selected.length > 0 && !shotTaken ? <div className={cn('pointer-events-auto', chrome.stacked ? 'col-start-3 row-start-1 mb-2 justify-self-end' : 'col-start-2 mb-[var(--space-5)]')}>
        <SceneObjectToolbar mode={mode} jointMode={jointMode} mutable={mutable} canRotate={canRotate} canScale={canScale} canDuplicate={snapshot.canEdit}
          onMode={onMode} onFocus={onFocus} onDuplicate={duplicate} onDelete={onDelete} />
      </div> : null}
      <div className={cn('pointer-events-auto col-start-3 mb-[var(--space-5)] ms-2 justify-self-end', chrome.stacked && 'row-start-2')}>
        <SceneViewportToolbar undo={snapshot.canEdit && snapshot.canUndo} redo={snapshot.canEdit && snapshot.canRedo}
          onHistory={onHistory} hasSelection={selected.length > 0} onPanel={showPanel} minimap={minimap} minimapDisabled={framing} onMinimap={toggleMinimap} viewfinderHost={setViewfinderHost}
          runningTasks={runningTasks} openPanel={rightOpen ? panel : null} />
      </div>
    </div>
    <SceneViewfinder host={viewfinderHost} bottomLift={chrome.lift} state={viewfinder} dispatch={viewfinderAction} stage={stageSize} rightPanelOpen={rightOpen} capture={frameCapture}
      modelsLoading={modelsLoading} disabled={!canEditContent(myRole) || snapshot.status !== 'ready'} chatSwitching={chatSwitching} projectId={projectId} spaceId={spaceId}
      spaceName={spaceName} userId={userId} config={controls.data?.capture} spaces={projectSpaces}
      camera={lookCamera} canEdit={snapshot.canEdit} onCameraFrame={onCameraFrame} />
  </div>;
});

export default SceneEditor;
