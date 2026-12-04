// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The style list a prompt's style thumbnail opens, in the panel and in full
 * screen (inner#2196 design 4.2, acceptance 2, 3, 13, 14, 19, 22): the same
 * style choices the template menu shows, under a remove item, the current
 * style marked; picking one changes the style, the remove item takes it off;
 * focus then goes to the new thumbnail, or after a removal to the template
 * button in the panel and to the full-screen dialog in full screen. A locked
 * node's thumbnail opens nothing.
 */

import type { Editor } from '@tiptap/core';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactFlow } from '@xyflow/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import * as Y from 'yjs';

import { mergeLocaleMessages, setLocaleMessages, t, templateStyleKey, type ModelCatalog, type ModelEntry } from '@breatic/shared';
import en from '@locales/en.json';
import stylesEn from '@locales/template-styles/en.json';

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));
// The panel's own tooltips are not this file's concern (GeneratePanelContainer.test does the same).
vi.mock('@web/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children?: ReactNode }) => children,
  TooltipTrigger: ({ children }: { children?: ReactNode }) => children,
  TooltipContent: () => null,
  TooltipProvider: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock('@web/data/yjs/use-socket', () => ({
  useSocket: vi.fn(() => ({ provider: null, synced: false, status: 'connecting', authFailedReason: null })),
}));
vi.mock('@web/spaces/canvas/generate/template-style-messages', () => ({ ensureTemplateStyleMessages: vi.fn(() => Promise.resolve(true)) }));
vi.mock('@web/spaces/canvas/node-gate-toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/spaces/canvas/node-gate-toast')>()),
  warnNodeGate: vi.fn(),
}));

import { modelsApi } from '@web/data/api';
import { warnNodeGate } from '@web/spaces/canvas/node-gate-toast';
import { addNode, getPromptFragment, setNodeLocked } from '@web/data/yjs/canvas-space';
import { _resetForTests } from '@web/data/yjs/manager';
import { KEEPS_DIALOG_OPEN } from '@web/lib/keeps-dialog-open';
import { CanvasContext, type CanvasContextValue } from '@web/spaces/canvas/canvas-context';
import { GeneratePanelContainer } from '@web/spaces/canvas/generate/GeneratePanelContainer';
import { canvasSessions } from '@web/stores/canvas-session';

const STILL_IDENTITY = { template: 'film-style-still', set: 'film-styles', style: 'impasto-oil', part: 'still' };

/**
 * The attribute a still style paragraph carries: its identity and the words it was written with.
 * @param style - The style.
 * @returns The attribute.
 */
function stillRecord(style: string): Record<string, string> {
  return { ...STILL_IDENTITY, style, words: stillWords(style) };
}

const T2I_MODEL: ModelEntry = {
  name: 'nano-banana',
  display_name: 'Nano Banana',
  modality: 'image',
  mode: 't2i',
  description: '',
  guide: '',
  tier: 'recommended',
  generation_time: 10,
  takes_prompt: true,
  params: { aspect_ratio: { description: '', values: ['1:1', '16:9'], default: '1:1' } },
  availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: false, envVar: 'WAVESPEED_API_KEY' }] },
  pricing_rules: undefined,
};

const CATALOG: ModelCatalog = { image: [T2I_MODEL], video: [], audio: [], tts: [], three_d: [], total: 1, credit_multiplier: 1 };

const CANVAS: CanvasContextValue = { projectId: 'p', spaceId: 's', readOnly: false, myRole: 'editor', caretProvider: null };

/**
 * The words of one part of one style, in the current locale.
 * @param style - The style.
 * @returns The still words.
 */
function stillWords(style: string): string {
  return t(templateStyleKey('film-styles', style, 'still'));
}

/** The impact accent a fight template writes, with its words. */
function accentRecord(): Record<string, string> {
  return { template: 'impact-frame-hit', set: 'impact-accents', style: 'white-flash', part: 'accent', words: t(templateStyleKey('impact-accents', 'white-flash', 'accent')) };
}

/**
 * Seeds the panel's image node with a film style, or an impact accent, in its t2i prompt.
 * @param locked - Whether the node is locked.
 * @param record - The style paragraph's attribute.
 */
function seedStyledNode(locked = false, record: Record<string, string> = stillRecord('impasto-oil')): void {
  addNode('p', 's', {
    id: 'target',
    type: 'image',
    position: { x: 0, y: 0 },
    data: { name: 'Still', createdAt: 1000, createdBy: 'u1', locked, attachments: [], mode: 't2i', model: 'nano-banana' },
  } as Parameters<typeof addNode>[2]);
  const fragment = getPromptFragment('p', 's', 'target', 't2i') as Y.XmlFragment;
  const words = new Y.XmlElement('paragraph');
  words.insert(0, [new Y.XmlText('Redraw the subject.')]);
  const style = new Y.XmlElement('paragraph');
  style.insert(0, [new Y.XmlText(record.words ?? '')]);
  style.setAttribute('templateStyle', record as unknown as string);
  fragment.insert(0, [words, style]);
}

/**
 * Each stored paragraph of the node's t2i prompt with its style attribute.
 * @returns One entry per paragraph.
 */
function stored(): Array<{ text: string; templateStyle: unknown }> {
  const fragment = getPromptFragment('p', 's', 'target', 't2i') as Y.XmlFragment;
  return fragment.toArray().map((block) => {
    const element = block as Y.XmlElement;
    const text = element.toArray().map((child) => (child instanceof Y.XmlText ? child.toString() : '')).join('');
    const templateStyle: unknown = element.getAttribute('templateStyle');
    return { text, templateStyle: templateStyle ?? null };
  });
}

/**
 * Mounts the panel on the seeded node and opens it.
 * @param locked - Whether the node is locked.
 */
async function openPanel(locked = false): Promise<void> {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ReactFlow nodes={[{ id: 'target', position: { x: 0, y: 0 }, data: {} }]} edges={[]}>
        <CanvasContext.Provider value={CANVAS}>
          <GeneratePanelContainer
            projectId='p'
            spaceId='s'
            nodes={[{ id: 'target', type: 'image', data: { handling: false, mode: 't2i', model: 'nano-banana', locked } }]}
            edges={[]}
            getLastWriteWasLocal={() => true}
            placeTemplate={() => ({ nodeIds: [], rects: [] })}
          />
        </CanvasContext.Provider>
      </ReactFlow>
    </QueryClientProvider>,
  );
  act(() => {
    canvasSessions.of('s').getState().openGeneratePanel('target', 'image');
  });
  const editor = await screen.findByTestId('generate-prompt-editor');
  // The seeded prompt is on screen before any case looks for its thumbnail.
  await waitFor(() => expect(editor.textContent).toContain('Redraw the subject.'));
}

/**
 * The style thumbnail, inside the given element.
 * @param where - Where to look.
 * @returns It, once it is there.
 */
async function thumbIn(where: ParentNode = document): Promise<HTMLElement> {
  return waitFor(() => {
    const found = [...where.querySelectorAll<HTMLElement>('[data-style-thumb]')];
    expect(found).toHaveLength(1);
    return found[0] as HTMLElement;
  });
}

/**
 * Presses a thumbnail with the mouse.
 * @param thumb - The thumbnail.
 */
function pressThumb(thumb: HTMLElement): void {
  // Radix opens its menu on the pointer press; jsdom's mouse events carry no window, which the canvas's pan handling reads.
  fireEvent.pointerDown(thumb, { button: 0, ctrlKey: false, pointerType: 'mouse' });
  fireEvent.pointerUp(thumb, { button: 0, pointerType: 'mouse' });
  fireEvent.click(thumb, { button: 0 });
}

/**
 * Opens the style list from the thumbnail.
 * @param where - Where the thumbnail is.
 * @returns The list.
 */
async function openList(where: ParentNode = document): Promise<HTMLElement> {
  pressThumb(await thumbIn(where));
  return screen.findByRole('menu');
}

beforeEach(() => {
  _resetForTests();
  canvasSessions.of('s').setState({ panelHostId: null, panelKind: null, pickSession: null });
  mergeLocaleMessages('en', stylesEn as Record<string, unknown>);
  vi.spyOn(modelsApi, 'list').mockResolvedValue(CATALOG);
});

afterEach(() => {
  vi.restoreAllMocks();
  setLocaleMessages('en', en as Record<string, unknown>);
});

describe('the style list a thumbnail opens', () => {
  it('names the remove item after the set, so an impact accent is not called an art style (inner#2274)', async () => {
    seedStyledNode(false, accentRecord());
    await openPanel();
    const list = await openList();
    const remove = within(list).getAllByRole('menuitem')[0];
    expect(remove).toHaveTextContent(t('canvas.template.styleRemove.impact-accents'));
    expect(remove).not.toHaveTextContent(t('canvas.template.styleRemove.film-styles'));
  });

  it('lists the set\'s styles under a remove item, the current style marked', async () => {
    seedStyledNode();
    await openPanel();
    const list = await openList();
    const items = within(list).getAllByRole('menuitem');
    expect(items[0]).toHaveTextContent(t('canvas.template.styleRemove.film-styles'));
    expect(t('canvas.template.styleRemove.film-styles')).not.toBe('canvas.template.styleRemove.film-styles');
    expect(within(list).getByTestId('generate-template-style-impasto-oil')).toHaveClass('bg-accent-strong');
    expect(within(list).getByTestId('generate-template-style-expressionist-woodcut')).not.toHaveClass('bg-accent-strong');
    expect(within(list).getByTestId('generate-template-style-expressionist-woodcut').querySelector('img')?.getAttribute('src')).toBe(
      '/template-styles/film-styles/expressionist-woodcut.webp',
    );
  });

  it('opens nothing on a locked node, and says once that it is locked', async () => {
    seedStyledNode(true);
    await openPanel(true);
    vi.mocked(warnNodeGate).mockClear();
    pressThumb(await thumbIn());
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(vi.mocked(warnNodeGate)).toHaveBeenCalledTimes(1);
  });
});

describe('picking from the style list in the panel', () => {
  it('changes the style and puts focus on the new thumbnail', async () => {
    seedStyledNode();
    await openPanel();
    const list = await openList();
    fireEvent.click(within(list).getByTestId('generate-template-style-expressionist-woodcut'));
    await waitFor(() =>
      expect(stored()).toEqual([
        { text: 'Redraw the subject.', templateStyle: null },
        { text: stillWords('expressionist-woodcut'), templateStyle: stillRecord('expressionist-woodcut') },
      ]),
    );
    await waitFor(() => {
      const active = document.activeElement as HTMLElement | null;
      expect(active?.matches('[data-style-thumb]')).toBe(true);
      expect(active?.querySelector('img')?.getAttribute('src')).toBe('/template-styles/film-styles/expressionist-woodcut.webp');
    });
  });

  it('keeps focus on the thumbnail when a change writes nothing, and typing in the style paragraph afterwards stays in the text', async () => {
    seedStyledNode();
    await openPanel();
    const list = await openList();
    // The node is locked once the list is open, so the change is refused with the lock's warning.
    setNodeLocked('p', 's', 'target', true);
    fireEvent.click(within(list).getByTestId('generate-template-style-expressionist-woodcut'));
    await waitFor(() => expect((document.activeElement as HTMLElement | null)?.matches('[data-style-thumb]')).toBe(true));
    expect(stored()[1]?.templateStyle).toEqual(stillRecord('impasto-oil'));
    setNodeLocked('p', 's', 'target', false);
    const root = screen.getByTestId('generate-prompt-editor').querySelector('.ProseMirror') as HTMLElement & { editor: Editor };
    act(() => {
      root.editor.commands.focus();
      const end = root.editor.state.doc.content.size - 1;
      root.editor.view.dispatch(root.editor.state.tr.insertText(' Faster.', end));
    });
    await waitFor(() => expect(stored()[1]).toEqual({ text: `${stillWords('impasto-oil')} Faster.`, templateStyle: stillRecord('impasto-oil') }));
    await waitFor(() => expect(document.querySelector('[data-style-thumb] [data-style-edited]')).not.toBeNull());
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(root.contains(document.activeElement)).toBe(true);
    expect((document.activeElement as HTMLElement | null)?.matches('[data-style-thumb]')).toBe(false);
  });

  it('removes the style and puts focus on the template button', async () => {
    seedStyledNode();
    await openPanel();
    const list = await openList();
    fireEvent.click(within(list).getAllByRole('menuitem')[0] as HTMLElement);
    await waitFor(() => expect(stored()).toEqual([{ text: 'Redraw the subject.', templateStyle: null }]));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('generate-template-trigger')));
  });
});

describe('the style list in full screen', () => {
  /**
   * Opens the prompt full screen.
   * @returns The full-screen dialog.
   */
  async function openFullscreen(): Promise<HTMLElement> {
    fireEvent.click(await screen.findByTestId('prompt-fullscreen-button'));
    // Opening puts the caret in the text a frame later; the cases start once it is there.
    return waitFor(() => {
      const dialog = screen.getByTestId('prompt-fullscreen');
      expect(dialog.querySelector('.ProseMirror')?.contains(document.activeElement)).toBe(true);
      return dialog;
    });
  }

  it('is kept as part of full screen, so picking in it leaves full screen open', async () => {
    seedStyledNode();
    await openPanel();
    const dialog = await openFullscreen();
    const list = await openList(dialog);
    expect(list.closest(`[${KEEPS_DIALOG_OPEN}]`)).not.toBeNull();
    fireEvent.click(within(list).getByTestId('generate-template-style-expressionist-woodcut'));
    await waitFor(() => expect(stored()[1]?.templateStyle).toEqual(stillRecord('expressionist-woodcut')));
    expect(screen.getByTestId('prompt-fullscreen')).toBeInTheDocument();
    await waitFor(() => expect((document.activeElement as HTMLElement | null)?.matches('[data-style-thumb]')).toBe(true));
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('puts focus on the full-screen dialog after a removal', async () => {
    seedStyledNode();
    await openPanel();
    const dialog = await openFullscreen();
    const list = await openList(dialog);
    fireEvent.click(within(list).getAllByRole('menuitem')[0] as HTMLElement);
    await waitFor(() => expect(stored()).toEqual([{ text: 'Redraw the subject.', templateStyle: null }]));
    expect(screen.getByTestId('prompt-fullscreen')).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('prompt-fullscreen')));
  });
});
