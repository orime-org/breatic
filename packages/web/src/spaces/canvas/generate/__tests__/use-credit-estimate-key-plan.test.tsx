// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The panels' estimate when the Studio's payer runs a model on their own key (inner#1953).
 *
 * `GET /projects/:id/key-plan` answers, for the Studio the project belongs to, which non-language models run on the
 * payer's own key, on which upstream, and the availability counted on that payer's keys (only that upstream is
 * configured). A model there costs no credits, so the panel says whose key it uses instead of a figure; and it asks
 * provider's rules about that upstream, with that availability, so an upstream the deployment has no key for still
 * answers its refusal.
 *
 * Contract this file assumes:
 *
 *   GET /projects/:id/key-plan -> {      (as `packages/server/src/__tests__/integration/byok-key-plan.integration.test.ts` pins it)
 *     payer: 'self' | 'admin',               // whose key: the viewer's own, or the Studio admin's
 *     llm: { usesAccountKey: boolean },      // language model calls run on the payer's OpenRouter key
 *     models: Record<modelName, { upstream: string, availability: ModelAvailability }>,
 *   }
 *
 *   useRunCheck(model, input, creditMultiplier, projectId)
 */

import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { ModelAvailability, ModelEntry } from '@breatic/shared';

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('@web/data/api/request', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/api/request')>()),
  apiGet,
}));

import { useRunCheck } from '@web/spaces/canvas/generate/use-credit-estimate';

const PROJECT = 'p-1';

/** The key plan's answer. */
interface KeyPlan {
  payer: 'self' | 'admin';
  llm: { usesAccountKey: boolean };
  models: Record<string, { upstream: string; availability: ModelAvailability }>;
}

/** One upstream's rule, as the model list carries it. */
const rule = (upstream: string, formula: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  upstream,
  fields: {},
  pricing: { kind: 'formula', base_price: 100_000, formula, discount_rate: 100 },
  steps: [],
  ...extra,
});

/**
 * A model the deployment serves on WaveSpeed only; OpenRouter, which has no deployment key here, refuses a prompt over five
 * characters.
 */
const MIDJOURNEY = {
  name: 'midjourney',
  display_name: 'Midjourney',
  takes_prompt: true,
  params: {},
  availability: {
    upstreams: [
      { upstream: 'wavespeed', weight: 1, configured: true, envVar: 'WAVESPEED_API_KEY' },
      { upstream: 'openrouter', weight: 2, configured: false, envVar: 'OPENROUTER_API_KEY' },
    ],
  },
  pricing_rules: {
    model: 'midjourney',
    upstreams: [
      rule('wavespeed', '{"total_price": base_price * 1.5}'),
      rule('openrouter', '{"total_price": base_price}', {
        prompt_field: 'text',
        rejects: [{ when: '$length(text) > 5', reason: 'OpenRouter text maxLength 5', limit: { field: 'prompt', measure: 'characters', max: 5 } }],
      }),
    ],
  },
} as unknown as ModelEntry;

/** On the payer's OpenRouter key: OpenRouter is the one configured upstream. */
const ON_OPENROUTER: KeyPlan['models'][string] = {
  upstream: 'openrouter',
  availability: { upstreams: [{ upstream: 'openrouter', weight: 2, configured: true, envVar: 'OPENROUTER_API_KEY' }] },
};

/**
 * Make the key plan answer one plan.
 * @param plan - The plan.
 */
function serve(plan: KeyPlan): void {
  apiGet.mockImplementation((url: string) =>
    url === `/projects/${PROJECT}/key-plan` ? Promise.resolve(plan) : Promise.reject(new Error(`unexpected GET ${url}`)),
  );
}

/**
 * A query client around the hook.
 * @returns The wrapper.
 */
function wrapper(): React.FC<{ children: React.ReactNode }> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: React.ReactNode }): React.JSX.Element {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

describe('useRunCheck — the key plan (inner#1953)', () => {
  beforeEach(() => {
    apiGet.mockReset();
  });

  it('reads the key plan of the project the panel is in', async () => {
    serve({ payer: 'self', llm: { usesAccountKey: false }, models: {} });
    renderHook(() => useRunCheck(MIDJOURNEY, { params: {} }, 1, PROJECT), { wrapper: wrapper() });

    await waitFor(() => expect(apiGet.mock.calls.map((call) => call[0])).toContain(`/projects/${PROJECT}/key-plan`));
  });

  it('prints the credits of a model the payer has not put on their own key', async () => {
    serve({ payer: 'self', llm: { usesAccountKey: true }, models: {} });
    const { result } = renderHook(() => useRunCheck(MIDJOURNEY, { params: {} }, 1, PROJECT), { wrapper: wrapper() });

    await waitFor(() => expect(result.current.creditText).toBe('15'));
  });

  it('says the run uses the viewer’s own key and no credits', async () => {
    serve({ payer: 'self', llm: { usesAccountKey: false }, models: { midjourney: ON_OPENROUTER } });
    const { result } = renderHook(() => useRunCheck(MIDJOURNEY, { params: {} }, 1, PROJECT), { wrapper: wrapper() });

    await waitFor(() => expect(result.current.creditText).toBe('Your key'));
    expect(result.current.creditDetail).toBe('Uses your key, no credits');
  });

  it('says the run uses the Studio’s key and no credits when the key is the admin’s', async () => {
    serve({ payer: 'admin', llm: { usesAccountKey: false }, models: { midjourney: ON_OPENROUTER } });
    const { result } = renderHook(() => useRunCheck(MIDJOURNEY, { params: {} }, 1, PROJECT), { wrapper: wrapper() });

    await waitFor(() => expect(result.current.creditText).toBe('Studio key'));
    expect(result.current.creditDetail).toBe('Uses the Studio\'s key, no credits');
  });

  it('judges refusals on the payer’s upstream with the plan’s availability, even where the deployment has no key for it', async () => {
    serve({ payer: 'self', llm: { usesAccountKey: false }, models: { midjourney: ON_OPENROUTER } });
    const { result } = renderHook(() => useRunCheck(MIDJOURNEY, { params: {}, prompt: 'abcdef' }, 1, PROJECT), {
      wrapper: wrapper(),
    });

    await waitFor(() => expect(result.current.refusalText).toBeDefined());
  });

  it('judges refusals on the deployment’s weights when the model is not on the payer’s key', async () => {
    serve({ payer: 'self', llm: { usesAccountKey: false }, models: {} });
    const { result } = renderHook(() => useRunCheck(MIDJOURNEY, { params: {}, prompt: 'abcdef' }, 1, PROJECT), {
      wrapper: wrapper(),
    });

    await waitFor(() => expect(result.current.creditText).toBe('15'));
    expect(result.current.refusalText).toBeUndefined();
  });
});

// inner#2134: what the canvas knows of a file is held to the model's limits before the press sends it.
describe('useRunCheck — the files on the canvas', () => {
  const PICKY = {
    ...MIDJOURNEY,
    params: {
      image: { description: '', default: null, accepts: 'image', fill: 'canvas', min_side: 300, max_side: 4096 },
      videos: { description: '', default: null, accepts: 'video', fill: 'pool', type: 'list', containers: ['mp4'], max_bytes: 50_000_000 },
      audios: { description: '', default: null, accepts: 'audio', fill: 'pool', type: 'list', containers: ['mp3'] },
    },
  } as unknown as ModelEntry;
  const nodes = [
    { id: 'small', data: { handling: false, content: 'small.png', width: 200, height: 900 } },
    { id: 'huge', data: { handling: false, content: 'huge.png', width: 9000, height: 9000 } },
    { id: 'memo', data: { handling: false, content: 'memo.m4a', mimeType: 'audio/mp4', duration: 15 } },
    { id: 'talk', data: { handling: false, content: 'talk.m4a', mimeType: 'audio/mp4', duration: 9000 } },
    { id: 'mov', data: { handling: false, name: 'Dance take', content: 'a.mov', mimeType: 'video/quicktime', sizeBytes: 10 } },
    { id: 'big', data: { handling: false, content: 'big.mp4', mimeType: 'video/mp4', sizeBytes: 60_000_000 } },
    { id: 'copy', data: { handling: false, name: 'COPY-Dance take', content: 'a.mov', mimeType: 'video/quicktime', sizeBytes: 10 } },
    { id: 'empty', data: { handling: false, content: '' } },
  ];
  const said = (params: Record<string, unknown>, shown?: Parameters<typeof useRunCheck>[5]): string | undefined =>
    renderHook(() => useRunCheck(PICKY, { params }, 1, undefined, nodes, shown), { wrapper: wrapper() }).result.current.refusalText;

  it('says what a picture too small for the model measures, and lets one too large through to be made smaller', () => {
    expect(said({ image: 'small.png' })).toMatch(/Midjourney.*300.*200\u00a0×\u00a0900/);
    expect(said({ image: 'huge.png' })).toBeUndefined();
  });

  it('says what a video in another format, or too large, is', () => {
    expect(said({ videos: ['a.mov'] })).toMatch(/MP4.*MOV/);
    expect(said({ videos: ['big.mp4'] })).toMatch(/50\u00a0MB.*60\u00a0MB/);
  });

  it('calls a reference by the name its row in the rail shows, whichever other node shows the same file', () => {
    const references = [{ mediaUrl: 'x.mp4', sourceNodeName: 'Walk' }, { mediaUrl: 'a.mov', sourceNodeName: 'Dance take' }];
    expect(said({ videos: ['x.mp4', 'a.mov'] }, { references })).toMatch(/^Dance take: /);
    expect(said({ videos: ['x.mp4', 'a.mov'] }, { references: [{ mediaUrl: 'a.mov', sourceNodeName: '' }] })).toMatch(/^Video 2: /);
  });

  it('calls a slot by the label it is drawn under, and by its place when it holds several', () => {
    const slots = [{ param: 'image', labelKey: 'canvas.generatePanel.characterImage' }];
    expect(said({ image: 'small.png' }, { slots })).toMatch(/^Character: /);
    expect(said({ image: ['huge.png', 'small.png'] }, { slots })).toMatch(/^Character 2: /);
    expect(said({ image: 'small.png' })).toMatch(/^Image: /);
  });

  it('speaks of the tool where the entry shows no model', () => {
    expect(said({ image: 'small.png' }, { by: 'tool' })).toMatch(/^Image: This tool needs at least 300 /);
    expect(said({ image: 'small.png' }, { by: 'way' })).toMatch(/^Image: This way needs at least 300 /);
  });

  it('lets an audio through that is made into an MP3, and stops one too long for that', () => {
    expect(said({ audios: ['memo.m4a'] })).toBeUndefined();
    expect(said({ audios: ['talk.m4a'] })).toMatch(/MP3.*M4A/);
  });

  it('leaves a file no node shows to the server', () => {
    expect(said({ image: 'elsewhere.png' })).toBeUndefined();
  });
});
