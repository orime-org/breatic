// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * #1960 §6.3 — the audio Generate panel.
 *
 * Same card as the image and video panels: the injected prompt editor over a
 * footer carrying the mode picker, the model picker, the voice picker, the
 * rate and the submit button.
 *
 * Two things here are audio's own. The footer states a RATE rather than a
 * total, because both vendors bill by how much text is sent and the unit they
 * count differs — ElevenLabs per character, Fish per UTF-8 byte, and a Chinese
 * character is three of those. And a node built before generation reached
 * audio has no prompt container at all, so the prompt position has to say so
 * instead of offering an editor that cannot store what is typed into it.
 *
 * `useTranslation` echoes its key, with ICU arguments appended, so assertions
 * name the string and the numbers the panel asks for.
 */

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type * as React from 'react';

import { TooltipProvider } from '@web/components/ui/tooltip';
import * as Y from 'yjs';
import { writePlainTextIntoBody } from '@breatic/shared/canvas/text-body';

import { AudioGeneratePanel } from '@web/spaces/canvas/generate/AudioGeneratePanel';
import { PromptEditor } from '@web/spaces/canvas/generate/PromptEditor';
import { AUDIO_MODE_OPTIONS } from '@web/spaces/canvas/generate/audio-mode-options';
import { initialVoiceListState } from '@web/spaces/canvas/generate/voice-list-state';
import type { ModelEntry } from '@breatic/shared';

vi.mock('@web/i18n/use-translation', () => ({
  useTranslation:
    () =>
      (key: string, args?: Record<string, unknown>): string =>
        args ? `${key}(${JSON.stringify(args)})` : key,
}));

/**
 * Builds a tts model the way the catalog serves one.
 * @param name - Model id.
 * @returns A model entry.
 */
function ttsModel(name: string): ModelEntry {
  return {
    name,
    display_name: name,
    modality: 'tts',
    mode: 'tts',
    description: '',
    guide: '',
    tier: 'recommended',
    generation_time: 0,
    takes_prompt: true,
    params: {},
    availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: false, envVar: 'WAVESPEED_API_KEY' }] },
    pricing_rules: undefined,
  };
}

const ELEVEN: ModelEntry = {
  ...ttsModel('elevenlabs-v3'),
  params: { voice_id: { description: '', default: null, remote_source: 'voices', fill: 'remote' } },
};
const FISH = ttsModel('fish-s2-pro');

/**
 * Renders inside the app-level TooltipProvider (App.tsx mounts the real one) —
 * the toolbar's tools are tooltip-wrapped and bare Radix Tooltips throw.
 * @param ui - The panel element.
 * @returns The render result.
 */
function renderPanel(ui: React.ReactElement): ReturnType<typeof render> {
  return render(<TooltipProvider>{ui}</TooltipProvider>);
}

/**
 * A box's words, in a document so they can be read.
 * @param text - The words.
 * @returns The fragment.
 */
function words(text: string): Y.XmlFragment {
  const fragment = new Y.Doc().getXmlFragment('prompt');
  writePlainTextIntoBody(fragment, text);
  return fragment;
}

/** The props every case supplies, so a case names only what it exercises. */
const BASE = {
  models: [ELEVEN, FISH],
  model: 'elevenlabs-v3',
  currentModel: ELEVEN,
  modelTakesPrompt: true,
  promptShown: true,
  mode: 'tts',
  modeOptions: AUDIO_MODE_OPTIONS,
  voiceList: initialVoiceListState,
  slots: [],
  slotUrls: {},
  slotThumbnails: {},
  onPickSlot: (): void => {},
  onClearSlot: (): void => {},
  voiceSelectedId: null,
  voiceSelectedName: null,
  creditText: '10',
  executeRefusal: null,
  promptSlot: <div data-testid='prompt-editor' />,
  // Null on every mode but the two music ones, which is what BASE stands for.
  lyricsSlot: null,
  promptLabel: undefined,
  promptPlaceholder: 'Describe the style',
  expanded: 'prompt' as const,
  onExpand: (): void => {},
  promptFragment: null,
  lyricsFragment: null,
  references: [],
  referenceKinds: [],
  params: {},
  referencePicking: false,
  onAddReference: (): void => {},
  onRemoveReference: (): void => {},
  onInsertReference: (): void => {},
  onChangeParams: (): void => {},
  onToggleMode: (): void => {},
  onSelectModel: (): void => {},
  onVoiceOpenChange: (): void => {},
  onVoiceQueryChange: (): void => {},
  onVoicePick: (): void => {},
  onVoiceLoadMore: (): void => {},
  onExit: (): void => {},
  catalogModels: [],
  onPickTemplate: (): void => {},
  outputCount: undefined,
  onChangeOutputCount: (): void => {},
  onExecute: (): void => {},
};

describe('AudioGeneratePanel (#1960 A1)', () => {
  it('shows the prompt editor the container injected', () => {
    renderPanel(<AudioGeneratePanel {...BASE} />);
    expect(screen.getByTestId('prompt-editor')).toBeInTheDocument();
  });

  it('offers the mode picker, the model picker and the voice-and-settings pill', () => {
    renderPanel(<AudioGeneratePanel {...BASE} />);
    expect(screen.getByTestId('generate-audio-mode-trigger')).toBeInTheDocument();
    expect(screen.getByTestId('generate-model-trigger')).toBeInTheDocument();
    expect(screen.getByTestId('generate-audio-settings-trigger')).toBeInTheDocument();
  });

  it('drops the pill for a model with no voice and nothing to set', () => {
    // A cloning model speaks in the recording picked into the slot, so a
    // picker here would offer a choice that reaches nothing. Nothing else in
    // the suite notices this branch going away.
    renderPanel(<AudioGeneratePanel {...BASE} models={[FISH]} currentModel={FISH} model={FISH.name} />);
    expect(screen.queryByTestId('generate-audio-settings-trigger')).toBeNull();
    // The rest of the footer stays: the mode and model pickers are how the
    // user gets back to a text-to-speech model.
    expect(screen.getByTestId('generate-audio-mode-trigger')).toBeInTheDocument();
    expect(screen.getByTestId('generate-model-trigger')).toBeInTheDocument();
  });

  it('closes without generating', () => {
    const onExit = vi.fn();
    renderPanel(<AudioGeneratePanel {...BASE} onExit={onExit} />);
    fireEvent.click(screen.getByTestId('generate-audio-exit'));
    expect(onExit).toHaveBeenCalled();
  });

  it('submits when the button is pressed', () => {
    const onExecute = vi.fn();
    renderPanel(<AudioGeneratePanel {...BASE} onExecute={onExecute} />);
    fireEvent.click(screen.getByTestId('generate-audio-execute'));
    expect(onExecute).toHaveBeenCalled();
  });

  it('hands the picked model up', () => {
    const onSelectModel = vi.fn();
    renderPanel(<AudioGeneratePanel {...BASE} onSelectModel={onSelectModel} />);
    fireEvent.click(screen.getByTestId('generate-model-trigger'));
    fireEvent.click(screen.getByTestId('generate-model-option-fish-s2-pro'));
    expect(onSelectModel).toHaveBeenCalledWith('fish-s2-pro');
  });
});

describe('AudioGeneratePanel credit estimate (#1960 A5, #2156)', () => {
  it('prints the estimate the container worked out beside the star', () => {
    renderPanel(<AudioGeneratePanel {...BASE} creditText='≥ 20' />);
    expect(screen.getByTestId('generate-audio-rate')).toHaveTextContent('≥ 20');
  });

  it('says nothing until an estimate resolves', () => {
    renderPanel(
      <AudioGeneratePanel
        {...BASE}
        models={[ttsModel('no-rate')]}
        currentModel={ttsModel('no-rate')}
        model='no-rate'
        creditText={undefined}
      />,
    );
    expect(screen.queryByTestId('generate-audio-rate')).toBeNull();
  });
});

describe('AudioGeneratePanel execute button (#1960 A12)', () => {
  it('stays pressable when a voice is still to be picked', () => {
    // The refusal is one the user can act on, so the button says what is
    // missing rather than going grey with nothing to explain it.
    renderPanel(<AudioGeneratePanel {...BASE} executeRefusal='voice-missing' />);
    expect(screen.getByTestId('generate-audio-execute')).not.toBeDisabled();
  });

  it('greys out for a refusal the user cannot act on', () => {
    // `no-model` is an environment fact: no amount of typing changes it, so
    // there is nothing for a pressable button to say.
    renderPanel(<AudioGeneratePanel {...BASE} executeRefusal='no-model' />);
    expect(screen.getByTestId('generate-audio-execute')).toBeDisabled();
  });

  it('spins while a submit is in flight', () => {
    renderPanel(<AudioGeneratePanel {...BASE} executeRefusal='submitting' />);
    const btn = screen.getByTestId('generate-audio-execute');
    expect(btn).toHaveAttribute('aria-busy', 'true');
    expect(btn).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('AudioGeneratePanel — reference material (#1960 A16)', () => {
  // An audio node's only accepted input is a text one
  // (`lib/connection-rules.ts:30`), and a text row is prompt material — so a
  // line already written on the canvas becomes the lines to speak.
  const TEXT_ROW = {
    refId: 'e1',
    sourceNodeId: 'src',
    sourceNodeType: 'text' as const,
    sourceNodeName: 'The script',
    thumbnail: undefined,
    content: 'Good evening.',
  };

  it('carries the Reference tool in the top row', () => {
    renderPanel(<AudioGeneratePanel {...BASE} />);
    expect(screen.getByTestId('generate-audio-tool-reference')).toBeInTheDocument();
  });

  it('starts the reference pick, and highlights while it runs', () => {
    const onAddReference = vi.fn();
    renderPanel(
      <AudioGeneratePanel {...BASE} onAddReference={onAddReference} referencePicking />,
    );
    const tool = screen.getByTestId('generate-audio-tool-reference');
    fireEvent.click(tool);
    expect(onAddReference).toHaveBeenCalledTimes(1);
    expect(tool).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows the collected rows in the rail', () => {
    renderPanel(<AudioGeneratePanel {...BASE} references={[TEXT_ROW]} />);
    expect(screen.getByTestId('generate-reference-rail')).toBeInTheDocument();
    expect(screen.getByTestId('generate-ref-e1')).toHaveTextContent('The script');
  });

  it('inserts a row into the prompt at the caret', () => {
    const onInsertReference = vi.fn();
    renderPanel(
      <AudioGeneratePanel
        {...BASE}
        references={[TEXT_ROW]}
        onInsertReference={onInsertReference}
      />,
    );
    fireEvent.click(screen.getByTestId('generate-ref-insert-e1'));
    expect(onInsertReference).toHaveBeenCalledWith(TEXT_ROW);
  });

});

describe('AudioGeneratePanel — speaking params (#1960 A15)', () => {
  const WITH_PARAMS = {
    ...ELEVEN,
    params: {
      // The shape elevenlabs.yaml declares: a continuous range, which the
      // panel renders as a slider with the vendor's three named stops beneath
      // it. A list of values here would be a model no catalog ships.
      stability: {
        description: '',
        min: 0,
        max: 1,
        step: 0.05,
        default: 0.5,
        value_labels: { 0: 'Creative', 0.5: 'Natural', 1: 'Robust' },
      },
    },
  };

  it('offers the pill for a model that declares a param', () => {
    renderPanel(
      <AudioGeneratePanel
        {...BASE}
        models={[WITH_PARAMS]}
        currentModel={WITH_PARAMS}
        model={WITH_PARAMS.name}
      />,
    );
    expect(screen.getByTestId('generate-audio-settings-trigger')).toBeInTheDocument();
  });

  it('reports a changed param', () => {
    const onChangeParams = vi.fn();
    renderPanel(
      <AudioGeneratePanel
        {...BASE}
        models={[WITH_PARAMS]}
        currentModel={WITH_PARAMS}
        model={WITH_PARAMS.name}
        onChangeParams={onChangeParams}
      />,
    );
    fireEvent.click(screen.getByTestId('generate-audio-settings-trigger'));
    fireEvent.click(screen.getByTestId('generate-audio-stability-stop-1'));
    expect(onChangeParams).toHaveBeenCalledWith({ stability: 1 });
  });
});

describe('AudioGeneratePanel on a node built before generation (#1960 A13)', () => {
  it('says the node is too old, and offers nothing but the way out', () => {
    // Audio joined GENERATIVE_MODALITIES on this branch, so every audio node
    // made before it has no prompt container and can never generate. The panel
    // states that once; a control that changes nothing would argue with it.
    const textRow = {
      refId: 'e1',
      sourceNodeId: 'src',
      sourceNodeType: 'text' as const,
      sourceNodeName: 'The script',
      thumbnail: undefined,
      content: 'Good evening.',
    };
    renderPanel(
      <AudioGeneratePanel {...BASE} references={[textRow]} promptSlot={null} />,
    );
    expect(screen.getByTestId('generate-audio-legacy')).toHaveTextContent(
      'canvas.generatePanel.audioLegacyNoPrompt',
    );
    expect(screen.getByTestId('generate-audio-exit')).toBeInTheDocument();
    for (const gone of [
      'prompt-editor',
      'generate-audio-tool-reference',
      'generate-ref-insert-e1',
      'generate-audio-mode-trigger',
      'generate-model-trigger',
      'generate-audio-settings-trigger',
      'generate-audio-rate',
      'generate-audio-execute',
    ]) {
      expect(screen.queryByTestId(gone)).toBeNull();
    }
  });
});

/**
 * The two boxes share one wrapper (#1960).
 *
 * React reconciles by position, and the prompt editor is a live ProseMirror
 * view bound to a Yjs fragment: moving it between two branches of a ternary
 * tears down that view, the collaborative binding and the undo stack on every
 * switch into or out of a music mode, silently and while the text survives.
 */
describe('AudioGeneratePanel — the style box across a mode switch', () => {
  it('keeps the same editor alive when the lyrics box arrives and leaves', () => {
    const props = { ...BASE, promptSlot: <div data-testid='prompt-editor' /> };
    const { rerender } = renderPanel(<AudioGeneratePanel {...props} />);
    const before = screen.getByTestId('prompt-editor');
    rerender(
      <TooltipProvider>
        <AudioGeneratePanel
          {...props}
          lyricsSlot={<div data-testid='lyrics-editor' />}
        />
      </TooltipProvider>,
    );
    expect(screen.getByTestId('prompt-editor')).toBe(before);
    rerender(
      <TooltipProvider>
        <AudioGeneratePanel {...props} />
      </TooltipProvider>,
    );
    expect(screen.getByTestId('prompt-editor')).toBe(before);
  });
});

/**
 * Which box carries which name (#1960).
 *
 * The names ride on the MODE, not on the second box being there: the
 * instrumental switch takes the lyrics box away mid-mode, and the box left
 * standing is still the style brief. Losing its name at that moment would say
 * the panel had gone back to asking for one plain prompt.
 */
// `t` is stubbed to hand back the key, so these are what the labels render as.
const STYLE_LABEL = 'canvas.generatePanel.musicStyleLabel';
const LYRICS_LABEL = 'canvas.generatePanel.musicLyricsLabel';

describe('AudioGeneratePanel — the box labels', () => {
  it('names neither box on a mode that asks for one thing', () => {
    renderPanel(
      <AudioGeneratePanel
        {...BASE}
        promptSlot={<div data-testid='prompt-editor' />}
      />,
    );
    expect(screen.queryByText(STYLE_LABEL)).toBeNull();
    expect(screen.queryByText(LYRICS_LABEL)).toBeNull();
  });

  it('names both while both boxes are there', () => {
    renderPanel(
      <AudioGeneratePanel
        {...BASE}
        promptLabel={STYLE_LABEL}
        promptSlot={<div data-testid='prompt-editor' />}
        lyricsSlot={<div data-testid='lyrics-editor' />}
      />,
    );
    expect(screen.getByText(STYLE_LABEL)).toBeInTheDocument();
    expect(screen.getByText(LYRICS_LABEL)).toBeInTheDocument();
  });

  it('shows only the open box while both are there, the other as one line (#1201)', () => {
    renderPanel(
      <AudioGeneratePanel
        {...BASE}
        promptLabel={STYLE_LABEL}
        promptSlot={<div data-testid='prompt-editor' />}
        lyricsSlot={<div data-testid='lyrics-editor' />}
        lyricsFragment={words('Walking down the empty street')}
      />,
    );
    expect(screen.getByTestId('prompt-editor')).toBeVisible();
    expect(screen.getByTestId('lyrics-editor')).not.toBeVisible();
    expect(screen.getByRole('button', { name: new RegExp(LYRICS_LABEL) })).toHaveTextContent('Walking down the empty street');
  });

  it('opens the lyrics when their row is clicked (#1201)', () => {
    const onExpand = vi.fn();
    renderPanel(
      <AudioGeneratePanel
        {...BASE}
        promptLabel={STYLE_LABEL}
        promptSlot={<div data-testid='prompt-editor' />}
        lyricsSlot={<div data-testid='lyrics-editor' />}
        onExpand={onExpand}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: new RegExp(LYRICS_LABEL) }));
    expect(onExpand).toHaveBeenCalledWith('lyrics');
  });

  it('shows the style row its first line while the lyrics are open (#1201)', () => {
    renderPanel(
      <AudioGeneratePanel
        {...BASE}
        promptLabel={STYLE_LABEL}
        promptSlot={<div data-testid='prompt-editor' />}
        lyricsSlot={<div data-testid='lyrics-editor' />}
        expanded='lyrics'
        promptFragment={words('Lo-fi hip hop, mellow piano')}
      />,
    );
    expect(screen.getByTestId('lyrics-editor')).toBeVisible();
    expect(screen.getByTestId('prompt-editor')).not.toBeVisible();
    expect(screen.getByRole('button', { name: new RegExp(STYLE_LABEL) })).toHaveTextContent('Lo-fi hip hop, mellow piano');
  });

  it('goes on naming the style box after the lyrics box leaves', () => {
    renderPanel(
      <AudioGeneratePanel
        {...BASE}
        promptLabel={STYLE_LABEL}
        promptSlot={<div data-testid='prompt-editor' />}
        lyricsSlot={null}
      />,
    );
    expect(screen.getByText(STYLE_LABEL)).toBeInTheDocument();
    // Nothing left to call the lyrics.
    expect(screen.queryByText(LYRICS_LABEL)).toBeNull();
  });
});

/**
 * The two starting heights (#1960).
 *
 * jsdom lays nothing out, so what can be pinned here is which classes each
 * branch emits — and that is where the arithmetic lives: `half` is the
 * ProseMirror floor plus the viewport's own 1rem of `py-2`, and it has to come
 * to half of `full`'s 6.5rem. The only other check on these numbers is a
 * Playwright spec that CI does not run.
 */
describe('PromptEditor — where each box starts', () => {
  /**
   * The viewport class list for one starting height.
   * @param startingHeight - Which floor to render with.
   * @returns The viewport element's class attribute.
   */
  function viewportClass(startingHeight: 'full' | 'half'): string {
    const { container } = render(
      <PromptEditor
        fragment={new Y.Doc().getXmlFragment('p')}
        startingHeight={startingHeight}
        placeholder='p'
        onTextChange={() => {}}
        onAtMentionsChange={() => {}}
        references={[]}
        referenceKinds={[]}
        mentionEmptyLabel='e'
      />,
    );
    const viewport = container.querySelector('[data-radix-scroll-area-viewport]');
    return viewport?.getAttribute('class') ?? '';
  }

  it('opens full at 6.5rem, the floor every prompt box has had', () => {
    const cls = viewportClass('full');
    expect(cls).toContain('min-h-[6.5rem]');
    expect(cls).toContain('[&_.ProseMirror]:min-h-[5.25rem]');
  });

  it('opens half at exactly half of that, counting the padding between them', () => {
    // 2.25rem of content + the 1rem of py-2 on the same box = 3.25rem, which
    // is half of 6.5rem. An outer floor is not stated: min-height measures the
    // border box, so one below content + padding could never bind.
    const cls = viewportClass('half');
    expect(cls).toContain('[&_.ProseMirror]:min-h-[2.25rem]');
    expect(cls).not.toContain('min-h-[6.5rem]');
  });
});

describe('AudioGeneratePanel — the template button (inner#977)', () => {
  it('sits right before the exit button', () => {
    renderPanel(<AudioGeneratePanel {...BASE} />);
    expect(screen.getByTestId('generate-audio-exit').previousElementSibling).toBe(
      screen.getByTestId('generate-template-trigger'),
    );
  });
});
