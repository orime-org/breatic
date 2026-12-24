// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { CreditLine } from '@web/spaces/canvas/_shared/CreditLine';
import { ArrowUp, X } from 'lucide-react';
import * as React from 'react';
import type * as Y from 'yjs';

import type { GenerationTemplate, ModelEntry, OutputCount, ReferenceKind, Voice } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { useTranslation } from '@web/i18n/use-translation';
import type {
  AudioSlot,
  AudioSlotUrls,
} from '@web/spaces/canvas/generate/audio-slots';
import { AudioGenerateToolbar } from '@web/spaces/canvas/generate/AudioGenerateToolbar';
import {
  AudioSettingsPicker,
  type VoiceSource,
} from '@web/spaces/canvas/generate/AudioSettingsPicker';
import type { ReferenceRailItem } from '@web/spaces/canvas/generate/derive-references';
import {
  isExecuteButtonDisabled,
  type ExecuteRefusal,
} from '@breatic/shared';
import { ModelPicker } from '@web/spaces/canvas/generate/ModelPicker';
import { OutputCountControl } from '@web/spaces/canvas/generate/OutputCountControl';
import { ModeToggle, type ModeOption } from '@web/spaces/canvas/generate/ModeToggle';
import { PromptGroup, type PromptGroupItem } from '@web/spaces/canvas/generate/PromptGroup';
import { ReferenceRail } from '@web/spaces/canvas/generate/ReferenceRail';
import type { VoiceListState } from '@web/spaces/canvas/generate/voice-list-state';
import { TemplateMenu } from '@web/spaces/canvas/generate/TemplateMenu';
import { TextFullscreenButton } from '@web/spaces/canvas/nodes/_shared/TextFullscreenButton';
import { GENERATE_PANEL_WIDTH_STYLE } from '@web/spaces/canvas/generate/panel-width';

/**
 * The panel's outer surface: corners, border, fill, padding, spacing; its
 * width is `GENERATE_PANEL_WIDTH_STYLE`.
 *
 * One constant because this component returns it from two branches — the
 * legacy node's single line and the panel proper — and two literals can drift
 * into two different panels without anything failing.
 */
const SHELL =
  'flex flex-col gap-2.5 rounded-overlay border border-border bg-popover p-3 text-popover-foreground shadow-md';

interface AudioGeneratePanelProps {
  /** The tts and audio models this panel offers. */
  models: ModelEntry[];
  /** The selected model id. */
  model: string;
  /**
   * The selected model's entry, resolved by the view model.
   *
   * Handed down rather than looked up again here: the view model already
   * resolved it to answer which params to render and whether a voice is
   * needed, and a second lookup is a second chance to answer differently.
   */
  currentModel: ModelEntry | undefined;
  /** The run's estimate as printed beside the star, or the short name of the payer's key beside the key mark; undefined until it resolves. */
  creditText: string | undefined;
  /** On the payer's key, the full sentence its short name stands for (inner#1953). */
  creditDetail?: string;
  /** Whether that model consumes the prompt (its `takes_prompt`). */
  modelTakesPrompt: boolean;
  /** Whether this run takes the prompt (`promptTaken`); the prompt box is drawn only then. */
  promptShown: boolean;
  /** The selected mode. */
  mode: string;
  /** The modes this panel offers, filtered by what the catalog serves. */
  modeOptions: ReadonlyArray<ModeOption>;
  /** Where the voice list is. */
  voiceList: VoiceListState;
  /** The voice held in this model's param record, or null when none is. */
  voiceSelectedId: string | null;
  /** That voice's name once fetched. */
  voiceSelectedName: string | null;
  /** The source slots the active mode collects, in display order. */
  slots: readonly AudioSlot[];
  /** What is picked, by slot. */
  slotUrls: AudioSlotUrls;
  /** What to show for each pick, by slot. */
  slotThumbnails: AudioSlotUrls;
  /** The slot whose pick is running, if any. */
  activeSlot?: AudioSlot;
  /** Enter / exit a slot's pick. */
  onPickSlot: (slot: AudioSlot) => void;
  /** Clear a slot. */
  onClearSlot: (slot: AudioSlot) => void;
  /**
   * Which execute precondition fails, or null when Generate may proceed. The
   * panel reads it for two questions at once — whether the button is
   * clickable, and whether it spins — so the two can never disagree.
   */
  executeRefusal: ExecuteRefusal | null;
  /**
   * The collaborative prompt editor, or the notice that the model needs no
   * prompt, injected by the container. Null on a node
   * built before generation reached audio: those have no prompt container in
   * the document, so an editor here would take typing and store none of it.
   */
  promptSlot: React.ReactNode;
  /**
   * The injected lyrics editor, or null on a mode that collects none (#1960).
   *
   * Its own slot rather than a flag: the editor is a live collaborative view
   * of a Yjs fragment, and the container is the layer that owns those.
   */
  lyricsSlot: React.ReactNode;
  /**
   * The name over the prompt box, or undefined on a mode whose box is the
   * plain prompt. The lyrics box always carries its own.
   */
  promptLabel: string | undefined;
  /** What the prompt box's row shows while it is closed and empty. */
  promptPlaceholder: string;
  /** Which box is open while both are there (#1201). */
  expanded: 'prompt' | 'lyrics';
  /** The user opened the other box. */
  onExpand: (box: 'prompt' | 'lyrics') => void;
  /** The prompt's words, for its row's first line while it is closed. */
  promptFragment: Y.XmlFragment | null;
  /** The lyrics' words, for their row's first line while they are closed. */
  lyricsFragment: Y.XmlFragment | null;
  /** Pick a mode. */
  onToggleMode: (mode: string) => void;
  /** Pick a model. */
  onSelectModel: (modelId: string) => void;
  /** The node's derived reference rows (from `deriveReferences`). */
  references: ReferenceRailItem[];
  /** The kinds of media row the active model's pool takes (inner#2082); the rest are dimmed and refused. */
  referenceKinds: readonly ReferenceKind[];
  /** Whether the reference pick is running — highlights the tool. */
  referencePicking?: boolean;
  /** Everything the node holds for the active model, the voice id included. */
  params: Record<string, unknown>;
  /** Enter / exit the reference pick. */
  onAddReference: () => void;
  /** Remove one reference row. */
  onRemoveReference: (item: ReferenceRailItem) => void;
  /** Insert a row's @-mention into the prompt at the caret. */
  onInsertReference: (item: ReferenceRailItem) => void;
  /** One of the model's params changed. */
  onChangeParams: (partial: object) => void;
  /** The voice list opened or collapsed. */
  onVoiceOpenChange: (open: boolean) => void;
  /** What was typed into the voice search. */
  onVoiceQueryChange: (query: string) => void;
  /** A voice was chosen. */
  onVoicePick: (voice: Voice) => void;
  /** The voice list reached its end. */
  onVoiceLoadMore: () => void;
  /** Close the panel without generating. */
  onExit: () => void;
  /** Opens the shown prompt box full screen (inner#2115); none while the panel shows no box. */
  onOpenPromptFullscreen?: () => void;
  /** Every model served for the node type: the template menu greys out templates it cannot run (inner#977). */
  catalogModels: readonly ModelEntry[];
  /** Applies a template picked from the corner menu. */
  onPickTemplate: (template: GenerationTemplate, style?: string) => void;
  /** How many results the run asks for (inner#2037); undefined on a speech model, which shows no count. */
  outputCount: OutputCount | undefined;
  /** How many results one request of the model makes, for a model that makes several (inner#2370). */
  outputsPerRun?: number;
  /** A count was picked. */
  onChangeOutputCount: (count: OutputCount) => void;
  /** Submit the task. */
  onExecute: () => void;
}

/**
 * The audio-node Generate panel: the injected collaborative editors over a
 * footer carrying the mode picker, the model picker, the voice-and-settings
 * pill, the credit figure and the submit button.
 *
 * The figure is the run's estimate beside a star, the shape every generate
 * panel uses.
 *
 * Presentational throughout; every piece of node data and every Yjs write is
 * threaded in by the container.
 * @param root0 - Component props.
 * @param root0.models - The tts and audio models to offer.
 * @param root0.model - The selected model id.
 * @param root0.currentModel - That model's catalog entry.
 * @param root0.creditText - The run's estimate as printed beside the star, or the short name of the payer's key.
 * @param root0.creditDetail - On the payer's key, the full sentence its short name stands for.
 * @param root0.modelTakesPrompt - Whether it consumes the prompt.
 * @param root0.promptShown - Whether this run takes the prompt; the prompt box is drawn only then.
 * @param root0.mode - The selected mode.
 * @param root0.modeOptions - The modes to offer.
 * @param root0.voiceList - Where the voice list is.
 * @param root0.voiceSelectedId - The stored voice id.
 * @param root0.voiceSelectedName - That voice's name, once known.
 * @param root0.executeRefusal - Which execute precondition fails.
 * @param root0.promptSlot - The injected prompt editor or no-prompt notice, or null.
 * @param root0.lyricsSlot - The injected lyrics editor, or null.
 * @param root0.promptLabel - The name over the prompt box, if it has one.
 * @param root0.promptPlaceholder - What the closed, empty prompt row shows.
 * @param root0.expanded - Which box is open while both are there.
 * @param root0.onExpand - Called with the box the user opened.
 * @param root0.promptFragment - The prompt's words.
 * @param root0.lyricsFragment - The lyrics' words.
 * @param root0.references - The derived reference rows.
 * @param root0.referenceKinds - The kinds of media row the model's pool takes.
 * @param root0.referencePicking - Whether the reference pick is running.
 * @param root0.slots - The slots the active mode collects.
 * @param root0.slotUrls - What is picked, by slot.
 * @param root0.slotThumbnails - What to show for each pick, by slot.
 * @param root0.activeSlot - The slot whose pick is running.
 * @param root0.onPickSlot - Called to enter / exit a slot's pick.
 * @param root0.onClearSlot - Called to clear a slot.
 * @param root0.params - Everything the node holds for the active model.
 * @param root0.onAddReference - Called to enter / exit the reference pick.
 * @param root0.onRemoveReference - Called to remove a row.
 * @param root0.onInsertReference - Called to insert a row into the prompt.
 * @param root0.onChangeParams - Called with the changed param.
 * @param root0.onToggleMode - Called with the picked mode.
 * @param root0.onSelectModel - Called with the picked model id.
 * @param root0.onVoiceOpenChange - Called when the voice list opens or collapses.
 * @param root0.onVoiceQueryChange - Called with the voice search term.
 * @param root0.onVoicePick - Called with the chosen voice.
 * @param root0.onVoiceLoadMore - Called when the voice list reaches its end.
 * @param root0.onExit - Called to close the panel.
 * @param root0.onOpenPromptFullscreen - Opens the shown prompt box full screen.
 * @param root0.catalogModels - Every model served for the node type.
 * @param root0.onPickTemplate - Applies a picked template.
 * @param root0.outputCount - How many results the run asks for, or undefined on a speech model.
 * @param root0.outputsPerRun - How many results one request of the model makes, for a model that makes several.
 * @param root0.onChangeOutputCount - Called with a picked count.
 * @param root0.onExecute - Called to submit.
 * @returns The audio Generate panel.
 */
export const AudioGeneratePanel = React.memo(function AudioGeneratePanel({
  models,
  model,
  currentModel,
  creditText,
  creditDetail,
  modelTakesPrompt,
  promptShown,
  mode,
  modeOptions,
  voiceList,
  voiceSelectedId,
  voiceSelectedName,
  executeRefusal,
  promptSlot,
  lyricsSlot,
  promptLabel,
  promptPlaceholder,
  expanded,
  onExpand,
  promptFragment,
  lyricsFragment,
  references,
  referenceKinds,
  referencePicking = false,
  slots,
  slotUrls,
  slotThumbnails,
  activeSlot,
  onPickSlot,
  onClearSlot,
  params,
  onAddReference,
  onRemoveReference,
  onInsertReference,
  onChangeParams,
  onToggleMode,
  onSelectModel,
  onVoiceOpenChange,
  onVoiceQueryChange,
  onVoicePick,
  onVoiceLoadMore,
  onExit,
  onOpenPromptFullscreen,
  catalogModels,
  onPickTemplate,
  outputCount,
  outputsPerRun,
  onChangeOutputCount,
  onExecute,
}: AudioGeneratePanelProps): React.JSX.Element {
  const t = useTranslation();
  // One object for the settings pill, rebuilt only when a piece of it moves:
  // the pill is memoised and a fresh literal every render would defeat it.
  const voice = React.useMemo<VoiceSource>(
    () => ({
      list: voiceList,
      selectedId: voiceSelectedId,
      selectedName: voiceSelectedName,
      onOpenChange: onVoiceOpenChange,
      onQueryChange: onVoiceQueryChange,
      onPick: onVoicePick,
      onLoadMore: onVoiceLoadMore,
    }),
    [
      voiceList,
      voiceSelectedId,
      voiceSelectedName,
      onVoiceOpenChange,
      onVoiceQueryChange,
      onVoicePick,
      onVoiceLoadMore,
    ],
  );

  const lyricsLabel = t('canvas.generatePanel.musicLyricsLabel');
  const lyricsPlaceholder = t('canvas.generatePanel.musicLyricsPlaceholder');
  const boxes = React.useMemo((): PromptGroupItem[] => {
    const style: PromptGroupItem = {
      id: 'prompt',
      name: promptLabel,
      fragment: promptFragment,
      placeholder: promptPlaceholder,
      editor: promptSlot,
      testId: 'generate-prompt-group-prompt',
    };
    if (lyricsSlot === null) return [style];
    return [
      // A run composing from a melody takes no style (breatic#1393); keyed by id, the lyrics box stays mounted.
      ...(promptShown ? [style] : []),
      {
        id: 'lyrics',
        name: lyricsLabel,
        fragment: lyricsFragment,
        placeholder: lyricsPlaceholder,
        editor: lyricsSlot,
        testId: 'generate-prompt-group-lyrics',
      },
    ];
  }, [
    promptLabel,
    promptFragment,
    promptPlaceholder,
    promptSlot,
    promptShown,
    lyricsSlot,
    lyricsLabel,
    lyricsFragment,
    lyricsPlaceholder,
  ]);
  const onPick = React.useCallback(
    (id: string) => onExpand(id === 'lyrics' ? 'lyrics' : 'prompt'),
    [onExpand],
  );

  const exitButton = (
    <Button
      type='button'
      variant={null}
      size={null}
      data-testid='generate-audio-exit'
      aria-label={t('canvas.generatePanel.exit')}
      onClick={onExit}
      className='flex h-6 w-6 items-center justify-center rounded-overlay text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
    >
      <X className='h-3.5 w-3.5' aria-hidden='true' />
    </Button>
  );

  // Audio joined GENERATIVE_MODALITIES on this slice, and only nodes that can
  // generate are born with a prompt container — so every audio node made
  // before it has none and can never generate, however the panel is set up.
  // The sentence is the whole panel: a picker or a rail beside it would offer
  // work that changes nothing, and argue with what the sentence just said
  // (user 2026-09-02).
  if (promptSlot === null) {
    return (
      <div data-canvas-panel='' className={SHELL} style={GENERATE_PANEL_WIDTH_STYLE}>
        <div className='flex items-start justify-between gap-2'>
          <p
            data-testid='generate-audio-legacy'
            className='py-1 text-sm text-muted-foreground'
          >
            {t('canvas.generatePanel.audioLegacyNoPrompt')}
          </p>
          {exitButton}
        </div>
      </div>
    );
  }

  return (
    <div data-canvas-panel='' className={SHELL} style={GENERATE_PANEL_WIDTH_STYLE}>
      <div className='flex items-start justify-between'>
        <AudioGenerateToolbar
          onReference={onAddReference}
          referenceKinds={referenceKinds}
          referenceActive={referencePicking}
          slots={slots}
          slotUrls={slotUrls}
          slotThumbnails={slotThumbnails}
          activeSlot={activeSlot}
          onPickSlot={onPickSlot}
          onClearSlot={onClearSlot}
        />
        <div className='flex items-center gap-1.5'>
          <TemplateMenu nodeType='audio' models={catalogModels} onPick={onPickTemplate} />
          {onOpenPromptFullscreen ? (
            <TextFullscreenButton
              label={t('canvas.textFullscreen.editPrompt')}
              onOpen={onOpenPromptFullscreen}
              testId='prompt-fullscreen-button'
            />
          ) : null}
          {exitButton}
        </div>
      </div>

      <ReferenceRail
        references={references}
        onRemove={onRemoveReference}
        onInsert={onInsertReference}
        // The model's pool decides which media rows land (inner#2082); a
        // model declaring none turns every media row away. A text row is
        // prompt material, outside the `referenceKinds` question entirely:
        // it answers to the model's own `takes_prompt`.
        referenceKinds={referenceKinds}
        modelTakesPrompt={modelTakesPrompt}
      />

      {/* Two boxes look alike once the placeholders are typed over, so each
          carries a word saying which is which. The prompt box is named on a
          mode whose box asks for something other than the plain prompt — a
          music mode's style brief — even under a model that takes no lyrics,
          so the name does not vanish with the second box.

          With both boxes there, one is open and the other is a row (#1201).
          The group draws the style box in the same place whether or not the
          lyrics box is there: React reconciles by position, and a box moved
          to another parent is torn down with its collaborative binding, its
          caret and its undo stack on any switch that adds or removes the
          lyrics box.

          A label sits 6px above the box it names and 10px below the group
          before it, so the pairing is read off the spacing rather than off the
          order — the weight and the gap the video params popover already gives
          a control's name. */}
      <PromptGroup
        items={boxes}
        value={expanded}
        onValueChange={onPick}
        className='gap-2.5'
        nameClassName='text-xs font-medium text-muted-foreground'
      />

      <div className='flex items-center gap-1.5'>
        <ModeToggle
          value={mode}
          options={modeOptions}
          onChange={onToggleMode}
          triggerTestId='generate-audio-mode-trigger'
        />
        <ModelPicker models={models} value={model} onChange={onSelectModel} />
        {currentModel ? (
          // Renders nothing when this model has no voice and no param to show.
          <AudioSettingsPicker
            model={currentModel}
            mode={mode}
            value={params}
            onChange={onChangeParams}
            voice={voice}
          />
        ) : null}
        {/* Music and sound effects only: a speech model makes one result a run. */}
        {outputCount !== undefined ? <OutputCountControl value={outputCount} perRun={outputsPerRun} onChange={onChangeOutputCount} /> : null}

        <div className='ms-auto flex items-center gap-1.5'>
          {creditText !== undefined && <CreditLine text={creditText} detail={creditDetail} testId='generate-audio-rate' />}
          <Button
            type='button'
            variant={null}
            size={null}
            data-testid='generate-audio-execute'
            aria-label={t('canvas.generatePanel.execute')}
            disabled={isExecuteButtonDisabled(executeRefusal)}
            loading={executeRefusal === 'submitting'}
            icon={<ArrowUp className='h-4 w-4' aria-hidden='true' />}
            onClick={onExecute}
            className='flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-colors hover-enabled:bg-primary-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 disabled:cursor-not-allowed'
          />
        </div>
      </div>
    </div>
  );
});
