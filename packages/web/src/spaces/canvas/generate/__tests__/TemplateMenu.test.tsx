// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The template button in a generate panel's corner and the list it opens
 * (inner#977, inner#1345 A6, inner#1807): every panel lists the creative goals
 * of its node type's templates, each opening a submenu of those templates; a
 * goal holding one template in the panel is that template itself (inner#2274);
 * a template is available only when every one of its generate nodes runs on a
 * model this deployment serves.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import {
  GENERATION_TEMPLATES,
  setLocaleMessages,
  templateGoalsFor,
  type GenerationNodeType,
  type GenerationTemplate,
} from '@breatic/shared';
import en from '@locales/en.json';

vi.mock('@breatic/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@breatic/shared')>();
  return { ...actual, templateGoalsFor: vi.fn(actual.templateGoalsFor) };
});

import { TooltipProvider } from '@web/components/ui/tooltip';
import { TemplateMenu } from '@web/spaces/canvas/generate/TemplateMenu';

const TEMPLATE_MODEL = 'nano-banana-pro-edit-ultra';

/** Every model a registered template runs on, so every template is available. */
const EVERY_MODEL = [...new Set(GENERATION_TEMPLATES.flatMap((template) => template.nodes.flatMap((node) => (node.role === 'generate' ? [node.model] : []))))].map((name) => ({ name }));

/**
 * A two-generation fixture anchored on the given node type: an image
 * generation upstream on one model feeding the anchor on another.
 * @param type - The anchor's node type.
 * @returns The template.
 */
function twoStep(type: GenerationNodeType): GenerationTemplate {
  return {
    id: 'fixture-two-step',
    anchor: 'final',
    nodes: [
      { key: 'final', role: 'generate', type, mode: 'any', model: 'final-model', params: {} },
      { key: 'first', role: 'generate', type: 'image', mode: 't2i', model: 'first-model', params: {} },
    ],
    edges: [{ from: 'first', to: 'final' }],
    inputs: [],
    steps: [],
    agentNote: 'a fixture',
    goal: 'character',
    triggers: { asks: ['a fixture'], offerWhen: ['a fixture is wanted'] },
  };
}

afterEach(() => {
  vi.mocked(templateGoalsFor).mockReset();
  setLocaleMessages('en', en as Record<string, unknown>);
});

/**
 * Renders the menu and opens it.
 * @param nodeType - The panel's node type.
 * @param models - The models this deployment serves for it.
 * @param onPick - The pick handler.
 * @returns Nothing.
 */
function open(
  nodeType: GenerationNodeType,
  models: readonly { name: string }[] = [{ name: TEMPLATE_MODEL }],
  onPick: (id: string) => void = () => {},
): void {
  render(
    <TooltipProvider delayDuration={0}>
      <TemplateMenu nodeType={nodeType} models={models} onPick={(t) => onPick(t.id)} />
    </TooltipProvider>,
  );
  fireEvent.keyDown(screen.getByTestId('generate-template-trigger'), { key: 'Enter' });
}

/**
 * Opens one goal's submenu from the keyboard, as Radix opens a sub trigger.
 * @param goal - The goal.
 * @returns Nothing.
 */
function openGoal(goal: string): void {
  fireEvent.keyDown(screen.getByTestId(`generate-template-goal-${goal}`), { key: 'ArrowRight' });
}

/**
 * Serves one fixture template under the character goal, with its strings.
 * @param type - The anchor's node type.
 * @returns Nothing.
 */
function serveFixture(type: GenerationNodeType): void {
  vi.mocked(templateGoalsFor).mockReturnValue([{ goal: 'character', templates: [twoStep(type)] }]);
  setLocaleMessages('en', {
    ...en,
    canvas: {
      ...en.canvas,
      template: { ...en.canvas.template, 'fixture-two-step': { name: 'Two step', description: 'A fixture' } },
    },
  } as Record<string, unknown>);
}

describe('TemplateMenu', () => {
  it('lists the creative goals of the panel’s node type in order, each holding more than one with how many templates it holds', () => {
    open('image', EVERY_MODEL);
    const rows = screen.getAllByTestId(/^generate-template-goal-/);
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual(
      templateGoalsFor('image').map(({ goal }) => `generate-template-goal-${goal}`),
    );
    for (const { goal, templates } of templateGoalsFor('image')) {
      const row = screen.getByTestId(`generate-template-goal-${goal}`);
      const name = String(en.canvas.template.goal[goal as keyof typeof en.canvas.template.goal]);
      const line = (id: string): string => String((en.canvas.template as Record<string, { description?: string }>)[id]?.description);
      expect(row.textContent, goal).toBe(templates.length > 1 ? `${name}${String(templates.length)}` : `${name}${line(templates[0]?.id ?? '')}`);
    }
    expect(screen.queryByTestId('generate-template-storyboard-grid-25')).toBeNull();
  });

  it('shows each goal’s whole name, cutting none short (inner#2466)', () => {
    open('image', EVERY_MODEL);
    for (const { goal } of templateGoalsFor('image')) {
      const name = en.canvas.template.goal[goal as keyof typeof en.canvas.template.goal];
      expect(within(screen.getByTestId(`generate-template-goal-${goal}`)).getByText(name), goal).not.toHaveClass('truncate');
    }
  });

  it('opens a goal on its templates, each a name with a line under it', () => {
    open('image');
    openGoal('comics-storyboards');
    expect(screen.getByTestId('generate-template-storyboard-grid-25')).toHaveTextContent('25-panel storyboard');
    expect(screen.getByTestId('generate-template-storyboard-grid-25')).toHaveTextContent('A 5×5 sequence of one story, for turning into a video');
    expect(screen.queryByTestId('generate-template-costume-sheet')).toBeNull();
  });

  it('keeps a hyphenated word of a template line on one line, the line reading as written', () => {
    open('video');
    openGoal('ecommerce');
    const row = screen.getByTestId('generate-template-ugc-creator-review');
    expect(row).toHaveTextContent('A creator talks up your product on a hand-held phone');
    const kept = [...row.querySelectorAll('.whitespace-nowrap')].map((part) => part.textContent);
    expect(kept).toEqual(['hand-held']);
  });

  it('lists the video templates under their goal in a video panel', () => {
    open('video');
    expect(screen.getByTestId('generate-template-goal-character')).toBeInTheDocument();
    openGoal('character');
    expect(screen.getByTestId('generate-template-single-view-refs-scene')).toBeInTheDocument();
  });

  it('lists the storyboard-to-video template under comics and storyboards in a video panel (inner#1815)', () => {
    open('video');
    openGoal('comics-storyboards');
    expect(screen.getByTestId('generate-template-storyboard-to-video')).toBeInTheDocument();
    expect(screen.queryByTestId('generate-template-storyboard-grid-25')).toBeNull();
  });

  it('lists the sound templates under their goal in an audio panel (inner#1825)', () => {
    open('audio');
    const rows = screen.getAllByTestId(/^generate-template-goal-/);
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual(
      templateGoalsFor('audio').map(({ goal }) => `generate-template-goal-${goal}`),
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(screen.queryByTestId('generate-template-empty')).toBeNull();
    openGoal('sound');
    expect(screen.getByTestId('generate-template-underscore-bgm')).toBeInTheDocument();
  });

  it('opens on an empty state where the node type has no templates', () => {
    vi.mocked(templateGoalsFor).mockReturnValue([]);
    open('audio');
    expect(screen.getByTestId('generate-template-empty')).toHaveTextContent('No templates');
    expect(screen.queryAllByTestId(/^generate-template-goal-/)).toEqual([]);
  });

  it('hands the picked template to the panel', () => {
    const onPick = vi.fn();
    open('image', undefined, onPick);
    openGoal('character');
    fireEvent.click(screen.getByTestId('generate-template-costume-sheet'));
    expect(onPick).toHaveBeenCalledWith('costume-sheet');
  });

  it('shows a template whose model this deployment lacks as unavailable and does not pick it, its goal still opening', () => {
    const onPick = vi.fn();
    open('image', [], onPick);
    expect(screen.getByTestId('generate-template-goal-comics-storyboards')).not.toHaveAttribute('data-disabled');
    openGoal('comics-storyboards');
    const item = screen.getByTestId('generate-template-storyboard-grid-25');
    expect(item).toHaveAttribute('data-disabled');
    expect(item).toHaveTextContent('Unavailable');
    fireEvent.click(item);
    expect(onPick).not.toHaveBeenCalled();
  });

  it('reads every template of the registry the test names', () => {
    const grid = GENERATION_TEMPLATES.find((template) => template.id === 'storyboard-grid-25');
    const anchor = grid?.nodes.find((n) => n.key === grid.anchor);
    expect(anchor?.role === 'generate' ? anchor.model : undefined).toBe(TEMPLATE_MODEL);
  });

  it.each<GenerationNodeType>(['image', 'video', 'audio'])(
    'lists what the registry has for a %s panel, available when every generate node’s model is served',
    (type) => {
      serveFixture(type);
      const onPick = vi.fn();
      open(type, [{ name: 'final-model' }, { name: 'first-model' }], onPick);
      expect(templateGoalsFor).toHaveBeenCalledWith(type);
      const item = screen.getByTestId('generate-template-goal-character');
      expect(item).not.toHaveAttribute('data-disabled');
      fireEvent.click(item);
      expect(onPick).toHaveBeenCalledWith('fixture-two-step');
    },
  );

  it('shows a template as unavailable when a non-anchor generate node’s model is not served', () => {
    serveFixture('image');
    const onPick = vi.fn();
    open('image', [{ name: 'final-model' }], onPick);
    const item = screen.getByTestId('generate-template-goal-character');
    expect(item).toHaveAttribute('data-disabled');
    expect(item).toHaveTextContent('Unavailable');
    fireEvent.click(item);
    expect(onPick).not.toHaveBeenCalled();
  });

  it('applies the one template of a goal from the goal row itself, with no template row under it (inner#2274)', () => {
    const onPick = vi.fn();
    open('image', EVERY_MODEL, onPick);
    const row = screen.getByTestId('generate-template-goal-drama');
    expect(row).toHaveTextContent(en.canvas.template.goal.drama);
    expect(row).toHaveAttribute('role', 'menuitem');
    expect(row).not.toHaveAttribute('aria-haspopup');
    fireEvent.click(row);
    expect(onPick).toHaveBeenCalledWith('scene-plate');
    expect(screen.queryByTestId('generate-template-scene-plate')).toBeNull();
  });

  it('shows the one template\'s line under the goal\'s name, with no tooltip', async () => {
    open('image', EVERY_MODEL);
    const row = screen.getByTestId('generate-template-goal-drama');
    expect(row.textContent).toBe(`${en.canvas.template.goal.drama}${en.canvas.template['scene-plate'].description}`);
    await userEvent.setup().hover(row);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('shows a goal whose one template this deployment lacks as unavailable and picks nothing', () => {
    const onPick = vi.fn();
    open('image', [], onPick);
    const row = screen.getByTestId('generate-template-goal-drama');
    expect(row).toHaveAttribute('data-disabled');
    expect(row).toHaveTextContent('Unavailable');
    fireEvent.click(row);
    expect(onPick).not.toHaveBeenCalled();
  });

  it('opens the film styles goal of an image panel straight on its styles (inner#2274)', () => {
    open('image', EVERY_MODEL);
    const row = screen.getByTestId('generate-template-goal-film-styles');
    expect(row).toHaveAttribute('aria-haspopup', 'menu');
    expect(row.textContent).toBe(`${en.canvas.template.goal['film-styles']}${en.canvas.template['film-style-still'].description}`);
    openGoal('film-styles');
    expect(screen.queryByTestId('generate-template-film-style-still')).toBeNull();
    expect(screen.getByTestId('generate-template-styles-loading')).toBeInTheDocument();
  });

  it('lists no film styles goal in a video or an audio panel (inner#2274)', () => {
    for (const type of ['video', 'audio'] as const) {
      const { unmount } = render(
        <TooltipProvider>
          <TemplateMenu nodeType={type} models={[{ name: TEMPLATE_MODEL }]} onPick={() => {}} />
        </TooltipProvider>,
      );
      fireEvent.keyDown(screen.getByTestId('generate-template-trigger'), { key: 'Enter' });
      expect(screen.queryByTestId('generate-template-goal-film-styles'), type).toBeNull();
      unmount();
    }
  });
});
