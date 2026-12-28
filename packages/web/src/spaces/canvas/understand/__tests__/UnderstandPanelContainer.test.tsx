// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The understand panel (inner#2234): the prompt this reading is asked with,
 * common ones to start from, a text the page keeps per kind of media, and a
 * Run that hands over exactly what the box shows.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactFlow } from '@xyflow/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { INTERFACE_LOCALE_CODES, setLocale, t } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import type { KeyPlan } from '@web/data/api/byok';
import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import { CanvasContext } from '@web/spaces/canvas/canvas-context';
import { readingIntent } from '@web/spaces/canvas/start-understand-run';
import { UnderstandPanelContainer } from '@web/spaces/canvas/understand/UnderstandPanelContainer';
import { canvasSessions } from '@web/stores/canvas-session';
import { runOnce } from '@web/stores/task-actions-in-flight';
import { useUnderstandPreference } from '@web/stores/understand-preference';

const keyPlan = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('@web/data/api/byok', async (importOriginal) => {
  const real = await importOriginal<typeof import('@web/data/api/byok')>();
  return { ...real, byokApi: { ...real.byokApi, keyPlan: async () => keyPlan.current ?? { payer: 'self', llm: { usesAccountKey: false }, relaxedModeration: false, inMainlandChina: false, models: {}, upstreamNames: {} } } };
});

const KINDS = ['image', 'video', 'audio'] as const;
const PRESETS = {
  image: ['describe', 'prompt', 'composition', 'text'],
  video: ['describe', 'shots', 'camera', 'motion', 'prompt'],
  audio: ['describe', 'summary', 'music'],
} as const;

const NODES = [...KINDS, 'text'].map(
  (type) => ({ id: type, type, position: { x: 0, y: 0 }, data: { handling: false } }) as unknown as CanvasNodeView,
);

/**
 * The tree under test.
 * @param onRun - The run handler.
 * @returns The element.
 */
function tree(onRun: (nodeId: string, prompt: string) => void = vi.fn()): React.JSX.Element {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TooltipProvider>
        {/* Escape is the space region's, as on the real page. */}
        <div data-region='space'>
          <CanvasContext.Provider value={{ projectId: 'project', spaceId: '', readOnly: false, myRole: 'owner', caretProvider: null }}>
            <ReactFlow nodes={NODES.map((n) => ({ id: n.id, position: n.position, data: {} }))} edges={[]}>
              <UnderstandPanelContainer nodes={NODES} onRun={onRun} />
            </ReactFlow>
          </CanvasContext.Provider>
        </div>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

/**
 * Open the panel on a node.
 * @param nodeId - The node, named after its kind here.
 */
function open(nodeId: string): void {
  canvasSessions.of('').getState().openUnderstandPanel(nodeId);
}

/**
 * The prompt box.
 * @returns The textarea.
 */
function box(): HTMLTextAreaElement {
  return screen.getByTestId<HTMLTextAreaElement>('understand-prompt');
}

/**
 * The default prompt of a kind in the current language.
 * @param kind - The kind of media.
 * @returns The prompt.
 */
function defaultPrompt(kind: string): string {
  return t(`canvas.understand.preset.${kind}.describe.prompt`);
}

beforeEach(() => {
  setLocale('en');
  keyPlan.current = undefined;
  useUnderstandPreference.setState({ prompts: {} });
  canvasSessions.of('').getState().closeActivePanel();
  open('image');
});
afterEach(() => {
  setLocale('en');
  Reflect.deleteProperty(document, 'execCommand');
});

describe('UnderstandPanelContainer', () => {
  it.each(KINDS)('opens on %s with its default prompt filled in and its first preset chosen', (kind) => {
    open(kind);
    render(tree());
    expect(screen.getByTestId('understand-panel-title')).toHaveTextContent('Understand');
    expect(box()).toHaveValue(defaultPrompt(kind));
    const shown = screen.getAllByTestId(/^understand-preset-/);
    expect(shown.map((one) => one.dataset.testid)).toEqual(PRESETS[kind].map((id) => `understand-preset-${id}`));
    expect(shown.map((one) => one.getAttribute('aria-current'))).toEqual(shown.map((_, at) => String(at === 0)));
    expect(screen.getByTestId('understand-credit')).toHaveTextContent('Billed by usage');
  });

  it('says whose key runs it when the payer\'s own key does', async () => {
    keyPlan.current = { payer: 'self', payerUserId: null, llm: { usesAccountKey: true }, relaxedModeration: false, inMainlandChina: false, models: {}, upstreamNames: {} } satisfies KeyPlan;
    render(tree());
    expect(await screen.findByText('Your key')).toBeInTheDocument();
  });

  it('runs the default prompt unchanged', () => {
    const onRun = vi.fn();
    render(tree(onRun));
    fireEvent.click(screen.getByTestId('understand-run'));
    expect(onRun).toHaveBeenCalledExactlyOnceWith('image', defaultPrompt('image'));
  });

  it('runs what the user wrote, exactly as it stands in the box', () => {
    const onRun = vi.fn();
    render(tree(onRun));
    fireEvent.change(box(), { target: { value: ' Which brands\nare visible? ' } });
    expect(screen.getAllByTestId(/^understand-preset-/).every((one) => one.getAttribute('aria-current') === 'false')).toBe(true);
    fireEvent.click(screen.getByTestId('understand-run'));
    expect(onRun).toHaveBeenCalledExactlyOnceWith('image', ' Which brands\nare visible? ');
  });

  it.each(['', '  \n '])('runs the default prompt shown as the hint when the box holds %j', (blank) => {
    const onRun = vi.fn();
    render(tree(onRun));
    fireEvent.change(box(), { target: { value: blank } });
    expect(box()).toHaveValue(blank);
    expect(box()).toHaveAttribute('placeholder', defaultPrompt('image'));
    fireEvent.click(screen.getByTestId('understand-run'));
    expect(onRun).toHaveBeenCalledExactlyOnceWith('image', defaultPrompt('image'));
  });

  it('writes a preset over the whole text through the browser, whose undo brings it back', () => {
    const typed: { command: string; text: string | undefined; from: number; to: number }[] = [];
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: (command: string, _ui: boolean, text?: string): boolean => {
        const field = document.activeElement as HTMLTextAreaElement;
        typed.push({ command, text, from: field.selectionStart, to: field.selectionEnd });
        fireEvent.change(field, { target: { value: text } });
        return true;
      },
    });
    render(tree());
    fireEvent.change(box(), { target: { value: 'my own words' } });
    fireEvent.click(screen.getByTestId('understand-preset-text'));
    const text = t('canvas.understand.preset.image.text.prompt');
    expect(typed).toEqual([{ command: 'insertText', text, from: 0, to: 'my own words'.length }]);
    expect(box()).toHaveValue(text);
    expect(screen.getByTestId('understand-preset-text')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('understand-preset-describe')).toHaveAttribute('aria-current', 'false');
  });

  it.each([
    ['refuses the command', (): boolean => false],
    ['has no such command', undefined],
  ])('still writes a preset in a browser that %s', (_name, execCommand) => {
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });
    render(tree());
    fireEvent.click(screen.getByTestId('understand-preset-prompt'));
    expect(box()).toHaveValue(t('canvas.understand.preset.image.prompt.prompt'));
  });

  it('keeps the text of each kind apart, across closing the panel', () => {
    render(tree());
    fireEvent.change(box(), { target: { value: 'for pictures' } });
    act(() => open('video'));
    expect(box()).toHaveValue(defaultPrompt('video'));
    fireEvent.change(box(), { target: { value: '' } });
    act(() => canvasSessions.of('').getState().closeActivePanel());
    expect(screen.queryByTestId('understand-panel')).toBeNull();
    act(() => open('image'));
    expect(box()).toHaveValue('for pictures');
    act(() => open('video'));
    expect(box()).toHaveValue('');
  });

  it('follows the interface language until the user writes', () => {
    render(tree());
    act(() => setLocale('de'));
    expect(box()).toHaveValue(defaultPrompt('image'));
    expect(box().value).toContain('Beschreibe');
    fireEvent.change(box(), { target: { value: 'mein Text' } });
    act(() => setLocale('fr'));
    expect(box()).toHaveValue('mein Text');
    expect(box()).toHaveAttribute('placeholder', defaultPrompt('image'));
  });

  it('holds Run while a press on this node still waits', () => {
    let release: (() => void) | undefined;
    void runOnce(readingIntent('understand', '', 'image'), {
      scope: 'understand',
      prepare: () =>
        new Promise<null>((resolve) => {
          release = () => resolve(null);
        }),
      send: vi.fn(),
    });
    const onRun = vi.fn();
    render(tree(onRun));
    const run = screen.getByTestId('understand-run');
    expect(run).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(run);
    expect(onRun).not.toHaveBeenCalled();
    act(() => release?.());
  });

  it('closes on Escape and on its close button', () => {
    render(tree());
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(canvasSessions.of('').getState().panelKind).toBeNull();
    act(() => open('image'));
    fireEvent.click(screen.getByTestId('understand-panel-close'));
    expect(canvasSessions.of('').getState().panelKind).toBeNull();
  });

  it.each(['text', 'gone'])('shows nothing on %s, which holds no media', (nodeId) => {
    open(nodeId);
    render(tree());
    expect(screen.queryByTestId('understand-panel')).toBeNull();
  });

  it('sets the prompt in the size of the other prompt boxes, never lower than the shared floor', () => {
    render(tree());
    expect(box()).toHaveClass('text-sm', 'min-h-[60px]');
    // Eight 18px lines and the box's own padding.
    expect(box().closest('[data-radix-scroll-area-viewport]')).toHaveClass('max-h-40');
  });

  it.each([
    { locale: 'zh-CN', grid: 'grid-cols-4' },
    { locale: 'ja', grid: 'grid-cols-2' },
    { locale: 'en', grid: 'grid-cols-2' },
  ])('sets the image presets four to a row or two and two in $locale', ({ locale, grid }) => {
    setLocale(locale);
    render(tree());
    expect(screen.getByTestId('understand-preset-describe').parentElement).toHaveClass('grid', grid);
  });

  it('puts at most three of the video presets on a row', () => {
    open('video');
    render(tree());
    for (const one of screen.getAllByTestId(/^understand-preset-/)) expect(one).toHaveClass('basis-[26%]', 'min-w-fit');
  });

  it('shows nothing while another panel holds the node', () => {
    canvasSessions.of('').getState().openTranscribePanel('video');
    render(tree());
    expect(screen.queryByTestId('understand-panel')).toBeNull();
  });
});

// U8: a preset is told apart by its prompt, so no two of a kind may read alike.
describe('the presets in every language', () => {
  it.each(INTERFACE_LOCALE_CODES)('reads each label and prompt in %s', (locale) => {
    setLocale(locale);
    for (const kind of KINDS) {
      const texts = PRESETS[kind].map((id) => (['label', 'prompt'] as const).map((part) => t(`canvas.understand.preset.${kind}.${id}.${part}`)));
      for (const text of texts.flat()) expect(text).not.toMatch(/canvas\.understand|^$/);
      expect(new Set(texts.map(([label]) => label)).size).toBe(texts.length);
      expect(new Set(texts.map(([, prompt]) => prompt)).size).toBe(texts.length);
    }
  });
});
