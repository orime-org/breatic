// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { MiniToolExecutionRecord, MiniToolPlannedRequest, MiniToolRequest } from '@breatic/shared/mini-tools';

import { apiPost, generationRequest } from '@web/data/api/request';

/** What a planned run or an analysis would freeze: only what we charge, and whether its model steps run on the payer's own key. */
export interface MiniToolQuote { credits: number; ownKey: boolean }

/** What the server answers a run with: the task it opened. */
export interface MiniToolRunAnswer {
  task_id: string;
  status: 'pending' | 'failed';
}

/** The planned admission's existing task identity and all persisted statuses. */
export interface MiniToolPlannedRunAnswer {
  task_id: string;
  status: MiniToolExecutionRecord['status'];
}

export const miniToolsApi = {
  /**
   * Sends one complete planned request with its stable press key.
   * @param body - The frozen public plan.
   * @param key - The original press identity.
   * @returns The admitted task's state.
   * @throws {import('@web/data/api/types').ApiException} When admission is refused or unreachable.
   */
  runPlanned(body: MiniToolPlannedRequest, key: string): Promise<MiniToolPlannedRunAnswer> {
    return apiPost<MiniToolPlannedRunAnswer>('/mini-tools', body, generationRequest(key));
  },

  /**
   * Quotes a planned request by the admission's own computation, writing nothing (§97 D26-1).
   * @param body - The planned request the Run would send.
   * @returns The credits admission would freeze, and whether the model steps run on the payer's own key (inner#2048).
   * @throws {import('@web/data/api/types').ApiException} When admission would refuse the body, or the server is unreachable.
   */
  quotePlannedVideoRun(body: MiniToolPlannedRequest): Promise<MiniToolQuote> {
    return apiPost<MiniToolQuote>('/mini-tools/quote', body);
  },

  /**
   * Run a model or container mini-tool into nodes that already exist
   * (inner#888 §6.1).
   * @param body - The run, as the shared request schema reads it.
   * @param key - The press's `Idempotency-Key`; a re-send with it runs nothing new.
   * @returns The task the server opened.
   * @throws {import('@web/data/api/types').ApiException} When no task was opened.
   */
  run(body: MiniToolRequest, key: string): Promise<MiniToolRunAnswer> {
    return apiPost<MiniToolRunAnswer>('/mini-tools', body, generationRequest(key));
  },
};
