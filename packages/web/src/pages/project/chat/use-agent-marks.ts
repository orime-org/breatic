// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { useQuery, useQueryClient, type UseQueryOptions } from '@tanstack/react-query';
import type { ChatAgentStatusAnswer } from '@breatic/shared';
import { chatApi } from '@web/data/api/chat';
import { useRunningTurns } from '@web/stores/running-turns';

/** The one mark an Agent's avatar carries (inner#2250, design 3). */
export type AgentMark = 'running' | 'awaiting' | 'unread';

/**
 * The query of a project's Agent statuses.
 * @param projectId - The project.
 * @returns Its key and how it is asked.
 */
const statusQuery = (projectId: string): UseQueryOptions<ChatAgentStatusAnswer> => ({
  queryKey: ['chat', 'agent-status', projectId],
  queryFn: ({ signal }) => chatApi.agentStatus(projectId, signal),
});

/**
 * The local Agents whose computer is not connected (inner#2487), as the answer
 * `useAgentMarks` last fetched says.
 * @param projectId - The project whose Agents are on the rail.
 * @returns Their ids.
 */
export function useAgentsAway(projectId: string): ReadonlySet<string> {
  const { data } = useQuery({ ...statusQuery(projectId), enabled: false });
  return React.useMemo(() => new Set(data?.offline_ids), [data]);
}

/**
 * What each Agent on the rail is doing (#1394, inner#2250): running, waiting
 * for the user, or holding a result the user has not seen. One mark each,
 * running first, then waiting, then the new result.
 *
 * Turns running on this page come from `stores/running-turns` at once, one
 * that asks the user something as waiting. The
 * rest comes from the server, and only an answer fetched during this open of
 * the rail counts: React Query hands back the last open's cached answer
 * first, and that can name turns that ended long ago. A failed last fetch
 * counts for nothing until the next one succeeds, since React Query keeps the
 * older data beside the error.
 *
 * A new result is the server's to clear, which it does once a sync of the
 * Agent on screen marks it seen; until the next answer says so, this page
 * drops the mark itself for the Agent on screen and for every Agent the user
 * looked at since that answer was fetched.
 *
 * `staleTime` is 0, so opening fetches. React Query refetches when the tab
 * becomes visible; two windows side by side never change visibility, so a
 * window `focus` listener refetches as well, joining a request already in
 * flight rather than cancelling it, the way React Query's own does. While the
 * last answer names a running conversation it is asked again on the server's
 * poll interval; a turn that ends here, and a sync that marked a result seen,
 * ask again at once.
 * @param projectId - The project whose Agents are on the rail.
 * @param open - Whether the rail is showing.
 * @param shownId - The Agent on screen, if any.
 * @returns Each marked conversation's mark.
 */
export function useAgentMarks(
  projectId: string,
  open: boolean,
  shownId: string | undefined,
): ReadonlyMap<string, AgentMark> {
  const queryClient = useQueryClient();
  const queryKey = React.useMemo(() => statusQuery(projectId).queryKey, [projectId]);
  // When this open began, set in the same render that sees the rail open, so
  // no render ever pairs a new open with the last open's time.
  const [opening, setOpening] = React.useState(() => ({ open, at: open ? Date.now() : 0 }));
  if (opening.open !== open) setOpening({ open, at: open ? Date.now() : 0 });
  const openedAt = opening.open === open ? opening.at : 0;

  // When the user last had each Agent on screen, set in the render that sees
  // the switch: the Agent left and the Agent arrived at were both looked at
  // until now.
  const [looked, setLooked] = React.useState(() => ({ shownId, at: {} as Readonly<Record<string, number>> }));
  if (looked.shownId !== shownId) {
    const now = Date.now();
    const at = { ...looked.at };
    if (looked.shownId !== undefined) at[looked.shownId] = now;
    if (shownId !== undefined) at[shownId] = now;
    setLooked({ shownId, at });
  }

  // Without it there is no interval to poll on; opening and focus still ask.
  const { data: config } = useQuery({
    queryKey: ['chat', 'stream-config'],
    queryFn: () => chatApi.streamConfig(),
    enabled: open,
    staleTime: Infinity,
    retry: false,
  });
  const pollMs = config?.runningPollIntervalMs ?? null;

  const query = useQuery({
    ...statusQuery(projectId),
    enabled: open,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: 'always',
    refetchInterval: (q) => ((q.state.data?.running_ids.length ?? 0) > 0 && pollMs !== null ? pollMs : false),
  });

  const { refetch } = query;
  React.useEffect(() => {
    if (!open) return;
    /** Ask again when this window gets focus back. */
    const onFocus = (): void => {
      void refetch({ cancelRefetch: false });
    };
    window.addEventListener('focus', onFocus);
    return (): void => window.removeEventListener('focus', onFocus);
  }, [open, refetch]);

  // A run this page stopped reading, because it ended or because the page let
  // go of it: asking now drops the mark of one that ended without waiting for
  // the next poll, and keeps the mark of one still running. A sync that
  // marked a result seen asks too, only then and not on every sync.
  React.useEffect(
    () =>
      useRunningTurns.subscribe((next, prev) => {
        const ended = Object.keys(prev.byConversation).some((id) => !next.byConversation[id]);
        if (ended || next.readAdvances !== prev.readAdvances) void queryClient.invalidateQueries({ queryKey });
      }),
    [queryClient, queryKey],
  );

  const local = useRunningTurns((s) => s.byConversation);
  const asking = useRunningTurns((s) => s.asking);
  const { data, dataUpdatedAt, isError } = query;
  const fresh = open && !isError && data !== undefined && openedAt > 0 && dataUpdatedAt >= openedAt;
  const shown = fresh ? data : undefined;
  const lookedAt = looked.at;
  // Spelled out as one string first, so a poll that brings back the same
  // marks hands the memoized rail the same map and it does not redraw.
  const spelled = React.useMemo((): string => {
    const marks = new Map<string, AgentMark>();
    for (const id of shown?.unread_ids ?? []) {
      if (id !== shownId && (lookedAt[id] ?? 0) < dataUpdatedAt) marks.set(id, 'unread');
    }
    for (const id of shown?.awaiting_ids ?? []) marks.set(id, 'awaiting');
    for (const id of [...(shown?.running_ids ?? []), ...Object.keys(local)]) marks.set(id, asking[id] ? 'awaiting' : 'running');
    return JSON.stringify([...marks].sort(([a], [b]) => a.localeCompare(b)));
  }, [local, asking, shown, shownId, lookedAt, dataUpdatedAt]);
  return React.useMemo(
    (): ReadonlyMap<string, AgentMark> => new Map(JSON.parse(spelled) as [string, AgentMark][]),
    [spelled],
  );
}
