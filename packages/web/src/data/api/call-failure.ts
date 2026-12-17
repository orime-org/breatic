// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { ACCOUNT_KEY_FAILURE_KINDS, ACCOUNT_KEY_FAILURE_REASONS, type AccountKeyFailureKind, type AccountKeyFailureReason } from '@breatic/shared';

/**
 * Why a model call a run ended on failed, when the page has a sentence for it: the payer's own key failed (inner#1953),
 * with its kind, the upstream, why and whose key it was; or the model's review refused the content (inner#2417).
 */
export interface CallFailure {
  readonly reason: AccountKeyFailureKind | 'content_blocked';
  readonly upstream?: string;
  readonly keyReason?: AccountKeyFailureReason;
  /** The account the key belongs to. */
  readonly keyOwner?: string;
  /** The model's own words about the content it refused. */
  readonly said?: string;
}

/**
 * The failure a frame or a stored mark names, if it names one the page has a sentence for: a chat reply's failed mark and a text tool's error
 * event carry the same fields.
 * @param data - The frame's or mark's data.
 * @returns The failure, or undefined for any other failure.
 */
export function readCallFailure(data: unknown): CallFailure | undefined {
  const { reason, upstream, keyReason, keyOwner, said } = (data ?? {}) as { reason?: unknown; upstream?: unknown; keyReason?: unknown; keyOwner?: unknown; said?: unknown };
  if (reason === 'content_blocked') return { reason, ...(typeof said === 'string' && said !== '' ? { said } : {}) };
  if (!(ACCOUNT_KEY_FAILURE_KINDS as readonly unknown[]).includes(reason)) return undefined;
  return {
    reason: reason as AccountKeyFailureKind,
    ...(typeof upstream === 'string' && upstream !== '' ? { upstream } : {}),
    ...((ACCOUNT_KEY_FAILURE_REASONS as readonly unknown[]).includes(keyReason) ? { keyReason: keyReason as AccountKeyFailureReason } : {}),
    ...(typeof keyOwner === 'string' && keyOwner !== '' ? { keyOwner } : {}),
  };
}
