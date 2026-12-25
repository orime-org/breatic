// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The controls only one model has, as a params popover draws them (#2156).
 */

import { setLocale, type ModelEntry, type ParamDescriptor } from '@breatic/shared';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { ModelParamControls } from '@web/spaces/canvas/generate/ModelParamControls';
import { resolveParamsForModel } from '@web/spaces/canvas/generate/model-params';

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * A model declaring the given params.
 * @param params - What it declares.
 * @returns The catalog entry.
 */
function model(params: Record<string, ParamDescriptor>): ModelEntry {
  return {
    name: 'a-model',
    display_name: 'A Model',
    modality: 'image',
    mode: 't2i',
    description: '',
    guide: '',
    tier: 'optional',
    generation_time: 10,
    takes_prompt: true,
    params,
    availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: false, envVar: 'WAVESPEED_API_KEY' }] },
    pricing_rules: undefined,
  };
}

const MIXED = model({
  transparency: {
    description: '',
    label: 'yaml label',
    values: [true, false],
    default: false,
    fill: 'panel',
  },
  quality: {
    description: '',
    label: 'yaml label',
    values: ['low', 'xhigh'],
    value_labels: { xhigh: 'XHigh' },
    default: 'low',
    fill: 'panel',
  },
  chaos: { description: '', label: 'yaml label', min: 0, max: 100, step: 1, default: 20, fill: 'panel' },
  negative_prompt: {
    description: '',
    label: 'yaml label',
    type: 'text',
    default: null,
    fill: 'panel',
  },
});

describe('ModelParamControls', () => {
  it('names each control from the locales and shows the defaults a fresh node resolves to', () => {
    render(<ModelParamControls mode='t2i' model={MIXED} value={resolveParamsForModel(MIXED, {})} onChange={() => {}} />);

    expect(screen.getByText('Transparent background')).toBeInTheDocument();
    expect(screen.getByTestId('generate-param-transparency-toggle')).toHaveAttribute(
      'data-state',
      'unchecked',
    );
    expect(screen.getByTestId('generate-param-quality-option-low')).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(screen.getByTestId('generate-param-quality-option-xhigh')).toHaveTextContent('XHigh');
    expect(screen.getByTestId('generate-param-chaos-value')).toHaveTextContent('20');
    expect(screen.getByLabelText('Negative prompt')).toHaveValue('');
  });

  it('lists a stacked choice one option to a row, each at its full height', () => {
    const { container } = render(
      <ModelParamControls
        mode='t2i'
        model={MIXED}
        value={{}}
        onChange={() => {}}
        evenOptions
        controls={[
          { kind: 'choice', name: 'quality', options: [{ value: 'low', label: 'Low' }, { value: 'xhigh', label: 'XHigh' }], stack: true },
        ]}
      />,
    );
    expect(container.querySelector('[data-layout="stack"]')).not.toBeNull();
    // A zero basis would take an option's height in a column; even widths mean nothing there.
    expect(screen.getByTestId('generate-param-quality-option-low')).not.toHaveClass('basis-0');
  });

  it('lays a three-column choice in equal columns, none wider than another', () => {
    render(
      <ModelParamControls
        mode='t2i'
        model={MIXED}
        value={{}}
        onChange={() => {}}
        evenOptions
        controls={[{ kind: 'choice', name: 'quality', options: [{ value: 'low', label: 'Low' }, { value: 'xhigh', label: 'XHigh' }], columns: 3 }]}
      />,
    );
    const option = screen.getByTestId('generate-param-quality-option-low');
    expect(option.parentElement).toHaveClass('grid', 'grid-cols-3');
    // A width of its own would push past the column.
    expect(option).not.toHaveClass('min-w-fit');
  });

  it('says under a switch that runs another model what turning it on does, in the catalog\'s words', () => {
    const described = model({ prime: { description: 'Run on HappyWan Prime, which finishes faster with the same capabilities', label: 'Prime', values: [true, false], default: false, fill: 'panel', switches_model: true } });
    render(<ModelParamControls mode='t2i' model={described} value={{}} onChange={() => {}} />);
    expect(screen.getByTestId('generate-param-prime-toggle-hint')).toHaveTextContent('Run on HappyWan Prime, which finishes faster with the same capabilities');
  });

  it('draws no line under a switch that keeps the model, whose description only restates its name', () => {
    const restated = model({ transparency: { description: 'Transparent background', label: 'yaml label', values: [true, false], default: false, fill: 'panel' } });
    render(<ModelParamControls mode='t2i' model={restated} value={{}} onChange={() => {}} />);
    expect(screen.queryByTestId('generate-param-transparency-toggle-hint')).toBeNull();
  });

  it('reports a flipped switch and a picked option under the param name', () => {
    const onChange = vi.fn();
    render(<ModelParamControls mode='t2i' model={MIXED} value={{}} onChange={onChange} />);

    fireEvent.click(screen.getByTestId('generate-param-transparency-toggle'));
    fireEvent.click(screen.getByTestId('generate-param-quality-option-xhigh'));

    expect(onChange).toHaveBeenCalledWith({ transparency: true });
    expect(onChange).toHaveBeenCalledWith({ quality: 'xhigh' });
  });

  it('writes the text once the user leaves the box, not on every key', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const onChange = vi.fn();
    render(<ModelParamControls mode='t2i' model={MIXED} value={{}} onChange={onChange} />);
    const box = screen.getByLabelText('Negative prompt');

    fireEvent.change(box, { target: { value: 'blur, text' } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.blur(box);

    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ negative_prompt: 'blur, text' }));
  });

  it('writes a text param in a box that wraps and grows to four lines before it scrolls', () => {
    render(<ModelParamControls mode='t2i' model={MIXED} value={{ negative_prompt: 'a long line '.repeat(20) }} onChange={() => {}} />);
    const box = screen.getByLabelText('Negative prompt');
    expect(box.tagName).toBe('TEXTAREA');
    expect(box).toHaveAttribute('rows', '1');
    // The box takes the height of its words; the scroller around it stops at four lines.
    expect(box.style.height).not.toBe('');
    const viewport = screen.getByTestId('generate-param-negative_prompt-scroller').querySelector('[data-radix-scroll-area-viewport]');
    expect(viewport).toHaveClass('max-h-[78px]');
  });

  it('writes the text on Enter, and starts a new line on Shift+Enter without writing', () => {
    const onChange = vi.fn();
    render(<ModelParamControls mode='t2i' model={MIXED} value={{}} onChange={onChange} />);
    const box = screen.getByLabelText('Negative prompt');
    fireEvent.change(box, { target: { value: 'blur' } });
    const shifted = fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(shifted).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
    const plain = fireEvent.keyDown(box, { key: 'Enter' });
    expect(plain).toBe(false);
    expect(onChange).toHaveBeenCalledWith({ negative_prompt: 'blur' });
  });

  it('writes nothing on the Enter that confirms an input-method word', () => {
    const onChange = vi.fn();
    render(<ModelParamControls mode='t2i' model={MIXED} value={{}} onChange={onChange} />);
    const box = screen.getByLabelText('Negative prompt');
    fireEvent.change(box, { target: { value: 'blur' } });
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
    expect(onChange).not.toHaveBeenCalled();
  });

  describe('a list of entries', () => {
    const SPEAKERS = model({
      speakers: {
        description: '',
        label: 'yaml label',
        type: 'items',
        max_items: 2,
        default: null,
        fill: 'panel',
        fields: { speaker: { type: 'text' }, voice: { values: ['Kore', 'Puck'] } },
      },
    });
    const ONE = { speakers: [{ speaker: 'Ana', voice: 'Kore' }] };

    it('draws each entry, and how many of the most it holds', () => {
      render(<ModelParamControls mode='t2i' model={SPEAKERS} value={ONE} onChange={() => {}} />);

      expect(screen.getByText('Speakers')).toBeInTheDocument();
      expect(screen.getByTestId('generate-param-speakers-count')).toHaveTextContent('1 / 2');
      expect(screen.getByTestId('generate-param-speakers-0-speaker')).toHaveValue('Ana');
      expect(screen.getByTestId('generate-param-speakers-0-voice')).toHaveTextContent('Kore');
    });

    it('adds an entry starting at each field\'s first value, and stops at the most', () => {
      const onChange = vi.fn();
      const { rerender } = render(
        <ModelParamControls mode='t2i' model={SPEAKERS} value={ONE} onChange={onChange} />,
      );

      fireEvent.click(screen.getByTestId('generate-param-speakers-add'));
      expect(onChange).toHaveBeenCalledWith({
        speakers: [
          { speaker: 'Ana', voice: 'Kore' },
          { speaker: '', voice: 'Kore' },
        ],
      });

      rerender(
        <ModelParamControls mode='t2i'
          model={SPEAKERS}
          value={{ speakers: [ONE.speakers[0], { speaker: 'Ben', voice: 'Puck' }] }}
          onChange={onChange}
        />,
      );
      expect(screen.getByTestId('generate-param-speakers-add')).toBeDisabled();
    });

    it('writes an edited field when the user leaves the box, and removes an entry', async () => {
      vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      const onChange = vi.fn();
      render(<ModelParamControls mode='t2i' model={SPEAKERS} value={ONE} onChange={onChange} />);
      const box = screen.getByTestId('generate-param-speakers-0-speaker');

      fireEvent.change(box, { target: { value: 'Ann' } });
      expect(onChange).not.toHaveBeenCalled();
      fireEvent.blur(box);
      await waitFor(() =>
        expect(onChange).toHaveBeenCalledWith({ speakers: [{ speaker: 'Ann', voice: 'Kore' }] }),
      );

      fireEvent.click(screen.getByTestId('generate-param-speakers-0-remove'));
      expect(onChange).toHaveBeenCalledWith({ speakers: [] });
    });
  });

  it('names the steps of a range under its slider, as its value_labels read', () => {
    const named = model({
      strength: { description: '', label: 'yaml label', min: 0, max: 1, step: 0.5, value_labels: { '0': 'Off', '1': 'Full' }, default: 0, fill: 'panel' },
    });
    render(<ModelParamControls mode='t2i' model={named} value={{ strength: 0 }} onChange={() => {}} />);
    expect(screen.getByTestId('generate-param-strength-stop-0')).toHaveTextContent('Off');
    expect(screen.getByTestId('generate-param-strength-stop-1')).toHaveTextContent('Full');
  });

  it('draws nothing for a model with no controls of its own', () => {
    const { container } = render(
      <ModelParamControls mode='t2i' model={model({})} value={{}} onChange={() => {}} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

// inner#1304: the relight colour is a row of swatches, each value's colour from the shared light terms.
describe('swatches', () => {
  const RELIGHT = model({
    light_color: {
      description: '',
      default: 'auto',
      values: ['auto', 'warm'],
      value_labels: { auto: 'Auto', warm: 'Warm' },
      fill: 'tool',
    },
  });
  const SWATCHES = [
    { kind: 'swatches' as const, name: 'light_color', options: [{ value: 'auto', label: 'Auto' }, { value: 'warm', label: 'Warm' }] },
  ];

  it('draws one swatch per value, the chosen one marked, and writes a pressed one', async () => {
    const { LIGHT_COLORS } = await import('@breatic/shared');
    const onChange = vi.fn();
    render(
      <TooltipProvider>
        <ModelParamControls model={RELIGHT} mode='' value={{ light_color: 'auto' }} onChange={onChange} controls={SWATCHES} />
      </TooltipProvider>,
    );
    const warm = screen.getByTestId('generate-param-light_color-swatch-warm');
    expect(warm.querySelector('span')?.style.background).toBe(hexToRgb(LIGHT_COLORS.warm.swatch));
    expect(screen.getByTestId('generate-param-light_color-swatch-auto')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(warm);
    expect(onChange).toHaveBeenCalledWith({ light_color: 'warm' });
  });
});

// inner#1304: the last swatch opens the colour picker the empty image node uses.
describe('swatches with a colour picked by hand', () => {
  const RELIGHT = model({
    light_color: {
      description: '',
      default: 'auto',
      values: ['auto', 'warm', 'custom'],
      value_labels: { auto: 'Auto', warm: 'Warm', custom: 'Custom' },
      fill: 'tool',
    },
    light_color_hex: { description: '', default: null, type: 'text', fill: 'tool' },
  });
  const SWATCHES = [
    {
      kind: 'swatches' as const,
      name: 'light_color',
      options: [
        { value: 'auto', label: 'Auto' },
        { value: 'warm', label: 'Warm' },
        { value: 'custom', label: 'Custom' },
      ],
      custom: 'light_color_hex',
    },
  ];

  /**
   * Draws the row.
   * @param value - What the draft holds.
   * @returns The write spy.
   */
  function drawRow(value: Record<string, unknown>): ReturnType<typeof vi.fn> {
    const onChange = vi.fn();
    render(
      <TooltipProvider>
        <ModelParamControls model={RELIGHT} mode='' value={value} onChange={onChange} controls={SWATCHES} />
      </TooltipProvider>,
    );
    return onChange;
  }

  it('draws the last cell empty until a colour is picked, and writes Custom with the colour picked', () => {
    const onChange = drawRow({ light_color: 'auto' });
    const cell = screen.getByTestId('generate-param-light_color-swatch-custom');
    expect(cell).toHaveAttribute('data-picked', 'false');
    fireEvent.click(cell);
    fireEvent.change(screen.getByTestId('generate-param-light_color-custom-input'), { target: { value: '#8fc0ff' } });
    expect(onChange).toHaveBeenLastCalledWith({ light_color: 'custom', light_color_hex: '#8fc0ff' });
  });

  it('opens the picker below the row, at its right end', () => {
    drawRow({ light_color: 'auto' });
    fireEvent.click(screen.getByTestId('generate-param-light_color-swatch-custom'));
    const content = screen.getByRole('dialog');
    expect(content).toHaveAttribute('data-side', 'bottom');
    expect(content).toHaveAttribute('data-align', 'end');
  });

  it('shows the colour picked on the cell, and names it beside the row while chosen', () => {
    drawRow({ light_color: 'custom', light_color_hex: '#8fc0ff' });
    const cell = screen.getByTestId('generate-param-light_color-swatch-custom');
    expect(cell).toHaveAttribute('data-picked', 'true');
    expect(cell).toHaveAttribute('aria-pressed', 'true');
    expect(cell.querySelector('span')?.style.background).toBe(hexToRgb('#8fc0ff'));
    expect(screen.getByTestId('generate-param-light_color-value')).toHaveTextContent('#8FC0FF');
  });

  it('keeps the colour picked on the cell after a preset is chosen', () => {
    drawRow({ light_color: 'warm', light_color_hex: '#8fc0ff' });
    const cell = screen.getByTestId('generate-param-light_color-swatch-custom');
    expect(cell).toHaveAttribute('data-picked', 'true');
    expect(cell).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('generate-param-light_color-value')).toHaveTextContent('Warm');
  });
});

/**
 * How jsdom reads a hex colour back from a style.
 * @param hex - `#rrggbb`.
 * @returns `rgb(r, g, b)`.
 */
function hexToRgb(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

// inner#1305: the enhance strength is sent as 0–1 and read as a percentage.
describe('a range shown as a percentage', () => {
  const enhance = model({
    strength: { description: '', min: 0, max: 1, step: 0.05, default: 0.85, fill: 'tool' },
  });
  const controls = [{ kind: 'range', name: 'strength', min: 0, max: 1, step: 0.05, display: 'percent' }] as const;

  it('reads each step as a whole percentage, with no named steps under it', () => {
    const view = render(
      <ModelParamControls mode='enhance' model={enhance} controls={controls} value={{ strength: 0.85 }} onChange={() => {}} />,
    );
    expect(screen.getByTestId('generate-param-strength-value')).toHaveTextContent('85%');
    expect(view.container.querySelector('[data-testid^="generate-param-strength-stop-"]')).toBeNull();
    view.rerender(
      <ModelParamControls mode='enhance' model={enhance} controls={controls} value={{ strength: 0.55 }} onChange={() => {}} />,
    );
    expect(screen.getByTestId('generate-param-strength-value')).toHaveTextContent('55%');
  });

  it.each([['tr', '%85'], ['de', '85 %']])('writes it as %s writes a percentage (inner#2466)', (locale, text) => {
    setLocale(locale);
    render(<ModelParamControls mode='enhance' model={enhance} controls={controls} value={{ strength: 0.85 }} onChange={() => {}} />);
    expect(screen.getByTestId('generate-param-strength-value').textContent!.replace(/[\u00a0\u202f]/u, ' ')).toBe(text);
  });
});

// inner#2370: Suno's title, style and vocal gender belong to composing from the user's own lyrics.
describe('a control under a condition', () => {
  const SUNO = model({
    mode: { description: '', label: 'yaml label', values: ['description', 'lyrics'], default: 'description', fill: 'panel' },
    title: { description: '', label: 'yaml label', type: 'text', default: null, fill: 'panel', when: { equals: { mode: 'lyrics' } } },
    vocal_gender: { description: '', label: 'yaml label', values: ['auto', 'male'], default: 'auto', fill: 'panel', when: { equals: { mode: 'lyrics' } } },
  });

  it('is drawn only while its condition holds', () => {
    const { rerender } = render(<ModelParamControls mode='t2m' model={SUNO} value={{}} onChange={() => {}} />);
    expect(screen.getByTestId('generate-param-mode-option-description')).toBeInTheDocument();
    expect(screen.queryByTestId('generate-param-vocal_gender-option-auto')).toBeNull();
    expect(screen.queryByText('Title')).toBeNull();

    rerender(<ModelParamControls mode='t2m' model={SUNO} value={{ mode: 'lyrics' }} onChange={() => {}} />);
    expect(screen.getByTestId('generate-param-vocal_gender-option-auto')).toBeInTheDocument();
    expect(screen.getByText('Title')).toBeInTheDocument();
  });
});

// inner#2441: a range that runs both ways around zero fills from zero, and an upscale factor reads as times.
describe('a range around zero, and a factor', () => {
  const upscaler = model({
    creativity: { description: '', min: -10, max: 10, step: 1, default: 0, fill: 'tool' },
    upscale_factor: { description: '', min: 1.5, max: 3, step: 0.5, default: 2, fill: 'tool' },
  });

  it('fills a range that crosses zero from zero, so 0 shows no fill', () => {
    const view = render(
      <ModelParamControls mode='upscale' model={upscaler} controls={[{ kind: 'range', name: 'creativity', min: -10, max: 10, step: 1 }]} value={{ creativity: 0 }} onChange={() => {}} />,
    );
    const fill = view.container.querySelector<HTMLElement>('[data-slot="slider-origin-fill"]');
    expect(fill?.style.width).toBe('0%');
  });

  it('reads a factor with its times sign', () => {
    render(
      <ModelParamControls mode='upscale' model={upscaler} controls={[{ kind: 'range', name: 'upscale_factor', min: 1.5, max: 3, step: 0.5, display: 'times' }]} value={{ upscale_factor: 2.5 }} onChange={() => {}} />,
    );
    expect(screen.getByTestId('generate-param-upscale_factor-value')).toHaveTextContent('2.5x');
  });
});

// inner#2466: an integer box wrote an Arabic keyboard's digits as words, which its rule then refused.
it('writes an integer typed with an Arabic keyboard\'s digits as that number', () => {
  const onChange = vi.fn();
  render(
    <TooltipProvider>
      <ModelParamControls model={model({ seed: { description: '', default: null, type: 'integer', fill: 'panel' } })} mode='' value={{ seed: null }} onChange={onChange} controls={[{ kind: 'integer', name: 'seed' }]} />
    </TooltipProvider>,
  );
  fireEvent.change(screen.getByTestId('generate-param-seed-input'), { target: { value: '٤٢' } });
  expect(onChange).toHaveBeenLastCalledWith({ seed: 42 });
});
