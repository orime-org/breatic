// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { SPACE_TASKS_TYPES, type ProjectRole, type SpaceType } from '@breatic/shared';

import { useDocGeneration } from '@web/data/yjs/doc-size';
import { getDoc } from '@web/data/yjs/manager';
import {
  DOC_NAME_BUILDERS,
  SpaceConnectionContext,
} from '@web/data/yjs/space-connection';
import { useSocket } from '@web/data/yjs/use-socket';
import { SceneConnectionLifetime } from '@web/data/yjs/scene-lifetime';
import { SpaceOutlet } from '@web/pages/project/SpaceOutlet';
import { CanvasActivityPublisher } from '@web/spaces/canvas/use-publish-activity';
import { SceneUploadProgressPublisher } from '@web/spaces/three-d/scene-upload-progress';
import { DocumentInterceptGuard } from '@web/spaces/document/DocumentInterceptGuard';
import { SpaceTasksWatcher } from '@web/pages/project/SpaceTasksWatcher';
import { AnnotationPlaceProvider } from '@web/features/annotation-mentions/use-annotation-notices';
import { MentionRosterProvider } from '@web/features/annotation-mentions/mention-names';
import { useProjectMembers } from '@web/data/use-project-members';

interface OpenSpaceProps {
  projectId: string;
  spaceId: string;
  type: SpaceType;
  /** Whether this is the tab on screen. */
  active: boolean;
  /** Whether this tab has been on screen since it was opened. */
  visited: boolean;
  /** Read-only mode for the current user; goes to the body. */
  readOnly?: boolean;
  /** The current user's role on the project; goes to the body. */
  myRole?: ProjectRole;
  /** Whether the project is archived; goes to the body. */
  archived?: boolean;
}

/**
 * Hold one Space document's connection on the shared collab socket for as
 * long as the tab is open, and hand it to everything rendered inside.
 * @param root0 - Connection props.
 * @param root0.name - Canonical document name to keep attached.
 * @param root0.children - What reads the connection.
 * @returns The children inside the connection context.
 */
export function SpaceConnection({
  name,
  children,
}: {
  name: string;
  children: React.ReactNode;
}): React.JSX.Element {
  const doc = React.useMemo(() => getDoc(name), [name]);
  const { provider, synced, hasEverSynced, status, writeAccess, authFailedReason } =
    useSocket({ name, doc });
  const connection = React.useMemo(
    () => ({ provider, synced, hasEverSynced, status, writeAccess, authFailedReason }),
    [provider, synced, hasEverSynced, status, writeAccess, authFailedReason],
  );
  return (
    <SpaceConnectionContext.Provider value={connection}>
      {children}
    </SpaceConnectionContext.Provider>
  );
}

/**
 * One open Space tab (inner#1235 §5.1).
 *
 * The tab holds its document's connection from open to close, whichever tab is
 * on screen, so a background tab stays live. Its body mounts the first time
 * the tab is on screen and from then on is hidden rather than unmounted when
 * the user switches away, so it comes back as it was left; closing the tab
 * unmounts it. After collab refuses an update the document is rebuilt and
 * everything here mounts again on the new one.
 *
 * Memoized: its props are all plain values, and the project page re-renders on
 * every zoom step of the canvas on screen; a hidden body would be rendered
 * again each time.
 * @param root0 - Tab props.
 * @param root0.projectId - Project the Space belongs to.
 * @param root0.spaceId - The Space.
 * @param root0.type - Space type; decides the document and the body.
 * @param root0.active - Whether this is the tab on screen.
 * @param root0.visited - Whether this tab has been on screen since it opened.
 * @param root0.readOnly - Read-only mode for the current user.
 * @param root0.myRole - The current user's role on the project.
 * @param root0.archived - Whether the project is archived.
 * @returns The tab's connection and, once visited, its body.
 */
export const OpenSpace = React.memo(function OpenSpace({
  projectId,
  spaceId,
  type,
  active,
  visited,
  readOnly,
  myRole,
  archived,
}: OpenSpaceProps): React.JSX.Element | null {
  const place = React.useMemo(() => ({ projectId, spaceId, spaceType: type }), [projectId, spaceId, type]);
  // Who annotations in this Space can mention, and the names mentions show (inner#2342).
  const { members } = useProjectMembers(projectId);
  const roster = React.useMemo(() => members.map((m) => ({ id: m.userId, name: m.name, avatarUrl: m.avatarUrl, handle: m.handle })), [members]);
  const body = visited ? (
    <React.Activity mode={active ? 'visible' : 'hidden'}>
      <AnnotationPlaceProvider place={place}>
        <MentionRosterProvider members={roster}>
          <SpaceOutlet
            projectId={projectId}
            spaceId={spaceId}
            type={type}
            readOnly={readOnly}
            myRole={myRole}
            archived={archived}
          />
        </MentionRosterProvider>
      </AnnotationPlaceProvider>
    </React.Activity>
  ) : null;
  const buildName = DOC_NAME_BUILDERS[type];
  const name = buildName?.(projectId, spaceId);
  // Collab refused an update and the document was rebuilt (inner#1790): the
  // whole subtree mounts again, so it opens the new document and provider.
  const generation = useDocGeneration(name ?? '');
  if (name === undefined) return body;
  return (
    <SpaceConnection key={generation} name={name}>
      {/* A document Space's editor outlives its body's mount, so what shuts it
        down is mounted with the tab — see `DocumentInterceptGuard`. */}
      {type === 'document' ? (
        <DocumentInterceptGuard projectId={projectId} spaceId={spaceId} />
      ) : null}
      {/* What this user is waiting on in a canvas Space stays on the peers'
        screens while another tab is on screen, so it is published with the tab. */}
      {type === 'canvas' ? <CanvasActivityPublisher spaceId={spaceId} /> : null}
      {type === '3d' ? <SceneConnectionLifetime name={name} readOnly={readOnly} /> : null}
      {/* A 3D Space's upload progress stays on the peers' screens while another tab is on screen. */}
      {type === '3d' ? <SceneUploadProgressPublisher projectId={projectId} spaceId={spaceId} name={name} /> : null}
      {/* Its background-work lists follow its document, on screen or not. */}
      {SPACE_TASKS_TYPES.has(type) ? <SpaceTasksWatcher projectId={projectId} spaceId={spaceId} name={name} /> : null}
      {body}
    </SpaceConnection>
  );
});
