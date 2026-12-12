// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The relaxed moderation switch in a params popover (inner#2376), for a payer who may turn it on and one who may not. */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelEntry } from '@breatic/shared';

import { keyPlanKey } from '@web/features/byok/byok-query';
import { useRelaxedModerationDialog } from '@web/stores/relaxed-moderation-dialog';
import { CanvasContext } from '@web/spaces/canvas/canvas-context';
import { ModelParamControls } from '@web/spaces/canvas/generate/ModelParamControls';

const MODEL: ModelEntry = {
  name: 'a-model', display_name: 'A Model', modality: 'image', mode: 't2i', description: '', guide: '', tier: 'optional', generation_time: 10, takes_prompt: true,
  params: { relaxed_moderation: { description: 'Loosens it', label: 'Relaxed Moderation', values: [true, false], default: false, fill: 'panel', switches_model: true } },
  availability: { upstreams: [], exclusive: 'orime' }, pricing_rules: undefined,
};

/**
 * Draw the switch, off, and answer what it reports.
 * @param relaxedModeration - Whether the payer may turn it on.
 * @param model - The model whose params are drawn.
 * @returns The change handler.
 */
function draw(relaxedModeration: boolean, model: ModelEntry = MODEL): ReturnType<typeof vi.fn> {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(keyPlanKey('p1'), { payer: 'self', payerUserId: 'u1', llm: { usesAccountKey: false }, relaxedModeration, models: {}, upstreamNames: {} });
  const onChange = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <CanvasContext.Provider value={{ projectId: 'p1', spaceId: 's1', readOnly: false, myRole: 'editor', caretProvider: null }}>
        <ModelParamControls mode='t2i' model={model} value={{ relaxed_moderation: false }} onChange={onChange} />
      </CanvasContext.Provider>
    </QueryClientProvider>,
  );
  return onChange;
}

beforeEach(() => useRelaxedModerationDialog.setState({ open: false }));

describe('the relaxed moderation switch', () => {
  it('says what it does in the panel\'s own words, whatever the model\'s description', () => {
    draw(true);
    expect(screen.getByText('Loosens the model\'s content moderation; for enterprise accounts')).toBeInTheDocument();
    expect(screen.queryByText('Loosens it')).toBeNull();
  });

  it('switches for a payer who may turn it on', () => {
    const onChange = draw(true);
    const toggle = screen.getByTestId('generate-param-relaxed_moderation-toggle');
    expect(toggle).not.toHaveAttribute('aria-disabled');
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith({ relaxed_moderation: true });
    expect(useRelaxedModerationDialog.getState().open).toBe(false);
  });

  it('is dimmed for one who may not, and a press opens the application instead', () => {
    const onChange = draw(false);
    const toggle = screen.getByTestId('generate-param-relaxed_moderation-toggle');
    expect(toggle).toHaveAttribute('aria-disabled', 'true');
    expect(toggle).toHaveClass('opacity-50');
    fireEvent.click(toggle);
    expect(onChange).not.toHaveBeenCalled();
    expect(useRelaxedModerationDialog.getState().open).toBe(true);
  });

  it('sits last, in a section of its own under the model\'s other params', () => {
    const transparency = { description: '', label: 'Transparent background', values: [true, false], default: false, fill: 'panel' as const };
    draw(true, { ...MODEL, params: { relaxed_moderation: MODEL.params.relaxed_moderation!, transparency } });
    const section = screen.getByTestId('generate-relaxed-moderation-section');
    expect(section).toHaveClass('border-t');
    const rows = [...document.querySelectorAll('[id^="generate-param-"][id$="-toggle"]')].map((el) => el.id);
    expect(rows).toEqual(['generate-param-transparency-toggle', 'generate-param-relaxed_moderation-toggle']);
  });

  it('draws no line of its own when it is the only param, so the panel\'s own section line stays the only one', () => {
    draw(true);
    expect(screen.getByTestId('generate-relaxed-moderation-section')).not.toHaveClass('border-t');
  });
});
