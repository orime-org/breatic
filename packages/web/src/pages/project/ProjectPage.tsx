// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { useQuery } from '@tanstack/react-query';

import { fetchProjectCredits } from '@web/data/api/credits';
import { useProjectCreditsRefresh } from '@web/pages/project/use-project-credits-refresh';
import { useProjectLiveUpdates } from '@web/pages/project/use-project-live-updates';
import { useSceneLookSettlements } from '@web/pages/project/use-scene-look-settlements';
import * as React from 'react';
import { useStore } from 'zustand';
import { useLocation, useParams } from 'react-router-dom';
import { toast } from '@web/lib/toast';

import { MAX_SPACES_PER_PROJECT, canComment, canEditContent, newId, type SpaceRpcResponse } from '@breatic/shared';
import { projectsApi } from '@web/data/api';
import { ApiException } from '@web/data/api/types';
import type { ProjectDetail } from '@web/data/api/projects';
import { NotFoundScreen } from '@web/components/NotFoundScreen';
import { ResourceLoadError } from '@web/components/ResourceLoadError';
import { ProjectCopyingScreen } from '@web/pages/project/ProjectCopyingScreen';
import {
  useProjectMembers,
  useRosterRefreshOnJoin,
} from '@web/data/use-project-members';
import { CollaboratorNamesProvider } from '@web/features/collab-editor/collaborator-names-context';
import { useCollaboratorNamesFrom } from '@web/features/collab-editor/use-collaborator-names';
import { projectUuidFromRouteParam } from '@web/lib/project-route';
import { useBlockSelectAll } from '@web/lib/use-block-select-all';
import { useTrackActiveRegion } from '@web/features/active-region/use-track-active-region';
import { KeyFailureWordsProvider } from '@web/features/byok/key-failure-words';
import { RelaxedModerationDialog } from '@web/features/membership/RelaxedModerationDialog';
import { sendSpaceRpc } from '@web/data/yjs/space-rpc-client';
import { ProjectRpcProvider } from '@web/data/yjs/project-rpc-context';
import { spaceRpcFailureNotice } from '@web/pages/project/space-rpc-failure';
import { CollabSocketProvider } from '@web/data/yjs/collab-socket';
import { evictSceneSession } from '@web/data/yjs/scene-session';
import { evictModelImportController } from '@web/spaces/three-d/model-import-controller';
import { docName } from '@web/data/yjs/manager';
import { evictCanvasUndoManager } from '@web/data/yjs/canvas-space';
import { useTranslation } from '@web/i18n/use-translation';
import { EditRightProvider } from '@web/lib/edit-right';
import { evictDocumentEditor } from '@web/spaces/document/document-editor-cache';
import { evictTimelineEditSession } from '@web/data/yjs/timeline-edit-session';
import { evictTimelineUploads } from '@web/spaces/timeline/timeline-uploads';
import {
  useProjectMeta,
  type ProjectSpace,
} from '@web/data/yjs/project-meta';
import { useCanvasStore, useCurrentUserStore, useDocumentViewStore, useUIStore } from '@web/stores';
import { resetProjectUiStores } from '@web/stores/reset-project-ui';
import {
  endAllKeptEditors,
  endSpaceKeptEditors,
} from '@web/spaces/canvas/kept-editors';
import { LeaveProjectGuard, type LeaveProjectGuardHandle } from '@web/pages/project/LeaveProjectGuard';
import { ProjectJoinGate } from '@web/pages/project/ProjectJoinGate';
import { useSpaceOperationsStore } from '@web/stores/space-operations';
import type { SpaceType } from '@breatic/shared';

import { AgentColumn } from '@web/pages/project/chrome/AgentColumn';
import { LoadingOverlay } from '@web/pages/project/chrome/LoadingOverlay';
import { LoadingScreen } from '@web/components/LoadingScreen';
import { ArchivedBanner } from '@web/pages/project/chrome/ArchivedBanner';
import { ConnectionBanner } from '@web/pages/project/chrome/ConnectionBanner';
import {
  LeftFloatingMenu,
} from '@web/pages/project/chrome/left-floating-menu/LeftFloatingMenu';
import { TopBar, toCreditsReadout } from '@web/pages/project/chrome/top-bar/TopBar';
import { useDocumentProposalRouting, useDocumentRouting, type RoutingEnd } from '@web/pages/project/use-document-proposal-routing';
import { useDocumentSettingLandings } from '@web/stores/document-setting-landings';
import { useCanvasRevealRouting } from '@web/pages/project/use-canvas-reveal-routing';
import { useAnnotationOpenRouting } from '@web/pages/project/use-annotation-open-routing';
import { AnnotationAssignProvider } from '@web/features/annotation-assign/assign-host';
import { watchFinishedAssignments } from '@web/features/annotation-assign/watch-finished';
import { chatApi } from '@web/data/api/chat';
import { clipSpaceContext, readSpaceContext } from '@web/pages/project/chat/space-context';
import { useSpaceOpenRequestRouting } from '@web/pages/project/use-space-open-request-routing';
import { useFollowRouting } from '@web/pages/project/use-follow-routing';
import { usePublishView } from '@web/pages/project/use-publish-view';
import { FollowBar } from '@web/features/follow/FollowBar';
import { useFollowExitToast } from '@web/features/follow/use-follow-exit-toast';
import { useFollowLeaderPresence } from '@web/features/follow/use-follow-leader-presence';
import { useMemberViews } from '@web/features/follow/use-member-views';
import { DownloadPanelAnchor } from '@web/features/desktop-downloads/DownloadPanelAnchor';
import { followTarget } from '@web/features/follow/follow-target';
import { useFollowStore, type FollowOther } from '@web/stores/follow';
import { useRefreshOnReauth } from '@web/pages/project/use-refresh-on-reauth';
import { useRenameProject } from '@web/features/project-manage/use-rename-project';
import {
  initialTabState,
  reduceTabState,
} from '@web/pages/project/tab-state';
import {
  readProjectTabs,
  writeOpenTabs,
} from '@web/lib/project-tabs-storage';
import { useRecordProjectOpen } from '@web/pages/project/use-record-project-open';
import { PROJECT_VISIT_ACCOUNT_SOURCE } from '@web/pages/project/project-visit-account';
import { SpaceTabBar } from '@web/pages/project/chrome/tab-bar/SpaceTabBar';
import { ViewportToolbar } from '@web/pages/project/chrome/viewport-toolbar/ViewportToolbar';
import { canvasGraphs } from '@web/stores/canvas-graph';
import {
  canvasSessions,
  createCanvasSessionStore,
} from '@web/stores/canvas-session';
import { OpenSpace } from '@web/pages/project/OpenSpace';
import {
  Group,
  Panel,
  Separator as ResizeSeparator,
} from 'react-resizable-panels';
import { ScrollArea } from '@web/components/ui/scroll-area';
import {
  AGENT_COLUMN_MAX_WIDTH,
  AGENT_COLUMN_MIN_WIDTH,
  AGENT_PANEL_ID,
  PAGE_MIN_WIDTH,
  RESIZE_HANDLE_WIDTH,
  SPACE_MIN_WIDTH,
} from '@web/pages/project/agent-column-width';
import { useAgentColumnWidth } from '@web/pages/project/use-agent-column-width';
import { useSpaceReadWatcher } from '@web/pages/project/use-space-read-watcher';
import { uploadAcceptFor } from '@web/spaces/canvas/canvas-upload';

/** The session the left menu reads while no canvas is on screen. */
const NO_CANVAS_SESSION = createCanvasSessionStore();

/**
 * Undoes the library's inner wrapper, which is a block box with
 * `overflow: auto` hard-coded. Both columns lay their children out with flex
 * and own their scrolling, so the wrapper has to hand both back.
 */
const PANEL_STYLE = { display: 'flex', overflow: 'visible' } as const;

/**
 * Project page shell - TopBar above two columns:
 *   - left:  Agent column (320..640 px, drag to resize, collapsible) - AgentColumn
 *   - right: SpaceTabBar + Space body + floating menus
 *
 * State model:
 *   - Shared `spaces` list → Yjs project-meta `Y.Map('spaces')`
 *   - The tab bar (which Spaces are open, their order, which one shows) →
 *     the `tab-state.ts` reducer, backed by this browser's own storage
 *     (`lib/project-tabs-storage.ts`). Nothing about it is shared: it is
 *     addressed by account and project, so a reload comes back to the strip
 *     this account left, and nobody else sees it (user 2026-09-16). A first
 *     visit, with nothing stored, opens the newest Space (user 2026-09-12).
 *
 * Collab-only write flow:
 *   - Create / delete / lock / rename / restore all go through
 *     `sendSpaceRpc` (stateless RPC over the live
 *     Hocuspocus connection on the meta doc). Collab checks the caller's
 *     role, makes the privileged Yjs write, and broadcasts back. Server
 *     REST routes + Redis pub/sub are gone.
 *   - The client writes NOTHING in the meta doc. Its connection to that
 *     doc is read-only at the framework level, so a direct write does not
 *     fail loudly — it simply never lands. A global loading overlay
 *     covers the 50-200ms round trip; a 10-second timeout guards against
 *     a wedged collab.
 *   - Creating a Space returns an id the client did not choose, so the
 *     machine that asked recognises it by the claim token it sent, which
 *     comes back on the entry.
 */
const SPACE_OP_TIMEOUT_MS = 10_000;

/**
 * Project page shell — resolves the project uuid from the route and gates the
 * shared collab socket on userId, then renders the workspace inside it so every
 * Yjs document hook attaches onto ONE shared WebSocket (#1378 / #1381).
 * @returns The collab-socket-wrapped project workspace.
 */
export default function ProjectPage(): React.JSX.Element {
  const { projectId: routeParam = 'demo' } = useParams<{
    projectId: string;
  }>();
  // The route is `/project/{slug}-{uuid}` (URL design §5.7); the slug is
  // decorative and the backend keys on the bare uuid, so resolve it once here
  // and use it for every API call + the Yjs document name downstream.
  const projectId = projectUuidFromRouteParam(routeParam);
  const location = useLocation();
  // Gate the shared collab socket on userId — the #1381 boot-race fix: don't
  // dial until AuthBootstrap has resolved a session, or the first connect
  // races the cookie and sticks on authFailed forever (regressed in v14 reset).
  const userId = useCurrentUserStore((s) => s.user?.id);
  const projectQuery = useQuery({
    queryKey: ['project', projectId],
    queryFn: () => projectsApi.get(projectId),
    // A copy last read while it was still being copied may be done by now; nothing else refreshes it (inner#1706).
    refetchOnMount: (query) => (query.state.data?.copying === true ? 'always' : true),
    // 403 = a studio member who is not on this project: offer to join
    // instead of looping a useless retry. The 404 path also
    // short-circuits (project may have been deleted).
    retry: (failureCount, err) => {
      if (err instanceof Error && 'status' in err) {
        const status = (err as { status?: number }).status;
        if (status === 403 || status === 404) return false;
      }
      return failureCount < 2;
    },
  });

  // Page-entry identity outlives query loading, permission rechecks and providers. A copy still being copied is not
  // opened, so it stays off the Recent page (inner#1706).
  const visit = useRecordProjectOpen(projectId, !!projectQuery.data && !projectQuery.error && !projectQuery.data.copying, {
    accountId: userId ?? null,
    navigationKey: location.key,
    accountSource: PROJECT_VISIT_ACCOUNT_SOURCE,
  });
  const recheckVisit = React.useCallback(() => {
    if (visit.status === 'pending' || visit.status === 'unconfirmed') void visit.refresh();
  }, [visit]);

  const { refetch } = projectQuery;
  const retry = React.useCallback(() => { void refetch(); }, [refetch]);
  const preferencesRestored = useRestoredPreferences(userId, projectId);
  if (projectQuery.error instanceof ApiException && projectQuery.error.status === 404) return <main><NotFoundScreen /></main>;
  if (projectQuery.error instanceof ApiException && projectQuery.error.status === 403) {
    return <ProjectJoinGate projectId={projectId} />;
  }
  if (projectQuery.isError && !projectQuery.data) return <main className='grid min-h-screen'><ResourceLoadError onRetry={retry} /></main>;
  // No collaboration connection until the copy is done, so nothing seeds a default Space over it (inner#1706).
  if (projectQuery.data?.copying === true) {
    return projectQuery.isFetching ? <LoadingScreen /> : <main><ProjectCopyingScreen /></main>;
  }
  if (!projectQuery.data || !preferencesRestored) return <LoadingScreen />;
  return (
    <CollabSocketProvider userId={userId}>
      {/*
        Keyed on the project, because everything below belongs to one: the tab
        strip, the Spaces, the camera each one is on. The route can move from
        one project to another under this element — the Back button does it,
        measured — and React reconciles on the same route pattern, so without
        the key the workspace would carry one project's state into another's
        address. The socket is shared while the authorized workspace is mounted.
      */}
      {/* Whose key a failed run on the payer's own key used, for every failure sentence on the page (inner#1953). */}
      <KeyFailureWordsProvider projectId={projectId}>
        <ProjectWorkspace key={projectId} projectId={projectId} project={projectQuery.data} onAuthenticated={recheckVisit} />
      </KeyFailureWordsProvider>
      <RelaxedModerationDialog projectId={projectId} studio={projectQuery.data.studioSlug} />
    </CollabSocketProvider>
  );
}

/**
 * Load this account's stored interface preferences into the stores before the
 * workspace renders: whether the Agent panel is open in this project, the
 * canvas minimap and snap, and the document heading outline. The stores outlive a project page and start from
 * fixed defaults, so without this the first frame shows whatever the previous
 * page or the defaults left, and the Agent column mounts before being hidden.
 *
 * The layout effect runs before paint, and the workspace is held back until
 * it has run for this account and project.
 * @param userId - The signed-in account.
 * @param projectId - The project being opened.
 * @returns Whether the stores now hold this account's values for this project.
 */
function useRestoredPreferences(userId: string | undefined, projectId: string): boolean {
  const key = `${userId ?? ''}/${projectId}`;
  const [restoredFor, setRestoredFor] = React.useState<string | null>(null);
  React.useLayoutEffect(() => {
    useUIStore.getState().restoreAgentPanel(userId, projectId);
    useCanvasStore.getState().restoreViewPreferences(userId);
    useDocumentViewStore.getState().restore(userId);
    setRestoredFor(key);
  }, [key, userId, projectId]);
  return restoredFor === key;
}

/**
 * Project workspace rendering the TopBar, the per-user Agent chat column, and
 * the Space tab bar with the active Space body. Every Yjs document hook here
 * attaches onto the shared collab socket from the parent
 * {@link CollabSocketProvider}.
 * @param root0 - Workspace props.
 * @param root0.projectId - Resolved project uuid (slug already stripped).
 * @param root0.project - The resource already authorized by the backend.
 * @param root0.onAuthenticated - Recheck the current visit after connection authentication.
 * @returns The project workspace, or a loading screen while the socket connects.
 */
function ProjectWorkspace({
  projectId,
  project,
  onAuthenticated,
}: {
  projectId: string;
  project: ProjectDetail;
  onAuthenticated: () => void;
}): React.JSX.Element {
  const t = useTranslation();

  // Follow the user between the two regions, so the canvas keyboard and
  // clipboard gates and the active-state colours read the same value.
  useTrackActiveRegion();

  // Mounted here rather than app-wide, so select-all on the studio routes and
  // the login page stays as it was.
  useBlockSelectAll();

  // Reset the per-project UI stores when LEAVING or SWITCHING a project (#1771):
  // the canvas / chrome UI stores are module singletons that survive React
  // unmount, so a Studio round-trip — or an A→B project switch — would
  // otherwise carry the open Generate panel, pick mode, selection, chat draft,
  // etc. into the next entry. Keyed on projectId so the cleanup fires on BOTH
  // a full unmount and a project-id change; runs on leave only (a fresh entry
  // stays untouched). The workspace's own `key` does not cover these: a
  // singleton does not reset with component-local state.
  React.useEffect(
    () => () => {
      resetProjectUiStores(projectId);
      endAllKeptEditors();
    },
    [projectId],
  );

  const projectName = project.name;
  // Fail-safe default: if `myRole` is missing (glitch / pre-load race),
  // treat the caller as the most-restrictive 'viewer' so chrome affordances
  // stay hidden rather than leaking owner/editor actions (user 2026-06-18).
  const actualRole = project.myRole ?? 'viewer';
  // An archived project is read-only for every member, whatever their role, so
  // everything below that gates on the role reads this one value. The real
  // role only reaches the role tag, which shows it.
  const archived = project.archivedAt !== null;
  const role = archived ? 'viewer' : actualRole;
  // Viewer affordance model (access-permission § 6.2, option B): the canvas
  // left creation menu stays visible + disabled (LeftFloatingMenu) and the
  // canvas body is read-only (SpaceOutlet); everything else a role below
  // Editor cannot do is HIDDEN (Agent column, share, manage, new-space, title
  // edit, Space rename). The upgrade entry lives on the top-bar RoleTag. A
  // Commenter reads like a viewer and keeps the comment tool (inner#2291);
  // each Space's annotation entries read the role itself.
  const contentReadOnly = !canEditContent(role);
  // The Space region takes a new role one render after its overlays hear of the right it brings (inner#2291 design
  // 7.2): an overlay whose entry goes with the right is still mounted when it is told, and both renders are done
  // before the frame is painted.
  const [space, setSpace] = React.useState({ role, archived });
  React.useLayoutEffect(() => {
    setSpace((shown) => (shown.role === role && shown.archived === archived ? shown : { role, archived }));
  }, [role, archived]);
  const spaceReadOnly = !canEditContent(space.role);
  // Its own query, so a generation can refresh what the pool has left without
  // refetching the project's name and role, which do not change with it.
  const creditsQuery = useQuery({
    queryKey: ['project', projectId, 'credits'],
    queryFn: () => fetchProjectCredits(projectId),
    enabled: projectId !== 'demo',
  });
  const credits = toCreditsReadout(creditsQuery);

  // Rename mutation (optimistic header update + studio-list refresh). Extracted
  // to `useRenameProject` so the cross-query invalidation (#1068) is unit-tested
  // in isolation rather than buried in this heavy page component.
  const renameMutation = useRenameProject(projectId);

  // ---- Project members (TopBar MembersStack) ----
  // Real member list backing the top-bar avatar stack + popover. The roster
  // is split across two endpoints (role relation + profiles) and merged into
  // the `Member` shape by `useProjectMembers`. The backend
  // `GET /projects/:id/members` is membership-gated; viewers can still read
  // the roster (the gating is on *mutations*, not the list).
  const { members } = useProjectMembers(projectId);
  // The same roster names the collaborators whose carets show up inside the
  // space bodies (#1882). Derived here rather than fetched again down there:
  // one query, one answer, and space bodies stay free of a data dependency.
  const collaboratorNames = useCollaboratorNamesFrom(members);

  // ---- Current user + Yjs meta + project messages ----
  const userId = useCurrentUserStore((s) => s.user?.id);
  const clearCurrentUser = useCurrentUserStore((s) => s.clear);
  // Chrome → canvas mailbox: the node-library dropdown posts the picked type
  // here; the canvas resolves the viewport-centre drop point (see CanvasSpace).
  const requestNodeCreate = useCanvasStore((s) => s.requestNodeCreate);
  // Upload-button path: chrome owns the hidden file picker (it must open
  // synchronously inside the button click to keep the browser's user-
  // activation) and posts the picked files to the canvas via this mailbox.
  const requestUpload = useCanvasStore((s) => s.requestUpload);
  const uploadInputRef = React.useRef<HTMLInputElement>(null);
  const {
    spaces,
    provider,
    users,
    following,
    synced: metaSynced,
    status: connectionStatus,
  } = useProjectMeta(projectId);
  // Somebody's `online` turning true is the one moment we know a name might be
  // new to us, so it is the one trigger for re-reading the roster (#1882).
  // Unconditional on purpose: no filtering on whether we already know the id,
  // which would have quietly kept showing the old name for everyone listed.
  useRosterRefreshOnJoin(projectId, users);
  // Archived, restored, a role changed: collab closes the documents and the
  // connection re-authenticates by itself, but the banner and the role gates
  // read the project query, so that is refetched too.
  useRefreshOnReauth(provider, projectId, onAuthenticated);
  // The top bar's credits are read again whenever the Studio's credits move.
  useProjectCreditsRefresh(projectId, provider);
  useProjectLiveUpdates(projectId, provider);
  useSceneLookSettlements(projectId, provider, userId);
  // The whole tab bar, held here and nowhere else. Every cell of the
  // transition table is one action on this reducer, so the strip and the
  // active tab have a single writer.
  // Seeded once: this element is keyed on the project, so arriving at another
  // one mounts a fresh workspace and the record is read here and nowhere else.
  const [tabs, dispatchTabs] = React.useReducer(reduceTabState, undefined, () =>
    initialTabState(readProjectTabs(userId, projectId)),
  );

  // The live Spaces, folded in as one event. First arrival opens the newest
  // Space; later ones drop tabs whose Space is gone and ignore Spaces other
  // people created. Gated on `metaSynced` because an unsynced document reads
  // as a project with no Spaces, and seeding off that would leave the bar
  // empty for good — every later arrival would then look like somebody else
  // creating one.
  //
  // What the strip opens on is settled by this first arrival, out of whatever
  // the browser was holding for this account and project.
  React.useEffect(() => {
    if (!metaSynced) return;
    dispatchTabs({ type: 'spaces', spaces });
  }, [metaSynced, spaces]);

  // A document card pressed in the chat opens its document here, where the
  // strip is held; a card whose document is gone or whose tab closed before
  // the document took it up is told so (inner#1509).
  const openSpace = React.useCallback((spaceId: string) => {
    dispatchTabs({ type: 'open', spaceId });
  }, []);
  useDocumentProposalRouting(spaces, tabs.openIds, tabs.activeId, openSpace, metaSynced);
  // Setting cards waiting for another document go there the same way (inner#2142 design 6.5).
  const settingLandings = useDocumentSettingLandings((s) => s.pending);
  const waitingLandings = React.useMemo(
    () => Object.values(settingLandings).map((landing) => ({ id: landing.id, spaceId: landing.spaceId, showsOnly: false })),
    [settingLandings],
  );
  const reportLanding = React.useCallback((id: string, end: RoutingEnd) => useDocumentSettingLandings.getState().report(id, { outcome: end }), []);
  useDocumentRouting(waitingLandings, reportLanding, spaces, tabs.openIds, tabs.activeId, openSpace, metaSynced);
  // A 3D capture's "View" press opens its canvas here, where the strip is held (#1411).
  useCanvasRevealRouting(spaces, tabs.activeId, openSpace, metaSynced);
  useAnnotationOpenRouting(spaces, openSpace, metaSynced);
  // "Make in Motion", "Open in Motion" and a canvas video's "Open source animation" open or make a Motion Space
  // here (#1490 design §8.5); a Space this page makes is reported to the request when its token comes back.
  const createSpaceRef = React.useRef<(type: SpaceType, name: string) => Promise<void>>(() => Promise.resolve());
  const createForRequest = React.useCallback((type: SpaceType, name: string): Promise<void> => createSpaceRef.current(type, name), []);
  const openRequestRouting = useSpaceOpenRequestRouting(spaces, tabs.activeId, metaSynced, openSpace, createForRequest);
  const openRequests = React.useRef(openRequestRouting);
  openRequests.current = openRequestRouting;

  // ---- Following a member (#920) ----
  // This tab's Space in front and whom this user follows go out on the meta
  // awareness, the latter only for collab to keep the meta document's
  // following table, which is what every peer reads; following someone takes this strip to their Space and stops
  // when they go offline, leave the project or start following someone.
  const metaAwareness = provider?.awareness ?? null;
  usePublishView(metaAwareness, tabs.activeId);
  const followedUserId = useFollowStore((s) => s.targetUserId);
  const onlineUserIds = React.useMemo(
    () => new Set([...users.values()].filter((u) => u.online).map((u) => u.id)),
    [users],
  );
  const memberViews = useMemberViews(metaAwareness, following);
  const leaderView = followedUserId === null ? undefined : memberViews.get(followedUserId);
  const leaderSpaceId = leaderView?.spaceId ?? null;
  const openFollowedSpace = React.useCallback((spaceId: string) => {
    dispatchTabs({ type: 'open', spaceId, byFollow: true });
  }, []);
  useFollowRouting({
    following: followedUserId !== null,
    leaderSpaceId,
    spaces,
    activeId: tabs.activeId,
    ready: tabs.ready,
    persist: tabs.persist,
    byFollow: tabs.byFollow,
    open: openFollowedSpace,
  });
  const memberNames = React.useMemo(() => new Map(members.map((m) => [m.userId, m.name])), [members]);
  // Whom each member follows here: it dims View in the member list and stops
  // following a leader who follows someone.
  const followTargets = React.useMemo(() => {
    const out = new Map<string, FollowOther>();
    for (const [memberId, view] of memberViews) {
      const other = followTarget(view.following, userId, memberNames);
      if (other !== null) out.set(memberId, other);
    }
    return out;
  }, [memberViews, userId, memberNames]);
  // The roster is empty until it loads, and a loaded one always lists at least this user.
  useFollowLeaderPresence({
    onlineUserIds,
    memberNames,
    synced: metaSynced && memberNames.size > 0,
    leaderFollows: followedUserId === null ? null : followTargets.get(followedUserId) ?? null,
  });
  useFollowExitToast();

  // Hand the strip back to the browser so the next visit opens on it. Held
  // until `ready`, because the strip is empty before the Spaces arrive and
  // storing that would erase what is being restored, and until `persist`,
  // which is false for a strip that changed because Spaces left rather than
  // because the user did something.
  React.useEffect(() => {
    if (!tabs.ready || !tabs.persist) return;
    writeOpenTabs(userId, projectId, tabs.openIds, tabs.activeId);
  }, [userId, projectId, tabs.ready, tabs.persist, tabs.openIds, tabs.activeId]);

  /**
   * Send a Space-lifecycle RPC over the live meta-doc Hocuspocus
   * connection. Always throws on failure, and always shows a toast first, so
   * a caller's `.catch()` is there for its own cleanup, not to tell the user.
   * There are three ways to fail and all three
   * go through here: the provider is not mounted yet (the UI gates actions
   * behind `synced`), the request never came back (`sendSpaceRpc` rejects on
   * its 10s timeout, or the transport throws), or the server answered no.
   */
  const callRpc = React.useCallback(
    async (
      req: Parameters<typeof sendSpaceRpc>[1],
      errorToastKey: string,
    ): Promise<SpaceRpcResponse> => {
      if (!provider) {
        // Surface a toast on the "no provider yet" path too - without this
        // the catch block in callers received a silent `Error('notSynced')`
        // and (because `err.message.length > 0`) the fallback toast was
        // skipped, leaving the user staring at a dismissed dialog and no
        // explanation (2026-05-25 P0 silent-fail).
        const msg = t('project.space.error.notSynced');
        toast.error(t(errorToastKey), { description: msg });
        throw new Error(msg);
      }
      let res: SpaceRpcResponse;
      try {
        res = await sendSpaceRpc(provider, req);
      } catch (err) {
        // A rejection means the request never got an answer — the 10s
        // timeout, or the socket refusing to carry it. Without this the
        // rejection travelled straight out of the await, past both toasts
        // below, into a caller's empty catch: with the network down a user
        // could close a tab and never hear anything back (real-browser
        // smoke, 2026-08-03). The thrown message is a developer string, so
        // the user gets a written one instead.
        toast.error(t(errorToastKey), {
          description: t('project.space.error.unreachable'),
        });
        throw err;
      }
      if (!res.ok) {
        // The server's message is a developer string in English; the user
        // gets a line in their own language for the codes they can act on.
        const notice = spaceRpcFailureNotice(req.type, res.error.code);
        if (notice.level === 'warning') {
          toast.warning(t(notice.messageKey, { max: MAX_SPACES_PER_PROJECT }));
        } else {
          toast.error(t(errorToastKey), {
            description: notice.descriptionKey ? t(notice.descriptionKey) : undefined,
          });
        }
        throw new Error(res.error.message);
      }
      return res;
    },
    [provider, t],
  );


  // The tabs the strip paints: each open id resolved against the live
  // Spaces. The reducer already drops ids whose Space is gone, so this only
  // turns ids into entries.
  const openTabs: ReadonlyArray<ProjectSpace> = React.useMemo(
    () =>
      tabs.openIds
        .map((id) => spaces.find((s) => s.id === id))
        .filter((s): s is ProjectSpace => Boolean(s)),
    [tabs.openIds, spaces],
  );

  // The bodies in an order the strip cannot change: a body React moves is
  // taken off the page and put back, which resets every scroll position in it.
  // Opening or closing a tab only adds or removes one.
  const openBodies: ReadonlyArray<ProjectSpace> = React.useMemo(
    () => [...openTabs].sort((a, b) => (a.id < b.id ? -1 : 1)),
    [openTabs],
  );

  const activeSpace: ProjectSpace | undefined = openTabs.find(
    (s) => s.id === tabs.activeId,
  );

  // What an annotation's "Assign to Agent" sends beside the message: the Spaces as they stand at the press,
  // cut to the server's limits, as a send from the Agent box (inner#2413).
  const assignSource = React.useRef({ activeSpace, spaces });
  assignSource.current = { activeSpace, spaces };
  const assignHost = React.useMemo(
    () => ({
      projectId,
      readSpaces: async () => {
        const read = readSpaceContext({ projectId, ...assignSource.current });
        const limits = await chatApi.streamConfig().catch(() => null);
        return limits === null ? null : clipSpaceContext(read, limits);
      },
    }),
    [projectId],
  );
  React.useEffect(() => watchFinishedAssignments(), []);

  // The Agent's reads of Spaces are answered for as long as this page is open,
  // the Agent column collapsed or not, once the Space list has synced and for
  // a user the Agent column is shown to (inner#2258).
  useSpaceReadWatcher(projectId, activeSpace, spaces, metaSynced, contentReadOnly);

  // The tabs that have been on screen since they opened. A tab's body mounts
  // the first time it is on screen, so restoring a strip of many tabs mounts
  // one body, not all of them.
  const [visited, setVisited] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  );
  if (activeSpace !== undefined && !visited.has(activeSpace.id)) {
    setVisited(new Set(visited).add(activeSpace.id));
  }

  // The left menu acts on the canvas on screen, so it reads that canvas's own
  // session; with no canvas on screen it reads one that never changes.
  const activeCanvasSession =
    activeSpace?.type === 'canvas'
      ? canvasSessions.of(activeSpace.id)
      : NO_CANVAS_SESSION;
  const startAnnotationPlacement = useStore(
    activeCanvasSession,
    (s) => s.startAnnotationPlacement,
  );
  const endAnnotationPlacement = useStore(
    activeCanvasSession,
    (s) => s.endAnnotationPlacement,
  );
  // The chrome half of the placing mode: the canvas owns the flag, the menu
  // has to show which button it belongs to (design §6.4.1).
  const placingAnnotation = useStore(activeCanvasSession, (s) => s.placingAnnotation);
  // A running reference pick slides the floating chrome out of the way
  // (batch-2 item 13): the canvas is a selection surface for that session and
  // the menus would only distract / steal clicks. Boolean selector so chrome
  // re-renders on pick enter/exit only, not on every picked-node change.
  // Any canvas pick (reference or style) turns the canvas into a selection
  // surface, so chrome menus are concealed for the duration of either.
  const picking = useStore(activeCanvasSession, (s) => s.pickSession !== null);

  // Discard the in-memory state of a tab once it has left the strip —
  // whether the user closed it or the Space was deleted out from under it.
  //
  // Driven by the list rather than by the close handler so both paths are
  // the same event. Both caches are keyed by doc name and evicting an
  // unknown name is a no-op, so both are called without checking the Space
  // type.
  const previousOpenTabIdsRef = React.useRef<readonly string[]>(tabs.openIds);
  React.useEffect(() => {
    const openTabIds = tabs.openIds;
    const departed = previousOpenTabIdsRef.current.filter(
      (id) => !openTabIds.includes(id),
    );
    previousOpenTabIdsRef.current = openTabIds;
    for (const id of departed) {
      evictModelImportController(docName.threeDSpace(projectId, id));
      evictSceneSession(docName.threeDSpace(projectId, id));
      evictCanvasUndoManager(docName.canvasSpace(projectId, id));
      evictDocumentEditor(docName.documentSpace(projectId, id));
      evictTimelineEditSession(docName.timelineSpace(projectId, id));
      evictTimelineUploads(docName.timelineSpace(projectId, id));
      canvasSessions.drop(id);
      canvasGraphs.drop(id);
      endSpaceKeptEditors(id);
    }
    if (departed.length > 0) {
      setVisited((prev) => new Set([...prev].filter((id) => !departed.includes(id))));
    }
  }, [projectId, userId, tabs.openIds]);

  // Note: NO URL ↔ active-space reconcile. Space is a type/template, not a
  // route segment (a product decision). What survives a reload is the whole strip, and it comes
  // from this browser's storage rather than from the address — a URL carries
  // one Space, and pasting it to somebody else would hand them a strip that
  // is not theirs. URL stays `/project/:id`.

  // ---- Loading overlay tracking ----
  const spaceOpInProgress = useUIStore((s) => s.spaceOpInProgress);
  const setSpaceOpInProgress = useUIStore((s) => s.setSpaceOpInProgress);


  const pendingCreateTokenRef = React.useRef<string | null>(null);

  // Claim the Space this machine asked for, and dismiss the create
  // overlay, when it shows up in the live Yjs spaces map.
  //
  // The match is on the claim token, not on the id: the server mints ids
  // now, so this machine never knew the id in advance. The token was
  // generated here per click and travels out with the request and back
  // in the broadcast, so of everyone watching this map, only the machine
  // that asked recognises the entry. Matching on `createdBy` would not
  // do — the same person signed in on three machines matches all three,
  // and all three would open the tab.
  //
  // Delete intentionally has no overlay (fast op, the tab vanishing is
  // the user-visible signal).
  React.useEffect(() => {
    if (spaceOpInProgress !== 'creating' || !pendingCreateTokenRef.current) {
      return;
    }
    const token = pendingCreateTokenRef.current;
    const mine = spaces.find((s) => s.claimToken === token);
    if (!mine) return;
    pendingCreateTokenRef.current = null;
    setSpaceOpInProgress(null);
    // The token says WHICH Space the create produced; showing it is this
    // page's own business and cannot fail.
    dispatchTabs({ type: 'open', spaceId: mine.id });
    openRequests.current.created(mine.id);
  }, [spaces, spaceOpInProgress, setSpaceOpInProgress]);

  // Safety timeout - if the collab broadcast never lands, free the UI
  // and surface a toast so the user can retry rather than stare at a
  // wedged spinner.
  React.useEffect(() => {
    if (spaceOpInProgress === null) return;
    const handle = setTimeout(() => {
      setSpaceOpInProgress(null);
      pendingCreateTokenRef.current = null;
      openRequests.current.createFailed();
      toast.error(t('project.space.timeout.create'), {
        description: t('project.space.timeout.retry'),
      });
    }, SPACE_OP_TIMEOUT_MS);
    return () => clearTimeout(handle);
  }, [spaceOpInProgress, setSpaceOpInProgress, t]);

  const leaveGuard = React.useRef<LeaveProjectGuardHandle>(null);
  /**
   * Requests the Project's refresh confirmation.
   * @throws {Error} Propagates reload failures.
   */
  const requestRefresh = React.useCallback((): void => { leaveGuard.current?.requestRefresh(); }, []);

  // ---- Local view UI state ----
  const collapsed = useUIStore((s) => s.chatPanelCollapsed);
  // Called unconditionally: the width outlives the column being collapsed, and
  // a collapsed column is exactly the case where nothing may write it.
  const agentColumnWidth = useAgentColumnWidth();
  // Zoom is owned by the canvas (the ReactFlow viewport): the canvas mirrors the
  // live zoom into the store for this read-out, and the toolbar posts zoom
  // commands back through the store mailbox (consumed inside the canvas).
  const zoom = useCanvasStore((s) => s.zoom);
  const requestViewportCommand = useCanvasStore(
    (s) => s.requestViewportCommand,
  );
  // Undo/redo availability is mirrored by the canvas (which owns the per-space
  // undo manager); the toolbar posts commands back through the store mailbox.
  const canUndo = useCanvasStore((s) => s.canUndo);
  const canRedo = useCanvasStore((s) => s.canRedo);
  const canTidyUp = useCanvasStore((s) => s.canTidyUp);
  const requestTidyUp = useCanvasStore((s) => s.requestTidyUp);
  const requestHistoryCommand = useCanvasStore(
    (s) => s.requestHistoryCommand,
  );
  // Minimap visibility + snap-to-grid live in the canvas store (single source,
  // #1548): the toolbar toggles them here, the canvas reads them off the store
  // (the previous local useState for snap never reached the canvas — dead toggle).
  const minimapVisible = useCanvasStore((s) => s.minimapVisible);
  const toggleMinimap = useCanvasStore((s) => s.toggleMinimap);
  const snapToGrid = useCanvasStore((s) => s.snapToGrid);
  const toggleSnapToGrid = useCanvasStore((s) => s.toggleSnapToGrid);

  // ---- Handlers ----

  /**
   * Show a Space: from the drawer, from the strip, or right after creating
   * one. Opening a tab and switching to it are the same gesture and both
   * are instant — nothing about the tab bar rides the wire.
   * @param id - The Space to show.
   */
  const onActivate = (id: string): void => {
    dispatchTabs({ type: 'open', spaceId: id });
  };

  /**
   * Lay a released drag over the strip. It takes effect at once — there is
   * nothing to confirm and nothing to roll back.
   * @param spaceId - The tab that moved.
   * @param beforeSpaceId - The tab it landed in front of, null for the end.
   * @returns Nothing.
   */
  const onReorderTab = React.useCallback(
    (spaceId: string, beforeSpaceId: string | null): void => {
      dispatchTabs({ type: 'reorder', spaceId, beforeSpaceId });
    },
    [],
  );

  /**
   * Close a Space tab — does NOT delete the Space, it only leaves this
   * browser tab's strip.
   * @param id - The Space to drop from the strip.
   */
  const onCloseTab = (id: string): void => {
    // Block closing a space tab while it has an in-flight FRONT-END operation
    // (e.g. an upload). Closing a tab detaches that space's Yjs doc; if the user
    // never reopens the space, the operation's local write-back never syncs =
    // lost work (#1617). Backend AIGC is unaffected — it writes back through the
    // server-side collab doc, independent of the tab — so it is deliberately not
    // tracked in this registry (only front-end operations register).
    if (useSpaceOperationsStore.getState().hasOperations(id)) {
      toast.warning(t('canvas.close.operationInProgress'));
      return;
    }
    // The in-memory state this tab accumulated (canvas undo manager, document
    // editor with its undo stack and selection) is discarded by the effect
    // that watches the strip, so closing and deleting reach it the same way.
    dispatchTabs({ type: 'close', spaceId: id });
  };

  /**
   * Create a Space - `space:create` RPC carrying a claim token this machine
   * generates. The server mints the id and writes the entry under the system
   * user; the effect above recognises the token in the broadcast, opens the
   * new tab and dismisses the overlay.
   * @param type - The Space template type to instantiate.
   * @param name - The display name for the new Space.
   */
  const onCreateSpace = async (
    type: SpaceType,
    name: string,
  ): Promise<void> => {
    setSpaceOpInProgress('creating');
    // The server mints the id, so this machine has nothing to watch for
    // except the token it is about to send. Only this machine has it.
    // `newId` and not `crypto.randomUUID`: same v4 shape, but it is the
    // generator the rest of the app uses, and it works outside a secure
    // context where `crypto.randomUUID` is undefined.
    const claimToken = newId();
    // Pin the token BEFORE the RPC await - Yjs sync from collab can race
    // ahead of the RPC ack (collab broadcasts the meta-doc mutation as
    // soon as space-rpc transact runs, which often beats the
    // RPC response by a few ms). If we only set the ref
    // after `await callRpc`, the spaces-watching effect re-runs on the
    // Yjs update with the ref still null, misses the match, and the
    // safety timeout (SPACE_OP_TIMEOUT_MS) fires even though everything
    // succeeded.
    pendingCreateTokenRef.current = claimToken;
    try {
      await callRpc(
        {
          type: 'space:create',
          payload: { type, name, claimToken },
        },
        'project.space.error.create',
      );
    } catch (err) {
      // callRpc has already told the user, on every way it fails.
      setSpaceOpInProgress(null);
      pendingCreateTokenRef.current = null;
      throw err;
    }
  };

  createSpaceRef.current = onCreateSpace;

  /** Soft-delete a Space - `space:delete` RPC. */
  /**
   * Delete is fast (~50-200ms) and already self-evident in the UI -
   * the deleted tab vanishes the moment Yjs sync lands. Showing the
   * full-screen LoadingOverlay for that window just flashes a black
   * backdrop in and out, which the user reads as flicker rather than
   * progress. Instead the SpaceDrawer's delete confirm dialog stays open
   * while this RPC runs, its delete button spinning and swallowing presses.
   *
   * Errors still surface - callRpc raises a toast on RPC failure.
   * @param spaceId - The id of the Space to soft-delete.
   */
  const onDeleteSpace = async (spaceId: string): Promise<void> => {
    await callRpc(
      { type: 'space:delete', payload: { spaceId } },
      'spaces.drawer.action.deleteFail',
    );
  };

  /**
   * Toggle Space lock - `space:lock` RPC (lock + unlock same handler).
   * @param spaceId - The id of the Space to lock or unlock.
   * @param locked - The desired lock state (true to lock, false to unlock).
   */
  const onSetSpaceLocked = async (
    spaceId: string,
    locked: boolean,
  ): Promise<void> => {
    await callRpc(
      { type: 'space:lock', payload: { spaceId, locked } },
      locked
        ? 'spaces.drawer.action.lockFail'
        : 'spaces.drawer.action.unlockFail',
    );
  };

  /**
   * Rename a Space's name - `space:rename` RPC. Caller role ≥ edit.
   * Locked Spaces refuse rename on the server side and the failure
   * toast surfaces via callRpc. The 80-char cap mirrors the project
   * title - enforced both on the client (`SPACE_NAME_MAX_LEN`) and
   * on the server (`SpaceRenamePayloadSchema`).
   * @param spaceId - The id of the Space to rename.
   * @param name - The new Space name (capped at 80 chars).
   */
  const onRenameSpace = async (
    spaceId: string,
    name: string,
  ): Promise<void> => {
    await callRpc(
      { type: 'space:rename', payload: { spaceId, name } },
      'spaces.rename.error.failed',
    );
  };

  /**
   * Owner-only: restore a soft-deleted Space - `space:restore` RPC.
   * @param spaceId - The id of the soft-deleted Space to restore.
   */
  const onRestoreSpace = async (spaceId: string): Promise<void> => {
    await callRpc(
      { type: 'space:restore', payload: { spaceId } },
      'project.space.error.restore',
    );
  };

  // Defer project page mount until the websocket has reached a final
  // state (connected / authFailed / disconnected). Without this gate,
  // `connecting` (the initial state from useSocket) makes the banner +
  // overlay return null on first paint - the user sees a clean project
  // page for a few hundred ms, then banner + overlay pop in on the next
  // frame when auth fails (visible "page → flash banner+overlay"
  // jitter, 2026-05-26 user spec). Showing LoadingScreen during
  // `connecting` lets the final-state DOM mount atomically.
  if (connectionStatus === 'connecting') {
    return <LoadingScreen />;
  }

  // Whenever the banner is up, the workspace is covered, in both cases for the
  // same reason: what the user does there is not reaching the server right now.
  //
  //   authFailed   - every mutation silently fails; the same expired token
  //                  goes to the API and to collab. Nothing typed here will be
  //                  saved, and no reconnect changes that.
  //   disconnected - the writes queue up locally and go out on reconnect, so
  //                  nothing is lost — but until then the user is alone with
  //                  their edits and nobody else can see them, which is worth
  //                  saying rather than leaving them to discover.
  //
  // Keeping the two conditions identical to the banner's is the point:
  // `ConnectionBanner` states they are a pair that must appear and disappear
  // on the same frame. They were not, and only the banner half showed on a
  // dropped connection.
  //
  // Cover it with a full-area `bg-overlay` overlay that
  // (a) matches the LoadingOverlay / Dialog backdrop dim pattern used
  //     elsewhere in the app (single visual vocabulary for "blocked"),
  // (b) is unmistakable at a glance, which is the entire job: once the user can
  //     see that something is wrong, the requirement is met and there is
  //     nothing left to solve. Being opaque it also takes the pointer, so the
  //     workspace is not clickable while it shows — a side effect of covering
  //     the screen, not a goal, and no work goes into either blocking input
  //     more thoroughly or letting it through (user 2026-08-02),
  // (c) surfaces the OS-level "not-allowed" cursor on hover so users
  //     get an instant, language-agnostic affordance that this region is not
  //     going to reach the server right now.
  // Banner itself sits OUTSIDE the wrapper so its "re-login" / "refresh"
  // actions stay clickable.
  const workspaceDisabled =
    connectionStatus === 'authFailed' || connectionStatus === 'disconnected';

  return (
    // Every editor on this page resolves collaborator names from here. Wrapping
    // the whole page rather than the space body is deliberate: any editor added
    // anywhere below gets it without a single layer in between having to know
    // it exists, which is the property the prop chain could not give us.
    <CollaboratorNamesProvider value={collaboratorNames}>
      {/*
        The floor is what keeps both regions usable: below it neither side may
        be squeezed further, so the page scrolls sideways and the top bar goes
        with it. It is a constant — collapsing the Agent column does not lower
        it, or the scrollbar would appear and disappear every time the column
        is toggled.

        That sideways scrolling happens in our own scroller rather than in the
        document, which is the rule for every visible scroller in the app: the
        bar the browser draws down the bottom of a window looks different in
        every engine. It also keeps `documentElement` from overflowing at all,
        so the page below is sized off the viewport without a horizontal bar
        eating into the bottom of it.
      */}
      <ScrollArea scrollbars='horizontal' className='h-full w-full'>
        {/*
          Sized off the viewport rather than off its parent. Radix wraps the
          children in a `display: table` div, and a table takes its size from
          its content — a percentage height inside it resolves against a height
          the table does not have yet, so the whole `flex-1 min-h-0` chain
          below loses its bound and the page grows to whatever its content
          happens to add up to (measured: 2283px tall in an 800px window).

          `100vw` and `100vh` are exact here because the document itself no
          longer scrolls in either direction: the scroller above owns the
          sideways overflow, so neither a horizontal bar eats into the height
          nor a vertical one into the width.
        */}
        <div
          className='flex h-screen w-screen flex-col bg-background text-foreground'
          style={{ minWidth: `${PAGE_MIN_WIDTH}px` }}
          data-testid='project-page'
        >
          <LeaveProjectGuard ref={leaveGuard} />
          <ConnectionBanner
            status={connectionStatus}
            onReload={requestRefresh}
            // The connection was refused, which this banner answers with
            // "sign in again": drop the stored account on this device (local
            // only, no server logout) so the sign-in page does not act for it.
            // ProtectedRoute then sends the user to /login with this address
            // as `?next=`.
            onReLogin={clearCurrentUser}
          />
          {/*
        Nothing reaches INTO this element to disable it when the connection
        drops — no `inert`, no `aria-hidden`, no `disabled`. The first two were
        tried and removed: `inert` stops the whole subtree receiving input,
        which pulls focus out of whatever the user was typing in and kills IME
        composition mid-word. The curtain takes the pointer but not the
        keyboard, so someone already typing can carry on — and telling the user
        something is wrong is the whole requirement, which the curtain meets by
        being on screen. Showing the problem where it is and reaching into
        nothing else is the rule (decision 2026-08-02).

        The curtain rendered below DOES cover this element, so the workspace is
        not clickable while it shows. That is the curtain being opaque, not
        something done to the workspace.

        A dropped connection loses nothing: the provider re-syncs on every
        reconnect, so edits made offline arrive when it comes back. A REFUSED
        one is different — the server drops those updates and there is no
        reconnect that fixes it — which is why the banner tells the user rather
        than leaving them to find out.

        `data-workspace` is a stable hook for tests to find this element in
        BOTH states: `data-workspace-disabled` is conditional and cannot be
        selected on when absent, and a class list would pin the assertion to
        styling.
      */}
          <div
            className='relative flex min-h-0 flex-1 flex-col'
            data-workspace=''
            data-workspace-disabled={workspaceDisabled || undefined}
          >
            {archived ? (
              <ArchivedBanner projectId={projectId} canRestore={project.canRestore} />
            ) : null}
            <TopBar
              connectionStatus={connectionStatus}
              projectId={projectId}
              projectName={projectName}
              role={role}
              actualRole={actualRole}
              archived={archived}
              canRename={project.canManageMeta}
              canLeave={project.canLeave}
              canViewUsage={project.canViewUsage}
              credits={credits}
              onRename={(next) => renameMutation.mutate(next)}
              members={members}
              studioSlug={project.studioSlug}
              currentUserId={userId}
              onlineUserIds={onlineUserIds}
              followTargets={followTargets}
            />
            {/* Both panels are given `display: flex` and `overflow: visible`
            because the library's inner wrapper is a block box that hard-codes
            `overflow: auto`: left alone it breaks each side's height chain and
            adds a scroll container we never wrote. */}
            <AnnotationAssignProvider host={assignHost}>
              <Group
                orientation='horizontal'
                className='flex min-h-0 flex-1'
                elementRef={agentColumnWidth.groupRef}
                onLayoutChanged={agentColumnWidth.onLayoutChanged}
              >
                {/* Agent column is hidden for viewers (B model — not rendered,
              not just disabled) AND when the user has collapsed it. The
              backend gates agent chat on role; this hide is UX only. The
              handle goes with it: there is nothing to drag against once the
              column is gone, and the space region then has the row to itself. */}
                {collapsed || contentReadOnly ? null : (
                  <>
                    <Panel
                      id={AGENT_PANEL_ID}
                      panelRef={agentColumnWidth.panelRef}
                      defaultSize={agentColumnWidth.defaultSize}
                      minSize={`${AGENT_COLUMN_MIN_WIDTH}px`}
                      maxSize={`${AGENT_COLUMN_MAX_WIDTH}px`}
                      groupResizeBehavior='preserve-pixel-size'
                      style={PANEL_STYLE}
                    >
                      <AgentColumn projectId={projectId} projectName={projectName} activeSpace={activeSpace} spaces={spaces} />
                    </Panel>
                    {/* The line between the two columns. What answers a pointer
                  around it is wider than the line twice over: the transparent
                  ::before reaches 4px to each side, and the library grows the
                  1px hit rect to a total of `resizeTargetMinimumSize` (10px
                  for a mouse), which is about 4.5px to each side.

                  The `z-10` is what makes the right-hand half of that reach
                  real: the canvas pane is `position:absolute; z-index:1`, so
                  without it the pane paints over the half of the ::before that
                  hangs into the space region, and a press there lands on the
                  canvas in the DOM while the library still reads it as a drag.
                  The canvas then began a box selection, the library took the
                  pointer capture away, and the `pointerup` the canvas was
                  waiting for went to the handle instead — leaving a selection
                  box being drawn under a pointer with no button held.

                  Double-click is off: the library
                  resizes imperatively there, which does not count as a user
                  gesture, so the width would be restored a frame later — the
                  user would see it flick and come back. */}
                    <ResizeSeparator
                      disableDoubleClick
                      aria-label={t('chrome.aria.agentColumnWidth')}
                      style={{ width: RESIZE_HANDLE_WIDTH }}
                      className={
                        'relative z-10 flex-none cursor-col-resize bg-border '
                    + 'transition-colors duration-[var(--duration-fast)] '
                    + 'before:absolute before:inset-y-0 before:-inset-x-1 before:content-[\'\'] '
                    + 'hover:bg-active-border active:bg-active-border '
                    + 'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
                      }
                    />
                  </>
                )}
                {/* The other of the two regions a keyboard or clipboard event can
              belong to. The tab bar sits inside it, which is what makes the
              tabs part of the space region without a rule of their own. */}
                <Panel
                  minSize={`${SPACE_MIN_WIDTH}px`}
                  style={PANEL_STYLE}
                >
                  <EditRightProvider value={!contentReadOnly}>
                    <section
                      className='flex min-w-0 flex-1 flex-col'
                      data-region='space'
                    >
                      <SpaceTabBar
                        spaces={openTabs}
                        allSpaces={spaces}
                        activeSpaceId={activeSpace?.id ?? ''}
                        projectId={projectId}
                        onActivate={onActivate}
                        onCreate={onCreateSpace}
                        onClose={onCloseTab}
                        onDeleteSpace={spaceReadOnly ? undefined : onDeleteSpace}
                        onSetSpaceLocked={spaceReadOnly ? undefined : onSetSpaceLocked}
                        onRenameSpace={spaceReadOnly ? undefined : onRenameSpace}
                        onReorder={onReorderTab}
                        metaProvider={provider}
                        currentUserRole={space.role}
                        onRestoreSpace={onRestoreSpace}
                      />
                      {/* overflow-hidden: the pick-mode chrome slide-out (batch-2 item
                13) must exit THROUGH this section's edges — without the clip
                the left menu slides on top of the chat sidebar instead of
                disappearing (caught by the real-browser screenshot). Floating
                UI that must escape the box (menus / tooltips) portals to
                document.body and is unaffected. */}
                      <div className='relative flex flex-1 flex-col overflow-hidden'>
                        <FollowBar spaceType={activeSpace?.type ?? null} />
                        <div className='relative min-h-0 flex-1'>
                          {/* The desktop Downloads panel's default place: past the canvas's floating menu (52px at --space-5). */}
                          <DownloadPanelAnchor className={activeSpace?.type === 'canvas' ? 'inset-s-[calc(var(--space-5)+52px+var(--space-6))]' : undefined} />
                          {/* Every open tab holds its document's connection; the
                    one on screen shows its body, and a tab switched away from
                    keeps its body mounted and hidden (inner#1235). */}
                          <ProjectRpcProvider send={callRpc}>
                            {openBodies.map((tab) => (
                              <OpenSpace
                                key={tab.id}
                                projectId={projectId}
                                spaceId={tab.id}
                                type={tab.type}
                                active={tab.id === activeSpace?.id}
                                visited={visited.has(tab.id)}
                                readOnly={spaceReadOnly}
                                myRole={space.role}
                                archived={space.archived}
                              />
                            ))}
                          </ProjectRpcProvider>
                          {activeSpace ? null : (
                            <div
                              data-testid='no-active-space'
                              className='flex h-full w-full items-center justify-center text-sm text-muted-foreground'
                            >
                              {t('project.space.noActive')}
                            </div>
                          )}
                          {activeSpace?.type === 'canvas' ? (
                            <>
                              <input
                                ref={uploadInputRef}
                                type='file'
                                multiple
                                accept={`${uploadAcceptFor('all')},text/*`}
                                hidden
                                data-testid='canvas-upload-input'
                                onChange={(e) => {
                                  const files = e.target.files;
                                  if (files && files.length > 0) {
                                    requestUpload([...files]);
                                  }
                                  // Reset so picking the same file again re-fires change.
                                  e.target.value = '';
                                }}
                              />
                              <LeftFloatingMenu
                                disabled={spaceReadOnly}
                                commentEnabled={canComment(space.role)}
                                archived={space.archived}
                                concealed={picking}
                                armedTool={placingAnnotation ? 'comment' : undefined}
                                onCreateNode={requestNodeCreate}
                                onPick={(tool) => {
                                  // Open the file picker synchronously inside the click so
                                  // the browser keeps user-activation; the canvas fulfils
                                  // the picked files via the upload mailbox.
                                  if (tool === 'upload') uploadInputRef.current?.click();
                                  // Arm the annotation tool; the canvas is waiting for the
                                  // click that says where the note goes (#1881 §6.4).
                                  // The lit button is the third way back out, beside
                                  // Escape and dropping the note — pressing the tool
                                  // that is already in hand puts it down.
                                  if (tool === 'comment') {
                                    if (placingAnnotation) endAnnotationPlacement();
                                    else startAnnotationPlacement();
                                  }
                                  // Comment is the one button here that arms a mode, so
                                  // it is the one that wears a pressed state; upload is
                                  // fire and forget. The node-library (`nodes`) button
                                  // owns its own dropdown, and the shortcuts button its
                                  // own dialog.
                                }}
                              />
                              <ViewportToolbar
                                zoom={zoom}
                                concealed={picking}
                                minimapVisible={minimapVisible}
                                snapToGrid={snapToGrid}
                                canUndo={canUndo}
                                canRedo={canRedo}
                                onZoomIn={() => requestViewportCommand('zoomIn')}
                                onZoomOut={() => requestViewportCommand('zoomOut')}
                                onZoomChange={(z) => requestViewportCommand({ zoomTo: z })}
                                onFit={() => requestViewportCommand('fit')}
                                canTidyUp={canTidyUp}
                                onTidyUp={requestTidyUp}
                                onToggleSnap={toggleSnapToGrid}
                                onToggleMinimap={toggleMinimap}
                                onUndo={() => requestHistoryCommand('undo')}
                                onRedo={() => requestHistoryCommand('redo')}
                              />
                            </>
                          ) : null}
                        </div>
                      </div>
                    </section>
                  </EditRightProvider>
                </Panel>
              </Group>
            </AnnotationAssignProvider>
            {/* A visual signal that something is wrong — that is the whole job, and
            once the user can see it the job is done. Being opaque, it does also
            take the pointer, so the workspace is not clickable while it shows.
            That is a side effect of covering the screen, not a goal: nothing
            here works to block input, and nothing here works to let it
            through either. */}
            {workspaceDisabled ? (
              <div
                className='absolute inset-0 z-40 cursor-not-allowed bg-overlay'
                data-testid='workspace-disabled-overlay'
              />
            ) : null}
          </div>
          {spaceOpInProgress === 'creating' ? (
            <LoadingOverlay
              message={t('project.space.loading.create')}
              testId='creating-space-overlay'
            />
          ) : null}
        </div>
      </ScrollArea>
    </CollaboratorNamesProvider>
  );
}
