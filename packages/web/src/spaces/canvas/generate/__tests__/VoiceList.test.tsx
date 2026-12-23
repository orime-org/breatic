// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * #1960 §6.3 — the voice list, as the audio settings pill opens it beside
 * itself (#2156, design §16).
 *
 * The list comes from upstream, so searching happens there too. cmdk filters
 * what it has rendered by default, and the two together lie: a term whose
 * match is on the next page comes back from the server and is then hidden by
 * the local filter, leaving "no matches" over a list that has them.
 *
 * Samples play through one audio element. Two playing at once is two voices
 * over each other, and neither is the one being judged.
 *
 * `useTranslation` echoes its key so assertions name the string the panel
 * asks for rather than today's English wording.
 */

import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { cleanup, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { renderWithTooltips as render } from '@web/test-utils/render-with-tooltips';
import userEvent from '@testing-library/user-event';

import { AudioSettingsPicker } from '@web/spaces/canvas/generate/AudioSettingsPicker';
import { expectChosenFill } from '@web/test-utils/selection-fill';
import { BELOW, layOutHeldRow, SHOWN, viewportsKeepAGap } from '@web/spaces/canvas/generate/__tests__/held-row-layout';
import type { VoiceListState } from '@web/spaces/canvas/generate/voice-list-state';
import { setLocale, type ModelEntry, type Voice } from '@breatic/shared';
import { useCurrentUserStore } from '@web/stores/current-user';
import { renderWithTooltips } from '@web/test-utils/render-with-tooltips';

vi.mock('@web/i18n/use-translation', () => ({
  useTranslation: () => (key: string): string => key,
}));

const ALPHA: Voice = {
  id: 'alpha',
  name: 'Alpha',
  previewUrl: 'https://example.test/alpha.mp3',
};
const BETA: Voice = { id: 'beta', name: 'Beta' };

/**
 * Builds a list state for the picker to render.
 * @param over - The fields this case cares about.
 * @returns A complete state.
 */
function state(over: Partial<VoiceListState> = {}): VoiceListState {
  return {
    status: 'ready',
    voices: [ALPHA, BETA],
    query: '',
    hasMore: false,
    fetching: false,
    loadingMore: false,
    moreFailed: false,
    requestId: 1,
    ...over,
  };
}

/**
 * The element that actually scrolls: the ScrollArea viewport CommandList
 * wraps its children in, which is where the paging listener lives.
 * @returns That element.
 * @throws {Error} When the list is not open.
 */
function scrollerOf(): HTMLElement {
  const el = document.querySelector('[data-radix-scroll-area-viewport]');
  if (!el) throw new Error('the voice list is not open');
  return el as HTMLElement;
}

/**
 * The row wrapping one voice — the element carrying the fill and the hover.
 *
 * The row holds two controls side by side (choose, sample), so the fill lives
 * on their container rather than on either button.
 * @param id - The voice's id.
 * @returns That row.
 * @throws {Error} When the row is not on screen.
 */
function rowOf(id: string): HTMLElement {
  const btn = screen.getByTestId(`generate-voice-option-${id}`);
  const row = btn.parentElement;
  if (!row) throw new Error(`voice row ${id} has no container`);
  return row;
}

/** The props every case supplies, so a case names only what it exercises. */
const NOOPS = {
  onOpenChange: (): void => {},
  onQueryChange: (): void => {},
  onPick: (): void => {},
  onLoadMore: (): void => {},
};

/** A model whose only setting is a voice from the list. */
const VOICED: ModelEntry = {
  name: 'voiced',
  display_name: 'Voiced',
  modality: 'tts',
  mode: 'tts',
  description: '',
  guide: '',
  tier: 'recommended',
  generation_time: 30,
  takes_prompt: true,
  params: { voice_id: { description: '', default: null, remote_source: 'voices', fill: 'remote' } },
  availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: false, envVar: 'WAVESPEED_API_KEY' }] },
  pricing_rules: undefined,
};

/**
 * Renders the settings pill for a voice-only model.
 * @param over - Voice source fields this case overrides.
 * @returns The render result.
 */
function renderPill(over: Record<string, unknown> = {}): ReturnType<typeof render> {
  const voice = { list: state(), selectedId: null, selectedName: null, ...NOOPS, ...over };
  return render(
    <AudioSettingsPicker mode='tts' model={VOICED} value={{}} onChange={() => {}} voice={voice as never} />,
  );
}

/**
 * Renders the pill and opens its voice list.
 * @param over - Voice source fields this case overrides.
 * @returns Nothing; assertions read from the screen.
 */
function open(over: Record<string, unknown> = {}): void {
  renderPill(over);
  fireEvent.click(screen.getByTestId('generate-audio-settings-trigger'));
  fireEvent.click(screen.getByTestId('generate-audio-row-voice_id'));
}

describe('the settings pill names the voice (#1960 A2)', () => {
  it('shows the chosen voice by name, not by its id', () => {
    renderPill({ selectedId: 'JBFqnCBsd6RMkjVDRZzb', selectedName: 'George' });
    const trigger = screen.getByTestId('generate-audio-settings-trigger');
    expect(trigger).toHaveTextContent('George');
    expect(trigger).not.toHaveTextContent('JBFqnCBsd6RMkjVDRZzb');
  });

  it('falls back to the id when the name could not be fetched', () => {
    renderPill({ selectedId: 'JBFqnCBsd6RMkjVDRZzb' });
    expect(screen.getByTestId('generate-audio-settings-trigger')).toHaveTextContent(
      'JBFqnCBsd6RMkjVDRZzb',
    );
  });

  it('says a voice is still to be picked when none is', () => {
    renderPill();
    expect(screen.getByTestId('generate-audio-settings-trigger')).toHaveTextContent(
      'canvas.generatePanel.voicePlaceholder',
    );
  });

  it('tells the container when the list shows and when it goes', () => {
    const onOpenChange = vi.fn();
    renderPill({ list: state({ status: 'idle', voices: [] }), onOpenChange });
    fireEvent.click(screen.getByTestId('generate-audio-settings-trigger'));
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('generate-audio-row-voice_id'));
    expect(onOpenChange).toHaveBeenCalledWith(true);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('the voice list list (#1960 A2)', () => {
  it('lists every voice the container handed it', () => {
    open();
    expect(screen.getByTestId('generate-voice-option-alpha')).toBeInTheDocument();
    expect(screen.getByTestId('generate-voice-option-beta')).toBeInTheDocument();
  });

  // The box that cuts a name takes the name's direction, so in Arabic a Latin one is cut at its end, not its beginning.
  it('cuts each voice\'s name in its own direction (inner#2466)', () => {
    open();
    for (const name of [ALPHA.name, BETA.name]) expect(screen.getByText(name).closest('.truncate'), name).toHaveAttribute('dir', 'auto');
  });

  // A button centres its text: a line as wide as the row put a short name in the middle of it.
  it('starts a voice\'s name and description at the row\'s start, only as wide as their words (inner#2466)', () => {
    open({ list: state({ voices: [{ ...ALPHA, description: 'Warm British narrator' }] }) });
    for (const words of [ALPHA.name, 'Warm British narrator']) {
      const line = screen.getByText(words).closest('.truncate');
      expect.soft(line, words).toHaveClass('max-w-full');
      expect.soft(line, words).not.toHaveClass('w-full');
    }
  });

  it('keeps showing voices whose names do not match what was typed', () => {
    // Searching happens upstream. cmdk's own filtering would hide these, and
    // the picker would claim no matches over the page the server just sent.
    open({ list: state({ query: 'zzz' }) });
    expect(screen.getByTestId('generate-voice-option-alpha')).toBeInTheDocument();
    expect(screen.getByTestId('generate-voice-option-beta')).toBeInTheDocument();
  });

  it('reports what was typed rather than filtering in place', () => {
    const onQueryChange = vi.fn();
    open({ onQueryChange });
    fireEvent.change(screen.getByTestId('generate-voice-search'), {
      target: { value: 'deep' },
    });
    expect(onQueryChange).toHaveBeenCalledWith('deep');
  });

  it('hands back the picked voice and closes', () => {
    const onPick = vi.fn();
    const onOpenChange = vi.fn();
    open({ onPick, onOpenChange });
    fireEvent.click(screen.getByTestId('generate-voice-option-beta'));
    expect(onPick).toHaveBeenCalledWith(BETA);
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it('shows the vendor description under the name, where there is one', () => {
    open({
      list: state({
        voices: [{ ...ALPHA, description: 'Warm British narrator' }],
      }),
    });
    expect(screen.getByTestId('generate-voice-option-alpha')).toHaveTextContent(
      'Warm British narrator',
    );
  });

  it('leaves the row to the name alone when no description came', () => {
    open();
    expect(screen.getByTestId('generate-voice-option-beta')).toHaveTextContent(
      'Beta',
    );
    expect(
      screen.getByTestId('generate-voice-option-beta').querySelectorAll('span'),
    ).toHaveLength(2);
  });

  it('marks the chosen voice by fill, since only one can be chosen', () => {
    open({ selectedId: 'beta', selectedName: 'Beta' });
    expectChosenFill(rowOf('beta'));
  });

  it('keeps the chosen fill under the pointer', () => {
    // Hover lifts a row to `accent`, one step below the `accent-strong` the
    // chosen one carries — applied to the chosen row it would drop it to the
    // colour its neighbours take under the pointer.
    open({ selectedId: 'beta', selectedName: 'Beta' });
    expect(rowOf('beta').className).not.toContain('hover:bg-accent');
    expect(rowOf('alpha').className).toContain('hover:bg-accent');
  });

  it('lifts the label with the fill, the way the model picker does', () => {
    // ModelPicker's rows are ghost Buttons, whose hover is
    // `hover-enabled:bg-accent hover-enabled:text-accent-foreground` — both halves.
    open();
    expect(screen.getByTestId('generate-voice-option-alpha').className).toContain(
      'hover-enabled:text-accent-foreground',
    );
  });
});

describe('the voice list states (#1960 A6)', () => {
  it('says nothing matched when the search came back empty', () => {
    open({ list: state({ status: 'empty', voices: [], query: 'zzz' }) });
    expect(screen.getByTestId('generate-voice-empty')).toBeInTheDocument();
  });

  it('offers a retry when the request failed', () => {
    const onOpenChange = vi.fn();
    open({ list: state({ status: 'failed', voices: [] }), onOpenChange });
    expect(screen.getByTestId('generate-voice-error')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('generate-voice-retry'));
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
  });

  it('keeps the search box usable while a request is failing', () => {
    open({ list: state({ status: 'failed', voices: [] }) });
    expect(screen.getByTestId('generate-voice-search')).toBeInTheDocument();
  });
});

describe('the voice list paging (#1960 §7.1)', () => {
  it('asks for the next page when the list is scrolled to the end', () => {
    const onLoadMore = vi.fn();
    open({ list: state({ hasMore: true }), onLoadMore });
    const scroller = scrollerOf();
    Object.defineProperty(scroller, 'scrollHeight', { value: 400, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 200, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', { value: 200, configurable: true });
    fireEvent.scroll(scroller);
    expect(onLoadMore).toHaveBeenCalled();
  });

  it('does not ask while the list is scrolled nowhere near the end', () => {
    const onLoadMore = vi.fn();
    open({ list: state({ hasMore: true }), onLoadMore });
    const scroller = scrollerOf();
    Object.defineProperty(scroller, 'scrollHeight', { value: 400, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 200, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', { value: 0, configurable: true });
    fireEvent.scroll(scroller);
    expect(onLoadMore).not.toHaveBeenCalled();
  });

  it('shows the loaded voices while the next page is on its way', () => {
    open({ list: state({ hasMore: true, loadingMore: true }) });
    expect(screen.getByTestId('generate-voice-option-alpha')).toBeInTheDocument();
    expect(screen.getByTestId('generate-voice-loading-more')).toBeInTheDocument();
  });
});

describe('the voice list keeps one height for every state it can be in', () => {
  // The popover opens upward over a canvas someone is working on, and a search
  // changes how many rows there are — a box sized to its contents would move
  // under the user on each keystroke (user 2026-09-03).
  it.each([
    ['loading', state({ status: 'loading', voices: [] })],
    ['empty', state({ status: 'empty', voices: [] })],
    ['failed', state({ status: 'failed', voices: [] })],
    ['a full page', state()],
    ['a single row', state({ voices: [ALPHA] })],
  ])('is the same height showing %s', (_label, list) => {
    open({ list });
    const body = screen.getByTestId('generate-voice-list-body');
    // Five 46px rows, the four 2px gaps between them, and the box's own 4px
    // padding at each end — the box is `border-box`, so a height counting only
    // the rows has that padding taken out of it and the fifth row lands 8px
    // short of a row.
    expect(body.style.height).toBe(`${5 * 46 + 4 * 2 + 2 * 4}px`);
  });
});

describe('the voice list samples (#1960 A2)', () => {
  let play: Mock;
  let pause: Mock;

  beforeEach(() => {
    // jsdom implements neither, and both are what this behaviour is made of.
    play = vi.fn().mockResolvedValue(undefined);
    pause = vi.fn();
    vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(play);
    vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(pause);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('turns the sample button into a stop while that voice is playing', () => {
    open();
    const sample = screen.getByTestId('generate-voice-sample-alpha');
    expect(sample).toHaveAttribute('data-playing', 'false');
    fireEvent.click(sample);
    expect(
      screen.getByTestId('generate-voice-sample-alpha'),
    ).toHaveAttribute('data-playing', 'true');
  });

  it('offers a sample on a voice that has one', () => {
    open();
    expect(screen.getByTestId('generate-voice-sample-alpha')).toBeInTheDocument();
  });

  it('offers none on a voice the vendor gave no sample for', () => {
    open();
    expect(screen.queryByTestId('generate-voice-sample-beta')).toBeNull();
  });

  describe('a model whose voices have a sample per language (#1521)', () => {
    const GEMINI: ModelEntry = { ...VOICED, sample_languages: ['en', 'ja', 'zh'] };
    const kore: Voice = {
      id: 'kore',
      name: 'Kore',
      previewUrl: 'https://example.test/kore.mp3',
      previewUrls: { en: 'https://example.test/kore.mp3', ja: 'https://example.test/ja/kore.mp3', zh: 'https://example.test/zh/kore.mp3' },
    };

    /**
     * Opens the voice list of the Gemini-like model.
     * @param list - The list state to show.
     */
    function openGemini(list: VoiceListState = state({ voices: [kore] })): void {
      const voice = { list, selectedId: null, selectedName: null, ...NOOPS };
      renderWithTooltips(<AudioSettingsPicker mode='tts' model={GEMINI} value={{}} onChange={() => {}} voice={voice as never} />);
      fireEvent.click(screen.getByTestId('generate-audio-settings-trigger'));
      fireEvent.click(screen.getByTestId('generate-audio-row-voice_id'));
    }

    beforeEach(() => {
      setLocale('ja');
      useCurrentUserStore.setState({ user: { id: 'sample-language-user' } as never });
      localStorage.clear();
    });

    afterEach(() => {
      setLocale('en');
      useCurrentUserStore.setState({ user: null });
    });

    it('plays a voice in the interface language until the user picks another', () => {
      openGemini();
      expect(screen.getByTestId('generate-voice-language')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('generate-voice-sample-kore'));
      expect((play.mock.contexts[0] as HTMLAudioElement).src).toBe('https://example.test/ja/kore.mp3');
    });

    it('plays the picked language, and keeps the pick for the next time the list opens', async () => {
      openGemini();
      fireEvent.click(screen.getByTestId('generate-voice-language'));
      fireEvent.click(await screen.findByTestId('generate-voice-language-zh'));
      fireEvent.click(screen.getByTestId('generate-voice-sample-kore'));
      expect((play.mock.contexts.at(-1) as HTMLAudioElement).src).toBe('https://example.test/zh/kore.mp3');
      cleanup();
      openGemini();
      expect(screen.getByTestId('generate-voice-language')).toHaveTextContent(new Intl.DisplayNames(['ja'], { type: 'language', languageDisplay: 'standard' }).of('zh')!);
    });

    it('names the held language in full in a tooltip on hover, painted by the app', async () => {
      const user = userEvent.setup();
      openGemini();
      const trigger = screen.getByTestId('generate-voice-language');
      expect(trigger).not.toHaveAttribute('title');
      await user.hover(trigger);
      expect(await screen.findByRole('tooltip')).toHaveTextContent(new Intl.DisplayNames(['ja'], { type: 'language', languageDisplay: 'standard' }).of('ja')!);
    });

    it('keeps the picker while the list loads and when nothing matched, so the search box never moves', () => {
      openGemini(state({ status: 'loading', voices: [] }));
      expect(screen.getByTestId('generate-voice-language')).toBeInTheDocument();
      cleanup();
      openGemini(state({ status: 'empty', voices: [] }));
      expect(screen.getByTestId('generate-voice-language')).toBeInTheDocument();
    });

    it('offers no picker for a model whose voices have one sample each', () => {
      open();
      expect(screen.queryByTestId('generate-voice-language')).toBeNull();
    });
  });

  it('plays the sample without choosing that voice', () => {
    const onPick = vi.fn();
    open({ onPick });
    fireEvent.click(screen.getByTestId('generate-voice-sample-alpha'));
    expect(play).toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
  });

  it('stops the sample when the picker goes away', () => {
    // Nothing else holds this audio element, so a sample started here would
    // keep playing over a panel that is no longer on screen.
    const { unmount } = renderPill();
    fireEvent.click(screen.getByTestId('generate-audio-settings-trigger'));
    fireEvent.click(screen.getByTestId('generate-audio-row-voice_id'));
    fireEvent.click(screen.getByTestId('generate-voice-sample-alpha'));
    pause.mockClear();
    unmount();
    expect(pause).toHaveBeenCalled();
  });

  it('stops whatever was playing before starting another sample', () => {
    open({
      list: state({
        voices: [ALPHA, { ...BETA, previewUrl: 'https://example.test/beta.mp3' }],
      }),
    });
    fireEvent.click(screen.getByTestId('generate-voice-sample-alpha'));
    pause.mockClear();
    fireEvent.click(screen.getByTestId('generate-voice-sample-beta'));
    expect(pause).toHaveBeenCalled();
  });

  it('leaves the playing sample lit when a superseded one fails late', async () => {
    // A dead url, a codec the browser will not take, a blocked autoplay: the
    // rejection lands whenever it lands, and by then the user may have
    // started something else. Clearing on it would darken the button of the
    // voice that is actually on the speakers.
    let failBeta: () => void = () => {};
    play
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            failBeta = (): void => reject(new Error('dead url'));
          }),
      )
      .mockResolvedValueOnce(undefined);

    open({
      list: state({
        voices: [ALPHA, { ...BETA, previewUrl: 'https://example.test/beta.mp3' }],
      }),
    });
    fireEvent.click(screen.getByTestId('generate-voice-sample-alpha'));
    fireEvent.click(screen.getByTestId('generate-voice-sample-beta'));
    fireEvent.click(screen.getByTestId('generate-voice-sample-alpha'));

    failBeta();
    // Flushed rather than awaited through `waitFor`: the assertion here is
    // that nothing changes, and `waitFor` would pass on its first synchronous
    // look, before the rejection had a chance to change anything.
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByTestId('generate-voice-sample-alpha')).toHaveAttribute(
      'data-playing',
      'true',
    );
  });

  it('still darkens the button when the sample it started fails', async () => {
    play.mockRejectedValueOnce(new Error('dead url'));
    open();
    fireEvent.click(screen.getByTestId('generate-voice-sample-alpha'));

    await waitFor(() => {
      expect(screen.getByTestId('generate-voice-sample-alpha')).toHaveAttribute(
        'data-playing',
        'false',
      );
    });
  });
});

describe('the voice list when a next page fails (#1960 A6)', () => {
  it('says so at the end of the list, with a way to try again', () => {
    // Without a line of its own this renders exactly like reaching the end:
    // the loading row disappears and the list simply stops.
    const onLoadMore = vi.fn();
    open({ list: state({ hasMore: true, moreFailed: true }), onLoadMore });
    fireEvent.click(screen.getByTestId('generate-voice-more-retry'));
    expect(onLoadMore).toHaveBeenCalled();
  });

  it('says nothing there while a page is still on its way', () => {
    open({ list: state({ hasMore: true, loadingMore: true }) });
    expect(screen.queryByTestId('generate-voice-more-retry')).toBeNull();
  });

  it('does not tell the user voices are unavailable while showing them', () => {
    // The whole-list failure and this one used one sentence between them, and
    // that sentence is written for an empty list. Here a full page is on
    // screen, so "voices unavailable" contradicts what the user can see.
    open({ list: state({ hasMore: true, moreFailed: true }) });
    expect(screen.getByTestId('generate-voice-option-alpha')).toBeInTheDocument();
    const whole = screen.queryByText('canvas.generatePanel.voiceError');
    expect(whole).toBeNull();
    expect(
      screen.getByText('canvas.generatePanel.voiceMoreError'),
    ).toBeInTheDocument();
  });
});

describe('the voice list answers Enter on its own buttons', () => {
  // Every button here sits inside cmdk's Command, whose root cancels Enter and
  // fires the highlighted ROW's select instead. Left alone, a keyboard user
  // asking for one thing gets a different voice chosen and the list closed.
  // `userEvent` follows the spec: a cancelled keydown skips the click.

  it('plays the sample the button belongs to, and picks nothing', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    const play = vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockResolvedValue();
    open({ onPick });
    screen.getByTestId('generate-voice-sample-alpha').focus();
    await user.keyboard('{Enter}');
    expect(play).toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
    play.mockRestore();
  });

  it('retries the list, and picks nothing', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    const onOpenChange = vi.fn();
    open({ onPick, onOpenChange, list: state({ status: 'failed', voices: [] }) });
    // Opening called it once already; only what Enter does counts here.
    onOpenChange.mockClear();
    screen.getByTestId('generate-voice-retry').focus();
    await user.keyboard('{Enter}');
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(onPick).not.toHaveBeenCalled();
  });

  it('retries the next page, and picks nothing', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    const onLoadMore = vi.fn();
    open({ onPick, onLoadMore, list: state({ hasMore: true, moreFailed: true }) });
    screen.getByTestId('generate-voice-more-retry').focus();
    await user.keyboard('{Enter}');
    expect(onLoadMore).toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
  });
});

describe('the voice list rows are the option shape the rest of the app uses', () => {
  it('draws each voice as a button, the way the model picker does', () => {
    // LangSwitcher / ThemeToggle / ModelPicker / ModeToggle / ParamOptionGroup
    // are all a column of ghost menu-item Buttons. A row that is a real button
    // is reachable by Tab and draws its own focus ring; nothing here depends
    // on a list library's cursor attribute.
    open();
    const row = screen.getByTestId('generate-voice-option-alpha');
    expect(row.tagName).toBe('BUTTON');
  });

  it('reports the chosen row through aria-pressed, as the model picker does', () => {
    open({ selectedId: 'beta' });
    expect(screen.getByTestId('generate-voice-option-beta')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByTestId('generate-voice-option-alpha')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('puts the sample button after the name, at the end of the row', () => {
    // The row reads name, then description, then the control — the order the
    // demo lays out (user 2026-09-02).
    open();
    const name = screen.getByText('Alpha');
    const sample = screen.getByTestId('generate-voice-sample-alpha');
    expect(
      name.compareDocumentPosition(sample) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });


  it('names the voice on the trigger behind a speaker icon', () => {
    // The model picker carries the vendor icon in the same spot; without one
    // the third pill is a bare proper noun beside the model's own.
    renderPill({ selectedId: 'alpha', selectedName: 'Alpha' });
    const trigger = screen.getByTestId('generate-audio-settings-trigger');
    expect(trigger.querySelectorAll('svg').length).toBeGreaterThan(1);
  });
});

describe('the voice list while the first page is on its way', () => {
  it('says it is loading, spinner and all', () => {
    // Blocks of grey standing in for rows read as movement, and this surface
    // is one someone is working on rather than one they are reading
    // (user 2026-09-03). The box holds its height either way — that belongs to
    // the shell around this, not to what stands in it.
    open({ list: state({ status: 'loading', voices: [] }) });
    const line = screen.getByTestId('generate-voice-loading');
    expect(line).toHaveTextContent('canvas.generatePanel.voiceLoading');
    expect(line.querySelector('svg')).toBeInTheDocument();
  });
});

describe('the voice list opens with the chosen voice in view', () => {
  let layout: ReturnType<typeof layOutHeldRow> | undefined;
  afterEach(() => layout?.restore());

  it('scrolls the list to a chosen voice below its first screen', () => {
    layout = layOutHeldRow(BELOW);
    open({ selectedId: 'beta', selectedName: 'Beta' });
    expect(viewportsKeepAGap()).toBe(true);
    expect(layout.scrollTo).toHaveBeenCalledWith({ top: 340, behavior: 'instant' });
  });

  it('leaves the list at its top when the chosen voice already shows', () => {
    layout = layOutHeldRow(SHOWN);
    open({ selectedId: 'beta', selectedName: 'Beta' });
    expect(layout.scrollTo).not.toHaveBeenCalled();
  });
});
