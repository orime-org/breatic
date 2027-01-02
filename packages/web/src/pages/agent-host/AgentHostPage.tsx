// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import * as React from 'react';
import { httpRequest, newId, SSE_HEARTBEAT_MISSES_ALLOWED, type DesktopAgentHost, type DesktopLocalAgents, type DesktopProject } from '@breatic/shared';

import { chatApi, type StreamConfig } from '@web/data/api/chat';
import { localAgentApi } from '@web/data/api/local-agent';
import { currentAppVersion, fetchLatestAppVersion } from '@web/data/deployment/use-app-update';
import { CollabSocketProvider, useCollabSocketContext, workAsLocalAgent } from '@web/data/yjs/collab-socket';
import { corsUrl } from '@web/lib/cors-url';
import { getDesktopBridge } from '@web/lib/desktop-bridge';
import { openAgentHost } from '@web/pages/agent-host/agent-host';
import { startLocalRun } from '@web/pages/agent-host/local-run';
import { callAgentTool, PAGE_LENT_TOOLS } from '@web/pages/agent-host/page-tools';
import { holdSpaces } from '@web/pages/agent-host/space-hold';
import { useCurrentUserStore } from '@web/stores/current-user';

/** How long to wait before loading the page again when it could not start. */
const AGAIN_MS = 3_000;
/** The longest an attached file's download may take: a video of a few gigabytes on a slow line. */
const DOWNLOAD_MS = 3 * 3600 * 1000;

/**
 * Put a file the user attached in the web app into the Project's folder, piece
 * by piece as it comes.
 * @param host - The client.
 * @param project - The Project.
 * @param file - The file.
 * @param file.name - Its name.
 * @param file.url - Where it is.
 * @returns Its path in the folder, or null when it could not be had.
 */
export async function takeFile(host: Pick<DesktopAgentHost, 'giveBytes'>, project: DesktopProject, file: { name: string; url: string }): Promise<string | null> {
  const response = await httpRequest(corsUrl(file.url), { method: 'GET', credentials: 'omit' }, { replaySafe: true, timeoutMs: DOWNLOAD_MS });
  if (!response.ok || response.body === null) return null;
  const id = newId();
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return await host.giveBytes(project, { id, name: file.name, last: true }, new Uint8Array());
      await host.giveBytes(project, { id, name: file.name, last: false }, value);
    }
  } catch (err) {
    await host.giveBytes(project, { id, name: file.name, last: true }, null);
    throw err;
  }
}

/** What the round on this page runs with. */
interface PageRound {
  localAgents: DesktopLocalAgents;
  host: DesktopAgentHost;
  config: StreamConfig;
  userId: string;
  /** The collaboration address. */
  url: string;
  queryClient: QueryClient;
}

/**
 * Start taking local Agents' work on this page.
 * @param round - What it runs with.
 * @returns Ends it.
 */
function startRound(round: PageRound): () => void {
  const { localAgents, host, config, userId, url, queryClient } = round;
  return openAgentHost({
    api: localAgentApi,
    localAgents,
    agentHost: host,
    silentMs: config.heartbeatIntervalMs * SSE_HEARTBEAT_MISSES_ALLOWED,
    beatMs: config.heartbeatIntervalMs,
    startRun: ({ conversationId, projectId, taken }) => {
      const hold = holdSpaces(projectId, config.spaceReadTimeoutMs);
      const tools = { conversationId, runId: taken.runId, userId, projectId, queryClient, hold, api: localAgentApi, host, url, limits: config };
      const going = startLocalRun(
        {
          api: localAgentApi,
          host,
          takeFile: (project, file) => takeFile(host, project, file),
          tools: PAGE_LENT_TOOLS,
          callTool: (name, input, signal) => callAgentTool(tools, name, input, signal),
        },
        { conversationId, project: { userId, projectId, name: taken.projectName }, taken },
      );
      void going.over.then(() => hold.release());
      return going;
    },
    outdated: async () => {
      const latest = await fetchLatestAppVersion();
      return latest !== null && currentAppVersion() !== null && latest !== currentAppVersion();
    },
    renew: () => window.location.reload(),
  });
}

/**
 * Takes the work, once the connection context of the account is there.
 * @param root0 - The component props.
 * @param root0.localAgents - The client's local Agents.
 * @param root0.host - What the client does for this page alone.
 * @returns Nothing visible.
 */
function AgentHostRound({ localAgents, host }: Pick<PageRound, 'localAgents' | 'host'>): null {
  const queryClient = useQueryClient();
  const { userId, url } = useCollabSocketContext();
  React.useEffect(() => {
    if (userId === undefined) return;
    let end: (() => void) | null = null;
    let left = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    chatApi.streamConfig().then((config) => {
      if (!left) end = startRound({ localAgents, host, config, userId, url, queryClient });
    }, () => {
      if (!left) again = setTimeout(() => window.location.reload(), AGAIN_MS);
    });
    return () => {
      left = true;
      clearTimeout(again);
      end?.();
    };
  }, [localAgents, host, queryClient, userId, url]);
  return null;
}

/**
 * The `/desktop/agent-host` route: the page the desktop client keeps open,
 * unseen, while someone is signed in (inner#2487, design 3). It runs the local
 * Agents of this computer; in a browser it does nothing.
 * @returns Nothing visible.
 */
export default function AgentHostPage(): React.JSX.Element | null {
  const userId = useCurrentUserStore((s) => s.user?.id);
  const [bridge] = React.useState(getDesktopBridge);
  // Before any document is opened: collab gives its connections a place of their own.
  React.useState(workAsLocalAgent);
  if (!bridge?.localAgents || !bridge.agentHost || userId === undefined) return null;
  return (
    <CollabSocketProvider userId={userId}>
      <AgentHostRound localAgents={bridge.localAgents} host={bridge.agentHost} />
    </CollabSocketProvider>
  );
}
