// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether a press is stopped before it is sent because relaxed moderation is refused where the user is (inner#2429):
 * only a run that sends relaxed moderation on, read while the key plan says the user is in mainland China.
 */

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import type { KeyPlan } from '@web/data/api/byok';
import { relaxedRefusedHere } from '@web/spaces/canvas/generate/gateway-params';

/**
 * A key plan.
 * @param over - What it says besides.
 * @returns It.
 */
function plan(over: Partial<KeyPlan> = {}): KeyPlan {
  return { payer: 'self', payerUserId: 'u1', llm: { usesAccountKey: false }, relaxedModeration: true, inMainlandChina: false, models: {}, upstreamNames: {}, ...over } as KeyPlan;
}

describe('relaxedRefusedHere', () => {
  it('stops relaxed moderation sent from mainland China', () => {
    expect(relaxedRefusedHere({ relaxed_moderation: true }, plan({ inMainlandChina: true }))).toBe(true);
  });

  it('lets it through elsewhere', () => {
    expect(relaxedRefusedHere({ relaxed_moderation: true }, plan())).toBe(false);
  });

  it('lets a run without relaxed moderation through in mainland China', () => {
    expect(relaxedRefusedHere({ relaxed_moderation: false }, plan({ inMainlandChina: true }))).toBe(false);
    expect(relaxedRefusedHere({ prompt: 'a fox' }, plan({ inMainlandChina: true }))).toBe(false);
  });

  it('leaves the judgement to the server before the key plan is read', () => {
    expect(relaxedRefusedHere({ relaxed_moderation: true }, undefined)).toBe(false);
  });

  it('is true exactly when relaxed moderation is true and the plan says mainland China (property)', () => {
    fc.assert(fc.property(
      fc.oneof(fc.constant(true), fc.constant(false), fc.constant(undefined), fc.constant('true'), fc.constant(1)),
      fc.option(fc.boolean(), { nil: undefined }),
      (relaxed, inMainland) => {
        const keyPlan = inMainland === undefined ? undefined : plan({ inMainlandChina: inMainland });
        expect(relaxedRefusedHere({ relaxed_moderation: relaxed }, keyPlan)).toBe(relaxed === true && inMainland === true);
      },
    ));
  });
});
