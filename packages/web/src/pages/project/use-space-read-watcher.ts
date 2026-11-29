// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ChatSpaceContext } from '@breatic/shared';

import { chatApi } from '@web/data/api/chat';
import type { StreamConfig } from '@web/data/api/chat';
import { useCollabSocketContext } from '@web/data/yjs/collab-socket';
import type { ProjectSpace } from '@web/data/yjs/project-meta';
import { clipSpaceContext, readSpaceContext } from '@web/pages/project/chat/space-context';
import { readRequestedSpaces } from '@web/pages/project/chat/space-request-read';
import { spaceReadWatcher } from '@web/stores/space-read-watcher';

/**
 * Answer the Agent's reads of Spaces for as long as the Project page is open,
 * whether or not the Agent column shows the conversation (inner#2258).
 * @param projectId - The project.
 * @param activeSpace - The Space whose tab is active, if any.
 * @param spaces - Every Space in the project.
 */
export function useSpaceReadWatcher(projectId: string, activeSpace: ProjectSpace | undefined, spaces: readonly ProjectSpace[]): void {
  const queryClient = useQueryClient();
  const { url } = useCollabSocketContext();
  // Read through a ref when a read starts: the watcher outlives renders, and
  // the Spaces and the address it reads with are the ones standing then.
  const source = React.useRef({ activeSpace, spaces, url });
  source.current = { activeSpace, spaces, url };
  React.useEffect(() => {
    // The limits the last read was cut to, which the answer's Space list is cut to as well.
    let limits: StreamConfig | null = null;
    return spaceReadWatcher.open(projectId, {
      read: async (_conversationId, input, signal) => {
        limits = await chatApi.streamConfig();
        return readRequestedSpaces({
          projectId,
          spaces: source.current.spaces,
          requested: input.spaces,
          queryClient,
          url: source.current.url,
          limits,
          signal,
        });
      },
      spaces: (): ChatSpaceContext =>
        limits === null
          ? {}
          : clipSpaceContext(readSpaceContext({ projectId, activeSpace: source.current.activeSpace, spaces: source.current.spaces }), limits),
    });
  }, [projectId, queryClient]);
}
