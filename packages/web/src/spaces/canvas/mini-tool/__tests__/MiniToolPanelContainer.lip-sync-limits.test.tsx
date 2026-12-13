// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 the lip-sync panel as `CanvasSpace` mounts it (`MiniToolPanelContainer` with no `lipSync` prop), which wires
 * its limits, quote and people itself (restore DD lip-sync web rows on `use-video-tool-models` reading the limits and the
 * model catalog, restored as is, and on `CanvasLimits.lipSync` and this test file, moved to the frame grid; execution design
 * §13.3 release and duration range rows, §13.4 admission and quote and two-model payer key rows, §12.6 payer key price row;
 * tools design §2 acceptance item 3):
 * - the models and ranges come from `GET /canvas/limits` `lipSync` in the provider-sourced shape (`minSeconds`, `maxSeconds`,
 *   null where the binding has no maximum reject), joined to their catalog entries: the picker lists exactly the offered
 *   models that the catalog serves, in the limits' order, the first chosen; Run's range toast names the chosen model's
 *   range and the tracking range;
 * - the people and dialogue caps come from the same answer's `maxPeople` / `maxDialogues` (fixtures use 1 and 3, so the
 *   configured 2 and 8 written into code fail): at the cap the person beyond it and "Add dialogue" are `aria-disabled`, and
 *   a press says why with the server's refusal copy;
 * - the footer shows the server's quote of the planned request the Run would send, never a price of its own; when the
 *   quote says an account key pays a model step, the footer names the key behind the key mark and adds the credits for our
 *   part behind the credits star (§12.6), whichever of the run's two models (SAM3, the lip-sync model) is on that key;
 * - reopening a panel whose draft already holds an accepted people analysis starts no new identification.
 *
 * Removed from the `614229d2a6^` file (restore DD): the failure and retry block, the host panel following the output's
 * failure and "only the latest failure" (all three pin the per-person failure block and retry, superseded by §13.6).
 *
 * Fixture: a 5 s video on a 125-frame 25 fps grid and one dialogue of 3 s audio starting at 0 s in cut_off mode, so the
 * result lasts 3 s and the run uses the source range [0, 3]. The request layer (`apiGet`, `apiPost`) is mocked.
 */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactFlowProvider } from '@xyflow/react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@web/data/api/request', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiGet: http.get,
  apiPost: http.post,
}));
vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('@web/spaces/canvas/_shared/NodePanelMount', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  NodePanelMount: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@web/spaces/canvas/mini-tool/FilmStrip', () => ({ FilmStrip: () => null }));

import { setLocale, t, type ModelCatalog, type ModelEntry } from '@breatic/shared';
import { fingerprintMiniToolAnalysisInput, miniToolPlannedRequestSchema, projectMiniToolAnalysisInput, type MiniToolAnalysisRecord, type VideoToolAnalysisRef, type VideoToolDraftById } from '@breatic/shared/mini-tools';
import { MiniToolPanelContainer } from '../MiniToolPanelContainer';
import type { VideoToolPresentation } from '../video/VideoToolPanelContainer';
import { createVideoToolDraft } from '../video/video-tool-edit';
import { usePlannedVideoQuote } from '../video/use-planned-video-quote';
import type { PlannedVideoFacts } from '../start-planned-video-run';
import { CanvasContext } from '../../canvas-context';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import { addNode, readNodes, type CanvasNodeView } from '@web/data/yjs/canvas-space';
import { commitVideoToolAnalysisRef, commitVideoToolDraft, readVideoToolDraft } from '@web/data/yjs/video-tool-drafts';
import { docName, getDoc, destroyDoc } from '@web/data/yjs/manager';
import { canvasApi } from '@web/data/api/canvas';
import { miniToolAnalysesApi } from '@web/data/api/mini-tool-analyses';
import { canvasSessions } from '@web/stores/canvas-session';
import { resetRunOnceForTests } from '@web/stores/task-actions-in-flight';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { toast } from '@web/lib/toast';
import { formatCreditAmount } from '@web/lib/format-credit-amount';

type Draft = VideoToolDraftById['video.lip-sync'];
type Dialogue = Draft['params']['dialogues'][number];

const projectId = '01000000-0000-4000-8000-000000000021'; const spaceId = '02000000-0000-4000-8000-000000000021';
const nodeId = '10000000-0000-4000-8000-000000000001';
const sourceURL = 'https://assets.example.test/canonical.mp4';
const mediaInfo = { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' };
const source = { nodeId, canonicalURL: sourceURL, mediaInfo };
const analysisRunId = '80000000-0000-4000-8000-000000000001';
const audioId = '40000000-0000-4000-8000-000000000009';
// The selected version's grid: 125 frames at 25 fps (5 s).
const grid = { fps: { numerator: 25, denominator: 1 }, frameCount: 125 };
const PRESENTATION_REF = { source: { toolInputId: 'd'.repeat(64), planSha256: 'f'.repeat(64) } };
const presentation: VideoToolPresentation = { grid, status: 'ready', sourceURL, sourceEpoch: 1, seekEpoch: 1, presentedTime: 0, presentationRef: PRESENTATION_REF };
const profile = { id: 'people', version: '1', weightsHash: null, params: {} };
const ROW_A = '41000000-0000-4000-8000-000000000001'; const ROW_B = '41000000-0000-4000-8000-000000000002'; const ROW_C = '41000000-0000-4000-8000-000000000003';

/**
 * A lip-sync model as the catalog serves it.
 * @param name - The catalog name.
 * @param displayName - The name shown.
 * @returns The entry.
 */
function model(name: string, displayName: string): ModelEntry {
  return { name, display_name: displayName, modality: 'video', mode: 'talking_head', description: 'Lip sync.', guide: '', tier: 'optional', generation_time: 600, takes_prompt: false, params: {}, availability: { upstreams: [] } } as unknown as ModelEntry;
}
// The shipped default is served too, so a list written into code shows it and fails the exact-list assertion.
const CATALOG = { image: [], video: [model('sync-lipsync-3', 'Sync Lipsync 3'), model('lipsync-configured-a', 'Configured A'), model('lipsync-configured-b', 'Configured B')], audio: [], tts: [], three_d: [], total: 3, credit_multiplier: 1 } as unknown as ModelCatalog;
let catalog: ModelCatalog = CATALOG;

type Range = { minSeconds: number; maxSeconds: number | null };
/**
 * `GET /canvas/limits` with the given lip-sync ranges: model A, model B, a model the catalog does not serve, and the
 * tracking model's range.
 * @param first - Model A's range.
 * @param tracking - The tracking model's range.
 * @param caps - The people and dialogue caps.
 * @returns The answer.
 */
function limits(first: Range, tracking: Range, caps: { maxPeople: number; maxDialogues: number } = { maxPeople: 2, maxDialogues: 8 }): Record<string, unknown> {
  return {
    referencePoolCap: 10, nodeHistoryPageSize: 20, understandMaxBytes: 20_971_520, understandLongMediaMaxBytes: 2_147_483_648,
    waveformMaxSeconds: 600, waveformMaxBytes: 200_000_000, quoteDebounceMs: 0,
    lipSync: {
      models: [{ name: 'lipsync-configured-a', ...first }, { name: 'lipsync-configured-b', minSeconds: 1, maxSeconds: null }, { name: 'lipsync-not-served', minSeconds: 1, maxSeconds: 60 }],
      tracking, ...caps,
    },
  };
}
const WIDE = limits({ minSeconds: 1, maxSeconds: 300 }, { minSeconds: 0.5, maxSeconds: 600 });

/**
 * Answers the request layer's reads: the limits and the Project's key plan.
 * @param answer - The limits answer.
 * @param payer - Whose keys pay in this Project.
 * @returns Nothing.
 */
function serve(answer: Record<string, unknown>, payer: 'self' | 'admin' = 'self'): void {
  http.get.mockImplementation(async (path: string): Promise<unknown> => {
    if (path === '/canvas/limits') return structuredClone(answer);
    if (path === `/projects/${projectId}/key-plan`) return { payer, payerUserId: null, llm: { usesAccountKey: false }, models: {}, upstreamNames: {} };
    throw new Error(`Unexpected GET ${path}`);
  });
}

/**
 * A dialogue row bound to the 3 s audio, with this person (or none).
 * @param dialogueId - The row id.
 * @param personId - The bound person, or null.
 * @returns The row.
 */
function dialogue(dialogueId: string, personId: string | null): Dialogue {
  return { dialogueId, personId, analysisRunId: personId === null ? null : analysisRunId, audioInputId: audioId, startTime: 0 };
}

/**
 * Commits a lip-sync draft with these rows over the 3 s audio, with a people analysis that found these people, and opens
 * the lip-sync panel on it.
 * @param rows - The dialogue rows.
 * @param people - The people the analysis found, in detection order.
 * @returns The committed draft.
 */
async function seed(rows: Dialogue[] = [dialogue(ROW_A, 'person-a')], people: readonly string[] = ['person-a']): Promise<Draft> {
  const doc = getDoc(docName.canvasSpace(projectId, spaceId));
  addNode(projectId, spaceId, { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { content: sourceURL, name: 'Source', locked: false, createdAt: 0, createdBy: 'test', attachments: [] } });
  const initial = createVideoToolDraft('video.lip-sync', source, PRESENTATION_REF);
  const draft: Draft = {
    ...initial,
    inputs: [{ inputId: audioId, url: 'https://assets.example.test/voice.m4a', mediaInfo: { duration: 3, mimeType: 'audio/mp4' } }],
    params: { ...initial.params, dialogues: rows },
  };
  commitVideoToolDraft(doc, nodeId, 'video.lip-sync', draft);
  const analysisInput = projectMiniToolAnalysisInput({ kind: 'people', source, params: draft.params, profile });
  const inputFingerprint = await fingerprintMiniToolAnalysisInput(analysisInput);
  const identity = {
    schemaVersion: 1 as const, draftId: draft.draftId, revision: draft.revision, analysisRunId, acceptedAt: '2026-11-06T00:00:00.000001Z',
    binding: { assetId: '70000000-0000-4000-8000-000000000001', contentHash: 'a'.repeat(64), canonicalURL: sourceURL, kind: 'video' as const, mediaInfo },
    analysisInput, inputFingerprint,
  };
  const record = {
    ...identity, kind: 'people', status: 'completed', artifactUnavailable: false, error: null, usage: [],
    result: { ...identity, kind: 'people', anchor: { frameIndex: 0 }, people: people.map((personId, index) => ({ personId, faceBox: { x: 0.1 + index * 0.3, y: 0.1, width: 0.2, height: 0.2 }, artifactRefs: [] })) },
  } as unknown as MiniToolAnalysisRecord;
  vi.spyOn(miniToolAnalysesApi, 'get').mockResolvedValue(record);
  commitVideoToolAnalysisRef(doc, nodeId, { version: 1, toolId: 'video.lip-sync', kind: 'people', draftId: draft.draftId, analysisRunId, inputFingerprint } as Parameters<typeof commitVideoToolAnalysisRef>[2]);
  canvasSessions.of(spaceId).getState().openMiniTool(nodeId, 'video.lip-sync', { sourceContent: sourceURL, params: {} });
  return draft;
}

/**
 * Mounts the panel container as `CanvasSpace` does and waits until the identified person is bound on the first row.
 * @param rows - The draft's dialogue rows (see {@link seed}).
 * @param people - The people the analysis found (see {@link seed}).
 * @returns Nothing.
 */
async function mount(rows?: Dialogue[], people?: readonly string[]): Promise<void> {
  await seed(rows, people);
  const host: CanvasNodeView = { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { handling: false, content: sourceURL, ...mediaInfo } };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(modelCatalogQuery().queryKey, catalog);
  render(<QueryClientProvider client={client}><TooltipProvider><CanvasContext.Provider value={{ projectId, spaceId, readOnly: false, myRole: 'editor', caretProvider: null }}><ReactFlowProvider><MiniToolPanelContainer nodes={[host]} getLastWriteWasLocal={() => false} onRun={vi.fn()} onRunVideo={vi.fn().mockResolvedValue({ kind: 'done', result: {} })} videoPresentation={new Map([[nodeId, presentation]])} /></ReactFlowProvider></CanvasContext.Provider></TooltipProvider></QueryClientProvider>);
  await screen.findAllByText('Person 1');
}

/**
 * A `canvas.miniTool.videoUI.*` message in English.
 * @param key - The key under the video tool namespace.
 * @param params - Its ICU parameters.
 * @returns The message.
 */
function ui(key: string, params?: Record<string, string | number>): string {
  return t(`canvas.miniTool.videoUI.${key}`, params);
}

/**
 * The host's committed lip-sync draft.
 * @returns The draft.
 */
function draftNow(): Draft {
  const reading = readVideoToolDraft(getDoc(docName.canvasSpace(projectId, spaceId)), nodeId, 'video.lip-sync');
  if (reading.state !== 'supported') throw new Error('Expected the committed lip-sync draft');
  return reading.draft as Draft;
}

/**
 * The quote requests posted so far, in order.
 * @returns Their bodies.
 */
function quoteBodies(): Record<string, unknown>[] {
  return http.post.mock.calls.filter(([path]) => path === '/mini-tools/quote').map(([, body]) => body as Record<string, unknown>);
}

/**
 * A line's children in DOM order: an icon by its `data-icon`, anything else by its text.
 * @param line - The line.
 * @returns The sequence.
 */
function sequence(line: HTMLElement): string[] {
  return [...line.childNodes].flatMap((child) => {
    if (child instanceof Element && child.hasAttribute('data-icon')) return [`icon:${child.getAttribute('data-icon')}`];
    const text = child.textContent ?? '';
    return text === '' ? [] : [text];
  });
}

/**
 * The footer's line.
 * @returns The element.
 */
function footer(): HTMLElement {
  return screen.getByTestId('mini-tool-credit');
}

beforeEach(() => {
  setLocale('en');
  catalog = CATALOG;
  vi.clearAllMocks();
  canvasApi.resetLimitsCache();
  // Nothing here should start an analysis; a request would leave the page.
  vi.spyOn(miniToolAnalysesApi, 'start').mockReturnValue(new Promise(() => undefined));
  http.post.mockImplementation(() => new Promise<never>(() => undefined));
});
afterEach(() => { destroyDoc(docName.canvasSpace(projectId, spaceId)); canvasSessions.of(spaceId).getState().closeActivePanel(); canvasApi.resetLimitsCache(); resetRunOnceForTests(); vi.restoreAllMocks(); });

describe('the lip-sync panel reads its models and ranges from the canvas limits (§13.3; restore DD use-video-tool-models row)', () => {
  it('lists exactly the offered models the catalog serves, in the limits order, the first chosen', async () => {
    serve(WIDE);
    await mount();
    const trigger = await waitFor(() => {
      const found = screen.getByTestId('video-lip-sync-controls').querySelector<HTMLElement>('[data-testid="generate-model-trigger"]');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(trigger).toHaveTextContent('Configured A');
    fireEvent.click(trigger);
    expect(screen.getAllByTestId(/^generate-model-option-/).map((option) => option.getAttribute('data-testid'))).toEqual(['generate-model-option-lipsync-configured-a', 'generate-model-option-lipsync-configured-b']);
  });

  it('refuses a 3 s result outside the first offered model range and names that range', async () => {
    serve(limits({ minSeconds: 1.5, maxSeconds: 2.5 }, { minSeconds: 0.5, maxSeconds: 10 }));
    await mount();
    const run = screen.getByTestId('mini-tool-run');
    await waitFor(() => expect(run).toHaveAttribute('aria-disabled', 'true'));
    act(() => run.click());
    expect(toast.warning).toHaveBeenCalledWith(ui('lipSyncDurationRange', { min: 1.5, max: 2.5, duration: 3 }));
  });

  it('refuses a [0, 3] source range outside the tracking range and names that range', async () => {
    serve(limits({ minSeconds: 1, maxSeconds: 10 }, { minSeconds: 0.75, maxSeconds: 2.25 }));
    await mount();
    const run = screen.getByTestId('mini-tool-run');
    await waitFor(() => expect(run).toHaveAttribute('aria-disabled', 'true'));
    act(() => run.click());
    expect(toast.warning).toHaveBeenCalledWith(ui('lipSyncTrackingRange', { min: 0.75, max: 2.25, length: 3 }));
  });
});

describe('the lip-sync panel takes its people and dialogue caps from the canvas limits (§13.4 admission and quote row)', () => {
  const capped = limits({ minSeconds: 1, maxSeconds: 300 }, { minSeconds: 0.5, maxSeconds: 600 }, { maxPeople: 1, maxDialogues: 3 });

  it('refuses a second distinct person with maxPeople 1 and keeps the person already chosen selectable', async () => {
    serve(capped);
    await mount([dialogue(ROW_A, 'person-a'), dialogue(ROW_B, null)], ['person-a', 'person-b']);
    const user = userEvent.setup();
    await user.click(screen.getByTestId(`video-person-${ROW_B}`));
    const second = await screen.findByRole('option', { name: `Person 2${ui('personCapReached', { count: 1 })}` });
    await waitFor(() => expect(second).toHaveAttribute('aria-disabled', 'true'));
    expect(screen.getByRole('option', { name: 'Person 1' })).not.toHaveAttribute('aria-disabled', 'true');
    await user.click(second);
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(t('server.mini_tool.lipSyncTooManyPeople', { max: 1 }));
    expect(draftNow().params.dialogues.find((row) => row.dialogueId === ROW_B)?.personId).toBeNull();
  });

  it('refuses a fourth dialogue row with maxDialogues 3', async () => {
    serve(capped);
    await mount([dialogue(ROW_A, 'person-a'), dialogue(ROW_B, 'person-a'), dialogue(ROW_C, 'person-a')]);
    const add = screen.getByRole('button', { name: ui('addDialogue') });
    await waitFor(() => expect(add).toHaveAttribute('aria-disabled', 'true'));
    expect(add).not.toBeDisabled();
    fireEvent.click(add);
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(t('server.mini_tool.lipSyncTooManyDialogues', { max: 3 }));
    expect(draftNow().params.dialogues).toHaveLength(3);
  });
});

describe('the lip-sync footer shows the server quote of the current draft (§13.4 admission and quote row; §97 D26-1)', () => {
  // The catalog prices the models, so a number the panel worked out itself would show; only the quote may reach the footer.
  const pricing = { base_price: 400_000, formula: '{"total_price": get_duration(video) * base_price}', discount_rate: 100 };
  const PRICED = { ...CATALOG, video: CATALOG.video.map((entry) => ({ ...entry, pricing })) } as unknown as ModelCatalog;
  const QUOTES: Readonly<Record<string, number>> = { 'lipsync-configured-a': 137.5, 'lipsync-configured-b': 260.25 };

  /**
   * Answers each quote with the credits of the model its draft selects (the first offered one by default).
   * @param ownKey - Whether an account key pays a model step.
   * @returns Nothing.
   */
  function answerQuotes(ownKey = false): void {
    http.post.mockImplementation(async (path: string, body: { draft: Draft }): Promise<unknown> => {
      if (path !== '/mini-tools/quote') throw new Error(`Unexpected POST ${path}`);
      return { credits: QUOTES[body.draft.params.modelId ?? 'lipsync-configured-a'], ownKey };
    });
  }

  beforeEach(() => { catalog = PRICED; });

  it('shows the quoted credits and posts the planned request of the current draft, creating no node', async () => {
    answerQuotes();
    serve(WIDE);
    await mount();
    await waitFor(() => expect(sequence(footer())).toEqual(['icon:credits', formatCreditAmount(137.5)]));
    const [body] = quoteBodies();
    expect(miniToolPlannedRequestSchema.safeParse(body).success).toBe(true);
    expect(body).toMatchObject({ tool: 'video.lip-sync', project_id: projectId, space_id: spaceId, presentation_ref: PRESENTATION_REF });
    expect(body!.draft).toEqual(draftNow());
    expect(body!.analysis_refs).toEqual([expect.objectContaining({ toolId: 'video.lip-sync', kind: 'people', analysisRunId })]);
    const outputs = body!.outputs as { outputIndex: number; nodeId: string; recipe: unknown }[];
    expect(outputs).toEqual([{ outputIndex: 0, nodeId: expect.any(String), recipe: { kind: 'lip-sync' } }]);
    expect(outputs[0]!.nodeId).not.toBe(nodeId);
    // A quote is not a run: the output node it names is not put on the canvas yet.
    expect(readNodes(getDoc(docName.canvasSpace(projectId, spaceId))).map((node) => node.id)).toEqual([nodeId]);
  });

  it('quotes the changed draft again, keeping the quoted output node, and shows the new answer', async () => {
    answerQuotes();
    serve(WIDE);
    await mount();
    await waitFor(() => expect(sequence(footer())).toEqual(['icon:credits', formatCreditAmount(137.5)]));
    fireEvent.click(screen.getByTestId('generate-model-trigger'));
    fireEvent.click(screen.getByTestId('generate-model-option-lipsync-configured-b'));
    await waitFor(() => expect(sequence(footer())).toEqual(['icon:credits', formatCreditAmount(260.25)]));
    const latest = quoteBodies().at(-1)!;
    expect((latest.draft as Draft).params.modelId).toBe('lipsync-configured-b');
    expect(latest.draft).toEqual(draftNow());
    expect(latest.outputs).toEqual(quoteBodies()[0]!.outputs);
  });

  it('shows no number while the quote has not answered', async () => {
    serve(WIDE);
    await mount();
    await waitFor(() => expect(quoteBodies()).toHaveLength(1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(footer().textContent ?? '').not.toMatch(/\d/);
  });

  // §13.4 two-model payer key row, §12.6: the run calls SAM3 and the lip-sync model; when the quote says an account key pays
  // a model step, the footer names that key and adds the credits for our part (container work and any model on our keys).
  it.each([
    ['self', 'ownKeyLabel', 'usesOwnKeyProcessing'],
    ['admin', 'studioKeyLabel', 'usesStudioKeyProcessing'],
  ] as const)('on the %s payer\'s key reads key icon, %s, plus, credits star and our credits, with %s on hover', async (payer, label, sentence) => {
    answerQuotes(true);
    serve(WIDE, payer);
    await mount();
    await waitFor(() => expect(sequence(footer())).toEqual(['icon:key', t(`canvas.generatePanel.${label}`), '+', 'icon:credits', formatCreditAmount(137.5)]));
    await userEvent.setup().hover(footer());
    expect((await screen.findAllByText(t(`canvas.generatePanel.${sentence}`))).length).toBeGreaterThan(0);
  });
});

describe('the lip-sync quote shows exactly what the server charges (credit invariant, property)', () => {
  it('shows the quoted credits, as the figure or as our part beside the payer key, and nothing it worked out', async () => {
    serve(WIDE);
    const initial = createVideoToolDraft('video.lip-sync', source, PRESENTATION_REF);
    const draft: Draft = { ...initial, inputs: [{ inputId: audioId, url: 'https://assets.example.test/voice.m4a', mediaInfo: { duration: 3, mimeType: 'audio/mp4' } }],
      params: { ...initial.params, dialogues: [dialogue(ROW_A, 'person-a')] } };
    const peopleRef = { version: 1, toolId: 'video.lip-sync', kind: 'people', draftId: draft.draftId, analysisRunId, inputFingerprint: 'c'.repeat(64) } as unknown as VideoToolAnalysisRef;
    const facts: PlannedVideoFacts = { projectId, spaceId, presentationRef: PRESENTATION_REF, analysisRefs: [peopleRef], grid };
    await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 10_000_000 }).map((cents) => cents / 100), fc.boolean(), async (credits, ownKey) => {
      http.post.mockClear();
      http.post.mockImplementation(async (path: string): Promise<unknown> => {
        if (path !== '/mini-tools/quote') throw new Error(`Unexpected POST ${path}`);
        return { credits, ownKey };
      });
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const wrapper = ({ children }: { children: React.ReactNode }): React.JSX.Element => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
      const view = renderHook(() => usePlannedVideoQuote('video.lip-sync', draft, facts, 0), { wrapper });
      const expected = ownKey
        ? { text: t('canvas.generatePanel.ownKeyLabel'), detail: t('canvas.generatePanel.usesOwnKeyProcessing'), also: formatCreditAmount(credits) }
        : { text: formatCreditAmount(credits) };
      await waitFor(() => {
        const shown: Record<string, unknown> = { ...view.result.current };
        delete shown.outputNodeIds;
        expect(shown).toEqual(expected);
      });
      const body = quoteBodies().at(-1)!;
      expect(miniToolPlannedRequestSchema.safeParse(body).success).toBe(true);
      expect(body.outputs).toEqual([{ outputIndex: 0, nodeId: view.result.current.outputNodeIds[0], recipe: { kind: 'lip-sync' } }]);
      view.unmount();
      client.clear();
    }), { numRuns: 12 });
  });
});

describe('reopening the lip-sync panel keeps its identified people (restore DD lip-sync-limits :583-)', () => {
  it('starts no people analysis and keeps the bound person when the draft already has an accepted one', async () => {
    const started = vi.spyOn(miniToolAnalysesApi, 'start').mockImplementation(() => new Promise(() => undefined));
    serve(WIDE);
    await mount();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
    expect(started).not.toHaveBeenCalled();
    expect(draftNow().params.dialogues.map((row) => row.personId)).toEqual(['person-a']);
  });
});
