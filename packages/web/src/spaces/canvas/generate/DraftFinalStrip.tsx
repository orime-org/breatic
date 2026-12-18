// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The "final from draft" strip at the top of a video node's generation panel (inner#2410, inner#2425): while the node
 * shows a draft, it offers the resolutions of the final model the draft names, priced from the params that final takes
 * from the draft, and sends it with one press. An expired draft says so and takes no press.
 */

import * as React from 'react';
import { finalParamsOf, type DraftInfo, type ModelEntry } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { readCanvasGraph } from '@web/data/yjs/canvas-space';
import { validDraft } from '@web/data/yjs/node-view';
import { useTranslation } from '@web/i18n/use-translation';
import { CreditLine } from '@web/spaces/canvas/_shared/CreditLine';
import { draftDaysLeft } from '@web/spaces/canvas/draft-days';
import { buildOverwriteTaskPayload } from '@web/spaces/canvas/generate/overwrite-task-payload';
import { optionLabel } from '@web/spaces/canvas/generate/model-controls';
import { ParamOptionGroup, type ParamOption } from '@web/spaces/canvas/generate/ParamOptionGroup';
import { submitGeneration, useGenerating } from '@web/spaces/canvas/generate/submit-generation';
import { useRunCheck } from '@web/spaces/canvas/generate/use-credit-estimate';

/** Stands in for the model name in the note's message, so the name can be drawn on its own. */
const MODEL_MARK = '\u2063';

/** Props of {@link DraftFinalStrip}. */
interface DraftFinalStripProps {
  projectId: string;
  spaceId: string;
  nodeId: string;
  /** The draft the node shows. */
  draft: DraftInfo;
  /** The final model, as the catalog serves it. */
  finalModel: ModelEntry;
  /** How many days after it finished a draft can be finished. */
  validDays: number;
  /** The catalog's credit multiplier, which the estimate converts by. */
  creditMultiplier: number;
  /** Whether a press may send: the node's lock and the Space's size, as for Execute; it says why when not. */
  mayRun: () => boolean;
}

/**
 * The strip.
 * @param root0 - Props.
 * @param root0.projectId - The Project.
 * @param root0.spaceId - The canvas Space.
 * @param root0.nodeId - The node showing the draft.
 * @param root0.draft - The draft it shows.
 * @param root0.finalModel - The final model.
 * @param root0.validDays - How many days a draft can be finished.
 * @param root0.creditMultiplier - The catalog's credit multiplier.
 * @param root0.mayRun - Whether a press may send.
 * @returns The strip.
 */
export const DraftFinalStrip = React.memo(function DraftFinalStrip({
  projectId, spaceId, nodeId, draft, finalModel, validDays, creditMultiplier, mayRun,
}: DraftFinalStripProps): React.JSX.Element {
  const t = useTranslation();
  const spec = finalModel.params.resolution;
  const [resolution, setResolution] = React.useState(() => String(spec?.default ?? ''));
  const options = React.useMemo<ParamOption[]>(
    () => (spec?.values ?? []).map((value) => ({ value: String(value), label: optionLabel(spec ?? {}, String(value)) })),
    [spec],
  );
  const onSelect = React.useCallback((value: string | number) => setResolution(String(value)), []);
  const expired = draftDaysLeft(draft, validDays, Date.now()) === 0;
  // The params the server admits the final on, so the estimate matches the hold (inner#2425).
  const estimateInput = React.useMemo(
    () => ({ params: { resolution, ...finalParamsOf(draft, (param) => param in finalModel.params) }, prompt: '' }),
    [resolution, finalModel, draft],
  );
  const { creditText, creditDetail } = useRunCheck(finalModel, estimateInput, creditMultiplier, projectId);
  const running = useGenerating(spaceId, nodeId);
  // The final model's name stands out in the sentence: the message is formatted around a marker and split there.
  const [noteBefore, noteAfter = ''] = t('canvas.generatePanel.draftFinal.note', { model: MODEL_MARK }).split(MODEL_MARK);

  const onFinal = React.useCallback((): void => {
    if (!mayRun()) return;
    submitGeneration({
      spaceId,
      nodeId,
      panelKind: 'generateVideo',
      // A final sends no relaxed moderation; the server judges it by its draft's.
      keyPlan: undefined,
      // The draft the node shows at the press, read live: a collaborator may have picked another result since.
      buildPayload: () => {
        const shown = validDraft((readCanvasGraph(projectId, spaceId).nodes.find((n) => n.id === nodeId)?.data as { draft?: unknown } | undefined)?.draft) ?? draft;
        const envelope = buildOverwriteTaskPayload({
          taskType: 'video', nodeId, projectId, spaceId, model: finalModel.name, params: {}, generation: { mode: 'final', declared: finalModel.params },
        });
        // The draft is named, never its reference: the server and the worker read that from the draft's task.
        return { ...envelope, params: { draft_of: { taskId: shown.taskId, resultIndex: shown.resultIndex }, resolution } };
      },
    });
  }, [projectId, spaceId, nodeId, draft, finalModel, resolution, mayRun]);

  if (expired) {
    return (
      <div data-testid='draft-final-strip' className='flex items-center justify-between gap-3 rounded-chrome border border-border bg-card px-3 py-2.5'>
        <span data-testid='draft-final-expired' className='text-sm text-muted-foreground'>{t('canvas.generatePanel.draftFinal.expired')}</span>
        <Button type='button' size='sm' disabled data-testid='draft-final-execute'>{t('canvas.generatePanel.draftFinal.execute')}</Button>
      </div>
    );
  }
  return (
    <div data-testid='draft-final-strip' className='rounded-chrome border border-border bg-card px-3 py-2.5'>
      <div className='flex items-center justify-between gap-3'>
        <div className='flex min-w-0 items-center gap-2'>
          <span className='shrink-0 text-sm font-medium'>{t('canvas.generatePanel.draftFinal.title')}</span>
          {/* A final with one resolution (Kling 4.5's 1080p) states it; there is nothing to pick. */}
          {options.length === 1 ? (
            <span data-testid='draft-final-resolution-fixed' className='shrink-0 text-xs text-muted-foreground'>· {options[0]!.label}</span>
          ) : (
            <div data-testid='draft-final-resolution'>
              <ParamOptionGroup label='' options={options} value={resolution} onSelect={onSelect} testIdPrefix='draft-final-resolution-option' />
            </div>
          )}
        </div>
        <div className='flex shrink-0 items-center gap-2'>
          {creditText !== undefined && <CreditLine text={creditText} detail={creditDetail} testId='draft-final-credit' />}
          <Button type='button' size='sm' data-testid='draft-final-execute' loading={running} onClick={onFinal}>
            {t('canvas.generatePanel.draftFinal.execute')}
          </Button>
        </div>
      </div>
      <p data-testid='draft-final-note' className='mt-1.5 text-xs text-muted-foreground'>
        {noteBefore}<span className='font-medium text-foreground'>{finalModel.display_name ?? finalModel.name}</span>{noteAfter}
      </p>
    </div>
  );
});
