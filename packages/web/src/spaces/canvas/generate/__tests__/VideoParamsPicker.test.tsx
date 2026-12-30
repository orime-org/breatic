// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setLocale, t, type ModelEntry, type ParamDescriptor } from '@breatic/shared';

import { VideoParamsPicker } from '@web/spaces/canvas/generate/VideoParamsPicker';
import { renderWithTooltips as render } from '@web/test-utils/render-with-tooltips';
import { resolveParamsForModel } from '@web/spaces/canvas/generate/model-params';

/**
 * Builds a video model carrying the given params.
 * @param params - The model's param descriptors.
 * @returns A model entry.
 */
function model(params: Record<string, ParamDescriptor>): ModelEntry {
  return {
    name: 'veo-3.1',
    display_name: 'VEO 3.1',
    modality: 'video',
    mode: 't2v',
    description: '',
    guide: '',
    tier: 'recommended',
    generation_time: 120,
    takes_prompt: true,
    params,
    availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: false, envVar: 'WAVESPEED_API_KEY' }] },
    pricing_rules: undefined,
  };
}

const RATIO: ParamDescriptor = {
  description: '',
  values: ['16:9', '9:16', '1:1'],
  default: '16:9',
};
const RESOLUTION: ParamDescriptor = {
  description: '',
  values: ['480p', '720p', '1080p'],
  default: '720p',
};
const DURATION_LIST: ParamDescriptor = {
  description: '',
  values: [4, 6, 8],
  default: 8,
};
const AUDIO: ParamDescriptor = {
  description: '',
  values: [true, false],
  default: true,
};
const FULL = model({
  aspect_ratio: RATIO,
  resolution: RESOLUTION,
  duration: DURATION_LIST,
  generate_audio: AUDIO,
});

describe('VideoParamsPicker', () => {
  it('caps the pill at 150px, like the image and audio params pills', () => {
    render(<VideoParamsPicker mode='t2v' model={FULL} params={{ aspect_ratio: '16:9' }} onChange={() => {}} />);
    expect(screen.getByTestId('generate-video-params-trigger').className).toContain('max-w-[150px]');
  });

  it('shows ratio, resolution and duration on the trigger', () => {
    render(
      <VideoParamsPicker mode='t2v'
        model={FULL}
        params={{ aspect_ratio: '16:9', resolution: '720p', duration: 6 }}
        onChange={() => {}}
      />,
    );
    expect(screen.getByTestId('generate-video-params-trigger')).toHaveTextContent(
      '16:9 · 720p · 6s',
    );
  });

  it('says on the trigger what each of the model\'s own controls stands on', () => {
    const own = model({
      aspect_ratio: RATIO,
      emotion: { description: '', label: 'Emotion', values: ['happy', 'neutral'], default: 'neutral', fill: 'panel' },
    });
    render(<VideoParamsPicker mode='t2v' model={own} params={resolveParamsForModel(own, { aspect_ratio: '1:1' })} onChange={() => {}} />);
    expect(screen.getByTestId('generate-video-params-trigger')).toHaveTextContent('1:1 · Neutral');
  });

  it('names generated audio while it is on, and a filled text param, after the rest in the popover\'s order', () => {
    // User 2026-09-29: every param the popover sets shows on the pill.
    const own = model({
      ...FULL.params,
      negative_prompt: { description: '', label: 'Negative prompt', type: 'text', default: null, fill: 'panel' },
    });
    const { rerender } = render(
      <VideoParamsPicker mode='t2v'
        model={own}
        params={{ aspect_ratio: '16:9', resolution: '720p', duration: 6, generate_audio: true, negative_prompt: 'blur' }}
        onChange={() => {}}
      />,
    );
    const trigger = screen.getByTestId('generate-video-params-trigger');
    expect(trigger).toHaveTextContent('16:9 · 720p · 6s · Generate audio · Negative prompt');
    rerender(
      <VideoParamsPicker mode='t2v'
        model={own}
        params={{ aspect_ratio: '16:9', resolution: '720p', duration: 6, generate_audio: false, negative_prompt: '' }}
        onChange={() => {}}
      />,
    );
    expect(trigger).toHaveTextContent(/^16:9 · 720p · 6s$/);
  });

  it('leaves out the parts the model does not declare', () => {
    // seedance-2.0 declares no resolution —
    // the trigger must read as the model's own params, not as a fixed shape
    // with blanks in it.
    const noResolution = model({ aspect_ratio: RATIO, duration: DURATION_LIST });
    render(
      <VideoParamsPicker mode='t2v'
        model={noResolution}
        params={{ aspect_ratio: '9:16', resolution: '720p', duration: 4 }}
        onChange={() => {}}
      />,
    );
    expect(screen.getByTestId('generate-video-params-trigger')).toHaveTextContent(
      '9:16 · 4s',
    );
  });

  it('offers every group the model declares, current value marked', () => {
    render(
      <VideoParamsPicker mode='t2v'
        model={FULL}
        params={{ aspect_ratio: '16:9', resolution: '720p', duration: 6 }}
        onChange={() => {}}
      />,
    );
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    expect(screen.getByTestId('generate-video-ratio-option-9:16')).toBeVisible();
    expect(
      screen.getByTestId('generate-video-resolution-option-1080p'),
    ).toBeVisible();
    expect(screen.getByTestId('generate-video-duration-option-4')).toBeVisible();
    expect(screen.getByTestId('generate-video-audio-toggle')).toBeVisible();
    expect(
      screen.getByTestId('generate-video-resolution-option-720p'),
    ).toHaveAttribute('aria-current', 'true');
  });

  it('names a resolution as the model labels it, in the popover and on the trigger', () => {
    const labelled = model({
      ...FULL.params,
      resolution: { description: '', values: ['720p', '1080p', '4k'], default: '720p', value_labels: { '4k': '4K' } },
    });
    render(<VideoParamsPicker mode='t2v' model={labelled} params={{ aspect_ratio: '16:9', resolution: '4k', duration: 6 }} onChange={() => {}} />);
    expect(screen.getByTestId('generate-video-params-trigger')).toHaveTextContent('16:9 · 4K · 6s');
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    expect(screen.getByTestId('generate-video-resolution-option-4k')).toHaveTextContent(/^4K$/);
  });

  it('reads the whole summary on hover, where the pill cuts it short', async () => {
    const own = model({ ...FULL.params, dynamic_range: { description: '', label: 'Dynamic range', values: ['sdr', 'hdr'], default: 'sdr', fill: 'panel', value_labels: { sdr: 'SDR', hdr: 'HDR' } } });
    render(<VideoParamsPicker mode='t2v' model={own} params={{ aspect_ratio: '16:9', resolution: '720p', duration: 6, dynamic_range: 'hdr' }} onChange={() => {}} />);
    fireEvent.pointerMove(screen.getByTestId('generate-video-params-trigger'), { pointerType: 'mouse' });
    expect((await screen.findByRole('tooltip')).textContent).toBe('16:9 · 720p · HDR · 6s');
  });

  it('keeps each part together in Arabic, on the pill and on hover (inner#2466)', async () => {
    setLocale('ar');
    render(<VideoParamsPicker mode='t2v' model={FULL} params={{ aspect_ratio: '16:9', resolution: '1080p', duration: 6 }} onChange={() => {}} />);
    const parts = ['16:9', '1080p', t('canvas.generatePanel.durationSeconds', { n: 6 })].map((part) => `\u2068${part}\u2069`).join(' · ');
    const trigger = screen.getByTestId('generate-video-params-trigger');
    expect.soft(trigger.textContent).toBe(parts);
    fireEvent.pointerMove(trigger, { pointerType: 'mouse' });
    expect((await screen.findByRole('tooltip')).textContent).toBe(parts);
  });

  it('holds back totals below one second per shot (#2218)', () => {
    const onChange = vi.fn();
    render(
      <VideoParamsPicker mode='t2v' model={FULL} params={{ duration: 6 }} onChange={onChange} durationFloor={5} />,
    );
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    expect(screen.getByTestId('generate-video-duration-option-4')).toBeDisabled();
    expect(screen.getByTestId('generate-video-duration-option-6')).toBeEnabled();
    fireEvent.click(screen.getByTestId('generate-video-duration-option-4'));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('hides a group the model does not declare', () => {
    // Not every video model can generate sound — the group disappears rather
    // than offering a switch the model will ignore.
    const silent = model({ aspect_ratio: RATIO, duration: DURATION_LIST });
    render(
      <VideoParamsPicker mode='t2v' model={silent} params={{}} onChange={() => {}} />,
    );
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    expect(screen.queryByTestId('generate-video-audio-toggle')).toBeNull();
    expect(
      screen.queryByTestId('generate-video-resolution-option-720p'),
    ).toBeNull();
    expect(screen.getByTestId('generate-video-duration-option-6')).toBeVisible();
  });

  it('leaves no bottom margin under the last group in the popover', () => {
    // `wan-2.2-animate` declares only `resolution`, so that group is the last
    // thing the popover renders. A margin under it shows as 24px of room below
    // the content against 12px on the other three sides (#2115).
    const onlyResolution = model({ resolution: RESOLUTION });
    render(
      <VideoParamsPicker mode='t2v'
        model={onlyResolution}
        params={{}}
        onChange={() => {}}
      />,
    );
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    expect(
      screen.getByTestId('generate-video-resolution-option-720p').closest('.mb-3'),
    ).toBeNull();
  });

  it('keeps that margin while another group follows it', () => {
    // The complement: a rule that dropped the margin everywhere would pass the
    // case above and collapse every gap in the popover.
    render(
      <VideoParamsPicker mode='t2v'
        model={FULL}
        params={{}}
        onChange={() => {}}
      />,
    );
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    expect(
      screen.getByTestId('generate-video-resolution-option-720p').closest('.mb-3'),
    ).not.toBeNull();
  });

  it('picking a ratio reports the aspect_ratio', () => {
    const onChange = vi.fn();
    render(
      <VideoParamsPicker mode='t2v' model={FULL} params={{}} onChange={onChange} />,
    );
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    fireEvent.click(screen.getByTestId('generate-video-ratio-option-1:1'));
    expect(onChange).toHaveBeenCalledWith({ aspect_ratio: '1:1' });
  });

  it('picking a duration reports a NUMBER, the type the provider takes', () => {
    // The catalog states duration numerically; reporting "6" would put a
    // string in the payload where the provider expects 6.
    const onChange = vi.fn();
    render(
      <VideoParamsPicker mode='t2v' model={FULL} params={{}} onChange={onChange} />,
    );
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    fireEvent.click(screen.getByTestId('generate-video-duration-option-6'));
    expect(onChange).toHaveBeenCalledWith({ duration: 6 });
  });

  it('expands a range-shaped duration into one option per second', () => {
    // `kling-v4.0-text-to-video` states 3 to 30 with no values list, like most
    // video models. Without this the duration group would vanish for them
    // entirely and the user could not pick a duration.
    const ranged = model({
      aspect_ratio: RATIO,
      duration: { description: '', min: 4, max: 6, default: 5 },
    });
    const onChange = vi.fn();
    render(
      <VideoParamsPicker mode='t2v' model={ranged} params={{}} onChange={onChange} />,
    );
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    expect(screen.getByTestId('generate-video-duration-option-4')).toBeVisible();
    expect(screen.getByTestId('generate-video-duration-option-5')).toBeVisible();
    expect(screen.getByTestId('generate-video-duration-option-6')).toBeVisible();
    fireEvent.click(screen.getByTestId('generate-video-duration-option-5'));
    expect(onChange).toHaveBeenCalledWith({ duration: 5 });
  });

  it('draws more than eight evenly spaced durations as one slider, every second still reachable', async () => {
    // HappyWan states 2 to 45 seconds: as buttons, 44 of them push the popover
    // past the top of the screen.
    const long = model({ aspect_ratio: RATIO, duration: { description: '', min: 2, max: 45, default: 5 } });
    const onChange = vi.fn();
    render(<VideoParamsPicker mode='t2v' model={long} params={{ duration: 5 }} onChange={onChange} />);
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    expect(screen.queryByTestId('generate-video-duration-option-5')).toBeNull();
    const slider = screen.getByRole('slider');
    expect(slider).toHaveAttribute('aria-valuemin', '2');
    expect(slider).toHaveAttribute('aria-valuemax', '45');
    expect(slider).toHaveAttribute('aria-valuenow', '5');
    expect(screen.getByTestId('generate-video-duration-value')).toHaveTextContent('5s');
    slider.focus();
    await userEvent.setup().keyboard('{ArrowRight}');
    expect(onChange).toHaveBeenCalledWith({ duration: 6 });
  });

  it('keeps eight durations, two rows, as buttons, and draws nine as a slider', () => {
    const eight = model({ aspect_ratio: RATIO, duration: { description: '', min: 2, max: 9, default: 5 } });
    const { unmount } = render(<VideoParamsPicker mode='t2v' model={eight} params={{ duration: 5 }} onChange={() => {}} />);
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    expect(screen.getByTestId('generate-video-duration-option-9')).toBeVisible();
    expect(screen.queryByRole('slider')).toBeNull();
    unmount();
    const nine = model({ aspect_ratio: RATIO, duration: { description: '', min: 2, max: 10, default: 5 } });
    render(<VideoParamsPicker mode='t2v' model={nine} params={{ duration: 5 }} onChange={() => {}} />);
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    expect(screen.queryByTestId('generate-video-duration-option-10')).toBeNull();
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuemax', '10');
  });

  it('keeps more than eight unevenly spaced durations as buttons, which a slider could land between', () => {
    const uneven = model({ aspect_ratio: RATIO, duration: { description: '', values: [1, 2, 3, 4, 5, 6, 8, 10, 20], default: 5 } });
    render(<VideoParamsPicker mode='t2v' model={uneven} params={{ duration: 5 }} onChange={() => {}} />);
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    expect(screen.getByTestId('generate-video-duration-option-20')).toBeVisible();
    expect(screen.queryByRole('slider')).toBeNull();
  });

  it('starts the duration slider at the floor the shots hold it to', () => {
    const long = model({ aspect_ratio: RATIO, duration: { description: '', min: 2, max: 45, default: 5 } });
    render(<VideoParamsPicker mode='t2v' model={long} params={{ duration: 8 }} onChange={() => {}} durationFloor={6} />);
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuemin', '6');
  });

  it('toggling audio reports a boolean', () => {
    const onChange = vi.fn();
    render(
      <VideoParamsPicker mode='t2v'
        model={FULL}
        params={{ generate_audio: true }}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    fireEvent.click(screen.getByTestId('generate-video-audio-toggle'));
    expect(onChange).toHaveBeenCalledWith({ generate_audio: false });
  });
});

describe('VideoParamsPicker shots section (inner#2037)', () => {
  it('offers the shots choices as the last group, under ratio, resolution and duration', () => {
    render(
      <VideoParamsPicker mode='t2v' model={FULL} params={{}} onChange={() => {}}
        shots='single' onSelectShots={() => {}} />,
    );
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    expect(screen.getByText('Shots')).toBeVisible();
    expect(screen.getByTestId('generate-video-shots-single')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('generate-video-shots-multi')).toBeVisible();
    expect(screen.queryByTestId('generate-video-shots-auto')).toBeNull();
    // The duration group is followed by the shots group, so it keeps its gap.
    expect(screen.getByTestId('generate-video-duration-option-6').closest('.mb-3')).not.toBeNull();
  });

  it('draws no shots section where the model takes no shots in the mode', () => {
    render(<VideoParamsPicker mode='t2v' model={FULL} params={{}} onChange={() => {}} />);
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    expect(screen.queryByText('Shots')).toBeNull();
    expect(screen.queryByTestId('generate-video-shots-single')).toBeNull();
  });

  it.each([
    ['single', undefined],
    ['multi', 'Write each shot yourself'],
  ] as const)('states the hint of %s under the section', (shots, hint) => {
    render(
      <VideoParamsPicker mode='t2v' model={FULL} params={{}} onChange={() => {}}
        shots={shots} onSelectShots={() => {}} />,
    );
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    const shown = screen.queryByTestId('generate-video-shots-hint');
    if (hint === undefined) expect(shown).toBeNull();
    else expect(shown).toHaveTextContent(hint);
  });

  it('reports a picked choice through onSelectShots, not onChange', () => {
    const onChange = vi.fn();
    const onSelectShots = vi.fn();
    render(
      <VideoParamsPicker mode='t2v' model={FULL} params={{}} onChange={onChange}
        shots='single' onSelectShots={onSelectShots} />,
    );
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    fireEvent.click(screen.getByTestId('generate-video-shots-multi'));
    expect(onSelectShots).toHaveBeenCalledWith('multi');
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each([
    ['single', '16:9 · 720p · 6s'],
    ['multi', '16:9 · 720p · 6s · Multi-shot'],
  ] as const)('carries %s on the pill only when it is not Single shot', (shots, label) => {
    render(
      <VideoParamsPicker mode='t2v' model={FULL} params={{ aspect_ratio: '16:9', resolution: '720p', duration: 6 }}
        onChange={() => {}} shots={shots} onSelectShots={() => {}} />,
    );
    expect(screen.getByTestId('generate-video-params-trigger').textContent).toBe(label);
  });

  it('gives way once the mode pill has, truncating its text, as the model pill keeps its width (inner#2192, inner#2384)', () => {
    render(<VideoParamsPicker mode='t2v' model={FULL} params={{}} onChange={() => {}} />);
    const pill = screen.getByTestId('generate-video-params-trigger');
    expect(pill.className).not.toContain('shrink-0');
    expect(pill).toHaveClass('min-w-0');
    expect(pill.querySelector('span')?.className).toContain('truncate');
  });
});

describe('VideoParamsPicker with a Seedance 2.5 draft on (inner#2410)', () => {
  const DRAFT_MODEL = model({
    aspect_ratio: RATIO,
    resolution: { description: '', values: ['480p', '720p', '1080p', '4k'], default: '720p', value_labels: { '4k': '4K' }, fill: 'panel' },
    duration: { description: '', values: [5, 10], default: 5 },
    generate_audio: AUDIO,
    draft: { description: '', label: 'Draft', values: [true, false], default: false, fill: 'panel' },
  });
  const DRAFT_PARAMS = { draft: true, aspect_ratio: '16:9', resolution: '480p', duration: 5, generate_audio: true };
  const LOCKED = { resolution: 'A draft is made at 480p' };

  it('keeps the held 480p option at full strength and fades only the others', () => {
    render(<VideoParamsPicker mode='t2v' model={DRAFT_MODEL} params={DRAFT_PARAMS} locked={LOCKED} onChange={() => {}} />);
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    expect(screen.getByTestId('generate-video-resolution-option-480p')).not.toHaveClass('opacity-50');
    for (const other of ['720p', '1080p', '4k']) {
      expect(screen.getByTestId(`generate-video-resolution-option-${other}`), other).toHaveClass('opacity-50');
    }
  });

  it('names the draft first, then everything the pill says with the draft off, the draft only once', async () => {
    render(<VideoParamsPicker mode='t2v' model={DRAFT_MODEL} params={DRAFT_PARAMS} locked={LOCKED} onChange={() => {}} />);
    const pill = screen.getByTestId('generate-video-params-trigger');
    const text = pill.textContent ?? '';
    expect(text.startsWith('Draft · ')).toBe(true);
    expect(text).toContain('16:9');
    expect(text).toContain('480p');
    expect(text).toContain('5s');
    expect(text.match(/Draft/g)).toHaveLength(1);
    expect(text).toBe('Draft · 16:9 · 480p · 5s · Generate audio');
    fireEvent.pointerMove(pill, { pointerType: 'mouse' });
    expect((await screen.findByRole('tooltip')).textContent).toBe('Draft · 16:9 · 480p · 5s · Generate audio');
  });
});

// inner#2496: HDR decides the resolution, so its row stands right under it, on the pill as in the popover.
describe('a model with a dynamic range', () => {
  const HDR_MODEL = model({
    aspect_ratio: RATIO,
    resolution: { description: '', values: ['720p', '4k'], default: '720p', value_labels: { '4k': '4K' }, fill: 'panel' },
    duration: DURATION_LIST,
    generate_audio: AUDIO,
    prime: { description: '', label: 'Prime', values: [true, false], default: false, fill: 'panel' },
    dynamic_range: { description: '', label: 'Dynamic range', values: ['sdr', 'hdr'], default: 'sdr', fill: 'panel', value_labels: { sdr: 'SDR', hdr: 'HDR' } },
  });
  const HDR_PARAMS = { aspect_ratio: '16:9', resolution: '4k', duration: 6, generate_audio: true, prime: true, dynamic_range: 'hdr' };
  const HELD = { resolution: 'HDR is made at 4K', prime: '4K needs Prime' };

  it('draws it once, right under the resolution, and the model\'s other controls last', () => {
    render(<VideoParamsPicker mode='t2v' model={HDR_MODEL} params={HDR_PARAMS} locked={HELD} onChange={() => {}} />);
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    const order = [
      screen.getByTestId('generate-video-resolution-option-4k'),
      screen.getByTestId('generate-param-dynamic_range-option-hdr'),
      screen.getByTestId('generate-video-duration-option-4'),
      screen.getByTestId('generate-video-audio-toggle'),
      screen.getByTestId('generate-param-prime-toggle'),
    ];
    for (const [at, after] of order.slice(1).entries()) {
      expect(order[at].compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING, after.dataset.testid).toBeTruthy();
    }
  });

  it('reads the pill in the same order', () => {
    render(<VideoParamsPicker mode='t2v' model={HDR_MODEL} params={HDR_PARAMS} locked={HELD} onChange={() => {}} />);
    expect(screen.getByTestId('generate-video-params-trigger')).toHaveTextContent('16:9 · 4K · HDR · 6s · Generate audio · Prime');
  });

  it('says beside each held setting which rule holds it, the switch as the options do', () => {
    render(<VideoParamsPicker mode='t2v' model={HDR_MODEL} params={HDR_PARAMS} locked={HELD} onChange={() => {}} />);
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    expect(screen.getByTestId('generate-video-resolution-option-note')).toHaveTextContent(HELD.resolution);
    expect(screen.getByTestId('generate-param-prime-toggle-note')).toHaveTextContent(HELD.prime);
  });

  it('sends a pick of the range under its own name', () => {
    const onChange = vi.fn();
    render(<VideoParamsPicker mode='t2v' model={HDR_MODEL} params={HDR_PARAMS} onChange={onChange} />);
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    fireEvent.click(screen.getByTestId('generate-param-dynamic_range-option-sdr'));
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ dynamic_range: 'sdr' });
  });
});
