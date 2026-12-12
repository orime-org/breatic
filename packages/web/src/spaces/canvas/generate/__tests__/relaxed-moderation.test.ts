// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What the panels make of relaxed moderation (inner#2376): whether a model shows the switch, and what a run sends. */

import { describe, expect, it } from 'vitest';
import { RELAXED_MODERATION, type ModelEntry } from '@breatic/shared';

import type { KeyPlan } from '@web/data/api/byok';
import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import { buildGeneratePanelViewModel } from '@web/spaces/canvas/generate/panel-view-model';
import { panelModels, withRelaxedModeration } from '@web/spaces/canvas/generate/relaxed-moderation';
import { buildVideoPanelViewModel } from '@web/spaces/canvas/generate/video-panel-view-model';

const SWITCH = { description: '', label: 'Relaxed Moderation', values: [true, false], default: false, fill: 'panel' as const };
const GATEWAY = { upstreams: [{ upstream: 'orime', weight: 0, configured: true, envVar: 'ORIME_API_KEY' }], exclusive: 'orime' };
const DIRECT = { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: true, envVar: 'WAVESPEED_API_KEY' }] };

/**
 * A model with the switch.
 * @param over - What it declares besides.
 * @returns The catalog entry.
 */
function model(over: Partial<ModelEntry> = {}): ModelEntry {
  return {
    name: 'a-model', display_name: 'A Model', modality: 'image', mode: 't2i', description: '', guide: '', tier: 'optional',
    generation_time: 10, takes_prompt: true, params: { [RELAXED_MODERATION]: SWITCH }, availability: GATEWAY, pricing_rules: undefined, ...over,
  };
}

/**
 * A key plan.
 * @param over - What it says besides.
 * @returns It.
 */
function plan(over: Partial<KeyPlan> = {}): KeyPlan {
  return { payer: 'self', payerUserId: 'u1', llm: { usesAccountKey: false }, relaxedModeration: false, models: {}, upstreamNames: {}, ...over };
}

const ALLOWED = plan({ relaxedModeration: true });
const OWN_KEY = plan({ relaxedModeration: true, models: { 'a-model': { upstream: 'wavespeed', availability: DIRECT } } });

// [case, model, plan, whether the switch shows, what a run sends for a node that has it on]
const CASES: Array<[string, ModelEntry, KeyPlan | undefined, boolean, boolean]> = [
  ['the payer may turn it on', model(), ALLOWED, true, true],
  ['the payer may not', model(), plan(), true, false],
  ['the model runs on the payer\'s own key', model(), OWN_KEY, false, false],
  ['the deployment has no gateway', model({ availability: DIRECT }), ALLOWED, false, false],
  ['the key plan is not read yet', model(), undefined, false, true],
  ['neither is known of a deployment without a gateway', model({ availability: DIRECT }), undefined, false, false],
];

describe('relaxed moderation on a panel', () => {
  it.each(CASES)('when %s', (_name, entry, keyPlan, shows, sends) => {
    const [shown] = panelModels([entry], keyPlan);
    expect(Object.hasOwn(shown?.params ?? {}, RELAXED_MODERATION)).toBe(shows);
    expect(withRelaxedModeration(entry, { [RELAXED_MODERATION]: true }, keyPlan)).toEqual({ [RELAXED_MODERATION]: sends });
    // Off stays off whoever pays.
    expect(withRelaxedModeration(entry, { [RELAXED_MODERATION]: false }, keyPlan)).toEqual({ [RELAXED_MODERATION]: false });
  });

  it('leaves a model without the switch as it is', () => {
    const plain = model({ params: {}, availability: DIRECT });
    expect(panelModels([plain], plan())[0]).toBe(plain);
    const params = { aspect_ratio: '1:1' };
    expect(withRelaxedModeration(plain, params, plan())).toBe(params);
    expect(withRelaxedModeration(undefined, params, plan())).toBe(params);
  });

  it.each(['image', 'video'] as const)('is what the %s panel shows and sends, with the node\'s own value left in place', (kind) => {
    const entry = model({ modality: kind, mode: kind === 'image' ? 't2i' : 't2v' });
    const stored = { handling: false, model: 'a-model', paramsByModel: { 'a-model': { [RELAXED_MODERATION]: true } } };
    const nodes = [{ id: 'n', type: kind, position: { x: 0, y: 0 }, data: stored } as CanvasNodeView];
    const params = (keyPlan: KeyPlan | undefined): Record<string, unknown> =>
      kind === 'image'
        ? buildGeneratePanelViewModel({ nodeId: 'n', nodes, edges: [], models: [entry], textById: new Map(), keyPlan }).params
        : buildVideoPanelViewModel({ nodeId: 'n', nodes, edges: [], models: [entry], mode: 't2v', textById: new Map(), keyPlan }).params;
    expect(params(ALLOWED)[RELAXED_MODERATION]).toBe(true);
    expect(params(undefined)[RELAXED_MODERATION]).toBe(true);
    for (const refused of [plan(), OWN_KEY]) expect(params(refused)[RELAXED_MODERATION]).toBe(false);
    expect(stored.paramsByModel['a-model']).toEqual({ [RELAXED_MODERATION]: true });
  });
});
