// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TextToolRunDetail, TextToolRunSummary } from '@breatic/shared';
import { Button } from '@web/components/ui/button';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { TextResultsOpenButton, useTextResults, type TextResultDocumentAdapter } from '@web/features/text-results/text-results-context';
import { ApiException } from '@web/data/api/types';
import { useUIStore } from '@web/stores/ui';

const api = vi.hoisted(() => ({ listRuns: vi.fn(), getRun: vi.fn() }));
vi.mock('@web/data/api/text-tools', () => ({ textToolsApi: api }));
vi.mock('@web/lib/toast', () => ({ toast: { error: vi.fn(), warning: vi.fn() } }));
// These tests own the controller, not the schema-based result renderer.
vi.mock('@web/spaces/document/DocumentAiDialog', () => ({ DocumentAiResultPreview: ({ text }: { text: string }) => <div data-testid='saved-result-preview'>{text}</div> }));

import { ProjectTextResults } from '../ProjectTextResults';

const run: TextToolRunDetail = { id: 'run-one', spaceId: 'deleted-document', tool: 'polish', status: 'completed', createdAt: '2026-11-30T00:00:00Z', finishedAt: '2026-11-30T00:01:00Z', result: 'Saved private answer', options: {}, knownUsage: { tokens: 10 } };
const summary: TextToolRunSummary = { id: run.id, spaceId: run.spaceId, tool: run.tool, status: run.status, createdAt: run.createdAt, finishedAt: run.finishedAt, options: run.options };
const canvas = [{ id: 'canvas-c', name: 'Canvas C' }];

/** A Document entrance and optional current adapter under the shared provider. */
function Entrances({ adapter }: { adapter?: TextResultDocumentAdapter }): React.JSX.Element {
  const context = useTextResults();
  const register = context?.registerDocument;
  React.useEffect(() => adapter === undefined || register === undefined ? undefined : register(adapter), [adapter, register]);
  const document = React.useCallback((): void => { context?.open({ kind: 'document', spaceId: 'current-document' }); }, [context]);
  return <><TextResultsOpenButton /><Button onClick={document}>Document records</Button></>;
}

/** Mount a Project with or without a writable Document, using production controller code. */
function tree(options: { currentDocumentId?: string | null; readable?: boolean; adapter?: TextResultDocumentAdapter } = {}): React.JSX.Element {
  return <TooltipProvider><ProjectTextResults projectId='project-one' userId='actor-one' currentDocumentId={options.currentDocumentId ?? null} readable={options.readable ?? true} spaces={canvas} provider={null}><Entrances adapter={options.adapter} /></ProjectTextResults></TooltipProvider>;
}

/** Open the Project-level list and its first record. */
async function openResult(): Promise<void> {
  fireEvent.click(screen.getByTestId('project-text-records'));
  fireEvent.click(await screen.findByTestId('text-record-row'));
  await screen.findByTestId('saved-result-preview');
}

beforeEach(() => {
  vi.clearAllMocks(); useUIStore.setState({ activeOverlayId: null });
  api.listRuns.mockResolvedValue({ runs: [summary], hasMore: false, nextCursor: null });
  api.getRun.mockResolvedValue(run);
});

describe('one Project record controller', () => {
  it('labels and closes the saved result through its translated close action', async () => {
    render(tree()); await openResult();
    fireEvent.click(within(screen.getByTestId('text-record-detail')).getByRole('button', { name: 'Close', exact: true }));
    expect(screen.queryByTestId('text-record-detail')).toBeNull();
    expect(screen.getByTestId('text-record-row')).toBeVisible();
    fireEvent.click(screen.getByTestId('text-record-row'));
    expect(await screen.findByTestId('saved-result-preview')).toHaveTextContent(run.result);
  });
  it('reads an own result with only Canvas remaining, including a missing source Document', async () => {
    render(tree()); await openResult();
    expect(api.listRuns.mock.calls).toEqual([['project-one', undefined, undefined]]);
    expect(api.getRun.mock.calls).toEqual([['project-one', 'run-one']]);
    expect(screen.getByTestId('saved-result-preview')).toHaveTextContent(run.result);
    expect(screen.getAllByText(/Original Document unavailable/).length).toBe(2);
    expect(screen.getByRole('button', { name: 'Use current target' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Insert after current paragraph' })).toBeDisabled();
  });
  it('uses the same list for Project and Document entrances with the correct scope', async () => {
    render(tree({ currentDocumentId: 'current-document' }));
    fireEvent.click(screen.getByText('Document records'));
    await screen.findByTestId('text-record-row');
    expect(api.listRuns.mock.calls.at(-1)).toEqual(['project-one', 'current-document', undefined]);
    fireEvent.click(screen.getByTestId('project-text-records'));
    await waitFor(() => expect(api.listRuns.mock.calls.at(-1)).toEqual(['project-one', undefined, undefined]));
    expect(screen.getAllByTestId('project-text-record-panel')).toHaveLength(1);
  });
  it('keeps a known terminal result on a failed reread and never regenerates it', async () => {
    render(tree()); await openResult();
    api.getRun.mockRejectedValueOnce(new Error('Read unavailable'));
    const detail = screen.getByTestId('text-record-detail');
    fireEvent.click(within(detail).getByRole('button', { name: 'Read again' }));
    expect(await within(detail).findByRole('alert')).toHaveTextContent('Last known result');
    expect(screen.getByTestId('saved-result-preview')).toHaveTextContent(run.result);
    expect(Object.keys(api)).toEqual(['listRuns', 'getRun']);
  });
  it('clears protected content after a current permission refusal', async () => {
    render(tree()); await openResult();
    api.getRun.mockRejectedValueOnce(new ApiException({ status: 403, message: 'Refused' }));
    fireEvent.click(within(screen.getByTestId('text-record-detail')).getByRole('button', { name: 'Read again' }));
    await waitFor(() => expect(screen.queryByTestId('saved-result-preview')).toBeNull());
    expect(screen.queryByTestId('text-record-row')).toBeNull();
  });
  it('clears identity-lost content and ignores its later in-flight read answer', async () => {
    const mounted = render(tree()); await openResult();
    let finish!: (value: TextToolRunDetail) => void;
    api.getRun.mockImplementationOnce(() => new Promise<TextToolRunDetail>((resolve) => { finish = resolve; }));
    fireEvent.click(within(screen.getByTestId('text-record-detail')).getByRole('button', { name: 'Read again' }));
    mounted.rerender(tree({ readable: false }));
    await waitFor(() => expect(screen.queryByTestId('saved-result-preview')).toBeNull());
    await act(async () => { finish(run); await Promise.resolve(); });
    expect(screen.queryByTestId('saved-result-preview')).toBeNull();
  });
  it('requires an explicit current target and clears it when switching to Canvas', async () => {
    const adapter: TextResultDocumentAdapter = { spaceId: 'current-document', canWrite: () => true, bind: vi.fn((): 'range' => 'range'), targetKind: () => 'range', clear: vi.fn(), apply: vi.fn(async () => true) };
    const mounted = render(tree({ currentDocumentId: 'current-document', adapter })); await openResult();
    expect(screen.getByRole('button', { name: 'Replace current selection' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Use current target' }));
    expect(screen.getByRole('button', { name: 'Replace current selection' })).not.toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Replace current selection' }));
    await waitFor(() => expect(adapter.apply).toHaveBeenCalledWith(run, 'replace'));
    expect(api.getRun).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('text-record-row')); await screen.findByTestId('saved-result-preview');
    fireEvent.click(screen.getByRole('button', { name: 'Use current target' }));
    mounted.rerender(tree({ adapter }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Replace current selection' })).toBeDisabled());
    expect(screen.getByTestId('saved-result-preview')).toHaveTextContent(run.result);
  });
});
