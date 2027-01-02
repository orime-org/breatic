// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the desktop client knows about local Agents on this computer
 * (inner#2487): its name, its programs, the chosen one and each Project's
 * folder. In a browser there is no client and nothing is read.
 */

import * as React from 'react';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import type { DesktopAgentProgram, DesktopLocalAgents, DesktopProgramState, DesktopProject, DesktopProjectFolder, LocalComputer } from '@breatic/shared';

import { authApi } from '@web/data/api/auth';
import { AUTH_OPTIONS_QUERY_KEY } from '@web/features/referral/use-signup-referral';
import { getDesktopBridge } from '@web/lib/desktop-bridge';

/**
 * The client's local Agents.
 * @returns Them, or null in a browser and in a client from before there were any.
 */
export function getLocalAgents(): DesktopLocalAgents | null {
  return getDesktopBridge()?.localAgents ?? null;
}

/**
 * Where this deployment has the desktop app to download (inner#2163).
 * @returns The address, or null while there is none, and until the server says.
 */
export function useDesktopDownloadUrl(): string | null {
  const options = useQuery({ queryKey: AUTH_OPTIONS_QUERY_KEY, queryFn: () => authApi.options(), retry: false });
  return options.data?.desktopDownloadUrl ?? null;
}

/**
 * Read something off the client, again whenever it says that it changed.
 * @param key - What is read.
 * @param read - Reads it.
 * @param program - The program it is about: then only that program's changes count.
 * @returns The query; it never runs in a browser.
 */
function useLocalRead<T>(key: readonly string[], read: (agents: DesktopLocalAgents) => Promise<T>, program?: string): UseQueryResult<T> {
  const agents = getLocalAgents();
  const client = useQueryClient();
  const queryKey = ['local-agents', ...key];
  const hash = JSON.stringify(queryKey);
  React.useEffect(
    () =>
      agents?.onChanged((changed) => {
        if (program === undefined || changed === undefined || changed === program) void client.invalidateQueries({ queryKey: JSON.parse(hash) as string[] });
      }),
    [agents, client, hash, program],
  );
  // The client answers without a network.
  return useQuery({ queryKey, queryFn: () => read(agents!), enabled: agents !== null, networkMode: 'always', staleTime: 0 });
}

/**
 * The computer this page is on.
 * @returns The query.
 */
export function useThisComputer(): UseQueryResult<LocalComputer> {
  return useLocalRead(['computer'], (agents) => agents.computer());
}

/**
 * The programs that can run local Agents.
 * @returns The query.
 */
export function useLocalPrograms(): UseQueryResult<DesktopAgentProgram[]> {
  return useLocalRead(['programs'], (agents) => agents.programs());
}

/**
 * How a program stands on this computer. Asking may start the program.
 * @param id - The program.
 * @returns The query.
 */
export function useProgramState(id: string): UseQueryResult<DesktopProgramState> {
  return useLocalRead(['state', id], (agents) => agents.programState(id), id);
}

/**
 * The program all local Agents on this computer run with.
 * @returns The query; null while none is chosen.
 */
export function useChosenProgram(): UseQueryResult<{ id: string; name: string } | null> {
  return useLocalRead(['chosen'], (agents) => agents.chosen());
}

/**
 * A Project's folder on this computer.
 * @param project - The Project.
 * @returns The query.
 */
export function useProjectFolder(project: DesktopProject): UseQueryResult<DesktopProjectFolder> {
  // One not made yet is named after the Project.
  return useLocalRead(['folder', project.userId, project.projectId, project.name], (agents) => agents.folder(project));
}
