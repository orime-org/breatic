// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The understand panel (inner#2234): opened from an image, video or audio
 * node's menu, it holds the prompt the reading is asked with, a row of common
 * prompts to start from, and a Run that builds the answer's text node to the
 * right.
 *
 * It shares the one host and lifecycle every node-anchored panel has, as the
 * transcribe panel does.
 */

import * as React from 'react';

import { ScrollArea } from '@web/components/ui/scroll-area';
import { Textarea } from '@web/components/ui/textarea';
import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import { ownKeyCredit, useKeyPlan } from '@web/features/byok/byok-query';
import { useTranslation } from '@web/i18n/use-translation';
import { useAutosizeTextarea } from '@web/lib/use-autosize-textarea';
import { CanvasPanel } from '@web/spaces/canvas/_shared/CanvasPanel';
import { NodePanelMount } from '@web/spaces/canvas/_shared/NodePanelMount';
import { PanelRunFooter } from '@web/spaces/canvas/_shared/PanelRunFooter';
import { useCanvasContext, useCanvasSession } from '@web/spaces/canvas/canvas-context';
import { ParamOptionGroup } from '@web/spaces/canvas/generate/ParamOptionGroup';
import type { UnderstandableKind } from '@web/spaces/canvas/node-understand';
import { useUnderstanding } from '@web/spaces/canvas/start-understand-run';
import { useEscapeOnPanel } from '@web/spaces/canvas/use-escape-in-space';
import { useUnderstandPreference } from '@web/stores/understand-preference';

/** The common prompts of each kind, in the order they show; the first is the default. */
const PRESETS = {
  image: ['describe', 'prompt', 'composition', 'text'],
  video: ['describe', 'shots', 'camera', 'motion', 'prompt'],
  audio: ['describe', 'summary', 'music'],
} as const satisfies Readonly<Record<UnderstandableKind, readonly string[]>>;

/** How each kind's presets fill their rows, so that none is left alone on one. */
const PRESET_ROWS = {
  image: { columns: 4 },
  video: { threes: true },
  audio: {},
} as const satisfies Readonly<Record<UnderstandableKind, Partial<React.ComponentProps<typeof ParamOptionGroup>>>>;

export interface UnderstandPanelContainerProps {
  nodes: readonly CanvasNodeView[];
  /** Read this node with this prompt. */
  onRun: (nodeId: string, prompt: string) => void;
}

/**
 * The open understand panel, or nothing while another panel or none is open.
 * @param root0 - Component props.
 * @param root0.nodes - The canvas's node views.
 * @param root0.onRun - Read a node.
 * @returns The panel hung under its node, or null.
 */
export function UnderstandPanelContainer({
  nodes,
  onRun,
}: UnderstandPanelContainerProps): React.JSX.Element | null {
  const panelKind = useCanvasSession((s) => s.panelKind);
  const host = useCanvasSession((s) => s.panelHostId);
  if (panelKind !== 'understand' || host === null) return null;
  const kind = nodes.find((n) => n.id === host)?.type;
  if (kind !== 'image' && kind !== 'video' && kind !== 'audio') return null;
  return <OpenUnderstandPanel nodeId={host} kind={kind} onRun={onRun} />;
}

interface OpenUnderstandPanelProps {
  nodeId: string;
  kind: UnderstandableKind;
  onRun: UnderstandPanelContainerProps['onRun'];
}

/**
 * The panel while it is open on one node.
 * @param root0 - Component props.
 * @param root0.nodeId - The node being read.
 * @param root0.kind - What it holds.
 * @param root0.onRun - Read it.
 * @returns The mounted panel.
 */
function OpenUnderstandPanel({ nodeId, kind, onRun }: OpenUnderstandPanelProps): React.JSX.Element {
  const t = useTranslation();
  const { spaceId, projectId } = useCanvasContext();
  // A reading runs on the payer's OpenRouter key when they saved one, and then takes no credits (inner#1953).
  const plan = useKeyPlan(projectId === '' ? undefined : projectId).data;
  const onKey = plan?.llm.usesAccountKey === true ? ownKeyCredit(plan.payer, t) : undefined;
  const closeActivePanel = useCanvasSession((s) => s.closeActivePanel);
  const held = useUnderstandPreference((s) => s.prompts[kind]);
  const setPrompt = useUnderstandPreference((s) => s.setPrompt);
  // A press still waiting holds Run (inner#1490); it outlives the panel it
  // was made in, so reopening the panel shows it too.
  const running = useUnderstanding(spaceId, nodeId);

  const presets = PRESETS[kind].map((id) => ({
    value: id,
    label: t(`canvas.understand.preset.${kind}.${id}.label`),
    prompt: t(`canvas.understand.preset.${kind}.${id}.prompt`),
  }));
  const fallback = t(`canvas.understand.preset.${kind}.describe.prompt`);
  const text = held ?? fallback;

  const field = React.useRef<HTMLTextAreaElement>(null);
  useAutosizeTextarea(field, text);
  const pickPreset = React.useCallback(
    (id: string | number): void => {
      const prompt = t(`canvas.understand.preset.${kind}.${id}.prompt`);
      field.current?.focus();
      field.current?.select();
      // Typed in by the browser, so its own undo brings back what the user wrote.
      // The command is deprecated with no replacement that keeps the undo stack.
      const typed = typeof document.execCommand === 'function' && document.execCommand('insertText', false, prompt);
      if (!typed) setPrompt(kind, prompt);
    },
    [t, kind, setPrompt],
  );
  const onType = React.useCallback(
    (event: React.ChangeEvent<HTMLTextAreaElement>): void => setPrompt(kind, event.target.value),
    [setPrompt, kind],
  );
  // What goes out is what the box shows: its text, or the hint while it is blank.
  const asked = text.trim() === '' ? fallback : text;
  const onRunPress = React.useCallback((): void => onRun(nodeId, asked), [onRun, nodeId, asked]);

  useEscapeOnPanel(true, closeActivePanel);

  return (
    <NodePanelMount nodeId={nodeId}>
      <CanvasPanel
        title={
          <span data-testid='understand-panel-title' className='text-sm font-semibold'>
            {t('canvas.understand.title')}
          </span>
        }
        closeLabel={t('canvas.miniTool.panel.close')}
        closeTestId='understand-panel-close'
        onClose={closeActivePanel}
        testId='understand-panel'
      >
        <div className='flex flex-col gap-2.5 px-3 pb-2.5'>
          <ParamOptionGroup
            label=''
            options={presets}
            value={presets.find((one) => one.prompt === text)?.value}
            onSelect={pickPreset}
            testIdPrefix='understand-preset'
            {...PRESET_ROWS[kind]}
          />
          {/* The frame is the scroller's, so it stays still while the words scroll. */}
          <ScrollArea
            scrollbars='vertical'
            className='rounded-chrome border border-border transition-colors focus-within:border-active-border'
            // Eight 18px lines and the box's own 8px above and below.
            viewportClassName='max-h-40'
          >
            <Textarea
              ref={field}
              rows={1}
              autoComplete='off'
              data-testid='understand-prompt'
              value={text}
              placeholder={fallback}
              onChange={onType}
              className='resize-none overflow-hidden rounded-none border-0 text-sm focus-visible:border-0'
            />
          </ScrollArea>
        </div>
        <PanelRunFooter
          creditText={onKey?.text ?? t('canvas.miniTool.panel.usage')}
          creditDetail={onKey?.detail}
          runLabel={t('canvas.miniTool.panel.run')}
          disabled={false}
          loading={running}
          onRun={onRunPress}
          creditTestId='understand-credit'
          runTestId='understand-run'
        />
      </CanvasPanel>
    </NodePanelMount>
  );
}
