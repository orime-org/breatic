// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { keepPreviousData, useQuery, type QueryClient } from '@tanstack/react-query';
import type { TimelineDocumentV1, TimelineWebResolution } from '@breatic/shared';

import { spaceTasksQueryKey } from '@web/data/api/scene';
import { timelineApi } from '@web/data/api/timeline';
import { EMPTY_TIMELINE_WEB_RESOLUTION } from '@web/data/yjs/timeline-arrangement';

const NO_IDS: readonly string[] = [];

/**
 * The sorted distinct values.
 * @param values - The values.
 * @returns Them once each, in code-unit order.
 * @throws {never} Never.
 */
function distinct(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

/**
 * The source versions and executions a document's web-animation copies reference.
 * @param clips - The document's clips.
 * @returns Their ids, each once and sorted.
 * @throws {never} Never.
 */
function webReferences(clips: TimelineDocumentV1['clips']): { sources: string[]; executions: string[] } {
  const sources: string[] = [];
  const executions: string[] = [];
  for (const clip of Object.values(clips)) {
    if (clip.kind !== 'web-animation') continue;
    if (clip.contentBinding.baseSourceResultId !== null) sources.push(clip.contentBinding.baseSourceResultId);
    if (clip.contentBinding.operationId !== null) executions.push(clip.contentBinding.operationId);
  }
  return { sources: distinct(sources), executions: distinct(executions) };
}

/**
 * The results of succeeded executions an answer did not include, which are asked for from then on.
 * @param data - The answer.
 * @param executionIds - The executions asked about.
 * @param known - The results already asked for.
 * @returns The missing results, each once and sorted.
 * @throws {never} Never.
 */
function missingResults(data: TimelineWebResolution, executionIds: readonly string[], known: readonly string[]): string[] {
  return distinct(executionIds.flatMap((id) => {
    const result = data.executions[id]?.resultSourceVersionId ?? null;
    return result === null || data.sources[result] !== undefined || known.includes(result) ? [] : [result];
  }));
}

/**
 * The query key a document's web resolution is kept under.
 * @param projectId - The Project.
 * @param spaceId - The Timeline Space.
 * @param sourceIds - The source versions asked for.
 * @param executionIds - The executions asked for.
 * @returns The key.
 * @throws {never} Never.
 */
function webResolutionKey(projectId: string, spaceId: string, sourceIds: readonly string[], executionIds: readonly string[]): readonly unknown[] {
  return [...spaceTasksQueryKey(projectId, spaceId), 'timeline-web-sources', sourceIds.join(','), executionIds.join(',')];
}

/**
 * Resolve a document's web-animation references once, as the Timeline does and through its query cache, for a reader
 * outside the Timeline (inner#1451).
 * @param queryClient - The page's query client.
 * @param projectId - The Project.
 * @param spaceId - The Timeline Space.
 * @param document - The document.
 * @returns The resolution, empty when it references nothing.
 * @throws {ApiException} When a request fails.
 */
export async function resolveTimelineWeb(queryClient: QueryClient, projectId: string, spaceId: string, document: TimelineDocumentV1): Promise<TimelineWebResolution> {
  const references = webReferences(document.clips);
  /**
   * Fetch, or read from the cache, the resolution of these ids.
   * @param sourceIds - The source versions.
   * @returns The resolution.
   */
  const fetch = (sourceIds: string[]): Promise<TimelineWebResolution> => queryClient.fetchQuery({
    queryKey: webResolutionKey(projectId, spaceId, sourceIds, references.executions),
    queryFn: ({ signal }) => timelineApi.resolveWebSources(projectId, { sourceIds, executionIds: references.executions }, signal),
  });
  if (references.sources.length === 0 && references.executions.length === 0) return EMPTY_TIMELINE_WEB_RESOLUTION;
  const first = await fetch(references.sources);
  const missing = missingResults(first, references.executions, []);
  return missing.length === 0 ? first : fetch(distinct([...references.sources, ...missing]));
}

/**
 * Resolve the source versions and executions the document's web-animation copies reference (inner#1711 design §3.2,
 * §9). It asks only for those ids, so moving a copy reads nothing; it lives under the Space-task key, so a change
 * version collab writes into the Timeline Space's document reads it again (#1490 design §4.7), and nothing polls it.
 * A placeholder whose execution succeeded is resolved with its result.
 * @param projectId - The Project the document belongs to.
 * @param spaceId - The Timeline Space.
 * @param document - The current document.
 * @returns The resolution, empty until the first answer.
 * @throws {never} Never.
 */
export function useTimelineWebResolution(projectId: string, spaceId: string, document: TimelineDocumentV1): TimelineWebResolution {
  const references = React.useMemo(() => webReferences(document.clips), [document.clips]);
  // Results of succeeded placeholders that an answer did not include; asked for from then on.
  const [results, setResults] = React.useState(NO_IDS);
  const sourceIds = React.useMemo(() => distinct([...references.sources, ...results]), [references.sources, results]);
  const executionIds = references.executions;
  const queryKey = React.useMemo(() => webResolutionKey(projectId, spaceId, sourceIds, executionIds), [projectId, spaceId, sourceIds, executionIds]);
  const queryFn = React.useCallback(({ signal }: { signal: AbortSignal }) => timelineApi.resolveWebSources(projectId, { sourceIds, executionIds }, signal),
    [projectId, sourceIds, executionIds]);
  const enabled = sourceIds.length > 0 || executionIds.length > 0;
  const { data } = useQuery({ queryKey, queryFn, enabled, placeholderData: keepPreviousData });
  const missing = React.useMemo(() => (data === undefined ? NO_IDS : missingResults(data, executionIds, results)), [data, executionIds, results]);
  // Adjusting state while rendering: the ids only grow, so this settles after one pass.
  if (missing.length > 0) setResults([...results, ...missing]);
  return enabled ? data ?? EMPTY_TIMELINE_WEB_RESOLUTION : EMPTY_TIMELINE_WEB_RESOLUTION;
}
