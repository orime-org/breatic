// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { CreditLine } from '@web/spaces/canvas/_shared/CreditLine';
import { ArrowUp, X } from 'lucide-react';
import type { OutputCount } from '@breatic/shared';
import * as React from 'react';

import type { GenerationTemplate, ModelEntry, ReferenceKind, ShotsChoice } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { OutputCountControl } from '@web/spaces/canvas/generate/OutputCountControl';
import { useTranslation } from '@web/i18n/use-translation';
import {
  isExecuteButtonDisabled,
  type ExecuteRefusal,
} from '@breatic/shared';
import type { ReferenceRailItem } from '@web/spaces/canvas/generate/derive-references';
import { CameraCommandPicker } from '@web/spaces/canvas/generate/CameraCommandPicker';
import { ModelPicker } from '@web/spaces/canvas/generate/ModelPicker';
import { ModeToggle } from '@web/spaces/canvas/generate/ModeToggle';
import { ReferenceRail } from '@web/spaces/canvas/generate/ReferenceRail';
import { VideoGenerateToolbar } from '@web/spaces/canvas/generate/VideoGenerateToolbar';
import { TemplateMenu } from '@web/spaces/canvas/generate/TemplateMenu';
import { TextFullscreenButton } from '@web/spaces/canvas/nodes/_shared/TextFullscreenButton';
import { GENERATE_PANEL_WIDTH_STYLE } from '@web/spaces/canvas/generate/panel-width';
import type {
  VideoSlot,
  VideoSlotUrls,
} from '@web/spaces/canvas/generate/video-slots';
import {
  type VideoModeOption,
} from '@web/spaces/canvas/generate/video-mode-options';
import {
  VideoParamsPicker,
  videoParamsPickerHasOptions,
} from '@web/spaces/canvas/generate/VideoParamsPicker';

interface VideoGeneratePanelProps {
  /** Catalog video models, already narrowed to the active mode. */
  models: ModelEntry[];
  /** Current model id. */
  model: string;
  /** What a submission would carry, forwarded to the picker. */
  params: Readonly<Record<string, unknown>>;
  /** The run's estimate as printed beside the star, or the short name of the payer's key beside the key mark; undefined until it resolves. */
  creditText: string | undefined;
  /** On the payer's key, the full sentence its short name stands for (inner#1953). */
  creditDetail?: string;
  /** The active generation mode. */
  mode: string;
  /** Switch generation mode. */
  onToggleMode: (mode: string) => void;
  /**
   * The modes this deployment can serve, in display order (#1951) — a mode
   * with no model is not offered at all. The panel only renders when this is
   * non-empty: `CatalogGatedFrame` holds it shut otherwise.
   */
  modeOptions: ReadonlyArray<VideoModeOption>;
  /**
   * Whether the active model consumes the prompt (#1966). Two things read it:
   * the prompt slot (a sentence stands in for the editor when it is false) and
   * the reference rail.
   *
   * In the rail it refuses INSERT on every row — nothing can be inserted into
   * a prompt that is not sent — and so dims every row's CONTENT, text included.
   * The ✕ is untouched: it removes in every state (#1952). A media row's
   * content is dimmed by `referenceKinds` as well, because that is the
   * question whose answer points at a mode where the row actually works.
   */
  promptRequired: boolean;
  /**
   * The kinds the model's reference pool takes in this mode (#2156).
   *
   * The model declares it, so a mode two models serve differently is drawn
   * differently for each — which no table keyed by mode alone can do.
   */
  referenceKinds: readonly ReferenceKind[];
  /** Rail rows: this node's incoming edges. */
  references: ReferenceRailItem[];
  /** Enter / exit the canvas reference pick. */
  onAddReference: () => void;
  /** Whether the reference pick is running. */
  referencePicking: boolean;
  /** Remove one rail row: cuts its edge. */
  onRemoveReference: (item: ReferenceRailItem) => void;
  /** Insert one reference as an `@` chip in the prompt. */
  onInsertReference: (item: ReferenceRailItem) => void;
  /** Writes bracketed camera commands into the prompt box (on Multi-shot, the open shot). */
  onInsertCameraCommands: (text: string) => void;
  /** The source slots the active mode collects, in display order. */
  slots: readonly VideoSlot[];
  /** What is picked, by slot. */
  slotUrls: VideoSlotUrls;
  /** What to show for each pick, by slot (a poster where the asset cannot paint itself). */
  slotThumbnails: VideoSlotUrls;
  /** The slot whose pick is running, if any. */
  activeSlot?: VideoSlot;
  /** Enter / exit a slot's pick. */
  onPickSlot: (slot: VideoSlot) => void;
  /** Clear a slot. */
  onClearSlot: (slot: VideoSlot) => void;
  /** How many style images the model takes, or undefined for none (inner#828). */
  styleCap: number | undefined;
  /** The node's style images, in pick order. */
  styleImages: readonly string[];
  /** Enter / exit the style pick. */
  onStylePick: () => void;
  /** Whether THIS node's style pick is running. */
  stylePicking: boolean;
  /** Take one style image out. */
  onRemoveStyle: (url: string) => void;
  /**
   * Which execute precondition fails, or null when Generate may proceed.
   *
   * The panel is one of the two consumers of that answer, and it reads it for
   * a narrower question than the submit path does: which refusals grey the
   * button out, and which one puts a spinner in it. Both questions are
   * answered here rather than by a pair of booleans from the container, so
   * "clickable" and "in flight" can never disagree about the same state.
   */
  executeRefusal: ExecuteRefusal | null;
  /** The collaborative prompt editor, injected by the container (TipTap + Yjs). */
  promptSlot: React.ReactNode;
  /**
   * The fewest seconds the total may be set to on Multi-shot: one per shot.
   * Undefined otherwise.
   */
  durationFloor?: number;
  /** The "final from draft" strip, while the node shows a Seedance 2.5 draft (inner#2410). */
  draftFinal?: React.ReactNode;
  /** The params a forced value of the model holds, with what a press says. */
  lockedParams?: Readonly<Record<string, string>>;
  /** The Shots choice the node is on, offered in the params popover; undefined where the model takes no shots in the mode, and no section is drawn. */
  shots: ShotsChoice | undefined;
  /** Pick a Shots choice. */
  onSelectShots: (choice: ShotsChoice) => void;
  /** Close the panel without generating. */
  onExit: () => void;
  /** Opens the shown prompt box full screen (inner#2115); none while the panel shows no box. */
  onOpenPromptFullscreen?: () => void;
  /** Every model served for the node type: the template menu greys out templates it cannot run (inner#977). */
  catalogModels: readonly ModelEntry[];
  /** Applies a template picked from the corner menu. */
  onPickTemplate: (template: GenerationTemplate, style?: string) => void;
  /** Pick a model. */
  onSelectModel: (modelId: string) => void;
  /** Change one parameter. */
  onChangeParams: (partial: object) => void;
  /** How many results the run makes (inner#2037). */
  outputCount: OutputCount;
  /** How many results one request of the model makes, for a model that makes several (inner#2370). */
  outputsPerRun?: number;
  /** Called with the count picked. */
  onChangeOutputCount: (count: OutputCount) => void;
  /**
   * Execute: submit the task (the panel closes on success). The node does NOT
   * enter handling here — the server publishes handling only after it accepts
   * and locks the node, so a rejected submit leaves the node untouched and the
   * failure surfaces as a toast.
   */
  onExecute: () => void;
}

/**
 * The video-node Generate panel: the injected collaborative prompt editor over
 * a footer carrying the model picker, the parameter picker, the credit estimate
 * and the submit button.
 *
 * Its own component rather than a mode of the image panel (user 2026-08-08):
 * the two share no parameters, and what they do share — the model picker, the
 * option groups, the prompt editor — is already shared a level below.
 * Presentational throughout; every piece of node data and every Yjs write is
 * threaded in by the container.
 * @param root0 - Component props.
 * @returns The video Generate panel.
 */
export const VideoGeneratePanel = React.memo(function VideoGeneratePanel({
  models,
  model,
  params,
  creditText,
  creditDetail,
  mode,
  onToggleMode,
  modeOptions,
  promptRequired,
  referenceKinds,
  references,
  onAddReference,
  referencePicking,
  onRemoveReference,
  onInsertReference,
  onInsertCameraCommands,
  slots,
  slotUrls,
  slotThumbnails,
  activeSlot,
  onPickSlot,
  onClearSlot,
  styleCap,
  styleImages,
  onStylePick,
  stylePicking,
  onRemoveStyle,
  executeRefusal,
  promptSlot,
  durationFloor,
  draftFinal,
  lockedParams,
  shots,
  onSelectShots,
  onExit,
  onOpenPromptFullscreen,
  catalogModels,
  onPickTemplate,
  onSelectModel,
  onChangeParams,
  outputCount,
  outputsPerRun,
  onChangeOutputCount,
  onExecute,
}: VideoGeneratePanelProps): React.JSX.Element {
  const t = useTranslation();
  const currentModel = models.find((m) => m.name === model);
  return (
    <div data-canvas-panel='' style={GENERATE_PANEL_WIDTH_STYLE} className='flex flex-col gap-2.5 rounded-overlay border border-border bg-popover p-3 text-popover-foreground shadow-md'>
      <div className='flex items-start justify-between'>
        <VideoGenerateToolbar
          onReference={onAddReference}
          referenceActive={referencePicking}
          slots={slots}
          slotUrls={slotUrls}
          slotThumbnails={slotThumbnails}
          activeSlot={activeSlot}
          onPickSlot={onPickSlot}
          onClearSlot={onClearSlot}
          styleCap={styleCap}
          styleImages={styleImages}
          onStylePick={onStylePick}
          styleActive={stylePicking}
          onRemoveStyle={onRemoveStyle}
        />
        <div className='flex items-center gap-1.5'>
          <TemplateMenu nodeType='video' models={catalogModels} onPick={onPickTemplate} />
          {onOpenPromptFullscreen ? (
            <TextFullscreenButton
              label={t('canvas.textFullscreen.editPrompt')}
              onOpen={onOpenPromptFullscreen}
              testId='prompt-fullscreen-button'
            />
          ) : null}
          <Button
            type='button'
            variant={null}
            size={null}
            data-testid='generate-video-exit'
            aria-label={t('canvas.generatePanel.exit')}
            onClick={onExit}
            className='flex h-6 w-6 items-center justify-center rounded-overlay text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
          >
            <X className='h-3.5 w-3.5' aria-hidden='true' />
          </Button>
        </div>
      </div>

      {draftFinal}

      <ReferenceRail
        references={references}
        onRemove={onRemoveReference}
        onInsert={onInsertReference}
        // Reference-to-video is the only mode that reads the pool — the other
        // five take their sources from slots or take none (#1903, landed with
        // #1927). So the reference material rows go dark in five of six. Their
        // ✕ stays live throughout (#1952): a row this mode cannot use is
        // exactly a row the user may want to clear, and it is reversible — a
        // reference deleted by mistake can be connected again. A text row is
        // prompt material, so this question leaves it alone — the one below is
        // the one that reaches it, and in talking head (the only mode whose
        // model sends no prompt) it dims there too (#1966).
        referenceKinds={referenceKinds}
        modelTakesPrompt={promptRequired}
      />

      {promptSlot}

      <div className='flex items-center gap-1.5'>
        <ModeToggle
          value={mode}
          options={modeOptions}
          onChange={onToggleMode}
          triggerTestId='generate-video-mode-trigger'
        />
        <ModelPicker models={models} value={model} onChange={onSelectModel} />
        {currentModel && (videoParamsPickerHasOptions(currentModel, mode) || shots !== undefined) ? (
          <VideoParamsPicker
            model={currentModel}
            mode={mode}
            params={params}
            onChange={onChangeParams}
            durationFloor={durationFloor}
            shots={shots}
            onSelectShots={onSelectShots}
            locked={lockedParams}
          />
        ) : null}
        {currentModel?.camera_commands && currentModel.camera_commands.length > 0 ? (
          <CameraCommandPicker commands={currentModel.camera_commands} onInsert={onInsertCameraCommands} />
        ) : null}
        <OutputCountControl value={outputCount} perRun={outputsPerRun} onChange={onChangeOutputCount} />

        <div className='ml-auto flex items-center gap-1.5'>
          {creditText !== undefined && <CreditLine text={creditText} detail={creditDetail} testId='generate-video-credit' />}
          <Button
            type='button'
            variant={null}
            size={null}
            data-testid='generate-video-execute'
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
