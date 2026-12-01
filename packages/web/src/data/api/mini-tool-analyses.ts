// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { queryOptions } from '@tanstack/react-query';
import { miniToolAnalysisRecordSchema, miniToolAnalysisRequestSchema, type MiniToolAnalysisRecord, type MiniToolAnalysisRequest } from '@breatic/shared/mini-tools';
import { apiGet, apiPost, runOnceRequest } from '@web/data/api/request';
import type { MiniToolQuote } from '@web/data/api/mini-tools';

/** Server-owned accepted analyses and their registered artifacts. */
export const miniToolAnalysesApi = {
  /**
   * Starts one frozen analysis with a stable resend identity.
   * @throws {Error} When admission or response validation fails.
   * @param body - The frozen request sent on each resend.
   * @param key - The stable Idempotency-Key for this press.
   * @returns The current value derived from these inputs.
   */
  async start(body: MiniToolAnalysisRequest, key: string): Promise<MiniToolAnalysisRecord> {
    const frozen = miniToolAnalysisRequestSchema.parse(body);
    return miniToolAnalysisRecordSchema.parse(await apiPost<unknown>('/mini-tools/analyses', frozen, runOnceRequest(key)));
  },
  /**
   * Quotes the analysis a press would start, with admission's own checks and price; nothing is written.
   * @throws {Error} When the server refuses the request.
   * @param body - The request the press would send.
   * @returns The credits admission would hold, and whether the model step runs on the payer's own key.
   */
  async quote(body: MiniToolAnalysisRequest): Promise<MiniToolQuote> {
    return apiPost<MiniToolQuote>('/mini-tools/analyses/quote', miniToolAnalysisRequestSchema.parse(body));
  },
  /**
   * Reads one authorized analysis without changing its accepted identity.
   * @throws {Error} When reading or response validation fails.
   * @param runId - The accepted analysis identity.
   * @returns The current value derived from these inputs.
   */
  async get(runId: string): Promise<MiniToolAnalysisRecord> {
    return miniToolAnalysisRecordSchema.parse(await apiGet<unknown>(`/mini-tools/analyses/${runId}`));
  },
};

/**
 * Provides a shared cache entry for admission, collaborator reads and refresh.
 * @throws {never} Never.
 * @param runId - The accepted analysis identity.
 * @returns The current value derived from these inputs.
 */
export function miniToolAnalysisQuery(runId: string): ReturnType<typeof queryOptions<MiniToolAnalysisRecord>> {
  return queryOptions<MiniToolAnalysisRecord>({
    queryKey: ['mini-tool-analysis', runId],
    queryFn: () => miniToolAnalysesApi.get(runId),
  });
}

/**
 * Chooses accepted metadata with the shared UTC-microsecond and UUID ordering.
 * @param records - Validated analysis records from one current draft and kind.
 * @returns The latest accepted record, independently of its calculation status.
 * @throws {never} Never.
 */
export function latestMiniToolAnalysis(records: readonly MiniToolAnalysisRecord[]): MiniToolAnalysisRecord | null {
  return records.reduce<MiniToolAnalysisRecord | null>((held, record) => held === null || record.acceptedAt > held.acceptedAt || record.acceptedAt === held.acceptedAt && record.analysisRunId > held.analysisRunId ? record : held, null);
}
