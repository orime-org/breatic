// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The first voice of a model's list, which stands in for a voice nobody picked
 * (user 2026-09-29). One query for the audio panel and for what a node hands
 * the agent (#2218), so both name the same voice.
 */

import type { QueryClient } from '@tanstack/react-query';
import type { Voice } from '@breatic/shared';

import { voicesApi } from '@web/data/api/voices';
import type { FirstVoiceOf } from '@web/spaces/canvas/generate/node-task-request';

/**
 * Where a model's first listed voice is cached.
 * @param model - The model id.
 * @returns The query key.
 */
export function firstVoiceKey(model: string): readonly [string, string] {
  return ['voice-default', model] as const;
}

/**
 * The query that asks for a model's first listed voice. The row it brings back
 * also seeds the by-id cache the voice pill reads its name from.
 * @param queryClient - The client whose by-id cache gets the row.
 * @param model - The model id.
 * @returns The query's key and function.
 */
export function firstVoiceQuery(
  queryClient: QueryClient,
  model: string,
): { queryKey: readonly [string, string]; queryFn: () => Promise<Voice | null> } {
  return {
    queryKey: firstVoiceKey(model),
    queryFn: async () => {
      const first = (await voicesApi.list(model, { query: '' })).voices[0] ?? null;
      if (first) queryClient.setQueryData(['voice', model, first.id], first);
      return first;
    },
  };
}

/**
 * Each model's first voice as the cache holds it now, asking for nothing.
 * @param queryClient - Holds each model's first voice.
 * @returns The reader: the voice, null for an empty list, undefined when not cached yet.
 */
export function cachedFirstVoiceOf(queryClient: QueryClient): FirstVoiceOf {
  return (model) => queryClient.getQueryData<Voice | null>(firstVoiceKey(model));
}

/**
 * Build something that reads each model's first voice, fetching the lists the cache does not hold yet and building
 * again: what a node hands the agent and what Run sends both name the voice its panel would. A list that cannot be
 * read leaves that voice out, as it does in the panel.
 * @param queryClient - Holds each model's first voice.
 * @param build - Builds the result from a reader of first voices.
 * @returns What `build` returns once every first voice it asked for was tried.
 */
export async function withFirstVoices<T>(queryClient: QueryClient, build: (firstVoiceOf: FirstVoiceOf) => T): Promise<T> {
  const unknown = new Set<string>();
  const cached = cachedFirstVoiceOf(queryClient);
  /**
   * A model's first voice as the cache holds it now, noting one it does not hold.
   * @param model - The model.
   * @returns The voice, null for an empty list, undefined when not cached yet.
   */
  const firstVoiceOf: FirstVoiceOf = (model) => {
    const first = cached(model);
    if (first === undefined) unknown.add(model);
    return first;
  };
  const built = build(firstVoiceOf);
  if (unknown.size === 0) return built;
  await Promise.allSettled([...unknown].map((model) => queryClient.fetchQuery(firstVoiceQuery(queryClient, model))));
  return build(firstVoiceOf);
}
