// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A styled template in the template menu (inner#1817, CAP-10) opens a level
 * listing its style set: a row of category buttons on top that filters it
 * when the set has categories, and a four-column thumbnail grid when it has
 * thumbnails (inner#2274); the words arrive on
 * demand, so the level shows a loading row until then and a refresh hint when
 * they fail. Picking a style applies the template with it. A goal holding only
 * the styled template opens on the styles straight away (inner#2274).
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  mergeLocaleMessages,
  setLocaleMessages,
  templateGoalsFor,
  templateStylesOf,
  type GenerationTemplate,
  type TemplateStyleSet,
} from '@breatic/shared';
import en from '@locales/en.json';

vi.mock('@breatic/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@breatic/shared')>();
  return { ...actual, templateGoalsFor: vi.fn(actual.templateGoalsFor), templateStylesOf: vi.fn(actual.templateStylesOf) };
});

let settle: (ok: boolean) => void = () => {};
vi.mock('@web/spaces/canvas/generate/template-style-messages', () => ({
  ensureTemplateStyleMessages: vi.fn(() => new Promise<boolean>((resolve) => { settle = resolve; })),
}));

import { TooltipProvider } from '@web/components/ui/tooltip';
import { TemplateMenu } from '@web/spaces/canvas/generate/TemplateMenu';

const MODEL = 'fixture-model';

const STYLED: GenerationTemplate = {
  id: 'fixture-styled',
  anchor: 'still',
  styles: 'film-styles',
  nodes: [{ key: 'still', role: 'generate', type: 'image', mode: 'i2i', model: MODEL, params: {}, styleWords: 'still' }],
  edges: [],
  inputs: [],
  steps: [],
  agentNote: 'a fixture',
  goal: 'character',
  triggers: { asks: ['a fixture'], offerWhen: [] },
};

/** A small set with categories and thumbnails, standing in for the film styles. */
const GROUPED: TemplateStyleSet = {
  id: 'film-styles',
  categories: ['painting', 'print'],
  styles: [{ id: 'oil', category: 'painting' }, { id: 'woodcut', category: 'print' }],
  parts: ['still'],
  thumbnails: true,
};

/** A set with neither categories nor thumbnails. */
const PLAIN: TemplateStyleSet = { id: 'film-styles', styles: [{ id: 'flash' }, { id: 'invert' }], parts: ['still'], thumbnails: false };

beforeEach(() => {
  vi.mocked(templateGoalsFor).mockReturnValue([{ goal: 'character', templates: [STYLED] }]);
  setLocaleMessages('en', {
    ...en,
    canvas: { ...en.canvas, template: { ...en.canvas.template, 'fixture-styled': { name: 'Styled', description: 'A styled fixture' } } },
  } as Record<string, unknown>);
});

afterEach(() => {
  vi.mocked(templateGoalsFor).mockReset();
  vi.mocked(templateStylesOf).mockReset();
  setLocaleMessages('en', en as Record<string, unknown>);
});

/** A plain template sharing the goal, so the goal lists its templates. */
const PLAIN_TEMPLATE: GenerationTemplate = { ...STYLED, id: 'fixture-plain', styles: undefined, nodes: [{ key: 'still', role: 'generate', type: 'image', mode: 'i2i', model: MODEL, params: {} }] };

/**
 * Renders the menu, opens it and the goal, whose one template is the styled one.
 * @param set - The style set the fixture template names.
 * @param onPick - The pick handler.
 * @returns Nothing.
 */
function openStyles(set: TemplateStyleSet, onPick: (id: string, style?: string) => void = () => {}): void {
  vi.mocked(templateStylesOf).mockReturnValue(set);
  render(
    <TooltipProvider>
      <TemplateMenu nodeType='image' models={[{ name: MODEL }]} onPick={(t, style) => onPick(t.id, style)} />
    </TooltipProvider>,
  );
  fireEvent.keyDown(screen.getByTestId('generate-template-trigger'), { key: 'Enter' });
  fireEvent.keyDown(screen.getByTestId('generate-template-goal-character'), { key: 'ArrowRight' });
}

/**
 * Lets the style words arrive, merged in, or fail.
 * @param ok - Whether they arrived.
 * @returns Nothing.
 */
async function arrive(ok: boolean): Promise<void> {
  if (ok) {
    mergeLocaleMessages('en', {
      canvas: {
        template: {
          styleSet: {
            'film-styles': {
              category: { painting: 'Painting', print: 'Print' },
              style: { oil: { name: 'Reportage pen-and-wash sketch' }, woodcut: { name: 'Woodcut' }, flash: { name: 'Flash' }, invert: { name: 'Invert' } },
            },
          },
        },
      },
    });
  }
  await act(async () => {
    settle(ok);
    await Promise.resolve();
  });
}

describe('TemplateMenu with a styled template', () => {
  it('shows a loading row until the style words arrive', () => {
    openStyles(GROUPED);
    expect(screen.getByTestId('generate-template-styles-loading')).toHaveTextContent(en.common.loading);
  });

  it('puts a row of category buttons on top, All first and pressed, and every style with its thumbnail in a four-column grid', async () => {
    openStyles(GROUPED);
    await arrive(true);
    expect(screen.queryByTestId('generate-template-styles-loading')).toBeNull();
    const buttons = ['all', 'painting', 'print'].map((id) => screen.getByTestId(`generate-template-style-category-${id}`));
    expect(buttons.map((one) => one.textContent)).toEqual([en.spaces.document.styles.picker.all, 'Painting', 'Print']);
    expect(buttons.map((one) => one.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false']);
    const oil = screen.getByTestId('generate-template-style-oil');
    expect(oil).toHaveTextContent('Reportage pen-and-wash sketch');
    expect(oil.querySelector('img')?.getAttribute('src')).toBe('/template-styles/film-styles/oil.webp');
    expect(screen.getByTestId('generate-template-style-woodcut')).toBeInTheDocument();
    expect(oil.parentElement).toHaveClass('grid-cols-4');
  });

  it('shows only the styles of the category pressed, and all of them again from All', async () => {
    openStyles(GROUPED);
    await arrive(true);
    fireEvent.click(screen.getByTestId('generate-template-style-category-print'));
    expect(screen.getByTestId('generate-template-style-category-print')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByTestId('generate-template-style-oil')).toBeNull();
    expect(screen.getByTestId('generate-template-style-woodcut')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('generate-template-style-category-all'));
    expect(screen.getByTestId('generate-template-style-oil')).toBeInTheDocument();
    expect(screen.getByTestId('generate-template-style-woodcut')).toBeInTheDocument();
  });

  it('scrolls the list back to its top when a category is pressed, so the category shows from its first style', async () => {
    openStyles(GROUPED);
    await arrive(true);
    const viewport = screen.getByTestId('generate-template-style-oil').closest('[data-radix-scroll-area-viewport]') as HTMLElement;
    const scrollTo = vi.fn();
    Object.defineProperty(viewport, 'scrollTo', { configurable: true, value: scrollTo });
    fireEvent.click(screen.getByTestId('generate-template-style-category-print'));
    expect(scrollTo).toHaveBeenCalledWith({ top: 0 });
  });

  it('balances a style name that wraps, so its last line is not one word', async () => {
    openStyles(GROUPED);
    await arrive(true);
    expect(screen.getByTestId('generate-template-style-oil').querySelector('span')).toHaveClass('text-pretty');
  });

  it('keeps a hyphenated word of a style name on one line', async () => {
    openStyles(GROUPED);
    await arrive(true);
    const whole = [...screen.getByTestId('generate-template-style-oil').querySelectorAll('.whitespace-nowrap')].map((el) => el.textContent);
    expect(whole).toEqual(['pen-and-wash']);
  });

  it('lists a set with no categories and no thumbnails as one column of names, with no category buttons', async () => {
    openStyles(PLAIN);
    await arrive(true);
    expect(screen.queryAllByTestId(/^generate-template-style-category-/)).toEqual([]);
    expect(screen.getByTestId('generate-template-style-flash').parentElement).not.toHaveClass('grid-cols-4');
    expect(screen.getByTestId('generate-template-style-flash')).toHaveTextContent('Flash');
    expect(screen.getByTestId('generate-template-style-flash').querySelector('img')).toBeNull();
  });

  it('applies the template with the style picked', async () => {
    const onPick = vi.fn();
    openStyles(GROUPED, onPick);
    await arrive(true);
    fireEvent.click(screen.getByTestId('generate-template-style-woodcut'));
    expect(onPick).toHaveBeenCalledWith('fixture-styled', 'woodcut');
  });

  it('lists no row of the template itself when it is the goal\'s only one', () => {
    openStyles(GROUPED);
    expect(screen.queryByTestId('generate-template-fixture-styled')).toBeNull();
  });

  it('applies nothing when the goal row is chosen', () => {
    const onPick = vi.fn();
    openStyles(GROUPED, onPick);
    fireEvent.keyDown(screen.getByTestId('generate-template-goal-character'), { key: 'Enter' });
    expect(onPick).not.toHaveBeenCalled();
  });

  it('keeps the template row, opening on the styles, where the goal holds other templates too', async () => {
    vi.mocked(templateGoalsFor).mockReturnValue([{ goal: 'character', templates: [STYLED, PLAIN_TEMPLATE] }]);
    vi.mocked(templateStylesOf).mockImplementation((template) => (template.styles === undefined ? undefined : GROUPED));
    const onPick = vi.fn();
    render(
      <TooltipProvider>
        <TemplateMenu nodeType='image' models={[{ name: MODEL }]} onPick={(t, style) => onPick(t.id, style)} />
      </TooltipProvider>,
    );
    fireEvent.keyDown(screen.getByTestId('generate-template-trigger'), { key: 'Enter' });
    fireEvent.keyDown(screen.getByTestId('generate-template-goal-character'), { key: 'ArrowRight' });
    fireEvent.keyDown(screen.getByTestId('generate-template-fixture-styled'), { key: 'ArrowRight' });
    await arrive(true);
    fireEvent.click(screen.getByTestId('generate-template-style-woodcut'));
    expect(onPick).toHaveBeenCalledWith('fixture-styled', 'woodcut');
  });

  it('asks the user to refresh, showing no keys, when the style words fail to arrive', async () => {
    openStyles(GROUPED);
    await arrive(false);
    expect(screen.getByTestId('generate-template-styles-failed')).toHaveTextContent(en.canvas.template.styleLoadFailed);
    expect(screen.queryByTestId('generate-template-style-oil')).toBeNull();
  });
});
