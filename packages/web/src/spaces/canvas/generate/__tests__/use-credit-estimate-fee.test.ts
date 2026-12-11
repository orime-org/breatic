// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The top-up fee our keys pay on an upstream's credits reaches the panels' estimate (inner#2160): the catalog keeps
 * it through `sanitizeModelCatalog`, and the estimate the hook answers is provider's estimate on the availability the
 * server sent, fee included, so the browser and the server price the run alike.
 */

import { describe, it, expect } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

import { estimateCost, parsePricingRules } from '@breatic/provider/pricing';
import { sanitizeModelCatalog, type RunRoute } from '@breatic/shared';
import { creditEstimateOf, prepareRunParams } from '@breatic/shared/pricing';

import { useRunAnswer } from '@web/spaces/canvas/generate/use-credit-estimate';

/** One upstream's flat rule, as the model list carries it. */
const rule = (upstream: string, basePrice: number): Record<string, unknown> => ({
  upstream,
  fields: {},
  pricing: { kind: 'formula', base_price: basePrice, formula: '', discount_rate: 100 },
  steps: [],
});

// OpenRouter is cheaper before its fee (0.10 against 0.15) and dearer after it (0.16).
const AVAILABILITY = {
  upstreams: [
    { upstream: 'wavespeed', weight: 1, configured: true, envVar: 'WAVESPEED_API_KEY' },
    { upstream: 'openrouter', weight: 2, configured: true, envVar: 'OPENROUTER_API_KEY', fee: 0.6 },
  ],
};

const WIRE_ENTRY = {
  name: 'flux',
  display_name: 'FLUX',
  modality: 'image',
  mode: 'generate',
  description: '',
  guide: '',
  tier: 'optional',
  generation_time: 10,
  takes_prompt: true,
  params: {},
  availability: AVAILABILITY,
  pricing_rules: { model: 'flux', upstreams: [rule('wavespeed', 150_000), rule('openrouter', 100_000)] },
};

const catalog = sanitizeModelCatalog({ image: [WIRE_ENTRY], video: [], audio: [], tts: [], three_d: [], total: 1, credit_multiplier: 1 });
const MODEL = catalog.image[0];

describe('the top-up fee in the panels\' estimate', () => {
  it('survives sanitizeModelCatalog on the upstream that carries it', () => {
    expect(MODEL.availability).toEqual(AVAILABILITY);
  });

  it.each<[string, RunRoute, number]>([
    ['the default route, which takes the cheapest after the fee', { mode: 'default' }, 15],
    ['the route naming the upstream with the fee', { mode: 'upstream', upstream: 'openrouter' }, 16],
  ])('answers on %s what provider answers on the availability the server sent', async (_name, route, credits) => {
    const input = { params: {}, prompt: 'a fox' };
    const server = creditEstimateOf(await estimateCost(parsePricingRules(WIRE_ENTRY.pricing_rules), AVAILABILITY, prepareRunParams(MODEL, input), route), 1);
    expect(server).toEqual({ credits, bound: 'exact' });

    const { result } = renderHook(() => useRunAnswer(MODEL, input, 1, route).estimate);

    await waitFor(() => expect(result.current).toEqual(server));
  });
});
