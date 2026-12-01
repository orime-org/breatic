// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { z } from "zod";

/** Original accepted upload identity; it does not claim an upload outcome. */
export const acceptedAgentUploadSchema = z.object({ uploadId: z.string().min(1), deadlineAt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) }).strict();
export type AcceptedAgentUpload = z.infer<typeof acceptedAgentUploadSchema>;
/** A persisted tool's accepted work uses the ordinary custom-data wire channel. */
export const acceptedAgentUploadsDataSchema = z.object({ toolCallId: z.string().min(1), uploads: z.array(acceptedAgentUploadSchema).min(1) }).strict();
export const ACCEPTED_AGENT_UPLOADS_PART = "data-accepted-uploads";

/**
 * A later confirmed acceptance fact, separate from the original stopped result.
 * @param toolCallId - The exact original call.
 * @param upload - The original committed grant and deadline.
 * @returns A bracketed factual history note, without claiming its upload outcome.
 */
export function formatAcceptedAgentUploadNote(toolCallId: string, upload: AcceptedAgentUpload): string {
  return `[Original upload acceptance confirmed: ${JSON.stringify({ toolCallId, ...upload })}. Agent waiting ended independently; inspect the original upload outcome before starting another save.]`;
}
