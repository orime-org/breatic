// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The card that turns an agent's proposal into nodes on a canvas (#229), with a
 * Place and a Run button (inner#2193).
 *
 * The user it exists for does not know the canvas, so the card has to answer
 * everything before the press: what gets built and what is left for them
 * afterwards. Either button first asks which canvas, then posts the group to
 * that canvas, which is the only thing with a viewport to place it in; Run then
 * hands every generation to the server to be run in order.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { CanvasProposal, GenerationTemplate, ModelCatalog, ProposalNode } from '@breatic/shared';
import { setLocale, setLocaleMessages, t, templateGuideNode } from '@breatic/shared';
import en from '@locales/en.json';

import { formatCredits } from '@breatic/shared';

import type { ProjectSpace } from '@web/data/yjs/project-meta';
import { ProposalCard } from '@web/pages/project/chat/ProposalCard';
import { ProposalSurroundingsContext } from '@web/pages/project/chat/proposal-surroundings';
import { resetRunOnceForTests } from '@web/stores/task-actions-in-flight';
import { ProposalAction, ProposalActions } from '@web/pages/project/chat/ProposalActions';
import { useCanvasStore, type ProposalOutcome } from '@web/stores/canvas';
import { useSpaceOpenRequestStore } from '@web/stores/space-open-request';
import { useCanvasRevealStore } from '@web/stores/canvas-reveal';
import { PANEL_EDITOR_PARAM } from '@breatic/shared';
import { expectOnNeighboursSide, pulledApart } from '@web/test-utils/__tests__/one-piece';
import { STYLE_SLOT } from '@web/spaces/canvas/generate/style-slot';

const listModels = vi.fn();
const createRun = vi.fn();
vi.mock('@web/data/api', () => ({
  modelsApi: { list: () => listModels() },
  canvasApi: { createRun: (...args: unknown[]) => createRun(...args) },
}));

const listVoices = vi.fn();
const getVoice = vi.fn();
vi.mock('@web/data/api/voices', () => ({
  voicesApi: { list: (...args: unknown[]) => listVoices(...args), get: (...args: unknown[]) => getVoice(...args) },
}));

const runStepsFor = vi.fn();
vi.mock('@web/spaces/canvas/generate/node-task-request', () => ({
  runStepsFor: (...args: unknown[]) => runStepsFor(...args),
  runsOnGoneModel: () => false,
}));

const warn = vi.fn();
const fail = vi.fn();
vi.mock('@web/lib/toast', () => ({
  toast: { warning: (line: string) => warn(line), error: (line: string) => fail(line) },
}));

/** A proposal of an empty node feeding one generation node. */
const PAIR: CanvasProposal = {
  nodes: [
    { role: 'source', type: 'image', name: 'Your product photo' },
    {
      role: 'generate',
      type: 'image',
      name: 'On white',
      mode: 'i2i',
      model: 'some-model',
      params: {},
      // Written by the check before the card ever sees a proposal, and what
      // the card reads to work out which node a mark is about. Left off, every
      // to-do in here would be filed the way an unjudged proposal files them.
      takesPrompt: true,
      prompt: [
        { text: 'white ground, ' },
        {
          slot: {
            kind: 'asset',
            label: 'your product photo',
            note: 'Put your photo in the node on the left',
          },
        },
      ],
    },
  ],
  edges: [{ fromIndex: 0, toIndex: 1 }],
  modelNote: 'Keeps the shape, and it is quick',
  rationale: 'Two nodes: your photo, then the result',
};

/** The same group with the material picked in a toolbar slot, so nothing is wired. */
const SLOTTED: CanvasProposal = {
  ...PAIR,
  nodes: PAIR.nodes.map((n) =>
    n.role === 'generate' ? { ...n, type: 'video' as const, mode: 'i2v' } : n,
  ),
  edges: [],
};

/** A catalog that knows what the proposed model costs. */
const CATALOG = {
  image: [
    {
      name: 'some-model',
      display_name: 'Some Model',
      takes_prompt: true,
      params: {},
      pricing: { base_price: 40_000, formula: '', discount_rate: 100 },
      generation_time: 12,
    },
    {
      name: 'slow-model',
      display_name: 'Slow Model',
      takes_prompt: true,
      params: {},
      pricing: { base_price: 40_000, formula: '', discount_rate: 100 },
      generation_time: 30,
    },
  ],
  video: [],
  audio: [],
  tts: [],
  three_d: [],
  total: 1,
  credit_multiplier: 1,
} as unknown as ModelCatalog;

/** The Project's Spaces the card offers: two canvases and a Document. */
const SPACES: ProjectSpace[] = [
  { id: 'c1', name: 'Storyboard', type: 'canvas', createdAt: 10 },
  { id: 'doc', name: 'Script', type: 'document', createdAt: 5 },
  { id: 'c2', name: 'Voice', type: 'canvas', createdAt: 20 },
];

/** What a card is given beside its proposal. */
interface CardProps {
  activeSpaceId?: string | null;
  spaces?: ProjectSpace[];
}

/**
 * Render a card.
 * @param proposal - The group the card draws.
 * @param props - The Spaces around it.
 * @returns The query client, so a test can wait for the catalog to land.
 */
function renderCard(proposal: CanvasProposal = PAIR, props: CardProps = {}): QueryClient {
  useCanvasStore.setState({ pendingProposalPlacement: null });
  useSpaceOpenRequestStore.setState({ state: { status: 'none' } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const surroundings = { projectId: 'p1', spaces: props.spaces ?? SPACES, activeSpaceId: props.activeSpaceId === undefined ? 'c2' : props.activeSpaceId };
  render(
    <QueryClientProvider client={client}>
      <ProposalSurroundingsContext.Provider value={surroundings}>
        <ProposalCard proposal={proposal} toolCallId='call-1' />
      </ProposalSurroundingsContext.Provider>
    </QueryClientProvider>,
  );
  return client;
}

afterEach(() => {
  setLocaleMessages('en', en as Record<string, unknown>);
  cleanup();
  listModels.mockReset();
  createRun.mockReset();
  runStepsFor.mockReset();
  listVoices.mockReset();
  warn.mockReset();
  fail.mockReset();
});

describe('what the card says before it is pressed', () => {
  it('names each node it would build, marking the one the user fills in', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard();

    const chips = screen.getAllByTestId('proposal-chip');
    expect(chips.map((c) => c.textContent)).toEqual([
      'Your product photo',
      'On white',
    ]);
    // The empty one is drawn as an outline, which is what says it holds
    // nothing yet; a solid chip would read as something already there.
    expect(chips[0]?.className).toContain('border-dashed');
    expect(chips[1]?.className).not.toContain('border-dashed');
  });


  it('draws an arrow only where the group is actually wired', () => {
    // The arrow says the node on its left feeds the one on its right. A mode
    // whose material is picked in a toolbar slot has no edge and no wiring to
    // do, and an arrow there tells the user to connect something that
    // cannot be connected.
    listModels.mockResolvedValue(CATALOG);
    renderCard(PAIR);
    expect(screen.getAllByTestId('proposal-arrow')).toHaveLength(1);

    cleanup();
    renderCard(SLOTTED);
    expect(screen.queryByTestId('proposal-arrow')).toBeNull();
  });

  it('says what is left for the user, taken from the prompt marks', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard();

    expect(
      screen.getByText('Put your photo in the node on the left'),
    ).toBeTruthy();
  });

  it('tells the user where the prompt the agent wrote is found', () => {
    // The prompt shows in the node's generation panel (#289).
    listModels.mockResolvedValue(CATALOG);
    renderCard();

    expect(
      screen.getByText('Prompt ready. It shows in the node\'s generation panel.'),
    ).toBeTruthy();
  });

  it('says the settings are ready where the model draws no prompt box', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard({
      ...PAIR,
      nodes: PAIR.nodes.map((n) => (n.role === 'generate' ? { ...n, takesPrompt: false } : n)),
    });

    expect(
      screen.getByText('Settings ready. They show in the node\'s generation panel.'),
    ).toBeTruthy();
  });

  it('shows no run time', async () => {
    // The catalog says this model runs for 12 seconds; the card leaves that to
    // the generation panel.
    listModels.mockResolvedValue(CATALOG);
    const client = renderCard();

    await waitFor(() => expect(client.getQueryData(['models'])).toBeDefined());
    expect(screen.getByText('Some Model')).toBeTruthy();
    expect(screen.queryByText(/12\s*s/)).toBeNull();
  });

  it('names the model the way the panel will name it', async () => {
    // The user this card exists for has never seen a model id. One press
    // later the picker in the panel says "Some Model", and a card that said
    // "some-model" left them matching two names for one thing.
    listModels.mockResolvedValue(CATALOG);
    const client = renderCard();

    await waitFor(() => expect(client.getQueryData(['models'])).toBeDefined());
    expect(screen.getByText('Some Model')).toBeTruthy();
    expect(screen.queryByText('some-model')).toBeNull();
  });

  it('falls back to the id when the catalog does not carry that model', async () => {
    // Saying nothing about which model would leave the note beside it
    // ("keeps the shape, and it is quick") attached to nothing at all.
    listModels.mockResolvedValue({ ...CATALOG, image: [] });
    const client = renderCard();

    await waitFor(() => expect(client.getQueryData(['models'])).toBeDefined());
    expect(screen.getByText('some-model')).toBeTruthy();
  });

});

describe('a flow that is more than one thing', () => {
  /** Copy standing beside a generation, with a place the user rewrites. */
  const COPY: CanvasProposal = {
    nodes: [
      {
        role: 'written',
        type: 'text',
        name: 'Your copy',
        prompt: [
          { text: 'A pour-over kettle,\nslow and warm, for ' },
          { slot: { kind: 'tweak', label: 'your brand', note: 'Put your own brand in' } },
          { text: '.' },
        ],
      },
      ...PAIR.nodes,
    ],
    edges: [{ fromIndex: 1, toIndex: 2 }],
    rationale: 'Copy to publish, and the photo on white',
    groupName: 'Kettle listing',
  };

  it('draws the words in full, beside what gets generated', () => {
    // The user judges this version here. Given a title they would have to
    // place it, read it, and undo a node they never wanted.
    listModels.mockResolvedValue(CATALOG);
    renderCard(COPY);

    expect(screen.getByTestId('proposal-card')).toBeTruthy();
    expect(screen.getByTestId('proposal-words').textContent).toBe(
      'A pour-over kettle,\nslow and warm, for {\u270f\ufe0f your brand}.',
    );
  });

  it('names the node each body of words belongs to', () => {
    // The to-dos under the card carry node names, and with two bodies drawn
    // one above the other an unnamed body leaves the user matching an
    // instruction against whichever text they guess it is about.
    listModels.mockResolvedValue(CATALOG);
    const second = COPY.nodes[0] as ProposalNode;
    renderCard({
      ...COPY,
      nodes: [...COPY.nodes, { ...second, name: 'Your subtitle' }],
      groupName: 'Kettle listing',
    });

    const heads = screen.getAllByTestId('proposal-words-name').map((el) => el.textContent);
    expect(heads).toEqual(['Your copy', 'Your subtitle']);
  });

  it('starts a node\'s name on the side of the card, whatever language it is in (inner#2466)', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard({ ...COPY, nodes: [{ ...(COPY.nodes[0] as ProposalNode), name: 'نص الإعلان' }] });

    expectOnNeighboursSide(screen.getByTestId('proposal-card'), 'نص الإعلان');
  });

  it.each([
    ['its heading', PAIR.rationale],
    ['a chip\'s node', 'Your product photo'],
    ['the note beside the model', PAIR.modelNote!],
  ])('starts %s on the side of the card, whatever language it is in (inner#2466)', async (_what, words) => {
    listModels.mockResolvedValue(CATALOG);
    renderCard();
    await screen.findByText('Some Model');

    expectOnNeighboursSide(screen.getByTestId('proposal-card'), words);
  });

  it('draws nothing about a model the catalog does not carry', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard({
      ...PAIR,
      nodes: PAIR.nodes.map((n) =>
        n.role === 'generate' ? { ...n, model: 'no-such-model' } : n,
      ),
    });

    expect(screen.queryByText(/Some Model/)).toBeNull();
  });

  it('holds back the model line when the generations run on different ones', async () => {
    // The note is one field about one model. With two in the flow it says
    // something about neither.
    listModels.mockResolvedValue(CATALOG);
    const two: CanvasProposal = {
      ...PAIR,
      nodes: [
        PAIR.nodes[1]!,
        { ...PAIR.nodes[1]!, name: 'At 45', model: 'other-model' },
      ],
      edges: [],
    };
    const client = renderCard(two);
    await waitFor(() => expect(client.getQueryData(['models'])).toBeTruthy());

    expect(screen.queryByText(/Keeps the shape/)).toBeNull();
  });

  it('names the node a lone to-do belongs to when the group holds more', () => {
    // Two nodes on screen and one line under them. Unheaded, the user
    // cannot tell which of the two it is about; a proposal of one node needs
    // no header, because there is nothing to tell it apart from.
    listModels.mockResolvedValue(CATALOG);
    renderCard(PAIR);

    const group = screen.getAllByTestId('proposal-todo-group')[0];
    expect(group?.textContent).toContain('On white');
  });

  it.each(['en', 'ar'])('heads a to-do two nodes share with both names, each in one piece in Arabic (%s, inner#2466)', (locale) => {
    setLocale(locale);
    listModels.mockResolvedValue(CATALOG);
    renderCard({
      ...PAIR,
      nodes: [...PAIR.nodes, { ...PAIR.nodes[1]!, name: '45 degrees' }],
      edges: [...PAIR.edges, { fromIndex: 0, toIndex: 2 }],
    });

    const heading = screen.getAllByTestId('proposal-todo-group')[0]!.firstElementChild!;
    if (locale === 'en') expect(heading.textContent).toBe('On white · 45 degrees');
    else expect(pulledApart(heading, ['On white', '45 degrees'])).toEqual([]);
  });

  it('stacks the chips of one layer, the way the demo draws them', () => {
    // Three takes of one thing stand under each other, so the eye reads them
    // as three of a kind rather than as a chain running left to right.
    listModels.mockResolvedValue(CATALOG);
    const same = (name: string): ProposalNode => ({
      role: 'generate', type: 'image', name, mode: 'i2i', model: 'some-model',
      takesPrompt: true,
      prompt: [{ text: 'white ground' }],
    });
    renderCard({
      ...PAIR,
      nodes: [PAIR.nodes[0]!, same('Front'), same('At 45'), same('Overhead')],
      edges: [{ fromIndex: 0, toIndex: 1 }, { fromIndex: 0, toIndex: 2 }, { fromIndex: 0, toIndex: 3 }],
    });

    const layer = screen.getByText('Overhead').closest('[data-testid="proposal-chip"]')!.parentElement;
    expect(layer?.className).toContain('flex-col');
  });

  it('names the nodes when one line has to be carried out on several', () => {
    // Three takes, each wanting the same thing picked in its own panel. The
    // line merges into one -- said three times it reads as three jobs -- and
    // the names beside it are what says it has to be done three times.
    listModels.mockResolvedValue(CATALOG);
    const same = (name: string): ProposalNode => ({
      role: 'generate', type: 'image', name, mode: 'i2i', model: 'some-model',
      prompt: [
        { text: 'white ground' },
        { slot: { kind: 'tweak', label: 'a ratio', note: 'Pick a ratio in the panel' } },
      ],
    });
    const three: CanvasProposal = {
      ...PAIR,
      nodes: [same('Front'), same('At 45'), same('Overhead')],
      edges: [],
    };
    renderCard(three);

    expect(screen.getByText('Front · At 45 · Overhead')).toBeTruthy();
  });

  it('names the node each thing left to do belongs to', () => {
    listModels.mockResolvedValue(CATALOG);
    const mixed: CanvasProposal = {
      ...PAIR,
      nodes: [
        {
          role: 'written',
          type: 'text',
          name: 'Your copy',
          prompt: [
            { text: 'A kettle for ' },
            { slot: { kind: 'tweak', label: 'your brand', note: 'Put your own brand in' } },
          ],
        },
        PAIR.nodes[0]!,
        PAIR.nodes[1]!,
      ],
      edges: [{ fromIndex: 1, toIndex: 2 }],
    };
    renderCard(mixed);

    expect(screen.getAllByTestId('proposal-divider')).toHaveLength(1);
    const groups = screen.getAllByTestId('proposal-todo-group');
    expect(groups).toHaveLength(2);
    // One says rewrite something once it is placed, the other says put
    // material in before pressing Generate -- different moments, different
    // places, and the node name is what tells them apart. The second is
    // headed by the generation, which is the only one reading that empty
    // node and the panel the user is standing at.
    expect(groups[0]?.textContent).toContain('Your copy');
    expect(groups[1]?.textContent).toContain('On white');
  });
});

describe('choosing a canvas', () => {
  it('lists the open canvas first and marked, the other canvases, then New canvas', async () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard();
    await userEvent.click(screen.getByTestId('proposal-place'));
    const rows = await screen.findAllByTestId(/^proposal-canvas-/);
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual(['proposal-canvas-c2', 'proposal-canvas-c1', 'proposal-canvas-new']);
    expect(rows[0]!.textContent).toContain(t('chat.proposal.currentCanvas'));
    expect(rows[2]!.textContent).toBe(t('chat.proposal.newCanvas'));
  });

  it('offers only New canvas in a Project without a canvas, and opens the menu all the same', async () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard(PAIR, { spaces: [SPACES[1]!], activeSpaceId: 'doc' });
    await userEvent.click(screen.getByTestId('proposal-run'));
    const rows = await screen.findAllByTestId(/^proposal-canvas-/);
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual(['proposal-canvas-new']);
  });
});

describe('Place', () => {
  /**
   * The reply the canvas answers the posted placement on.
   * @returns The settle callback.
   * @throws {Error} When nothing was posted.
   */
  function postedSettle(): (outcome: ProposalOutcome) => void {
    const posted = useCanvasStore.getState().pendingProposalPlacement;
    if (posted === null) throw new Error('no proposal posted');
    return posted.settle;
  }

  it('opens the canvas picked and posts the group to that canvas', async () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard();
    await userEvent.click(screen.getByTestId('proposal-place'));
    await userEvent.click(await screen.findByTestId('proposal-canvas-c1'));
    expect(useSpaceOpenRequestStore.getState().state).toEqual({ status: 'requesting', request: { type: 'canvas', spaceId: 'c1' } });
    expect(useCanvasStore.getState().pendingProposalPlacement).toEqual({ spaceId: 'c1', proposal: PAIR, card: 'call-1', kind: 'place', settle: expect.any(Function) });
  });

  it('asks for a new canvas and leaves the group for it', async () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard();
    await userEvent.click(screen.getByTestId('proposal-place'));
    await userEvent.click(await screen.findByTestId('proposal-canvas-new'));
    expect(useSpaceOpenRequestStore.getState().state).toEqual({ status: 'requesting', request: { type: 'canvas', fresh: true } });
    expect(useCanvasStore.getState().pendingProposalPlacement?.spaceId).toBeNull();
  });

  it('holds the button while the canvas builds, runs nothing, and can be pressed again', async () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard();
    await userEvent.click(screen.getByTestId('proposal-place'));
    await userEvent.click(await screen.findByTestId('proposal-canvas-c1'));
    expect(screen.getByTestId('proposal-place').getAttribute('aria-busy')).toBe('true');
    expect(screen.getByTestId<HTMLButtonElement>('proposal-run').disabled).toBe(true);
    act(() => postedSettle()({ placed: ['n1', 'n2'] }));
    await waitFor(() => expect(screen.getByTestId('proposal-place').getAttribute('aria-busy')).toBeNull());
    expect(screen.getByTestId<HTMLButtonElement>('proposal-run').disabled).toBe(false);
    expect(createRun).not.toHaveBeenCalled();
    expect(runStepsFor).not.toHaveBeenCalled();
  });

  it('leaves a refused new canvas to the page\'s own toast, and frees its button', async () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard();
    await userEvent.click(screen.getByTestId('proposal-place'));
    await userEvent.click(await screen.findByTestId('proposal-canvas-new'));
    // The routing asks the page for a canvas, and the page reports the create failed (it toasts why itself).
    act(() => {
      useSpaceOpenRequestStore.getState().dispatch({ type: 'target_missing' });
      useSpaceOpenRequestStore.getState().dispatch({ type: 'create_failed' });
    });
    await waitFor(() => expect(screen.getByTestId('proposal-place').getAttribute('aria-busy')).toBeNull());
    expect(fail).not.toHaveBeenCalled();
    expect(screen.getByTestId<HTMLButtonElement>('proposal-place').disabled).toBe(false);
  });

  it('says so when the canvas it picked is gone before it opened, as no page toast does', async () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard();
    await userEvent.click(screen.getByTestId('proposal-place'));
    await userEvent.click(await screen.findByTestId('proposal-canvas-c1'));
    act(() => { useSpaceOpenRequestStore.getState().dispatch({ type: 'target_gone' }); });
    await waitFor(() => expect(fail).toHaveBeenCalledWith(t('chat.proposal.failed')));
  });

  it('says so in a toast when the canvas could not build it', async () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard();
    await userEvent.click(screen.getByTestId('proposal-place'));
    await userEvent.click(await screen.findByTestId('proposal-canvas-c1'));
    act(() => postedSettle()('failed'));
    await waitFor(() => expect(fail).toHaveBeenCalledWith(t('chat.proposal.failed')));
    expect(screen.getByTestId<HTMLButtonElement>('proposal-place').disabled).toBe(false);
  });

  it('says a failure that arrives after the card is gone, once', async () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard();
    await userEvent.click(screen.getByTestId('proposal-place'));
    await userEvent.click(await screen.findByTestId('proposal-canvas-c1'));
    const settle = postedSettle();
    cleanup();
    act(() => settle('failed'));
    expect(fail).toHaveBeenCalledTimes(1);
  });
});

describe('Run', () => {
  const STEPS = [{ step: 1, node_id: 'n2', request: { task_type: 'image' } }];

  /**
   * Press Run, pick a canvas, and let the canvas place the group.
   * @param canvas - The canvas row to pick.
   * @returns Nothing.
   */
  async function runOn(canvas: string): Promise<void> {
    await userEvent.click(screen.getByTestId('proposal-run'));
    await userEvent.click(await screen.findByTestId(`proposal-canvas-${canvas}`));
    const posted = useCanvasStore.getState().pendingProposalPlacement;
    if (posted === null) throw new Error('no proposal posted');
    act(() => posted.settle({ placed: ['n1', 'n2'] }));
  }

  it('places the group, then hands every generation on it to the server once', async () => {
    listModels.mockResolvedValue(CATALOG);
    runStepsFor.mockReturnValue(STEPS);
    createRun.mockResolvedValue({ steps: [] });
    renderCard();
    await runOn('c1');
    await waitFor(() => expect(createRun).toHaveBeenCalledTimes(1));
    expect(runStepsFor).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p1', spaceId: 'c1', proposal: PAIR, nodeIds: ['n1', 'n2'], catalog: expect.anything() }));
    expect(createRun).toHaveBeenCalledWith({ project_id: 'p1', space_id: 'c1', steps: STEPS }, expect.any(String));
  });

  it('runs a voice-over node with no voice picked in the first listed voice, as its panel would', async () => {
    listModels.mockResolvedValue(CATALOG);
    listVoices.mockResolvedValue({ voices: [{ id: 'Alex', name: 'Alex' }] });
    // The real builder asks for the voice an audio node with none picked runs.
    runStepsFor.mockImplementation((input: { firstVoiceOf: (model: string) => { id: string } | null | undefined }) => [
      { step: 1, node_id: 'n2', request: { task_type: 'audio', params: { voice_id: input.firstVoiceOf('tts-model')?.id } } },
    ]);
    createRun.mockResolvedValue({ steps: [] });
    renderCard();
    await runOn('c1');
    await waitFor(() => expect(createRun).toHaveBeenCalledTimes(1));
    expect(createRun).toHaveBeenCalledWith(expect.objectContaining({ steps: [expect.objectContaining({ request: { task_type: 'audio', params: { voice_id: 'Alex' } } })] }), expect.any(String));
    expect(listVoices).toHaveBeenCalledWith('tts-model', { query: '' });
  });

  it('can be run again once a run is over, on another canvas, as a new run', async () => {
    listModels.mockResolvedValue(CATALOG);
    runStepsFor.mockReturnValue(STEPS);
    createRun.mockResolvedValue({ steps: [] });
    renderCard();
    await runOn('c1');
    await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>('proposal-run').disabled).toBe(false));
    await runOn('c2');
    await waitFor(() => expect(createRun).toHaveBeenCalledTimes(2));
    expect(createRun.mock.calls[1]?.[0]).toMatchObject({ space_id: 'c2' });
    expect(createRun.mock.calls[0]?.[1]).not.toBe(createRun.mock.calls[1]?.[1]);
    expect(screen.getByTestId('proposal-run').textContent).toBe(t('chat.proposal.run'));
  });

  it('holds the button while a run is on its way, so a second press sends nothing', async () => {
    listModels.mockResolvedValue(CATALOG);
    runStepsFor.mockReturnValue(STEPS);
    let finish: ((value: unknown) => void) | undefined;
    createRun.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    renderCard();
    await runOn('c1');
    // The pressed button waits visibly; the other is out of reach meanwhile.
    expect(screen.getByTestId('proposal-run').getAttribute('aria-busy')).toBe('true');
    expect(screen.getByTestId<HTMLButtonElement>('proposal-place').disabled).toBe(true);
    await userEvent.click(screen.getByTestId('proposal-run'));
    expect(screen.queryByTestId('proposal-canvas-c1')).toBeNull();
    act(() => finish?.({ steps: [] }));
    await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>('proposal-run').disabled).toBe(false));
    expect(createRun).toHaveBeenCalledTimes(1);
  });

  it('still shows the run on its way after the card is drawn again, so a second press sends nothing', async () => {
    listModels.mockResolvedValue(CATALOG);
    runStepsFor.mockReturnValue(STEPS);
    let finish: ((value: unknown) => void) | undefined;
    createRun.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    renderCard();
    await runOn('c1');
    await waitFor(() => expect(createRun).toHaveBeenCalledTimes(1));
    // The Agent column collapses and opens again: the card is a new component.
    cleanup();
    renderCard();
    expect(screen.getByTestId('proposal-run').getAttribute('aria-busy')).toBe('true');
    await userEvent.click(screen.getByTestId('proposal-run'));
    expect(screen.queryByTestId('proposal-canvas-c1')).toBeNull();
    act(() => finish?.({ steps: [] }));
    await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>('proposal-run').disabled).toBe(false));
    expect(createRun).toHaveBeenCalledTimes(1);
  });

  it('frees Run when the Project is left before the canvas took the group, so it can be pressed again on return', async () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard();
    await userEvent.click(screen.getByTestId('proposal-run'));
    await userEvent.click(await screen.findByTestId('proposal-canvas-c1'));
    expect(screen.getByTestId('proposal-run').getAttribute('aria-busy')).toBe('true');
    // Leaving the Project resets its stores before any canvas took the placement.
    act(() => {
      useCanvasStore.getState().reset();
      useSpaceOpenRequestStore.getState().dispatch({ type: 'reset' });
    });
    await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>('proposal-run').getAttribute('aria-busy')).not.toBe('true'));
    expect(screen.getByTestId<HTMLButtonElement>('proposal-place').disabled).toBe(false);
    expect(createRun).not.toHaveBeenCalled();
  });

  it('frees its buttons when the press is let go with no answer, as when the account changes', async () => {
    listModels.mockResolvedValue(CATALOG);
    runStepsFor.mockReturnValue(STEPS);
    let finish: ((value: unknown) => void) | undefined;
    createRun.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    renderCard();
    await runOn('c1');
    await waitFor(() => expect(createRun).toHaveBeenCalledTimes(1));
    act(() => resetRunOnceForTests());
    act(() => finish?.({ steps: [] }));
    await waitFor(() => expect(screen.getByTestId('proposal-run').getAttribute('aria-busy')).toBeNull());
    expect(screen.getByTestId<HTMLButtonElement>('proposal-place').disabled).toBe(false);
  });

  it('says so in a toast when the server refused the run, and can be pressed again', async () => {
    listModels.mockResolvedValue(CATALOG);
    runStepsFor.mockReturnValue(STEPS);
    createRun.mockRejectedValue(Object.assign(new Error('nope'), { status: 500 }));
    renderCard();
    await runOn('c1');
    await waitFor(() => expect(fail).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId<HTMLButtonElement>('proposal-run').disabled).toBe(false);
  });
});

describe('a press another press overtakes', () => {
  it('posts which button it came from, so a Run opens no panel on the canvas', async () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard();
    await userEvent.click(screen.getByTestId('proposal-run'));
    await userEvent.click(await screen.findByTestId('proposal-canvas-c1'));
    expect(useCanvasStore.getState().pendingProposalPlacement?.kind).toBe('run');
  });

  it('is told it failed, and frees its buttons, when a later press replaces its waiting group', async () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard();
    await userEvent.click(screen.getByTestId('proposal-place'));
    await userEvent.click(await screen.findByTestId('proposal-canvas-c1'));
    act(() => useCanvasStore.getState().requestProposalPlacement({ card: 'call-1', spaceId: 'c2', proposal: PAIR, kind: 'place', settle: vi.fn() }));
    await waitFor(() => expect(fail).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId<HTMLButtonElement>('proposal-place').disabled).toBe(false);
  });

  it('drops its group, and never hands it to another request\u2019s canvas, when that request overtakes its own', async () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard();
    await userEvent.click(screen.getByTestId('proposal-place'));
    await userEvent.click(await screen.findByTestId('proposal-canvas-new'));
    const mine = useCanvasStore.getState().pendingProposalPlacement;
    // Another page action asks for another Space before the new canvas is made.
    act(() => { useSpaceOpenRequestStore.getState().dispatch({ type: 'request', request: { type: 'web_animation', spaceId: 'motion-1' } }); });
    act(() => { useSpaceOpenRequestStore.getState().dispatch({ type: 'target_exists', spaceId: 'motion-1' }); });
    await waitFor(() => expect(fail).toHaveBeenCalledTimes(1));
    expect(mine).not.toBeNull();
    expect(useCanvasStore.getState().pendingProposalPlacement).toBeNull();
    expect(screen.getByTestId<HTMLButtonElement>('proposal-place').disabled).toBe(false);
  });
});

describe('the total next to Run', () => {
  it('sums each generation the answer priced', () => {
    const priced = { ...PAIR, prices: [{ index: 1, estimate: { credits: 4.5, bound: 'exact' } }, { index: 2, estimate: { credits: 3, bound: 'exact' } }] } as CanvasProposal;
    renderCard(priced);
    expect(screen.getByTestId('proposal-total').textContent).toContain(formatCredits(7.5, 'en-US'));
  });

  it('says at least when one generation has no price on this deployment, as the Agent says it', () => {
    const priced = { ...PAIR, prices: [{ index: 1, estimate: { credits: 4.5, bound: 'exact' } }, { index: 2 }] } as CanvasProposal;
    renderCard(priced);
    expect(screen.getByTestId('proposal-total').textContent).toBe(t('chat.proposal.totalAtLeast', { credits: formatCredits(4.5, 'en-US') }));
  });

  it('says about when every run is in the sum but one may cost less and another more, as the Agent says it', () => {
    const priced = { ...PAIR, prices: [{ index: 1, estimate: { credits: 10, bound: 'at_most' } }, { index: 2, estimate: { credits: 4, bound: 'at_least' } }] } as CanvasProposal;
    renderCard(priced);
    expect(screen.getByTestId('proposal-total').textContent).toBe(t('chat.proposal.total', { credits: formatCredits(14, 'en-US') }));
  });

  it('names the runs left out of a sum that may also cost less, as the Agent says it', () => {
    const priced = { ...PAIR, prices: [{ index: 1, estimate: { credits: 10, bound: 'at_most' } }, { index: 2 }] } as CanvasProposal;
    renderCard(priced);
    expect(screen.getByTestId('proposal-total').textContent).toBe(t('chat.proposal.totalLeftOut', { credits: formatCredits(10, 'en-US'), count: 1 }));
  });

  it('reads as one line: the total, then Run, then Place', () => {
    const priced = { ...PAIR, prices: [{ index: 1, estimate: { credits: 4.5, bound: 'exact' } }] } as CanvasProposal;
    renderCard(priced);
    const total = screen.getByTestId('proposal-total');
    const run = screen.getByTestId('proposal-run');
    const place = screen.getByTestId('proposal-place');
    expect(total.compareDocumentPosition(run) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(run.compareDocumentPosition(place) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('marks the total with the credits star every other cost beside a run button carries', () => {
    const priced = { ...PAIR, prices: [{ index: 1, estimate: { credits: 4.5, bound: 'exact' } }] } as CanvasProposal;
    renderCard(priced);
    expect(screen.getByTestId('proposal-total').querySelector('svg.lucide-star')).not.toBeNull();
  });

  it('is left out when nothing was priced', () => {
    renderCard();
    expect(screen.queryByTestId('proposal-total')).toBeNull();
  });
});

describe('the two buttons', () => {
  it('are the land buttons a Document proposal card uses, in the same row', () => {
    renderCard();
    const place = screen.getByTestId('proposal-place');
    const run = screen.getByTestId('proposal-run');
    render(
      <ProposalActions>
        <ProposalAction>shared</ProposalAction>
      </ProposalActions>,
    );
    const shared = screen.getByText('shared').closest('button')!;
    expect(place.className).toBe(shared.className);
    expect(place.parentElement).toBe(run.parentElement);
  });
});

describe('a proposal made from a template (inner#1345)', () => {
  /** A template with two follow-up steps, so it carries a guide text node. */
  const STEPPED: GenerationTemplate = {
    id: 'fixture-stepped',
    anchor: 'final',
    nodes: [{ key: 'final', role: 'generate', type: 'image', mode: 'i2i', model: 'some-model', params: {} }],
    edges: [],
    inputs: [],
    steps: ['split', 'animate'],
    agentNote: 'a fixture',
    goal: 'character',
    triggers: { asks: ['a fixture'], offerWhen: ['a fixture is wanted'] },
  };

  /** English with the fixture's strings added; no locale file carries them. */
  const EN_WITH_FIXTURE = {
    ...en,
    canvas: {
      ...en.canvas,
      template: {
        ...en.canvas.template,
        'fixture-stepped': {
          name: 'Stepped fixture',
          step: { split: 'Split the grid into panels', animate: 'Turn the panels into a video' },
        },
      },
    },
  };

  it('draws the guide text node in full, as words already written', () => {
    setLocaleMessages('en', EN_WITH_FIXTURE as Record<string, unknown>);
    listModels.mockResolvedValue(CATALOG);
    const guide = templateGuideNode(STEPPED, 1);
    if (!guide) throw new Error('a template with steps has a guide');
    renderCard({ ...PAIR, nodes: [...PAIR.nodes, guide], groupName: 'Stepped' });

    expect(screen.getAllByTestId('proposal-words-name').map((el) => el.textContent)).toEqual(['Stepped fixture']);
    const words = screen.getByTestId('proposal-words').textContent ?? '';
    expect(words.split('\n')[0]).toBe('Stepped fixture');
    expect(words).toContain('Split the grid into panels');
    expect(words).toContain('Turn the panels into a video');
    expect(words.indexOf('Split the grid into panels')).toBeLessThan(words.indexOf('Turn the panels into a video'));
  });

  it('draws the guide after what is left to do first, so the card reads in the order the user acts', () => {
    setLocaleMessages('en', EN_WITH_FIXTURE as Record<string, unknown>);
    listModels.mockResolvedValue(CATALOG);
    const guide = templateGuideNode(STEPPED, 1);
    if (!guide) throw new Error('a template with steps has a guide');
    const copy: ProposalNode = { role: 'written', type: 'text', name: 'Your copy', prompt: [{ text: 'Buy it now' }] };
    renderCard({ ...PAIR, nodes: [...PAIR.nodes, copy, guide], groupName: 'Stepped' });

    const todo = screen.getAllByTestId('proposal-todo-group').at(-1)!;
    const [copyWords, guideWords] = screen.getAllByTestId('proposal-words');
    // Other written words keep their place ahead of the to-dos.
    expect(copyWords!.compareDocumentPosition(todo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(todo.compareDocumentPosition(guideWords!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(guideWords!.textContent).toContain('Split the grid into panels');
  });

  it('draws a resource node’s chip as filled, not as a node the user fills in', () => {
    listModels.mockResolvedValue(CATALOG);
    const resource = {
      role: 'source',
      type: 'image',
      name: 'Style',
      resource: 'templates/fixture-stepped/style.png',
    } as ProposalNode;
    renderCard({
      ...PAIR,
      nodes: [resource, PAIR.nodes[1] as ProposalNode],
    });

    const chips = screen.getAllByTestId('proposal-chip');
    expect(chips.map((c) => c.textContent)).toEqual(['Style', 'On white']);
    expect(chips[0]?.className).not.toContain('border-dashed');
  });
});

describe('a card that changes nodes already on a canvas (inner#2039 design 5.4)', () => {
  /** A proposal node, with the fields this change adds to it. */
  type Node = CanvasProposal['nodes'][number];

  /** `Hero`, made a night scene in wide: renamed, its ratio and prompt changed. */
  const EDIT = {
    nodes: [
      {
        existing: 'n-hero',
        role: 'generate',
        type: 'image',
        name: 'Hero night',
        mode: 'i2i',
        model: 'some-model',
        takesPrompt: true,
        params: { aspect_ratio: '16:9' },
        prompt: [{ text: 'a seaside town at night' }],
        before: {
          name: 'Hero',
          generation: { mode: 'i2i', model: 'some-model', params: { aspect_ratio: '1:1', quality: 'high' }, promptsByMode: { i2i: 'a seaside town at morning' } },
        },
      },
    ] as Node[],
    edges: [],
    rationale: 'Make the hero shot a night scene',
    spaceId: 'c1',
    spaceName: 'Storyboard',
  } as CanvasProposal;

  /** A text node's words rewritten. */
  const REWORD = {
    nodes: [
      { existing: 'n-script', role: 'written', type: 'text', name: 'Script', prompt: [{ text: 'Welcome to the party' }], before: { name: 'Script', text: 'Welcome to the launch' } },
    ] as Node[],
    edges: [],
    rationale: 'Make the line warmer',
    spaceId: 'c1',
    spaceName: 'Storyboard',
  } as CanvasProposal;

  /** An upstream node changed and the clip under it run again. */
  const UPSTREAM = {
    nodes: [
      {
        existing: 'n-person',
        role: 'generate',
        type: 'image',
        name: 'Person',
        mode: 'i2i',
        model: 'some-model',
        takesPrompt: true,
        prompt: [{ text: 'a host with short hair' }],
        before: { name: 'Person', generation: { mode: 'i2i', model: 'some-model', params: {}, promptsByMode: { i2i: 'a host with long hair' } } },
      },
      { existing: 'n-clip', role: 'generate', type: 'video', name: 'Talking video', rerun: true, before: { name: 'Talking video', generation: { mode: 'i2v', model: 'clip-model', params: {}, prompt: 'talks' } } },
    ] as Node[],
    edges: [{ fromIndex: 0, toIndex: 1 }],
    rationale: 'Short hair, and the clip again',
    spaceId: 'c1',
    spaceName: 'Storyboard',
  } as CanvasProposal;

  /** A side branch taken out: two nodes and the edge into it. */
  const PRUNE = {
    nodes: [
      { existing: 'n-sketch', role: 'source', type: 'image', name: 'Sketch' },
      { existing: 'n-alt', role: 'generate', type: 'image', name: 'Alt layout', remove: true, before: { name: 'Alt layout' } },
      { existing: 'n-alt2', role: 'generate', type: 'image', name: 'Alt colour', remove: true, before: { name: 'Alt colour' } },
    ] as Node[],
    edges: [],
    removeEdges: [{ fromIndex: 0, toIndex: 1 }],
    rationale: 'Take out the alternative branch',
    spaceId: 'c1',
    spaceName: 'Storyboard',
  } as CanvasProposal;

  /** A new picture made from a photo already on the canvas. */
  const FROM_PHOTO = {
    nodes: [
      { existing: 'n-photo', role: 'source', type: 'image', name: 'Portrait' },
      { role: 'generate', type: 'image', name: 'Watercolour', mode: 'i2i', model: 'some-model', takesPrompt: true, params: {}, prompt: [{ text: 'watercolour of ' }, { ref: 0 }] },
    ] as Node[],
    edges: [{ fromIndex: 0, toIndex: 1 }],
    rationale: 'A watercolour of the portrait',
    spaceId: 'c1',
    spaceName: 'Storyboard',
  } as CanvasProposal;

  /**
   * The texts of every element with a test id inside another.
   * @param within - The container.
   * @param id - The test id.
   * @returns Their texts.
   */
  const textsIn = (within: HTMLElement, id: string): string[] =>
    [...within.querySelectorAll(`[data-testid="${id}"]`)].map((el) => el.textContent ?? '');

  afterEach(() => {
    useCanvasRevealStore.setState({ request: null });
  });

  it('says which canvas it changes', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard(EDIT);

    expect(screen.getByTestId('proposal-where').textContent).toContain('Storyboard');
  });

  it('offers Apply and Apply and run in place of Place and Run', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard(EDIT);

    expect((en as unknown as { chat: { proposal: Record<string, string> } }).chat.proposal.apply).toBe('Apply');
    expect((en as unknown as { chat: { proposal: Record<string, string> } }).chat.proposal.applyAndRun).toBe('Apply and run');
    expect(screen.getByTestId('proposal-apply').textContent).toBe('Apply');
    expect(screen.getByTestId('proposal-apply-run').textContent).toBe('Apply and run');
    expect(screen.queryByTestId('proposal-place')).toBeNull();
    expect(screen.queryByTestId('proposal-run')).toBeNull();
  });

  it('draws the button that runs as the filled one, and the button that only lands as outline', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard(EDIT);
    expect(screen.getByTestId('proposal-apply-run').className).toContain('bg-primary');
    expect(screen.getByTestId('proposal-apply').className).not.toContain('bg-primary');
    cleanup();
    renderCard();
    expect(screen.getByTestId('proposal-run').className).toContain('bg-primary');
    expect(screen.getByTestId('proposal-place').className).not.toContain('bg-primary');
  });

  it('offers only Apply when nothing on the card generates, as a text node rewritten', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard(REWORD);

    expect(screen.getByTestId('proposal-apply').textContent).toBe('Apply');
    expect(screen.queryByTestId('proposal-apply-run')).toBeNull();
  });

  it('keeps Place and Run, and no canvas line, on a card that only places new nodes', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard(PAIR);

    expect(screen.getByTestId('proposal-place').textContent).toBe(t('chat.proposal.place'));
    expect(screen.getByTestId('proposal-run').textContent).toBe(t('chat.proposal.run'));
    expect(screen.queryByTestId('proposal-apply')).toBeNull();
    expect(screen.queryByTestId('proposal-where')).toBeNull();
  });

  it('goes straight to its canvas on Apply, with no canvas menu, and posts the proposal there', async () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard(EDIT);

    await userEvent.click(screen.getByTestId('proposal-apply'));

    expect(screen.queryAllByTestId(/^proposal-canvas-/)).toHaveLength(0);
    expect(useSpaceOpenRequestStore.getState().state).toEqual({ status: 'requesting', request: { type: 'canvas', spaceId: 'c1' } });
    expect(useCanvasStore.getState().pendingProposalPlacement).toEqual({ spaceId: 'c1', proposal: EDIT, card: 'call-1', kind: 'place', settle: expect.any(Function) });
    expect(screen.getByTestId('proposal-apply').getAttribute('aria-busy')).toBe('true');
  });

  it('runs what changed once Apply and run has written it, on its own canvas', async () => {
    listModels.mockResolvedValue(CATALOG);
    const steps = [{ step: 0, node_id: 'n-hero', request: { task_type: 'image' } }];
    runStepsFor.mockReturnValue(steps);
    createRun.mockResolvedValue({ steps: [] });
    renderCard(EDIT);

    await userEvent.click(screen.getByTestId('proposal-apply-run'));
    expect(screen.queryAllByTestId(/^proposal-canvas-/)).toHaveLength(0);
    const posted = useCanvasStore.getState().pendingProposalPlacement;
    expect(posted).toMatchObject({ spaceId: 'c1', kind: 'run' });
    act(() => posted!.settle({ placed: ['n-hero'] }));

    await waitFor(() => expect(createRun).toHaveBeenCalledTimes(1));
    expect(runStepsFor).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p1', spaceId: 'c1', proposal: EDIT, nodeIds: ['n-hero'] }));
    expect(createRun).toHaveBeenCalledWith({ project_id: 'p1', space_id: 'c1', steps }, expect.any(String));
  });

  it('lists only the settings that change, each as old then new', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard(EDIT);

    const [block] = screen.getAllByTestId('proposal-change');
    expect(screen.getAllByTestId('proposal-change')).toHaveLength(1);
    const rows = [...block!.querySelectorAll('[data-testid="proposal-change-row"]')].map((row) => [
      row.querySelector('[data-testid="proposal-change-old"]')?.textContent,
      row.querySelector('[data-testid="proposal-change-new"]')?.textContent,
    ]);
    expect(rows).toEqual([['Hero', 'Hero night'], ['1:1', '16:9']]);
  });

  it('lists no count for a node that sets none, which asks for one already', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard({ ...EDIT, nodes: [{ ...EDIT.nodes[0], outputCount: 1 }] as Node[] } as CanvasProposal);

    const labels = screen.getAllByTestId('proposal-change-row').map((row) => row.firstElementChild?.textContent);
    expect(labels).not.toContain(t('chat.proposal.field.outputCount'));
  });

  it('reads a node that sets no count at its model\'s first, two on a model that makes two a request (inner#2370)', async () => {
    const song = { name: 'suno-song', display_name: 'Suno', modality: 'audio', takes_prompt: true, params: {}, generation_time: 300, outputs_per_run: 2 };
    listModels.mockResolvedValue({ ...CATALOG, audio: [song] });
    const node = { ...EDIT.nodes[0], type: 'audio', mode: 't2m', model: 'suno-song', params: {}, outputCount: 2, before: { name: 'Hero', generation: { mode: 't2m', model: 'suno-song', params: {} } } };
    renderCard({ ...EDIT, nodes: [node] as Node[] });
    await waitFor(() => expect(listModels).toHaveBeenCalled());
    await screen.findAllByTestId('proposal-change-row');

    const labels = screen.getAllByTestId('proposal-change-row').map((row) => row.firstElementChild?.textContent);
    expect(labels).not.toContain(t('chat.proposal.field.outputCount'));
  });

  it('names each setting as its generation panel does, the ratio included', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard(EDIT);

    const rows = screen.getAllByTestId('proposal-change-row').map((row) => row.firstElementChild?.textContent);
    expect(rows).toEqual([t('chat.proposal.field.name'), t('canvas.generatePanel.ratio')]);
  });

  it('names each value as the generation panel does: a mode, a choice, a voice', async () => {
    const speech = {
      name: 'speech', display_name: 'Speech', modality: 'audio', mode: ['tts'], takes_prompt: true,
      params: {
        voice_id: { type: 'enum', remote_source: 'voices' },
        emotion: { type: 'enum', values: ['calm', 'angry'], value_labels: { calm: 'Calm and slow' } },
        instructions: { type: 'text' },
      },
      generation_time: 5,
    };
    listModels.mockResolvedValue({ ...CATALOG, audio: [speech] });
    getVoice.mockImplementation((_model: string, id: string) => Promise.resolve({ id, name: id === 'v-1' ? 'Aria' : 'Bruno' }));
    renderCard({
      ...EDIT,
      nodes: [
        {
          existing: 'n-line', role: 'generate', type: 'audio', name: 'Line', mode: 'tts', model: 'speech', takesPrompt: true,
          params: { voice_id: 'v-2', emotion: 'angry', instructions: 'speak up' },
          before: { name: 'Line', generation: { mode: 'sfx', model: 'speech', params: { voice_id: 'v-1', emotion: 'calm', instructions: 'whisper' } } },
        },
        {
          existing: 'n-hero', role: 'generate', type: 'image', name: 'Hero', mode: 'i2i', model: 'some-model', takesPrompt: true, rerun: true,
          // As a stored card comes back: the database keeps an object's shorter keys first.
          params: { speakers: [{ voice: 'Kore', speaker: 'Ava' }, { voice: 'Puck', speaker: 'Leo' }] },
          before: { name: 'Hero', generation: { mode: 't2i', model: 'some-model', params: { speakers: [] } } },
        },
      ] as Node[],
    } as CanvasProposal);

    await waitFor(() => expect(screen.getByText('Bruno')).toBeTruthy());
    const rows = screen.getAllByTestId('proposal-change-row').map((row) => [
      row.querySelector('[data-testid="proposal-change-old"]')?.textContent,
      row.querySelector('[data-testid="proposal-change-new"]')?.textContent,
    ]);
    expect(rows).toEqual([
      ['Sound Effects', 'Text to Speech'],
      ['Aria', 'Bruno'],
      ['Calm and slow', 'Angry'],
      ['whisper', 'speak up'],
      ['Text to Image', 'Image to Image'],
      ['—', 'Ava · Kore, Leo · Puck'],
    ]);
  });

  it('shows a slot the proposal empties as held, then nothing', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard({
      ...EDIT,
      nodes: [{
        existing: 'n-hero', role: 'generate', type: 'image', name: 'Hero', mode: 'i2i', model: 'some-model', takesPrompt: true, fills: { style_images: [] },
        before: { name: 'Hero', generation: { mode: 'i2i', model: 'some-model', params: {}, slots: { i2i: { style_images: ['https://ours.example/image/old-style.png'] } } } },
      }] as Node[],
    } as CanvasProposal);

    const row = screen.getByTestId('proposal-change-row');
    expect(row.querySelector('[data-testid="proposal-change-old"]')?.textContent).toBe('old-style.png');
    expect(row.querySelector('[data-testid="proposal-change-new"]')?.textContent).toBe('—');
  });

  it('shows the prompt as a word diff, the removed words struck and the new ones added', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard(EDIT);

    const block = screen.getByTestId('proposal-change');
    expect(textsIn(block, 'proposal-removed')).toEqual(['morning']);
    expect(textsIn(block, 'proposal-added')).toEqual(['night']);
    expect(block.querySelector('[data-testid="proposal-removed"]')?.tagName).toBe('DEL');
    expect(block.querySelector('[data-testid="proposal-added"]')?.tagName).toBe('INS');
  });

  it('shows a text node\'s new words as a word diff against its body', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard(REWORD);

    const block = screen.getByTestId('proposal-change');
    expect(textsIn(block, 'proposal-removed')).toEqual(['launch']);
    expect(textsIn(block, 'proposal-added')).toEqual(['party']);
    expect(screen.queryAllByTestId('proposal-change-row')).toEqual([]);
  });

  it('locates a changed node: asks its canvas to show and select it', async () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard(EDIT);

    const block = screen.getByTestId('proposal-change');
    await userEvent.click(block.querySelector<HTMLElement>('[data-testid="proposal-locate"]')!);

    expect(useCanvasRevealStore.getState().request).toEqual({ spaceId: 'c1', nodeId: 'n-hero' });
    // Locating places nothing.
    expect(useCanvasStore.getState().pendingProposalPlacement).toBeNull();
  });

  it('lists under Generate again an existing node that runs with nothing shown changed', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard({
      ...EDIT,
      nodes: [{
        existing: 'n-hero', role: 'generate', type: 'image', name: 'Hero', mode: 'i2i', model: 'some-model', takesPrompt: true,
        params: { aspect_ratio: '1:1' },
        before: { name: 'Hero', generation: { mode: 'i2i', model: 'some-model', params: { aspect_ratio: '1:1' } } },
      }] as Node[],
    } as CanvasProposal);

    expect(screen.queryByTestId('proposal-change')).toBeNull();
    expect(textsIn(screen.getByTestId('proposal-rerun'), 'proposal-rerun-node')).toEqual(['Hero']);
  });

  it('shows a slot filled from another node as a row: what it held, then the node that fills it', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard({
      ...EDIT,
      nodes: [
        { existing: 'n-sketch', role: 'source', type: 'image', name: 'Sketch' },
        {
          existing: 'n-hero', role: 'generate', type: 'image', name: 'Hero', mode: 'i2i', model: 'some-model', takesPrompt: true,
          fills: { style_images: [0] },
          before: { name: 'Hero', generation: { mode: 'i2i', model: 'some-model', params: {}, slots: { i2i: { style_images: ['https://ours.example/image/old-style.png'] } } } },
        },
      ] as Node[],
    } as CanvasProposal);

    const rows = screen.getAllByTestId('proposal-change-row').map((row) => [
      row.querySelector('[data-testid="proposal-change-old"]')?.textContent,
      row.querySelector('[data-testid="proposal-change-new"]')?.textContent,
    ]);
    expect(rows).toEqual([['old-style.png', 'Sketch']]);
    expect(screen.getByTestId('proposal-change-row').firstElementChild?.textContent).toBe(t(STYLE_SLOT.labelKey));
  });

  it('shows a slot an edge from a step goes into as a row: what it held, then the step @\'d', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard({
      ...EDIT,
      nodes: [
        { role: 'generate', type: 'image', name: 'Cat', mode: 'i2i', model: 'some-model', takesPrompt: true, prompt: [{ text: 'a cat' }] },
        {
          existing: 'n-hero', role: 'generate', type: 'image', name: 'Hero', mode: 'i2i', model: 'some-model', takesPrompt: true, rerun: true,
          before: { name: 'Hero', generation: { mode: 'i2i', model: 'some-model', params: {}, slots: { i2i: { style_images: ['https://ours.example/image/old-style.png'] } } } },
        },
      ] as Node[],
      edges: [{ fromIndex: 0, toIndex: 1, into: 'style_images' }],
    } as CanvasProposal);

    const rows = screen.getAllByTestId('proposal-change-row').map((row) => [
      row.querySelector('[data-testid="proposal-change-old"]')?.textContent,
      row.querySelector('[data-testid="proposal-change-new"]')?.textContent,
    ]);
    expect(rows).toEqual([['old-style.png', '@Cat']]);
    // On an Arabic page a bare `@` before a Latin name is drawn behind it, so the two stand apart together (inner#2466).
    const after = screen.getByTestId('proposal-change-new');
    expect([after, ...after.querySelectorAll('*')].filter((one) => one.matches('bdi, [dir]')).map((one) => one.textContent)).toContain('@Cat');
  });

  it('diffs the words against the mode the node switches to', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard({
      ...EDIT,
      nodes: [{
        existing: 'n-hero', role: 'generate', type: 'image', name: 'Hero', mode: 'i2i', model: 'some-model', takesPrompt: true,
        prompt: [{ text: 'keep the blue roof' }],
        before: { name: 'Hero', generation: { mode: 't2i', model: 'some-model', params: {}, promptsByMode: { i2i: 'keep the red roof' } } },
      }] as Node[],
    } as CanvasProposal);

    const block = screen.getByTestId('proposal-change');
    expect(textsIn(block, 'proposal-removed')).toEqual(['red']);
    expect(textsIn(block, 'proposal-added')).toEqual(['blue']);
  });

  it('shows what the slot of the mode the node switches to held, where modes share a param name', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard({
      ...EDIT,
      nodes: [
        { existing: 'n-photo', role: 'source', type: 'image', name: 'Photo' },
        {
          existing: 'n-clip', role: 'generate', type: 'video', name: 'Clip', mode: 'animate', model: 'some-model', takesPrompt: true,
          fills: { image: [0] },
          before: { name: 'Clip', generation: { mode: 'i2v', model: 'some-model', params: {}, slots: { i2v: { image: 'https://ours.example/image/frame.png' }, animate: { image: 'https://ours.example/image/face.png' } } } },
        },
      ] as Node[],
    } as CanvasProposal);

    const rows = screen.getAllByTestId('proposal-change-row').map((row) => row.querySelector('[data-testid="proposal-change-old"]')?.textContent);
    expect(rows).toContain('face.png');
    expect(rows).not.toContain('frame.png');
  });

  it('shows the shots a clip on Single shot keeps aside as the shots the sent ones replace', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard({
      ...EDIT,
      nodes: [{
        existing: 'n-clip', role: 'generate', type: 'video', name: 'Clip', mode: 't2v', model: 'some-model', takesPrompt: true,
        shots: [{ prompt: [{ text: 'in' }], duration: 5 }],
        before: { name: 'Clip', generation: { mode: 't2v', model: 'some-model', params: {}, multiShot: false, prompt: 'one', heldShots: [{ prompt: 'in', duration: 5 }, { prompt: 'kept', duration: 5 }] } },
      }] as Node[],
    } as CanvasProposal);

    expect(textsIn(screen.getByTestId('proposal-change'), 'proposal-removed')).toEqual(['kept']);
  });

  it('shows a clip taken off Multi-shot as a row, and the single prompt it kept aside as the words replaced', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard({
      ...EDIT,
      nodes: [{
        existing: 'n-clip', role: 'generate', type: 'video', name: 'Clip', mode: 't2v', model: 'some-model', takesPrompt: true,
        prompt: [{ text: 'a dog runs' }],
        before: { name: 'Clip', generation: { mode: 't2v', model: 'some-model', params: {}, multiShot: true, promptsByMode: { t2v: 'a cat runs' } } },
      }] as Node[],
    } as CanvasProposal);

    const rows = screen.getAllByTestId('proposal-change-row').map((row) => [
      row.firstElementChild?.textContent,
      row.querySelector('[data-testid="proposal-change-old"]')?.textContent,
      row.querySelector('[data-testid="proposal-change-new"]')?.textContent,
    ]);
    expect(rows).toEqual([['Shots', 'Multi-shot', 'Single shot']]);
    const block = screen.getByTestId('proposal-change');
    expect(textsIn(block, 'proposal-removed')).toEqual(['cat']);
    expect(textsIn(block, 'proposal-added')).toEqual(['dog']);
  });

  it('shows a shot the proposal drops, and a shot whose seconds change', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard({
      ...EDIT,
      nodes: [{
        existing: 'n-clip', role: 'generate', type: 'video', name: 'Clip', mode: 't2v', model: 'some-model', takesPrompt: true,
        shots: [{ prompt: [{ text: 'in' }], duration: 5 }, { prompt: [{ text: 'out' }], duration: 10 }],
        before: { name: 'Clip', generation: { mode: 't2v', model: 'some-model', params: {}, multiShot: true, shots: [{ prompt: 'in', duration: 5 }, { prompt: 'out', duration: 5 }, { prompt: 'gone', duration: 5 }] } },
      }] as Node[],
    } as CanvasProposal);

    const block = screen.getByTestId('proposal-change');
    expect(block.textContent).toContain('Shot 2 · 5s → 10s');
    expect(block.textContent).toContain('Shot 3');
    expect(textsIn(block, 'proposal-removed')).toEqual(['gone']);
  });

  it('shows a dialogue\'s whole script, its notes included, against the lines that replace it', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard({
      ...EDIT,
      nodes: [{
        existing: 'n-talk', role: 'generate', type: 'audio', name: 'Talk', mode: 'tts', model: 'some-model', takesPrompt: true,
        lines: [{ speaker: 1, prompt: [{ text: 'Hi.' }] }, { speaker: 2, prompt: [{ text: 'Hey.' }] }],
        before: { name: 'Talk', generation: { mode: 'tts', model: 'some-model', params: { speakers: [{ speaker: 'Ava', voice: 'Kore' }, { speaker: 'Leo', voice: 'Puck' }] }, promptsByMode: { tts: '[calm]\nAva: Hi.\nLeo: Hello.' } } },
      }] as Node[],
    } as CanvasProposal);

    const block = screen.getByTestId('proposal-change');
    expect(textsIn(block, 'proposal-removed').join('')).toContain('[calm]');
    expect(textsIn(block, 'proposal-removed').join('')).toContain('Hello');
    expect(textsIn(block, 'proposal-added').join('')).toContain('Hey');
  });

  it('shows lyrics a lyrics edge writes into a song node as words against what its mode held', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard({
      ...EDIT,
      nodes: [
        { existing: 'n-song', role: 'generate', type: 'audio', name: 'Song', before: { name: 'Song', generation: { mode: 'song', model: 'singer', params: {}, lyricsByMode: { song: 'old words' } } } },
        { role: 'written', type: 'text', name: 'Verse', prompt: [{ text: 'new words' }] },
      ] as Node[],
      edges: [{ fromIndex: 1, toIndex: 0, into: PANEL_EDITOR_PARAM }],
    } as CanvasProposal);

    const block = screen.getByTestId('proposal-change');
    expect(block.textContent).toContain(t('chat.proposal.field.lyrics'));
    expect(textsIn(block, 'proposal-removed')).toEqual(['old words']);
    expect(textsIn(block, 'proposal-added')).toEqual(['@Verse']);
  });

  it('lists a node to run again on its own, with a locate button', async () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard(UPSTREAM);

    expect(screen.getAllByTestId('proposal-change')).toHaveLength(1);
    const rerun = screen.getByTestId('proposal-rerun');
    expect(textsIn(rerun, 'proposal-rerun-node')).toEqual(['Talking video']);
    await userEvent.click(rerun.querySelector<HTMLElement>('[data-testid="proposal-locate"]')!);
    expect(useCanvasRevealStore.getState().request).toEqual({ spaceId: 'c1', nodeId: 'n-clip' });
  });

  it('lists the nodes and edges it deletes in a block of their own, and strikes the deleted nodes\' chips', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard(PRUNE);

    const deleted = screen.getByTestId('proposal-delete');
    expect(textsIn(deleted, 'proposal-delete-node')).toEqual(['Node: Alt layout', 'Node: Alt colour']);
    expect(textsIn(deleted, 'proposal-delete-edge')).toEqual(['Edge: Sketch → Alt layout']);
    expect(screen.queryByTestId('proposal-change')).toBeNull();
    const chips = screen.getAllByTestId('proposal-chip');
    const removed = chips.filter((chip) => chip.getAttribute('data-removed') === 'true').map((chip) => chip.textContent);
    expect(removed).toEqual(['Alt layout', 'Alt colour']);
  });

  it('marks the chips of nodes already on the canvas, and not the new ones', () => {
    listModels.mockResolvedValue(CATALOG);
    renderCard(FROM_PHOTO);

    const chips = screen.getAllByTestId('proposal-chip');
    expect(chips.map((chip) => [chip.getAttribute('data-existing') === 'true', chip.textContent?.includes('Watercolour') === true])).toEqual([
      [true, false],
      [false, true],
    ]);
  });
});
