// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { chatApi } from '@web/data/api/chat';
import { useCollabSocketContext } from '@web/data/yjs/collab-socket';
import type { ProjectSpace } from '@web/data/yjs/project-meta';
import { clipSpaceContext, readSpaceContext } from '@web/pages/project/chat/space-context';
import { readRequestedSpaces } from '@web/pages/project/chat/space-request-read';
import { spaceReadWatcher } from '@web/stores/space-read-watcher';

/**
 * Answer the Agent's reads of Spaces for as long as the Project page is open,
 * whether or not the Agent column shows the conversation (inner#2258). The
 * watcher opens once the Space list has synced, since an unsynced list reads
 * as a project with no Spaces, and never for a Viewer or Commenter, who has no Agent
 * column; it closes when either stops holding.
 * @param projectId - The project.
 * @param activeSpace - The Space whose tab is active, if any.
 * @param spaces - Every Space in the project.
 * @param synced - Whether the project's Space list has synced.
 * @param contentReadOnly - Whether the user cannot edit content (a Viewer or Commenter, or an archived project).
 */
export function useSpaceReadWatcher(
  projectId: string,
  activeSpace: ProjectSpace | undefined,
  spaces: readonly ProjectSpace[],
  synced: boolean,
  contentReadOnly: boolean,
): void {
  const queryClient = useQueryClient();
  const { url } = useCollabSocketContext();
  // Read through a ref when a read starts: the watcher outlives renders, and
  // the Spaces and the address it reads with are the ones standing then.
  const source = React.useRef({ activeSpace, spaces, url });
  source.current = { activeSpace, spaces, url };
  const answers = synced && !contentReadOnly;
  React.useEffect(
    () => {
      if (!answers) return undefined;
      return spaceReadWatcher.open(projectId, {
        read: async (input, signal) => {
          // One read of the limits: the Spaces read and the list beside them are cut to the same.
          const limits = await chatApi.streamConfig();
          const spaces = await readRequestedSpaces({
            projectId,
            spaces: source.current.spaces,
            requested: input.spaces,
            queryClient,
            url: source.current.url,
            limits,
            signal,
          });
          const { activeSpace, spaces: all } = source.current;
          return { spaces, context: clipSpaceContext(readSpaceContext({ projectId, activeSpace, spaces: all }), limits) };
        },
      });
    },
    [projectId, queryClient, answers],
  );
}
