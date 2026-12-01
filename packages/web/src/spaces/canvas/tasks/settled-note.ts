// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { NodeTaskEntry } from '@breatic/shared';

import type { KeyFailureWords } from '@web/features/byok/key-failure-words';
import type { useTranslation } from '@web/i18n/use-translation';
import { failureSentence } from '@web/spaces/canvas/failure-sentence';

/**
 * The sentence under a settled task's name, or null while it runs. A node's task row says it, and so does the erase
 * panel's tracking failure line for the same analysis (inner#2048 execution design §12.3), so both read one sentence.
 * @param entry - The task: its state, the task row code it failed with, and whether a late result arrived.
 * @param t - The translator.
 * @param medium - What the host node holds, for a refusal's format list.
 * @param keys - Whose key a failed account-key run used, and each upstream's name.
 * @returns The sentence, or null.
 */
export function settledNote(
  entry: Pick<NodeTaskEntry, 'status' | 'errorMessage' | 'content'>,
  t: ReturnType<typeof useTranslation>,
  medium: 'image' | 'video' | 'audio' | undefined,
  keys: KeyFailureWords | undefined,
): string | null {
  if (entry.status === 'failed') {
    return failureSentence(entry.errorMessage, t, medium, keys);
  }
  if (entry.status !== 'expired') return null;
  // §4.5: a report can land after the verdict, and the row has to say so —
  // otherwise the View button beside "ran out of time" reads as a mistake.
  return entry.content !== null
    ? t('canvas.task.lateResult')
    : t('canvas.task.expired');
}
