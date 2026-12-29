// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { useQuery, type QueryClient, type UseQueryResult } from '@tanstack/react-query';

import { byokApi, type ByokView, type KeyPlan } from '@web/data/api/byok';
import type { useTranslation } from '@web/i18n/use-translation';

/**
 * The cache key of the account's BYOK view. Not keyed on the user: the whole cache is dropped when the signed-in
 * account changes.
 */
const BYOK_VIEW_KEY = ['account', 'byok'] as const;

/** The root every project's key plan sits under, so one write refreshes them all. */
const KEY_PLAN_ROOT = ['key-plan'] as const;

/**
 * The account's BYOK view.
 * @param enabled - Whether to read now; the dialog reads only while it is open.
 * @returns The query.
 */
export function useByokView(enabled: boolean): UseQueryResult<ByokView> {
  return useQuery({ queryKey: BYOK_VIEW_KEY, queryFn: byokApi.view, enabled });
}

/**
 * Read the view again after a write, and the key plans that follow from it; resolves once the view is back on screen.
 * @param client - The query client.
 * @returns Once the view's re-read settles.
 */
export async function rereadByok(client: QueryClient): Promise<void> {
  void client.invalidateQueries({ queryKey: KEY_PLAN_ROOT });
  await client.invalidateQueries({ queryKey: BYOK_VIEW_KEY });
}

/** What a run on the payer's own key shows in place of a credit figure: the key's short name, and the full sentence. */
export interface OwnKeyCredit {
  text: string;
  detail: string;
  /** The word for credits the run takes as well, drawn behind the credits star; absent when it takes none. */
  also?: string;
}

/**
 * What a run on the payer's own key says in place of a credit figure (inner#1953): whose key it is to the viewer, and,
 * behind the credits star as well as in the full sentence, what the run still takes in credits, so a charged run never
 * reads like one that takes none. A planned video run or tracking, whose video processing takes credits beside the
 * model on the key, says that and shows the caller's credit figure (`processing`, inner#2048).
 * @param payer - Whose keys pay: the viewer's own, or the Studio Admin's.
 * @param t - The translator.
 * @param explains - What the run takes in credits as well, if anything.
 * @param credits - With `processing`, the credits the run takes, already formatted.
 * @returns The short name and the sentence.
 */
export function ownKeyCredit(payer: KeyPlan['payer'], t: ReturnType<typeof useTranslation>, explains?: 'processing', credits?: string): OwnKeyCredit {
  const whose = payer === 'admin' ? 'Studio' : 'Own';
  const also = explains === 'processing' ? credits : undefined;
  return {
    text: t(`canvas.generatePanel.${payer === 'admin' ? 'studioKeyLabel' : 'ownKeyLabel'}`),
    detail: t(`canvas.generatePanel.uses${whose}Key${explains === 'processing' ? 'Processing' : ''}`),
    ...(also === undefined ? {} : { also }),
  };
}

/**
 * The cache key of a project's key plan.
 * @param projectId - The project.
 * @returns The key.
 */
export function keyPlanKey(projectId: string | undefined): readonly unknown[] {
  return [...KEY_PLAN_ROOT, projectId];
}

/**
 * Whose key a project's runs use now: the plan the panels hold while it is fresh, else read again, and the held one
 * when that read fails, the browser being offline included.
 * @param queryClient - Holds the plan the panels read.
 * @param projectId - The project.
 * @returns The plan, or undefined when it cannot be read.
 */
export async function readKeyPlan(queryClient: QueryClient, projectId: string): Promise<KeyPlan | undefined> {
  const queryKey = keyPlanKey(projectId);
  const held = queryClient.getQueryCache().find<KeyPlan>({ queryKey });
  const { staleTime } = queryClient.getDefaultOptions().queries ?? {};
  if (held !== undefined && typeof staleTime !== 'function' && !held.isStaleByTime(staleTime)) return held.state.data;
  // Read beside the cache: fetchQuery would join a panel's read of the same key, which may be retrying or waiting to be online.
  const plan = await byokApi.keyPlan(projectId).catch(() => undefined);
  if (plan !== undefined) queryClient.setQueryData<KeyPlan>(queryKey, plan);
  return plan ?? queryClient.getQueryData<KeyPlan>(queryKey);
}

/**
 * Whose key a project's runs use (inner#1953).
 * @param projectId - The project the panel is in; undefined reads nothing.
 * @returns The query.
 */
export function useKeyPlan(projectId: string | undefined): UseQueryResult<KeyPlan> {
  return useQuery({
    queryKey: keyPlanKey(projectId),
    queryFn: () => byokApi.keyPlan(projectId as string),
    enabled: projectId !== undefined,
  });
}

