// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { act, cleanup as cleanupAll, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { ADJUST_RANGES, defaultAdjustValue, setLocale, t, type ModelEntry, type ParamDescriptor } from '@breatic/shared';

import type { CameraAngleSphereProps } from '@web/spaces/canvas/generate/camera-angle-sphere-props';

const sphere = vi.hoisted(() => ({ last: null as CameraAngleSphereProps | null }));

vi.mock('@web/spaces/canvas/generate/CameraAngleSphere', () => ({
  default: (props: CameraAngleSphereProps) => {
    sphere.last = props;
    return <div data-testid='fake-sphere' />;
  },
}));
const waveform = vi.hoisted(() => ({
  limits: { maxSeconds: 600, maxBytes: 200_000_000 } as Record<string, number> | null,
  peaks: { kind: 'missing' } as { kind: string; peaks?: number[] },
}));
vi.mock('@web/data/api/canvas', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getCachedWaveformLimits: () => waveform.limits,
}));
vi.mock('@web/spaces/canvas/mini-tool/use-audio-peaks', () => ({
  useAudioPeaks: (_url: string) => waveform.peaks,
}));
vi.mock('@web/spaces/canvas/mini-tool/AudioWaveform', () => ({
  AudioWaveform: ({ peaks }: { peaks?: number[] }) => (
    <div data-testid='mini-tool-waveform' data-from={peaks === undefined ? 'decode' : 'peaks'} />
  ),
}));
import { miniToolById, type MiniToolSpec } from '@breatic/shared/mini-tools';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { MiniToolPanel, type MiniToolPanelProps } from '@web/spaces/canvas/mini-tool/MiniToolPanel';
import { canvasSessions } from '@web/stores/canvas-session';
import { DirectionRegion } from '@web/components/DirectionRegion';
import { setApart } from '@web/test-utils/own-direction';
import { interrupt } from '@web/test-utils/interrupt';
import { directionAt, sliderRuns } from '@web/test-utils/right-to-left';

afterEach(() => canvasSessions.clear());

/**
 * A registry tool by id.
 * @param id - The tool id.
 * @returns The declaration.
 */
function tool(id: string): MiniToolSpec {
  const spec = miniToolById(id);
  if (!spec) throw new Error(id);
  return spec;
}

/**
 * Render the panel with defaults the case overrides.
 * @param over - Props to override.
 * @returns The props used.
 */
function mount(over: Partial<MiniToolPanelProps> = {}): MiniToolPanelProps {
  const props: MiniToolPanelProps = {
    spec: tool('image.rotate'),
    modelControls: undefined,
    modelEntry: undefined,
    params: { orient: { turns: 0, flipX: false, flipY: false } },
    onParams: vi.fn(),
    source: { width: 1600, height: 1000 },
    sizeTiers: [],
    slots: {},
    slotCaps: {},
    pickingSlot: null,
    onPickSlot: vi.fn(),
    onClearSlot: vi.fn(),
    prompt: '',
    onPrompt: vi.fn(),
    creditText: 'Free',
    refusal: null,
    onRun: vi.fn(),
    onCompare: vi.fn(),
    onClose: vi.fn(),
    ...over,
  };
  // The range bar reads the video's presentation through the account query client, as in the app.
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        {/* The panel floats over the canvas in a region of the interface's own direction (`InterfaceToolbar`). */}
        <DirectionRegion dir='interface'><MiniToolPanel {...props} /></DirectionRegion>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return props;
}

describe('MiniToolPanel', () => {
  it('heads itself with the tool name and closes on its X', () => {
    const props = mount();
    expect(screen.getByTestId('mini-tool-panel-title')).toHaveTextContent('Rotate & flip');
    fireEvent.click(screen.getByTestId('mini-tool-panel-close'));
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  it('turns and flips the orientation from its four buttons', () => {
    const props = mount();
    fireEvent.click(screen.getByTestId('mini-tool-orient-right'));
    expect(props.onParams).toHaveBeenLastCalledWith({ orient: { turns: 1, flipX: false, flipY: false } });
    fireEvent.click(screen.getByTestId('mini-tool-orient-left'));
    expect(props.onParams).toHaveBeenLastCalledWith({ orient: { turns: 3, flipX: false, flipY: false } });
    fireEvent.click(screen.getByTestId('mini-tool-orient-flipX'));
    expect(props.onParams).toHaveBeenLastCalledWith({ orient: { turns: 0, flipX: true, flipY: false } });
  });

  // The flips are named in the interface language; the turns by their angle (inner#2384).
  it('stands the turns over the flips, two to a row, so a long flip name fits (inner#2466)', () => {
    mount();
    const buttons = screen.getAllByTestId(/^mini-tool-orient-/);
    expect(buttons.map((button) => button.dataset.testid)).toEqual(['left', 'right', 'flipX', 'flipY'].map((id) => `mini-tool-orient-${id}`));
    expect(buttons[0]?.parentElement).toHaveClass('grid', 'grid-cols-2');
  });

  it('names the flip buttons in the interface language and the turns by their angle', () => {
    setLocale('zh-CN');
    try {
      mount();
      // The two flips name their axis, so the user tells them apart without the icon.
      expect(screen.getByTestId('mini-tool-orient-flipX').textContent).toBe('水平翻转');
      expect(screen.getByTestId('mini-tool-orient-flipY').textContent).toBe('垂直翻转');
      expect(screen.getByTestId('mini-tool-orient-left')).toHaveTextContent('−90°');
    } finally {
      setLocale('en');
    }
  });

  it('sets the angle of each turn button apart (inner#2466)', () => {
    mount();
    expect(['left', 'right'].map((id) => setApart(screen.getByTestId(`mini-tool-orient-${id}`)))).toEqual([['−90°'], ['90°']]);
  });

  // A9: a locked ratio puts the largest rectangle of it on the source.
  it('reshapes the crop when a ratio is chosen', () => {
    const props = mount({ spec: tool('image.crop'), params: { aspect: 'free', rect: null } });
    fireEvent.click(screen.getByTestId('mini-tool-param-aspect-1:1'));
    expect(props.onParams).toHaveBeenLastCalledWith({ aspect: '1:1', rect: { x: 300, y: 0, w: 1000, h: 1000 } });
  });

  it('shows the full source as the crop until the user sets one', () => {
    mount({ spec: tool('image.crop'), params: { aspect: 'free', rect: null } });
    expect(screen.getByTestId('mini-tool-rect-w')).toHaveValue('1600');
    expect(screen.getByTestId('mini-tool-rect-h')).toHaveValue('1000');
  });

  it('names the two size fields width and height in the user language, with nothing between them', () => {
    mount({ spec: tool('image.crop'), params: { aspect: 'free', rect: null } });
    expect(screen.getByLabelText('W')).toBe(screen.getByTestId('mini-tool-rect-w'));
    // One field height across the mini-tool panels (inner#2263 visual adversary item 7).
    expect(screen.getByTestId('mini-tool-rect-w')).toHaveClass('h-[var(--control-height)]');
    expect(screen.getByLabelText('H')).toBe(screen.getByTestId('mini-tool-rect-h'));
    expect(screen.queryByText('×')).toBeNull();
    cleanupAll();
    setLocale('zh-CN');
    try {
      mount({ spec: tool('image.crop'), params: { aspect: 'free', rect: null } });
      expect(screen.getByLabelText('宽')).toBe(screen.getByTestId('mini-tool-rect-w'));
      expect(screen.getByLabelText('高')).toBe(screen.getByTestId('mini-tool-rect-h'));
    } finally {
      setLocale('en');
    }
  });

  // A9: clearing a side to type a new one leaves the field empty until the
  // typing is done; the size is written when the field is left or Enter pressed.
  it('lets a side be cleared and retyped, writing it when the typing is done', () => {
    const props = mount({ spec: tool('image.crop'), params: { aspect: 'free', rect: null } });
    const width = screen.getByTestId('mini-tool-rect-w');
    fireEvent.change(width, { target: { value: '' } });
    expect(width).toHaveValue('');
    fireEvent.change(width, { target: { value: '500' } });
    expect(props.onParams).not.toHaveBeenCalled();
    fireEvent.blur(width);
    expect(props.onParams).toHaveBeenLastCalledWith({ rect: { x: 0, y: 0, w: 500, h: 1000 } });
  });

  it('keeps a half-typed side unwritten under a dialog that came up by itself', () => {
    const props = mount({ spec: tool('image.crop'), params: { aspect: 'free', rect: null } });
    const width = screen.getByTestId('mini-tool-rect-w');
    act(() => width.focus());
    fireEvent.change(width, { target: { value: '5' } });
    const over = interrupt();
    expect(props.onParams).not.toHaveBeenCalled();
    expect(width).toHaveValue('5');
    over();
  });

  it('writes a typed side on Enter, and drops a side left empty', () => {
    const props = mount({ spec: tool('image.crop'), params: { aspect: 'free', rect: null } });
    const height = screen.getByTestId('mini-tool-rect-h');
    fireEvent.change(height, { target: { value: '40x0' } });
    expect(height).toHaveValue('400');
    fireEvent.keyDown(height, { key: 'Enter' });
    expect(props.onParams).toHaveBeenLastCalledWith({ rect: { x: 0, y: 0, w: 1600, h: 400 } });
    const width = screen.getByTestId('mini-tool-rect-w');
    fireEvent.change(width, { target: { value: '' } });
    fireEvent.blur(width);
    expect(props.onParams).toHaveBeenCalledTimes(1);
    expect(width).toHaveValue('1600');
  });

  it('takes a side typed with an Arabic keyboard\'s digits (inner#2466)', () => {
    const props = mount({ spec: tool('image.crop'), params: { aspect: 'free', rect: null } });
    const width = screen.getByTestId('mini-tool-rect-w');
    fireEvent.change(width, { target: { value: '٥٠٠' } });
    expect(width).toHaveValue('500');
    fireEvent.blur(width);
    expect(props.onParams).toHaveBeenLastCalledWith({ rect: { x: 0, y: 0, w: 500, h: 1000 } });
  });

  // The upscale tool's size reads as tiers with the size each comes to.
  it('offers output sizes with their pixel size, holding back one that cannot be used', () => {
    const props = mount({
      spec: tool('image.upscale'),
      params: {},
      sizeTiers: [
        {
          key: 'target_megapixels',
          selected: '4K',
          options: [
            { label: '2K', width: 1536, height: 2048, megapixels: 3.15, usable: false },
            { label: '4K', width: 3072, height: 4096, megapixels: 12.58, usable: true },
            { label: '8K', width: 6144, height: 8192, megapixels: 50.33, usable: true },
          ],
        },
      ],
    });
    expect(screen.getByTestId('mini-tool-size-target_megapixels-4K')).toHaveTextContent('≈3072×4096');
    expect(screen.getByTestId('mini-tool-size-target_megapixels-4K')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('mini-tool-size-target_megapixels-2K')).toBeDisabled();
    // The pixel size is a note under the tier name, read in the tile's own colour on the selected tier (inner#2441).
    expect(screen.getByText('≈3072×4096')).toHaveClass('text-foreground');
    expect(screen.getByText('≈6144×8192')).toHaveClass('text-muted-foreground');
    fireEvent.click(screen.getByTestId('mini-tool-size-target_megapixels-8K'));
    expect(props.onParams).toHaveBeenCalledWith({ target_megapixels: '8K' });
  });

  it('sets the pixel size of a size tier apart (inner#2466)', () => {
    mount({ spec: tool('image.upscale'), params: {}, sizeTiers: [{ key: 'target_megapixels', selected: '1K', options: [{ label: '1K', width: 1024, height: 768, megapixels: 0.79, usable: true }] }] });
    expect(setApart(screen.getByTestId('mini-tool-size-target_megapixels-1K'))).toEqual(['≈1024×768']);
  });

  it('names a required slot and starts its pick', () => {
    const props = mount({ spec: tool('video.motion'), modelEntry: undefined, params: {} });
    const slot = screen.getByTestId('mini-tool-slot-video.motion-character');
    expect(slot).toHaveAccessibleName('Image (required)');
    fireEvent.click(slot);
    expect(props.onPickSlot).toHaveBeenCalledWith('character');
  });

  it('holds Run back while a required input is missing, and runs otherwise', () => {
    mount({ refusal: 'slotMissing' });
    expect(screen.getByTestId('mini-tool-run')).toBeDisabled();
  });

  // A7: a source still loading is said when Run is pressed, so the button stays live.
  it('leaves Run pressable when only the source is not ready', () => {
    const props = mount({ refusal: 'sourceMissing' });
    fireEvent.click(screen.getByTestId('mini-tool-run'));
    expect(props.onRun).toHaveBeenCalledOnce();
  });

  it('states the cost beside Run', () => {
    mount({ creditText: 'Billed by usage' });
    expect(screen.getByTestId('mini-tool-credit')).toHaveTextContent('Billed by usage');
  });

  // The prompt is the tool's main input: it comes straight after the slots, before the params.
  it('puts the prompt before the params', () => {
    mount({
      spec: tool('video.motion'),
      params: {},
      sizeTiers: [{ key: 'target_megapixels', selected: '4K', options: [{ label: '4K', width: 1, height: 1, megapixels: 1, usable: true }] }],
    });
    const prompt = screen.getByTestId('mini-tool-prompt');
    const slot = screen.getByTestId('mini-tool-slot-video.motion-character');
    const param = screen.getByTestId('mini-tool-size-target_megapixels-4K');
    expect(slot.compareDocumentPosition(prompt) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(prompt.compareDocumentPosition(param) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  describe('the expand ratios', () => {
    /**
     * Mount the expand panel.
     * @param fits - Which ratios fit under the cap.
     * @returns The props.
     */
    function mountExpand(fits: (ratio: string) => boolean = () => true): MiniToolPanelProps {
      return mount({
        spec: tool('image.expand'),
        params: {},
        expand: { ratio: '1:1', fits, onRatio: vi.fn() },
      });
    }

    it('offers Free and the seven fixed ratios, marking the one in use', () => {
      mountExpand();
      const ids = ['free', '1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9'];
      for (const id of ids) expect(screen.getByTestId(`mini-tool-expand-ratio-${id}`)).toBeInTheDocument();
      expect(screen.getByTestId('mini-tool-expand-ratio-1:1')).toHaveAttribute('aria-current', 'true');
      expect(screen.getByTestId('mini-tool-expand-ratio-free')).toHaveTextContent('Free');
    });

    it('sets a ratio when it is pressed', () => {
      const props = mountExpand();
      fireEvent.click(screen.getByTestId('mini-tool-expand-ratio-16:9'));
      expect(props.expand?.onRatio).toHaveBeenCalledWith('16:9');
    });

    // The draft's export, read from the session as the frame and the drawing
    // controls read it; a press of an earlier opening still waiting holds only Run.
    it('takes no ratio while the draft is exporting', () => {
      const session = canvasSessions.of('');
      session.getState().openMiniTool('n1', 'image.expand', { sourceContent: 'a.png', params: {} });
      session.getState().setMiniToolExporting(true, session.getState().panelSession);
      const props = mountExpand();
      const button = screen.getByTestId('mini-tool-expand-ratio-1:1');
      expect(button).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(button);
      expect(props.expand?.onRatio).not.toHaveBeenCalled();
    });

    it('takes a ratio while only Run waits on an earlier press', () => {
      const props = mount({
        spec: tool('image.expand'),
        params: {},
        refusal: 'exporting',
        expand: { ratio: 'free', fits: () => true, onRatio: vi.fn() },
      });
      fireEvent.click(screen.getByTestId('mini-tool-expand-ratio-1:1'));
      expect(props.expand?.onRatio).toHaveBeenCalledWith('1:1');
    });

    it('holds back a ratio too large for the model', () => {
      const props = mountExpand((ratio) => ratio !== '9:16');
      const button = screen.getByTestId('mini-tool-expand-ratio-9:16');
      expect(button).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(button);
      expect(props.expand?.onRatio).not.toHaveBeenCalled();
    });
  });

  describe.each(['video.adjust', 'image.adjust'])('the %s sliders', (id) => {
    const source = { width: 1600, height: 1000, duration: 8 };

    it('runs each channel over its declared range, filled from zero', () => {
      mount({ spec: tool(id), params: {}, source });
      for (const field of Object.keys(ADJUST_RANGES) as (keyof typeof ADJUST_RANGES)[]) {
        const { min, max } = ADJUST_RANGES[field];
        const slider = screen.getByTestId(`mini-tool-adjust-${field}-slider`);
        const thumb = slider.querySelector('[role="slider"]')!;
        expect(thumb.getAttribute('aria-valuemin'), field).toBe(String(min));
        expect(thumb.getAttribute('aria-valuemax'), field).toBe(String(max));
        const fill = slider.querySelector<HTMLElement>('[data-slot="slider-origin-fill"]')!;
        expect(fill.style.left, field).toBe(min === 0 ? '0%' : '50%');
        expect(fill.style.width, field).toBe('0%');
      }
    });

    // A2: the node's picture follows the slider while it moves, not on release.
    it('hands each step on while the slider is still moving', () => {
      const props = mount({ spec: tool(id), params: {}, source });
      const thumb = screen.getByTestId('mini-tool-adjust-exposure-slider').querySelector('[role="slider"]')!;
      fireEvent.keyDown(thumb, { key: 'ArrowRight', repeat: true });
      expect(props.onParams).toHaveBeenLastCalledWith({ value: { ...defaultAdjustValue, exposure: 1 } });
    });

    // Lightroom and Camera Raw split the same channels into titled groups.
    it('lays the sliders out in Light, Color, Detail and Effects, every channel once', () => {
      mount({ spec: tool(id), params: {}, source });
      const groups = screen.getAllByTestId(/^mini-tool-adjust-group-/);
      expect(groups.map((group) => group.dataset.testid)).toEqual([
        'mini-tool-adjust-group-light',
        'mini-tool-adjust-group-color',
        'mini-tool-adjust-group-detail',
        'mini-tool-adjust-group-effects',
      ]);
      const fields = groups.map((group) =>
        Array.from(group.querySelectorAll('[data-testid$="-slider"]'), (el) => el.getAttribute('data-testid')!.replace(/^mini-tool-adjust-|-slider$/g, '')),
      );
      expect(fields).toEqual([
        ['exposure', 'highlights', 'shadows', 'contrast'],
        ['saturation', 'vibrance', 'temperature', 'tint', 'hue'],
        ['sharpness', 'noiseReduction', 'clarity'],
        ['vignette', 'grain', 'fade'],
      ]);
      expect(fields.flat().sort()).toEqual(Object.keys(defaultAdjustValue).sort());
      expect(groups.map((group) => group.querySelector('h3')?.textContent)).toEqual(['Light', 'Color', 'Detail', 'Effects']);
    });

    // Reset sits in the footer beside the credit, so it takes no row of its own.
    it('keeps Reset in the footer beside the credit', () => {
      mount({ spec: tool(id), params: {}, source });
      expect(screen.getByTestId('mini-tool-credit').parentElement).toContainElement(screen.getByTestId('mini-tool-adjust-reset'));
      // German and Ukrainian words need more than one line; without the wrap they push Run out of the panel.
      expect(screen.getByTestId('mini-tool-credit').parentElement).toHaveClass('min-w-0', 'flex-wrap');
    });

    it('puts every slider back to zero from Reset', () => {
      const props = mount({ spec: tool(id), params: { value: { ...defaultAdjustValue, exposure: 40 } }, source });
      fireEvent.click(screen.getByTestId('mini-tool-adjust-reset'));
      expect(props.onParams).toHaveBeenLastCalledWith({ value: defaultAdjustValue });
    });

    it('turns Reset and Compare off while every slider is at zero', () => {
      mount({ spec: tool(id), params: {}, source });
      expect(screen.getByTestId('mini-tool-adjust-reset')).toBeDisabled();
      expect(screen.getByTestId('mini-tool-adjust-compare')).toBeDisabled();
    });

    it('compares for as long as Compare is held, with the main button only', () => {
      const props = mount({ spec: tool(id), params: { value: { ...defaultAdjustValue, exposure: 40 } }, source, onCompare: vi.fn() });
      const compare = screen.getByTestId('mini-tool-adjust-compare');
      const capture = vi.spyOn(compare, 'setPointerCapture');
      expect(compare).toBeEnabled();
      expect(screen.getByTestId('mini-tool-adjust-reset')).toBeEnabled();
      fireEvent.pointerDown(compare, { button: 2, pointerId: 1 });
      expect(props.onCompare).not.toHaveBeenCalled();
      fireEvent.pointerDown(compare, { button: 0, pointerId: 1 });
      expect(props.onCompare).toHaveBeenLastCalledWith(true);
      expect(capture).toHaveBeenCalledWith(1);
      fireEvent.lostPointerCapture(compare, { pointerId: 1 });
      expect(props.onCompare).toHaveBeenLastCalledWith(false);
      expect(props.onParams).not.toHaveBeenCalled();
    });
  });

  // The cut picks its span on the shared time strip (inner#2263): the cut-away ends dimmed, the kept span framed.
  it('draws the kept span of a cut on the time strip', () => {
    mount({ spec: tool('video.cut'), params: { range: { start: 2, end: 6 } }, source: { width: 1280, height: 720, duration: 8 } });
    expect(screen.getByTestId('video-playback-before').style.width).toBe('25%');
    expect(screen.getByTestId('video-playback-after').style.width).toBe('25%');
    expect(screen.getByTestId('video-playback-range').style.left).toBe('25%');
    expect(screen.getByTestId('video-playback-range').style.width).toBe('50%');
  });

  it('reads an unset cut as the whole source in its Start and End fields', () => {
    mount({ spec: tool('video.cut'), params: {}, source: { width: 1280, height: 720, duration: 179.97 } });
    expect(screen.getByTestId('video-range-start')).toHaveValue('0');
    expect(screen.getByTestId('video-range-end')).toHaveValue('179.97');
  });

  // The strip is a filmstrip of the source, so the user sees what each moment shows.
  it('lays the source out as a filmstrip on the time strip', () => {
    mount({
      spec: tool('video.cut'),
      params: { range: { start: 2, end: 6 } },
      source: { width: 1280, height: 720, duration: 8, url: 'https://cdn/v.mp4' },
    });
    expect(screen.getByTestId('video-playback-track').querySelector('[data-testid="mini-tool-filmstrip"]')).not.toBeNull();
  });

  it('shows no Reset for a tool without sliders to clear', () => {
    mount({ spec: tool('image.crop'), params: {}, source: { width: 1600, height: 1000 } });
    expect(screen.queryByTestId('mini-tool-adjust-reset')).toBeNull();
    expect(screen.queryByTestId('mini-tool-adjust-compare')).toBeNull();
  });

  it('draws a prompt box for a tool that takes one', () => {
    const props = mount({ spec: tool('video.motion'), params: {} });
    fireEvent.change(screen.getByTestId('mini-tool-prompt'), { target: { value: 'walk' } });
    expect(props.onPrompt).toHaveBeenCalledWith('walk');
  });
});

describe('MiniToolPanel grid tile picking', () => {
  it('counts the picked tiles and offers to pick none while all are picked', () => {
    const props = mount({ spec: tool('image.grid'), params: { rows: 3, cols: 3, skip: [] } });
    expect(screen.getByTestId('mini-tool-grid-picked')).toHaveTextContent('9 / 9 selected');
    fireEvent.click(screen.getByTestId('mini-tool-grid-pick-all'));
    expect(screen.getByTestId('mini-tool-grid-pick-all')).toHaveTextContent('Select none');
    expect(props.onParams).toHaveBeenCalledWith({ skip: [0, 1, 2, 3, 4, 5, 6, 7, 8] });
  });

  it('offers to pick all while some tile is left out', () => {
    const props = mount({ spec: tool('image.grid'), params: { rows: 2, cols: 2, skip: [1, 3] } });
    expect(screen.getByTestId('mini-tool-grid-picked')).toHaveTextContent('2 / 4 selected');
    expect(screen.getByTestId('mini-tool-grid-pick-all')).toHaveTextContent('Select all');
    fireEvent.click(screen.getByTestId('mini-tool-grid-pick-all'));
    expect(props.onParams).toHaveBeenCalledWith({ skip: [] });
  });
});


// inner#1304: the batch-four panels.
describe('the batch-four panels', () => {
  const SOURCE = 'https://resource.test/image/a.png';
  const REFERENCE = 'https://resource.test/image/ref.png';
  const RESOLUTION: ParamDescriptor = { description: '', default: '1k', values: ['1k', '2k'], fill: 'tool' };

  /**
   * A pinned model declaring the given params.
   * @param params - Its params.
   * @returns The entry.
   */
  function pinned(params: Record<string, ParamDescriptor>): ModelEntry {
    return { name: 'm', takes_prompt: true, params } as unknown as ModelEntry;
  }

  const relightEntry = pinned({
    light_reference: { description: '', default: null, accepts: 'image', fill: 'canvas', optional: true },
    light_azimuth: { description: '', default: 315, min: 0, max: 315, step: 45, fill: 'tool', value_labels: { 315: 'Front left' } },
    light_elevation: { description: '', default: 30, min: -30, max: 90, step: 30, fill: 'tool', value_labels: { 30: 'Above' } },
    resolution: RESOLUTION,
  });
  const relightControls = [
    { kind: 'lightAngle', name: 'light_angle', params: { azimuth: 'light_azimuth', elevation: 'light_elevation' } },
    { kind: 'choice', name: 'resolution', options: [{ value: '1k', label: '1K' }, { value: '2k', label: '2K' }] },
  ] as MiniToolPanelProps['modelControls'];

  /**
   * Mount the relight panel.
   * @param slots - The draft slots.
   * @returns The props.
   */
  function mountRelight(slots: MiniToolPanelProps['slots'] = {}): MiniToolPanelProps {
    return mount({
      spec: tool('image.relight'),
      modelEntry: relightEntry,
      modelControls: relightControls,
      params: { light_azimuth: 315, light_elevation: 30, resolution: '2k' },
      source: { width: 768, height: 1152, url: SOURCE },
      slots,
      creditText: '10.5',
    });
  }

  it('puts the light in the left column and the rest on the right, the note last across both', async () => {
    mountRelight();
    await screen.findByTestId('fake-sphere');
    const left = screen.getByTestId('mini-tool-column-left');
    const right = screen.getByTestId('mini-tool-column-right');
    expect(within(left).getByTestId('generate-camera-angle')).toBeInTheDocument();
    expect(within(right).getByTestId('mini-tool-slot-image.relight-light_reference')).toBeInTheDocument();
    expect(within(right).getByTestId('generate-param-resolution-option-2k')).toBeInTheDocument();
    const prompt = screen.getByTestId('mini-tool-prompt');
    expect(left.contains(prompt) || right.contains(prompt)).toBe(false);
    expect(right.compareDocumentPosition(prompt) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('puts the source on the light sphere card', async () => {
    mountRelight();
    await screen.findByTestId('fake-sphere');
    expect(sphere.last?.subjectUrl).toBe(`${SOURCE}?cors=1`);
  });

  it('shows the reference in place of the light sphere once one is picked', () => {
    mountRelight({ light_reference: { url: REFERENCE } });
    const left = screen.getByTestId('mini-tool-column-left');
    expect(within(left).queryByTestId('generate-camera-angle')).toBeNull();
    expect(within(left).getByTestId('mini-tool-reference-preview')).toHaveAttribute('src', expect.stringContaining('ref.png'));
  });

  it('cuts the source over the reference at the end of its own words (inner#2466)', () => {
    mountRelight({ light_reference: { url: REFERENCE } });
    const source = within(screen.getByTestId('mini-tool-column-left')).getByText(t('canvas.miniTool.relight.sourceFromReference'));
    expect(source).toHaveClass('truncate');
    expect(source).toHaveAttribute('dir', 'auto');
  });

  it('marks the style slot required where the model lets it stay empty', () => {
    mount({
      spec: tool('image.restyle'),
      modelEntry: pinned({ style_images: { description: '', default: null, accepts: 'image', fill: 'canvas', optional: true } }),
      params: {},
    });
    expect(screen.getByTestId('mini-tool-slot-image.restyle-style')).toHaveAccessibleName('Image (required)');
  });

  it('puts the multi-angle source on the camera sphere card', async () => {
    const qwen = {
      ...pinned({}),
      camera_angle: { azimuth: 'horizontal_angle', elevation: 'vertical_angle', distance: 'distance' },
    } as ModelEntry;
    mount({
      spec: tool('image.angle'),
      modelEntry: qwen,
      modelControls: [{ kind: 'cameraAngle', name: 'camera_angle', params: qwen.camera_angle! }],
      params: { horizontal_angle: 0, vertical_angle: 0, distance: 1 },
      source: { width: 768, height: 1152, url: SOURCE },
    });
    await screen.findByTestId('fake-sphere');
    expect(sphere.last?.subjectUrl).toBe(`${SOURCE}?cors=1`);
  });

  // inner#1304 visual review.
  it('clears the reference from its slot alone, never from the large picture', () => {
    mountRelight({ light_reference: { url: REFERENCE } });
    const left = screen.getByTestId('mini-tool-column-left');
    expect(within(left).getByTestId('mini-tool-reference-preview')).toBeInTheDocument();
    expect(within(left).queryByRole('button')).toBeNull();
    expect(screen.getByTestId('mini-tool-slot-image.relight-light_reference-clear')).toBeInTheDocument();
  });

  it('names the restyle slot above its tiles', () => {
    mount({
      spec: tool('image.restyle'),
      modelEntry: pinned({ style_images: { description: '', default: null, accepts: 'image', fill: 'canvas', optional: true, max_items: 3 } }),
      params: {},
    });
    expect(screen.getByText('Style pictures')).toBeInTheDocument();
  });

  it('keeps the light heading over the reference, saying the light follows it', () => {
    mountRelight({ light_reference: { url: REFERENCE } });
    const left = screen.getByTestId('mini-tool-column-left');
    expect(within(left).getByText('Light source')).toBeInTheDocument();
    expect(within(left).getByText('Follows the reference')).toBeInTheDocument();
  });

  it('says a slot is required only while it holds nothing', () => {
    mount({
      spec: tool('image.restyle'),
      modelEntry: pinned({ style_images: { description: '', default: null, accepts: 'image', fill: 'canvas', optional: true, max_items: 3 } }),
      params: {},
      slots: { style: [{ url: REFERENCE }] },
      slotCaps: { style: 3 },
    });
    expect(screen.getByTestId('mini-tool-slot-image.restyle-style')).toHaveAccessibleName('Image');
  });

  it('takes the wide panel for the camera sphere, laid beside its sliders', async () => {
    const qwen = {
      ...pinned({}),
      camera_angle: { azimuth: 'horizontal_angle', elevation: 'vertical_angle', distance: 'distance' },
    } as ModelEntry;
    mount({
      spec: tool('image.angle'),
      modelEntry: qwen,
      modelControls: [{ kind: 'cameraAngle', name: 'camera_angle', params: qwen.camera_angle! }],
      params: { horizontal_angle: 0, vertical_angle: 0, distance: 1 },
      source: { width: 768, height: 1152, url: SOURCE },
    });
    await screen.findByTestId('fake-sphere');
    expect(screen.getByTestId('generate-camera-angle-control')).toHaveAttribute('data-layout', 'beside');
    expect(screen.getByTestId('mini-tool-panel').className).toContain('w-[min(560px,92vw)]');
  });

  it('keeps a prompt that holds Run back before the params', () => {
    mount({
      spec: tool('image.quickEdit'),
      modelEntry: pinned({ resolution: RESOLUTION }),
      modelControls: [{ kind: 'choice', name: 'resolution', options: [{ value: '2k', label: '2K' }] }],
      params: { resolution: '2k' },
    });
    const prompt = screen.getByTestId('mini-tool-prompt');
    const param = screen.getByTestId('generate-param-resolution-option-2k');
    expect(prompt.compareDocumentPosition(param) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // inner#2441 demo: the way is picked first, and the settings of the way picked follow it, output sizes included.
  it('draws the way above the output sizes', () => {
    mount({
      spec: tool('image.upscale'),
      modelEntry: pinned({ resolution: RESOLUTION }),
      modelControls: [{ kind: 'choice', name: 'method', options: [{ value: 'detail', label: 'Detail' }], stack: true }],
      params: { method: 'detail' },
      sizeTiers: [{ key: 'target_megapixels', selected: '4K', options: [{ label: '4K', width: 1, height: 1, megapixels: 1, usable: true }] }],
    });
    const way = screen.getByTestId('generate-param-method-option-detail');
    const size = screen.getByTestId('mini-tool-size-target_megapixels-4K');
    expect(way.compareDocumentPosition(size) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // inner#2441 demo: a list of ways reads down one edge.
  it('lines the ways up on their left edge', () => {
    mount({
      spec: tool('image.upscale'),
      modelEntry: pinned({ resolution: RESOLUTION }),
      modelControls: [{ kind: 'choice', name: 'method', options: [{ value: 'detail', label: 'Detail' }], stack: true }],
      params: { method: 'detail' },
    });
    expect(screen.getByTestId('generate-param-method-option-detail')).toHaveClass('justify-start', 'text-start');
  });

  // inner#2441: every upscale way makes the same one node, so the line naming the nodes says nothing.
  it('names the new nodes only when the ways make different ones', () => {
    mount({ spec: tool('image.upscale'), params: { method: 'lossless' } });
    expect(screen.queryByTestId('mini-tool-outputs-note')).toBeNull();
  });

  // inner#2441 demo: what to cut out is asked before how.
  it('asks extract for the object before its switches', () => {
    mount({
      spec: tool('image.extract'),
      modelEntry: pinned({ autocrop: { description: '', default: false, fill: 'tool' } }),
      modelControls: [{ kind: 'toggle', name: 'autocrop' }],
      params: { autocrop: false },
    });
    const prompt = screen.getByTestId('mini-tool-prompt');
    const toggle = screen.getByTestId('generate-param-autocrop-toggle');
    expect(prompt.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // inner#2441 demo: the character pictures are named above their tiles, with how many the model takes.
  it('heads the person replace pictures with their role and cap', () => {
    setLocale('zh-CN');
    try {
      mount({ spec: tool('video.replace'), params: {}, slotCaps: { characters: 3 }, source: { duration: 3 } });
      expect(screen.getByText('角色图片（最多 3 张）')).toBeInTheDocument();
    } finally {
      setLocale('en');
    }
  });
});

// inner#1305: the batch-five audio panels.
describe('the batch-five panels', () => {
  const AUDIO = { duration: 95.2, url: 'https://cdn/a.m4a', sizeBytes: 4_000_000 };

  it('keeps the pitch on the shared switch row, with its state word, and writes it when flipped', () => {
    const props = mount({ spec: tool('audio.speed'), params: { rate: 1, keepPitch: true }, source: AUDIO });
    const toggle = screen.getByTestId('mini-tool-param-keepPitch-switch');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(toggle.parentElement).toHaveTextContent('On');
    fireEvent.click(toggle);
    expect(props.onParams).toHaveBeenLastCalledWith({ keepPitch: false });
  });

  describe('the equaliser', () => {
    const flat = { preset: 'flat', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };

    it('draws ten bands under the presets, with no Custom until one is moved', () => {
      mount({ spec: tool('audio.eq'), params: { eq: flat }, source: AUDIO });
      expect(screen.getAllByTestId(/^mini-tool-eq-band-\d+-slider$/)).toHaveLength(10);
      expect(screen.getByTestId('mini-tool-eq-band-9-label')).toHaveTextContent('16k');
      expect(screen.getByTestId('mini-tool-eq-preset-flat')).toHaveAttribute('aria-current', 'true');
      expect(screen.queryByTestId('mini-tool-eq-preset-custom')).toBeNull();
    });

    it('fills every band from a pressed preset', () => {
      const props = mount({ spec: tool('audio.eq'), params: { eq: flat }, source: AUDIO });
      fireEvent.click(screen.getByTestId('mini-tool-eq-preset-bass_boost'));
      expect(props.onParams).toHaveBeenLastCalledWith({ eq: { preset: 'bass_boost', gains: [6, 6, 4, 2, 0, 0, 0, 0, 0, 0] } });
    });

    it('turns to Custom when a band moves', () => {
      const props = mount({ spec: tool('audio.eq'), params: { eq: flat }, source: AUDIO });
      const thumb = screen.getByTestId('mini-tool-eq-band-0-slider').querySelector('[role="slider"]')!;
      fireEvent.keyDown(thumb, { key: 'ArrowUp' });
      expect(props.onParams).toHaveBeenLastCalledWith({ eq: { preset: 'custom', gains: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0] } });
    });

    it('shows the stored gain once a key press on a band is over', () => {
      const props: MiniToolPanelProps = {
        ...mount({ spec: tool('audio.eq'), params: { eq: flat }, source: AUDIO }),
      };
      cleanupAll();
      const view = render(
        <TooltipProvider>
          <MiniToolPanel {...props} />
        </TooltipProvider>,
      );
      const thumb = screen.getByTestId('mini-tool-eq-band-9-slider').querySelector('[role="slider"]')!;
      fireEvent.keyDown(thumb, { key: 'ArrowDown' });
      fireEvent.keyUp(thumb, { key: 'ArrowDown' });
      // A preset pressed after the key: the band reads the preset's gain.
      view.rerender(
        <TooltipProvider>
          <MiniToolPanel {...props} params={{ eq: { preset: 'bass_boost', gains: [6, 6, 4, 2, 0, 0, 0, 0, 0, 0] } }} />
        </TooltipProvider>,
      );
      expect(screen.getByTestId('mini-tool-eq-band-9-value')).toHaveTextContent('0');
    });

    it('signs each band\'s gain with a true minus, and quiets the bands left at 0', () => {
      mount({ spec: tool('audio.eq'), params: { eq: { preset: 'voice', gains: [-6, -4, -2, 0, 0, 2, 3, 3, 1, 0] } }, source: AUDIO });
      expect(screen.getByTestId('mini-tool-eq-band-0-value')).toHaveTextContent('\u22126');
      expect(screen.getByTestId('mini-tool-eq-band-6-value')).toHaveTextContent('+3');
      expect(screen.getByTestId('mini-tool-eq-band-3-value')).toHaveTextContent('0');
      expect(screen.getByTestId('mini-tool-eq-band-3-value')).toHaveClass('text-muted-foreground');
      expect(screen.getByTestId('mini-tool-eq-band-6-value')).toHaveClass('text-foreground');
    });

    // The approved demo's 0 dB line across the ten bands.
    it('draws a 0 dB line across the bands', () => {
      mount({ spec: tool('audio.eq'), params: { eq: flat }, source: AUDIO });
      expect(screen.getByTestId('mini-tool-eq-zero')).toBeInTheDocument();
    });
  });

  describe('the compressor', () => {
    const medium = { preset: 'medium', threshold: -24, ratio: 3, attack: 10, release: 200, makeup: 4 };

    it('offers three presets and five sliders, with Custom only once one is moved', () => {
      mount({ spec: tool('audio.compress'), params: { dynamics: medium }, source: AUDIO });
      for (const preset of ['light', 'medium', 'heavy']) {
        expect(screen.getByTestId(`mini-tool-dynamics-preset-${preset}`)).toBeInTheDocument();
      }
      expect(screen.queryByTestId('mini-tool-dynamics-preset-custom')).toBeNull();
      for (const field of ['threshold', 'ratio', 'attack', 'release', 'makeup']) {
        expect(screen.getByTestId(`mini-tool-dynamics-${field}-slider`)).toBeInTheDocument();
      }
      expect(screen.getByTestId('mini-tool-dynamics-ratio-value')).toHaveTextContent('3:1');
    });

    it('fills the sliders from a pressed preset and turns to Custom when one moves', () => {
      const props = mount({ spec: tool('audio.compress'), params: { dynamics: medium }, source: AUDIO });
      fireEvent.click(screen.getByTestId('mini-tool-dynamics-preset-heavy'));
      expect(props.onParams).toHaveBeenLastCalledWith({
        dynamics: { preset: 'heavy', threshold: -30, ratio: 6, attack: 5, release: 150, makeup: 6 },
      });
      const thumb = screen.getByTestId('mini-tool-dynamics-threshold-slider').querySelector('[role="slider"]')!;
      fireEvent.keyDown(thumb, { key: 'ArrowRight' });
      expect(props.onParams).toHaveBeenLastCalledWith({ dynamics: { ...medium, preset: 'custom', threshold: -23 } });
    });

    it('reads its threshold with a true minus and its make-up gain plain at 0', () => {
      mount({ spec: tool('audio.compress'), params: { dynamics: { ...medium, makeup: 0 } }, source: AUDIO });
      expect(screen.getByTestId('mini-tool-dynamics-threshold-value')).toHaveTextContent('\u221224 dB');
      expect(screen.getByTestId('mini-tool-dynamics-makeup-value')).toHaveTextContent(/^0 dB$/);
      cleanupAll();
      mount({ spec: tool('audio.compress'), params: { dynamics: medium }, source: AUDIO });
      expect(screen.getByTestId('mini-tool-dynamics-makeup-value')).toHaveTextContent('+4 dB');
    });

    it('shows Custom selected once the settings match no preset', () => {
      mount({ spec: tool('audio.compress'), params: { dynamics: { ...medium, preset: 'custom', ratio: 5 } }, source: AUDIO });
      expect(screen.getByTestId('mini-tool-dynamics-preset-custom')).toHaveAttribute('aria-current', 'true');
    });
  });

  it('lists the new nodes a way to run makes the way the language lists things (inner#2384)', () => {
    setLocale('zh-CN');
    try {
      mount({ spec: tool('audio.separate'), params: { split: 'vocals' }, source: AUDIO });
      expect(screen.getByTestId('mini-tool-outputs-note')).toHaveTextContent('人声和伴奏');
    } finally {
      setLocale('en');
    }
  });

  it('reads pan as a balance and pitch as signed numbers', () => {
    mount({ spec: tool('audio.pan'), params: { pan: -30, width: 100 }, source: AUDIO });
    expect(screen.getByTestId('mini-tool-param-pan-value')).toHaveTextContent('L 30');
    expect(screen.getByTestId('mini-tool-param-width-value')).toHaveTextContent('100%');
    cleanupAll();
    mount({ spec: tool('audio.pan'), params: { pan: 0, width: 100 }, source: AUDIO });
    expect(screen.getByTestId('mini-tool-param-pan-value')).toHaveTextContent('Center');
    cleanupAll();
    mount({ spec: tool('audio.pan'), params: { pan: 30, width: 100 }, source: AUDIO });
    expect(screen.getByTestId('mini-tool-param-pan-value')).toHaveTextContent('R 30');
    cleanupAll();
    // The balance reads in the interface language (inner#2384).
    setLocale('zh-CN');
    try {
      mount({ spec: tool('audio.pan'), params: { pan: 0, width: 100 }, source: AUDIO });
      expect(screen.getByTestId('mini-tool-param-pan-value')).toHaveTextContent('居中');
      cleanupAll();
      mount({ spec: tool('audio.pan'), params: { pan: -30, width: 100 }, source: AUDIO });
      expect(screen.getByTestId('mini-tool-param-pan-value')).toHaveTextContent('左 30');
      cleanupAll();
    } finally {
      setLocale('en');
    }
    mount({ spec: tool('audio.pitch'), params: { semitones: 3, cents: -20 }, source: AUDIO });
    expect(screen.getByTestId('mini-tool-param-semitones-value')).toHaveTextContent('+3');
    expect(screen.getByTestId('mini-tool-param-cents-value')).toHaveTextContent('\u221220');
  });

  // A value that runs both ways is drawn from its neutral point, as the EQ is.
  it('fills the balance and the signed sliders from 0', () => {
    mount({ spec: tool('audio.pan'), params: { pan: 0, width: 100 }, source: AUDIO });
    expect(screen.getByTestId('mini-tool-param-pan-slider').querySelector('[data-slot="slider-origin-fill"]')).not.toBeNull();
    expect(screen.getByTestId('mini-tool-param-width-slider').querySelector('[data-slot="slider-origin-fill"]')).toBeNull();
    cleanupAll();
    mount({ spec: tool('audio.pitch'), params: { semitones: 0, cents: 0 }, source: AUDIO });
    expect(screen.getByTestId('mini-tool-param-semitones-slider').querySelector('[data-slot="slider-origin-fill"]')).not.toBeNull();
  });

  it('reads denoise as the dB it takes off, and voice and reverb amount in percent', () => {
    mount({ spec: tool('audio.denoise'), params: { intensity: 50 }, source: AUDIO });
    expect(screen.getByTestId('mini-tool-param-intensity-value')).toHaveTextContent('20 dB');
    cleanupAll();
    mount({ spec: tool('audio.voice'), params: { intensity: 50 }, source: AUDIO });
    expect(screen.getByTestId('mini-tool-param-intensity-value')).toHaveTextContent('50%');
    cleanupAll();
    mount({ spec: tool('audio.reverb'), params: { room: 'large_room', amount: 50 }, source: AUDIO });
    expect(screen.getByTestId('mini-tool-param-amount-value')).toHaveTextContent('50%');
  });

  it.each([['en', '50%', '1.5×'], ['tr', '%50', '1,5×'], ['de', '50\u00a0%', '1,5×']])('writes a percent param as %s writes a percentage, any other unit after its number (inner#2466)', (locale, percent, rate) => {
    setLocale(locale);
    for (const [id, key, params, text] of [
      ['audio.pan', 'width', { pan: 0, width: 50 }, percent],
      ['audio.reverb', 'amount', { room: 'large_room', amount: 50 }, percent],
      ['audio.voice', 'intensity', { intensity: 50 }, percent],
      ['audio.speed', 'rate', { rate: 1.5, keepPitch: true }, rate],
    ] as const) {
      mount({ spec: tool(id), params, source: AUDIO });
      expect.soft(screen.getByTestId(`mini-tool-param-${key}-value`).textContent, id).toBe(text);
      cleanupAll();
    }
  });

  it('lists the loudness targets one to a row', () => {
    mount({ spec: tool('audio.normalize'), params: { target: '-16' }, source: AUDIO });
    expect(screen.getByTestId('mini-tool-param-target--16').parentElement).toHaveAttribute('data-layout', 'stack');
  });

  describe('the time strip of an audio cut (inner#1305 §4.4, inner#2263)', () => {
    const LONG = { ...AUDIO, duration: 3600, sizeBytes: 144_000_000 };
    const cut = (source: typeof AUDIO): void => {
      mount({ spec: tool('audio.cut'), params: { range: { start: 2, end: 6 } }, source });
    };
    const drawn = (): HTMLElement | null =>
      within(screen.getByTestId('video-playback-track')).queryByTestId('mini-tool-waveform');

    beforeEach(() => {
      waveform.limits = { maxSeconds: 600, maxBytes: 200_000_000 };
      waveform.peaks = { kind: 'missing' };
    });

    // A field showing what cannot be stored holds Run back, as the video tools do (inner#2263 round 2).
    it('holds Run back while Start or End shows a time that cannot be stored', () => {
      cut(AUDIO);
      expect(screen.getByTestId('mini-tool-run')).not.toHaveAttribute('aria-disabled');
      fireEvent.change(screen.getByTestId('video-range-end'), { target: { value: '99999' } });
      expect(screen.getByTestId('mini-tool-run')).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByTestId('mini-tool-invalid')).toBeInTheDocument();
      fireEvent.change(screen.getByTestId('video-range-end'), { target: { value: '5' } });
      expect(screen.getByTestId('mini-tool-run')).not.toHaveAttribute('aria-disabled');
      expect(screen.queryByTestId('mini-tool-invalid')).toBeNull();
    });

    it('draws from the peaks file at any length, without decoding', () => {
      waveform.peaks = { kind: 'ready', peaks: [1, 2, 3] };
      cut(LONG);
      expect(drawn()).toHaveAttribute('data-from', 'peaks');
      expect(screen.getByTestId('video-playback-track').querySelector('[data-testid="mini-tool-filmstrip"]')).toBeNull();
    });

    it('decodes in the browser while peaks are missing and the source is within the ceilings', () => {
      cut(AUDIO);
      expect(drawn()).toHaveAttribute('data-from', 'decode');
    });

    it('stays plain past the ceilings while peaks are missing', () => {
      cut(LONG);
      expect(drawn()).toBeNull();
      expect(screen.getByTestId('video-playback-strip')).toBeInTheDocument();
    });

    it('stays plain while the peaks load, for a file that is not a peaks file, and before the ceilings load', () => {
      waveform.peaks = { kind: 'loading' };
      cut(AUDIO);
      expect(drawn()).toBeNull();
      cleanupAll();
      waveform.peaks = { kind: 'invalid' };
      cut(AUDIO);
      expect(drawn()).toBeNull();
      cleanupAll();
      waveform.peaks = { kind: 'missing' };
      waveform.limits = null;
      cut(AUDIO);
      expect(drawn()).toBeNull();
    });

    it('decodes nothing for a source of unknown size', () => {
      cut({ ...AUDIO, sizeBytes: undefined } as unknown as typeof AUDIO);
      expect(drawn()).toBeNull();
    });
  });
});

// inner#2370: Extend's point sits on the waveform as one line, the part after it dimmed, with where it stands of the whole.
describe('the point on the waveform', () => {
  const AUDIO = { duration: 100, url: 'https://cdn/a.m4a', sizeBytes: 4_000_000 };

  it('draws the point as a line on the waveform, the part after it dimmed', () => {
    mount({ spec: tool('audio.extend'), params: { continue_at: 80 }, source: AUDIO });
    const band = screen.getByTestId('mini-tool-point-band');
    const thumb = within(band).getByRole('slider');
    // The line and its dot are the handle, and the dimmed part starts where Radix places the handle.
    expect(thumb.querySelector('[data-part="mark"]')).not.toBeNull();
    const after = band.querySelector<HTMLElement>('[data-part="after"]')!.style.left;
    expect(after).toMatch(/^80\.0\d+%$/);
    expect(Number.parseFloat(thumb.parentElement!.style.left.replace('calc(', ''))).toBeCloseTo(Number.parseFloat(after), 3);
    expect(within(band).getByTestId('mini-tool-waveform')).toBeInTheDocument();
    const reading = screen.getByTestId('mini-tool-point-reading');
    expect(reading).toHaveTextContent('01:20.0 / 01:40.0');
    expect(within(reading).getByText('01:20.0')).toHaveClass('text-foreground');
    expect(screen.getByText('Continue from')).toBeInTheDocument();
  });

  it('keeps a clock-style time as it is where a comma marks the decimals (inner#2466)', () => {
    setLocale('de');
    mount({ spec: tool('audio.extend'), params: { continue_at: 80.5 }, source: AUDIO });
    expect(screen.getByTestId('mini-tool-point-reading')).toHaveTextContent('01:20.5 / 01:40.0');
  });

  it('heads the lyrics box like the settings below it, and leaves a tool\'s plain prompt unheaded', () => {
    mount({ spec: tool('audio.extend'), params: { continue_at: 80 }, source: AUDIO });
    expect(screen.getByTestId('mini-tool-prompt-label')).toHaveTextContent('Lyrics');
    expect(screen.getByLabelText('Lyrics')).toBe(screen.getByTestId('mini-tool-prompt'));
  });

  it('moves the point with its handle', () => {
    const props = mount({ spec: tool('audio.extend'), params: { continue_at: 80 }, source: AUDIO });
    fireEvent.keyDown(within(screen.getByTestId('mini-tool-point')).getByRole('slider'), { key: 'ArrowRight' });
    expect(props.onParams).toHaveBeenLastCalledWith({ continue_at: 80.1 });
  });

  // inner#2370: the start falls inside the song, never on either end, which Suno refuses.
  it('keeps the point inside the source, off both ends', () => {
    mount({ spec: tool('audio.extend'), params: { continue_at: 80 }, source: AUDIO });
    const thumb = within(screen.getByTestId('mini-tool-point')).getByRole('slider');
    expect(thumb).toHaveAttribute('aria-valuemin', '0.1');
    expect(thumb).toHaveAttribute('aria-valuemax', '99.9');
  });

  it('draws nothing until the source length is known', () => {
    mount({ spec: tool('audio.extend'), params: {}, source: { url: 'https://cdn/a.m4a' } });
    expect(screen.queryByTestId('mini-tool-point-band')).toBeNull();
  });
});

// inner#2466: a sound's time and its two ears keep their sides in every language; the words around them follow the page.
describe('what keeps its left and right in Arabic', () => {
  const AUDIO = { duration: 100, url: 'https://cdn/a.m4a', sizeBytes: 4_000_000 };
  const LTR = { dir: 'ltr', from: 'left' };
  const RTL = { dir: 'rtl', from: 'right' };

  it('picks Extend\'s point on a waveform that still runs left to right', () => {
    setLocale('ar');
    mount({ spec: tool('audio.extend'), params: { continue_at: 80 }, source: AUDIO });
    const band = screen.getByTestId('mini-tool-point-band');
    expect(directionAt(band)).toBe('ltr');
    expect(sliderRuns(within(band).getByTestId('mini-tool-point'))).toEqual(LTR);
    // The dimmed part starts at the handle, both counted from the left.
    const after = band.querySelector<HTMLElement>('[data-part="after"]')!.style.left;
    expect(Number.parseFloat(within(band).getByRole('slider').parentElement!.style.left.replace('calc(', ''))).toBeCloseTo(Number.parseFloat(after), 3);
    expect(directionAt(screen.getByTestId('mini-tool-point-reading'))).toBe('rtl');
  });

  it('keeps the left ear at the left of the balance slider, its label and reading in the interface\'s direction', () => {
    setLocale('ar');
    mount({ spec: tool('audio.pan'), params: { pan: 30, width: 100 }, source: AUDIO });
    const slider = screen.getByTestId('mini-tool-param-pan-slider');
    expect(sliderRuns(slider)).toEqual(LTR);
    // The fill runs from the centre to the handle, so it is counted from the same side.
    const fill = slider.querySelector<HTMLElement>('[data-slot="slider-origin-fill"]')!;
    expect([fill.style.left, fill.style.right, fill.style.width]).toEqual(['50%', '', '15%']);
    const reading = screen.getByTestId('mini-tool-param-pan-value');
    expect(directionAt(reading)).toBe('rtl');
    expect(directionAt(reading.previousElementSibling!)).toBe('rtl');
  });

  it('mirrors every other slider with the page', () => {
    setLocale('ar');
    mount({ spec: tool('audio.pan'), params: { pan: 30, width: 100 }, source: AUDIO });
    expect(sliderRuns(screen.getByTestId('mini-tool-param-width-slider'))).toEqual(RTL);
    cleanupAll();
    mount({ spec: tool('audio.pitch'), params: { semitones: 3, cents: -20 }, source: AUDIO });
    expect(sliderRuns(screen.getByTestId('mini-tool-param-semitones-slider'))).toEqual(RTL);
  });

  it('runs them all left to right in English', () => {
    mount({ spec: tool('audio.pan'), params: { pan: 30, width: 100 }, source: AUDIO });
    for (const name of ['pan', 'width']) expect(sliderRuns(screen.getByTestId(`mini-tool-param-${name}-slider`)), name).toEqual(LTR);
  });
});
