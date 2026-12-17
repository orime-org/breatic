// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1953: a failure of the payer's own key keeps whose key it was, on the Agent's reply and on a web-animation
 * execution alike, so the sentence still names the right owner after the Studio changes hands.
 */

import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import { setLocale } from '@breatic/shared';

import { readCallFailure } from '@web/data/api/call-failure';
import { useTranslation } from '@web/i18n/use-translation';
import { endedSentence } from '@web/spaces/web-animation/execution-text';

const NEW_ADMIN = { payer: 'self', payerUserId: 'u-new', viewerUserId: 'u-new', upstreamNames: { openrouter: 'OpenRouter' } } as const;

describe('a content refusal (inner#2417)', () => {
  it('is read with the model\'s own words, and without when it gave none', () => {
    expect(readCallFailure({ reason: 'content_blocked', said: 'Flagged' })).toEqual({ reason: 'content_blocked', said: 'Flagged' });
    expect(readCallFailure({ reason: 'content_blocked', said: 3 })).toEqual({ reason: 'content_blocked' });
    expect(readCallFailure({ reason: 'shutdown' })).toBeUndefined();
  });
});

describe('whose key a key failure was on', () => {
  it('reads the owner an Agent reply recorded, and drops one that is not text', () => {
    expect(readCallFailure({ reason: 'account_key_failed', upstream: 'openrouter', keyReason: 'no_balance', keyOwner: 'u-old' })).toEqual({
      reason: 'account_key_failed',
      upstream: 'openrouter',
      keyReason: 'no_balance',
      keyOwner: 'u-old',
    });
    expect(readCallFailure({ reason: 'account_key_missing', keyOwner: 7 })).toEqual({ reason: 'account_key_missing' });
  });

  it('tells the new admin a web-animation failure on the former admin\'s key was not their own', () => {
    setLocale('en');
    const t = renderHook(() => useTranslation()).result.current;
    const row = { status: 'failed', failureReason: 'account_key_failed', failureUpstream: 'openrouter', failureKeyReason: 'no_balance', failureKeyOwner: 'u-old' } as const;
    expect(endedSentence(row, t, NEW_ADMIN)).toBe('The OpenRouter key is out of balance. Top up at OpenRouter.');
    expect(endedSentence({ ...row, failureKeyOwner: 'u-new' }, t, NEW_ADMIN)).toBe('Your OpenRouter key is out of balance. Top up at OpenRouter.');
  });
});
