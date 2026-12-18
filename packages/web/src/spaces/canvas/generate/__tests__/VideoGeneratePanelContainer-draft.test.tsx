// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Seedance 2.5 drafts in the video generation panel (inner#2410, acceptance 1, 3, 4, 6; design 4.5, 5.4, 6.6).
 *
 * The draft switch is a params toggle row (`draft`) that shows only on a run that goes to our gateway: the model's
 * availability has an exclusive upstream and the payer's key plan does not run the model on its own key (the same rule
 * as relaxed moderation). With it on, the model's `draft_480p` force holds the resolution at 480p: the popover shows
 * 480p and takes no other value, the pill says the draft and 480p, and the estimate is asked for 480p.
 *
 * While the node shows a draft (`data.draft`), the top of the panel carries the "make the final" strip: 1080p or 4K,
 * the final model's estimate from the draft's own duration, ratio and video seconds, and one press that sends
 * `seedance-2.5-draft-final` with `{ draft_of: { taskId, resultIndex }, resolution }` once. An expired draft disables
 * the press and says so; a refusal is a toast; once a result that is no draft lands, the strip is gone.
 */

const LAST_WRITE_LOCAL = (): boolean => true;

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactFlow } from '@xyflow/react';
import type { ModelCatalog, ModelEntry } from '@breatic/shared';
import type { ReactNode } from 'react';
import type * as CreditEstimateModule from '@web/spaces/canvas/generate/use-credit-estimate';

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));

vi.mock('@web/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children?: ReactNode }) => children,
  TooltipTrigger: ({ children }: { children?: ReactNode }) => children,
  TooltipContent: () => null,
  TooltipProvider: ({ children }: { children?: ReactNode }) => children,
}));

vi.mock('@web/data/yjs/use-socket', () => ({
  useSocket: vi.fn(() => ({ provider: null, synced: false, status: 'connecting', authFailedReason: null })),
}));

// The Space size gate the panel's own run asks (`checkAdd`); real unless a case refuses an add.
vi.mock('@web/data/yjs/space-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/data/yjs/space-write')>();
  return { ...actual, checkAdd: vi.fn(actual.checkAdd) };
});

// Every estimate the panel asks for: the model it asks about and the input; the real hook still runs.
const estimated = vi.hoisted(() => [] as { model: string | undefined; params: Record<string, unknown> }[]);
vi.mock('@web/spaces/canvas/generate/use-credit-estimate', async (importOriginal) => {
  const real = await importOriginal<typeof CreditEstimateModule>();
  return {
    ...real,
    useRunCheck: (...args: Parameters<typeof real.useRunCheck>) => {
      estimated.push({ model: args[0]?.name, params: (args[1] as { params: Record<string, unknown> }).params });
      return real.useRunCheck(...args);
    },
  };
});

import * as Y from 'yjs';
import { toast } from 'sonner';

import { VideoGeneratePanelContainer } from '@web/spaces/canvas/generate/VideoGeneratePanelContainer';
import { panelModels } from '@web/spaces/canvas/generate/gateway-params';
import { addNode, getPromptFragment, readCanvasGraph, nodeDataMap } from '@web/data/yjs/canvas-space';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { canvasApi } from '@web/data/api/canvas';
import { CanvasContext, type CanvasContextValue } from '@web/spaces/canvas/canvas-context';
import { modelsApi } from '@web/data/api';
import { byokApi, type KeyPlan } from '@web/data/api/byok';
import { ApiException } from '@web/data/api/types';
import { canvasSessions } from '@web/stores/canvas-session';
import { checkAdd } from '@web/data/yjs/space-write';
import en from '@locales/en.json';

const FINAL = 'seedance-2.5-draft-final';
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
const GATEWAY = { upstreams: [{ upstream: 'orime', weight: 0, configured: true, envVar: 'ORIME_API_KEY' }], exclusive: 'orime' };
const DIRECT = { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: true, envVar: 'WAVESPEED_API_KEY' }] };

/** Seedance 2.5 text-to-video as the catalog serves it with the draft switch (design 5.2). */
const SEEDANCE: ModelEntry = {
  name: 'seedance-2.5-text-to-video',
  display_name: 'Seedance 2.5',
  modality: 'video',
  mode: ['t2v', 'ref'],
  description: '',
  guide: '',
  tier: 'optional',
  generation_time: 600,
  takes_prompt: true,
  params: {
    aspect_ratio: { description: '', values: ['16:9', '9:16', '1:1'], default: '16:9', fill: 'panel' },
    duration: { description: '', values: [4, 8], default: 8, fill: 'panel' },
    resolution: { description: '', values: ['480p', '720p', '1080p', '4k'], default: '720p', value_labels: { '4k': '4K' }, fill: 'panel' },
    draft: { description: '', label: 'Draft', values: [true, false], default: false, fill: 'panel' },
  },
  forces: [{ id: 'draft_480p', when: { flag_on: 'draft' }, set: { resolution: '480p' }, lock: true }],
  availability: GATEWAY,
  pricing_rules: undefined,
} as unknown as ModelEntry;

/** The final model, internal to the catalog (design 5.2). */
const FINAL_ENTRY: ModelEntry = {
  name: FINAL,
  display_name: 'Seedance 2.5 Final',
  modality: 'video',
  mode: 't2v',
  description: '',
  guide: '',
  tier: 'internal',
  generation_time: 600,
  takes_prompt: false,
  params: {
    draft: { description: '', default: null, fill: 'tool' },
    resolution: { description: '', values: ['1080p', '4k'], default: '1080p', value_labels: { '4k': '4K' }, fill: 'panel' },
    duration: { description: '', default: 30, min: 4, max: 30, fill: 'tool' },
    aspect_ratio: { description: '', values: ['16:9', '9:16', '1:1'], default: '16:9', fill: 'tool' },
    video_seconds: { description: '', default: 30, min: 0, max: 30, fill: 'tool' },
  },
  availability: GATEWAY,
  pricing_rules: undefined,
} as unknown as ModelEntry;

/**
 * The catalog the panel reads, with the draft validity it serves (`draft_valid_days`, design 5.2).
 * @param seedance - The Seedance 2.5 entry to serve.
 * @returns The catalog.
 */
function catalog(seedance: ModelEntry = SEEDANCE): ModelCatalog {
  return {
    image: [], video: [seedance, FINAL_ENTRY], audio: [], tts: [], three_d: [], total: 2, credit_multiplier: 1, draft_valid_days: 14,
  } as unknown as ModelCatalog;
}

/**
 * A key plan.
 * @param over - What it says besides.
 * @returns It.
 */
function plan(over: Partial<KeyPlan> = {}): KeyPlan {
  return { payer: 'self', payerUserId: 'u1', llm: { usesAccountKey: false }, relaxedModeration: false, inMainlandChina: false, models: {}, upstreamNames: {}, ...over };
}

/** A payer whose own key runs Seedance 2.5, so the run never reaches our gateway. */
const OWN_KEY = plan({ models: { [SEEDANCE.name]: { upstream: 'wavespeed', availability: DIRECT } } });

/**
 * A draft's info as collab writes it into `data.draft`.
 * @param createdAt - When its result finished.
 * @returns The info.
 */
function draftInfo(createdAt: number): Record<string, unknown> {
  return { taskId: 'task-d', resultIndex: 1, createdAt, duration: 8, aspectRatio: '9:16', videoSeconds: 0 };
}

/**
 * The panel tree.
 * @param data - The target node's data, on both the Yjs side and the view.
 * @returns The element.
 */
function panelTree(data: Record<string, unknown>): React.ReactElement {
  const canvas: CanvasContextValue = { projectId: 'p', spaceId: 's', readOnly: false, myRole: 'editor', caretProvider: null };
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ReactFlow nodes={[{ id: 'target', position: { x: 0, y: 0 }, data: {} }]} edges={[]} panOnDrag={false}>
        <CanvasContext.Provider value={canvas}>
          <VideoGeneratePanelContainer
            projectId='p'
            spaceId='s'
            edges={[]}
            nodes={[
              { id: 'target', type: 'video', data: { handling: false, ...data } },
              { id: 'other', type: 'video', data: { handling: false } },
            ]}
            getLastWriteWasLocal={LAST_WRITE_LOCAL}
            placeTemplate={() => ({ nodeIds: [], rects: [] })}
          />
        </CanvasContext.Provider>
      </ReactFlow>
    </QueryClientProvider>
  );
}

/**
 * Seeds the target node in the canvas document.
 * @param data - Its data.
 */
function seedVideoNode(data: Record<string, unknown>): void {
  addNode('p', 's', {
    id: 'target',
    type: 'video',
    position: { x: 0, y: 0 },
    data: { name: 'V', createdAt: 1000, createdBy: 'u1', locked: false, attachments: [], ...data },
  });
}

/**
 * Opens the panel on the target node holding `data`, once the catalog and the key plan are in.
 * @param data - The node's data.
 * @param keyPlan - The Project's key plan.
 * @param served - The catalog served.
 * @returns The render result.
 */
async function openPanel(data: Record<string, unknown>, keyPlan: KeyPlan = plan(), served: ModelCatalog = catalog()): Promise<ReturnType<typeof render>> {
  vi.spyOn(modelsApi, 'list').mockResolvedValue(served);
  const asked = vi.spyOn(byokApi, 'keyPlan').mockResolvedValue(keyPlan);
  seedVideoNode(data);
  const view = render(panelTree(data));
  act(() => {
    canvasSessions.of('s').getState().openGeneratePanel('target', 'video');
  });
  await screen.findByTestId('generate-video-execute');
  await waitFor(() => expect(asked).toHaveBeenCalled());
  return view;
}

/**
 * A Seedance 2.5 node with these params.
 * @param params - Its params.
 * @returns Its data.
 */
function seedanceNode(params: Record<string, unknown>): Record<string, unknown> {
  return { mode: 't2v', model: SEEDANCE.name, paramsByModel: { [SEEDANCE.name]: params } };
}

/**
 * Writes a prompt into the seeded node so the run can go.
 * @param text - The prompt.
 */
function typePrompt(text: string): void {
  const fragment = getPromptFragment('p', 's', 'target', 't2v');
  if (!fragment) throw new Error('seedVideoNode must run first');
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  fragment.insert(0, [paragraph]);
}

beforeEach(() => {
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.warning).mockClear();
  estimated.length = 0;
  _resetForTests();
  canvasSessions.of('s').setState({ panelHostId: null, panelKind: null, pickSession: null });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('which panels show the draft switch (acceptance 1, 6; design 4.5)', () => {
  // [case, model availability, key plan, whether the switch shows]
  const CASES: Array<[string, ModelEntry, KeyPlan | undefined, boolean]> = [
    ['the run goes to our gateway', SEEDANCE, plan(), true],
    ['the deployment has no gateway', { ...SEEDANCE, availability: DIRECT }, plan(), false],
    ['the payer\'s own key runs the model', SEEDANCE, OWN_KEY, false],
    ['the key plan is not read yet', SEEDANCE, undefined, false],
  ];

  it.each(CASES)('panelModels when %s', (_name, entry, keyPlan, shows) => {
    const [shown] = panelModels([entry], keyPlan);
    expect(Object.hasOwn(shown?.params ?? {}, 'draft')).toBe(shows);
  });

  it('draws the switch in the params popover, saying it is 480p and how long it lasts, for a run on our gateway', async () => {
    await openPanel(seedanceNode({ draft: false }));
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    const toggle = await screen.findByTestId('generate-param-draft-toggle');
    expect(toggle).toBeInTheDocument();
    const hint = screen.getByTestId('generate-param-draft-toggle-hint').textContent ?? '';
    expect(hint).toContain('480p');
    expect(hint).toContain('14');
  });

  it('draws no switch on a deployment without our gateway', async () => {
    await openPanel(seedanceNode({ draft: false }), plan(), catalog({ ...SEEDANCE, availability: DIRECT }));
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    await screen.findByTestId('generate-video-resolution-option-720p');
    expect(screen.queryByTestId('generate-param-draft-toggle')).toBeNull();
  });

  it('draws no switch when the payer\'s own key runs the model', async () => {
    await openPanel(seedanceNode({ draft: false }), OWN_KEY);
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    await screen.findByTestId('generate-video-resolution-option-720p');
    expect(screen.queryByTestId('generate-param-draft-toggle')).toBeNull();
  });
});

describe('a draft holds the resolution at 480p (acceptance 1; design 5.4 forced values)', () => {
  it('shows 480p as the resolution, whatever the node held before the switch went on', async () => {
    await openPanel(seedanceNode({ draft: true, resolution: '1080p' }));
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    expect(await screen.findByTestId('generate-video-resolution-option-480p')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('generate-video-resolution-option-1080p')).toHaveAttribute('aria-current', 'false');
  });

  it('takes no other resolution while the switch is on', async () => {
    await openPanel(seedanceNode({ draft: true, resolution: '480p' }));
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    for (const other of ['720p', '1080p', '4k']) {
      const option = await screen.findByTestId(`generate-video-resolution-option-${other}`);
      expect(option.hasAttribute('disabled') || option.getAttribute('aria-disabled') === 'true', other).toBe(true);
      fireEvent.click(option);
    }
    const data = readCanvasGraph('p', 's').nodes.find((n) => n.id === 'target')?.data as { paramsByModel?: Record<string, Record<string, unknown>> };
    expect(data.paramsByModel?.[SEEDANCE.name]?.resolution).toBe('480p');
  });

  it('asks the estimate for 480p', async () => {
    await openPanel(seedanceNode({ draft: true, resolution: '1080p' }));
    await waitFor(() => expect(estimated.filter((e) => e.model === SEEDANCE.name).at(-1)?.params.resolution).toBe('480p'));
    expect(estimated.filter((e) => e.model === SEEDANCE.name).at(-1)?.params.draft).toBe(true);
  });

  it('names the draft first on the params pill, then the ratio, 480p and the duration', async () => {
    await openPanel(seedanceNode({ draft: true, resolution: '1080p', aspect_ratio: '9:16', duration: 8 }));
    const pill = screen.getByTestId('generate-video-params-trigger');
    await waitFor(() => expect(pill.textContent).toContain('480p'));
    expect(pill.textContent).toBe('Draft · 9:16 · 480p · 8s');
  });

  it('puts the draft switch before the resolution in the params popover', async () => {
    await openPanel(seedanceNode({ draft: false, resolution: '720p' }));
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    const toggle = await screen.findByTestId('generate-param-draft-toggle');
    const resolution = screen.getByTestId('generate-video-resolution-option-720p');
    expect(toggle.compareDocumentPosition(resolution) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says the draft and 480p on the params pill', async () => {
    await openPanel(seedanceNode({ draft: true, resolution: '1080p' }));
    const pill = screen.getByTestId('generate-video-params-trigger');
    await waitFor(() => expect(pill.textContent).toContain('480p'));
    expect(pill.textContent).toContain('Draft');
    expect(pill.textContent).not.toContain('1080p');
  });

  it('says beside 480p that it makes no final while the switch is off (visual review, inner#2425)', async () => {
    await openPanel(seedanceNode({ draft: false, resolution: '720p' }));
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    const note = await screen.findByTestId('generate-video-resolution-note-480p');
    expect(note.textContent).toContain('480p');
  });

  it('writes no 480p note while the switch is on and holds 480p', async () => {
    await openPanel(seedanceNode({ draft: true, resolution: '480p' }));
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    await screen.findByTestId('generate-video-resolution-option-480p');
    expect(screen.queryByTestId('generate-video-resolution-note-480p')).toBeNull();
  });

  it('writes no 480p note where the switch is not shown', async () => {
    await openPanel(seedanceNode({ draft: false }), plan(), catalog({ ...SEEDANCE, availability: DIRECT }));
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    await screen.findByTestId('generate-video-resolution-option-720p');
    expect(screen.queryByTestId('generate-video-resolution-note-480p')).toBeNull();
  });

  it('leaves the resolution as picked with the switch off', async () => {
    await openPanel(seedanceNode({ draft: false, resolution: '1080p' }));
    fireEvent.click(screen.getByTestId('generate-video-params-trigger'));
    expect(await screen.findByTestId('generate-video-resolution-option-1080p')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('generate-param-draft-toggle-hint').textContent).toContain('480p');
  });
});

describe('the strip of a Kling 4.5 draft makes the Kling 4.5 final (inner#2425)', () => {
  const KLING_FINAL = 'kling-v4.5-preview-draft-final';
  const KLING_FINAL_ENTRY = {
    ...FINAL_ENTRY,
    name: KLING_FINAL,
    display_name: 'Kling 4.5 Preview',
    params: {
      draft: { description: '', default: null, fill: 'tool' },
      resolution: { description: '', values: ['1080p'], default: '1080p', fill: 'panel' },
      duration: { description: '', default: 45, min: 3, max: 45, fill: 'tool' },
    },
  } as unknown as ModelEntry;
  const served = { ...catalog(), video: [SEEDANCE, FINAL_ENTRY, KLING_FINAL_ENTRY], total: 3 } as unknown as ModelCatalog;
  const klingDraft = { taskId: 'task-k', resultIndex: 0, createdAt: NOW - DAY, duration: 12, aspectRatio: '4:3', videoSeconds: 0, finalModel: KLING_FINAL };

  it('estimates the Kling final on the resolution and the draft\'s length alone, offering 1080p only', async () => {
    await openPanel({ draft: klingDraft }, plan(), served);
    const strip = await screen.findByTestId('draft-final-strip');
    expect(within(strip).queryByText('4K')).toBeNull();
    await waitFor(() => expect(estimated.filter((e) => e.model === KLING_FINAL).at(-1)?.params).toEqual({ resolution: '1080p', duration: 12 }));
  });

  it('writes the one resolution the Kling final makes as text beside the title, with no option to press (visual review, inner#2425)', async () => {
    await openPanel({ draft: klingDraft }, plan(), served);
    const strip = await screen.findByTestId('draft-final-strip');
    expect(within(strip).queryByTestId('draft-final-resolution')).toBeNull();
    expect(within(strip).getByTestId('draft-final-resolution-fixed').textContent).toContain('1080p');
  });

  it('names the model that makes the final at the head of its note, the draft\'s final whatever the node now picks (inner#2425)', async () => {
    await openPanel({ draft: klingDraft }, plan(), served);
    expect((await screen.findByTestId('draft-final-note')).textContent).toMatch(/^With Kling 4\.5 Preview, /);
  });

  it('keeps the options for a final that makes more than one resolution', async () => {
    await openPanel({ draft: draftInfo(NOW - DAY) }, plan(), served);
    const strip = await screen.findByTestId('draft-final-strip');
    expect(within(strip).getByTestId('draft-final-resolution')).toBeInTheDocument();
    expect(within(strip).queryByTestId('draft-final-resolution-fixed')).toBeNull();
  });

  it('sends the Kling final for the draft the node shows', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({ id: 't-final' } as Awaited<ReturnType<typeof canvasApi.createTask>>);
    await openPanel({ draft: klingDraft }, plan(), served);
    fireEvent.click(await screen.findByTestId('draft-final-execute'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]).toMatchObject({ model: KLING_FINAL, params: { draft_of: { taskId: 'task-k', resultIndex: 0 }, resolution: '1080p' } });
  });

  it('offers the Kling final\'s own resolution once the node\'s draft turns from a Seedance one into a Kling one', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({ id: 't-final' } as Awaited<ReturnType<typeof canvasApi.createTask>>);
    const view = await openPanel({ draft: draftInfo(NOW - DAY) }, plan(), served);
    fireEvent.click(within(await screen.findByTestId('draft-final-resolution')).getByText('4K'));

    act(() => {
      const node = nodeDataMap(getDoc(docName.canvasSpace('p', 's')), 'target');
      getDoc(docName.canvasSpace('p', 's')).transact(() => node?.set('draft', klingDraft));
    });
    view.rerender(panelTree({ draft: klingDraft }));

    await waitFor(() => expect(within(screen.getByTestId('draft-final-strip')).queryByText('4K')).toBeNull());
    fireEvent.click(screen.getByTestId('draft-final-execute'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]).toMatchObject({ model: KLING_FINAL, params: { resolution: '1080p' } });
  });

  it('makes the Seedance 2.5 final of a draft written before drafts named their final', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({ id: 't-final' } as Awaited<ReturnType<typeof canvasApi.createTask>>);
    await openPanel({ draft: draftInfo(NOW - DAY) }, plan(), served);
    fireEvent.click(await screen.findByTestId('draft-final-execute'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]).toMatchObject({ model: FINAL });
  });
});

describe('the "make the final" strip (acceptance 3, 4; design 6.6)', () => {
  it('shows while the node holds a draft, 1080p picked, with the final model\'s estimate from the draft', async () => {
    await openPanel({ ...seedanceNode({ draft: true }), draft: draftInfo(NOW - 3 * DAY) });
    const strip = await screen.findByTestId('draft-final-strip');
    expect(within(strip).getByTestId('draft-final-resolution')).toBeInTheDocument();
    expect(within(strip).getByTestId('draft-final-execute')).not.toBeDisabled();
    await waitFor(() => expect(estimated.filter((e) => e.model === FINAL).at(-1)?.params).toMatchObject({
      resolution: '1080p', duration: 8, aspect_ratio: '9:16', video_seconds: 0,
    }));
  });

  it('asks the estimate again for 4K once 4K is picked', async () => {
    await openPanel({ ...seedanceNode({ draft: true }), draft: draftInfo(NOW - DAY) });
    const choice = await screen.findByTestId('draft-final-resolution');
    fireEvent.click(within(choice).getByText('4K'));
    await waitFor(() => expect(estimated.filter((e) => e.model === FINAL).at(-1)?.params.resolution).toBe('4k'));
  });

  it('shows on a node that holds a draft and no model of its own', async () => {
    await openPanel({ draft: draftInfo(NOW - DAY) });
    expect(await screen.findByTestId('draft-final-strip')).toBeInTheDocument();
  });

  it('sends the final once, for the draft the node shows, waiting on the press until the server answers', async () => {
    let finish: (() => void) | undefined;
    const create = vi.spyOn(canvasApi, 'createTask').mockImplementation(
      () => new Promise((resolve) => {
        finish = () => resolve({ id: 't-final' } as Awaited<ReturnType<typeof canvasApi.createTask>>);
      }),
    );
    await openPanel({ ...seedanceNode({ draft: true }), draft: draftInfo(NOW - DAY) });
    const press = await screen.findByTestId('draft-final-execute');

    fireEvent.click(press);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('draft-final-execute')).toHaveAttribute('aria-busy', 'true'));
    fireEvent.click(screen.getByTestId('draft-final-execute'));
    expect(create).toHaveBeenCalledTimes(1);

    const body = create.mock.calls[0]?.[0] as { model?: string; task_type?: string; node_ids?: string[]; params: Record<string, unknown> };
    expect(body).toMatchObject({ model: FINAL, task_type: 'video', node_ids: ['target'] });
    expect(body.params).toEqual({ draft_of: { taskId: 'task-d', resultIndex: 1 }, resolution: '1080p' });
    await act(async () => {
      finish?.();
    });
  });

  it('sends 4K when 4K is picked', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({ id: 't-final' } as Awaited<ReturnType<typeof canvasApi.createTask>>);
    await openPanel({ ...seedanceNode({ draft: true }), draft: draftInfo(NOW - DAY) });
    fireEvent.click(within(await screen.findByTestId('draft-final-resolution')).getByText('4K'));
    fireEvent.click(screen.getByTestId('draft-final-execute'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect((create.mock.calls[0]?.[0] as { params: Record<string, unknown> }).params).toEqual({ draft_of: { taskId: 'task-d', resultIndex: 1 }, resolution: '4k' });
  });

  it('says an expired draft must be made again and takes no press (14 days, acceptance 4)', async () => {
    const create = vi.spyOn(canvasApi, 'createTask');
    await openPanel({ ...seedanceNode({ draft: true }), draft: draftInfo(NOW - 14 * DAY - 60_000) });
    expect(await screen.findByTestId('draft-final-expired')).toBeInTheDocument();
    const press = screen.getByTestId('draft-final-execute');
    expect(press).toBeDisabled();
    fireEvent.click(press);
    expect(create).not.toHaveBeenCalled();
  });

  it('is still open one minute before the draft expires', async () => {
    await openPanel({ ...seedanceNode({ draft: true }), draft: draftInfo(NOW - 14 * DAY + 60_000) });
    expect(await screen.findByTestId('draft-final-execute')).not.toBeDisabled();
    expect(screen.queryByTestId('draft-final-expired')).toBeNull();
  });

  it('shows the server\'s refusal as an error toast and lets the user press again', async () => {
    const refusal = new ApiException({ status: 422, message: 'This draft can no longer make a final. Make a new draft.', fromServer: true });
    const create = vi.spyOn(canvasApi, 'createTask').mockRejectedValueOnce(refusal).mockResolvedValueOnce({ id: 't-final' } as Awaited<ReturnType<typeof canvasApi.createTask>>);
    await openPanel({ ...seedanceNode({ draft: true }), draft: draftInfo(NOW - DAY) });
    fireEvent.click(await screen.findByTestId('draft-final-execute'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('This draft can no longer make a final. Make a new draft.', expect.anything()));
    await waitFor(() => expect(screen.getByTestId('draft-final-execute')).not.toHaveAttribute('aria-busy', 'true'));
    fireEvent.click(screen.getByTestId('draft-final-execute'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  });

  it('warns and sends nothing when the node is locked', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({ id: 't-final' } as Awaited<ReturnType<typeof canvasApi.createTask>>);
    await openPanel({ ...seedanceNode({ draft: true }), draft: draftInfo(NOW - DAY), locked: true });
    fireEvent.click(await screen.findByTestId('draft-final-execute'));
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(en.canvas.gate.locked, expect.anything()));
    await act(async () => {
      await Promise.resolve();
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('sends nothing when the Space cannot take an add', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({ id: 't-final' } as Awaited<ReturnType<typeof canvasApi.createTask>>);
    await openPanel({ ...seedanceNode({ draft: true }), draft: draftInfo(NOW - DAY) });
    const real = vi.mocked(checkAdd).getMockImplementation()!;
    vi.mocked(checkAdd).mockImplementation(() => ({ ok: false, reason: 'full' }) as never);
    try {
      fireEvent.click(await screen.findByTestId('draft-final-execute'));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    } finally {
      vi.mocked(checkAdd).mockImplementation(real);
    }
    expect(create).not.toHaveBeenCalled();
    expect(vi.mocked(checkAdd)).toHaveBeenCalledWith(docName.canvasSpace('p', 's'));
  });

  it('is gone once a result that is no draft lands on the node', async () => {
    const data = { ...seedanceNode({ draft: true }), content: 'https://assets.example.test/draft.mp4', draft: draftInfo(NOW - DAY) };
    const view = await openPanel(data);
    expect(await screen.findByTestId('draft-final-strip')).toBeInTheDocument();

    const landed = { ...data, content: 'https://assets.example.test/final.mp4' } as Record<string, unknown>;
    delete landed.draft;
    act(() => {
      const node = nodeDataMap(getDoc(docName.canvasSpace('p', 's')), 'target');
      getDoc(docName.canvasSpace('p', 's')).transact(() => {
        node?.set('content', 'https://assets.example.test/final.mp4');
        node?.delete('draft');
      });
    });
    view.rerender(panelTree(landed));

    await waitFor(() => expect(screen.queryByTestId('draft-final-strip')).toBeNull());
    expect(screen.getByTestId('generate-video-execute')).toBeInTheDocument();
  });
});

describe('a run with the switch on sends the draft (acceptance 1)', () => {
  it('sends draft: true and 480p', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({ id: 't1' } as Awaited<ReturnType<typeof canvasApi.createTask>>);
    await openPanel(seedanceNode({ draft: true, resolution: '1080p' }));
    typePrompt('a paper boat');
    const execute = screen.getByTestId('generate-video-execute');
    await waitFor(() => expect(execute).not.toBeDisabled());
    fireEvent.click(execute);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect((create.mock.calls[0]?.[0] as { params: Record<string, unknown> }).params).toMatchObject({ draft: true, resolution: '480p' });
  });

  it('sends draft: false where the switch is not shown, whatever the node holds', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({ id: 't1' } as Awaited<ReturnType<typeof canvasApi.createTask>>);
    await openPanel(seedanceNode({ draft: true, resolution: '1080p' }), OWN_KEY);
    typePrompt('a paper boat');
    const execute = screen.getByTestId('generate-video-execute');
    await waitFor(() => expect(execute).not.toBeDisabled());
    fireEvent.click(execute);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect((create.mock.calls[0]?.[0] as { params: Record<string, unknown> }).params).toMatchObject({ draft: false, resolution: '1080p' });
  });
});
