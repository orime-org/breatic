// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A Generate press closes the panel open on its node when the answer comes
 * back (inner#1490 A1), whichever opening of the Space that panel is in. An
 * accepted press also takes away a failure line an earlier upload or tool left
 * on the node (inner#1303 §6.7); a refused one leaves it.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import type { TaskCreateInput } from '@breatic/shared';

vi.mock('@web/data/api/canvas', () => ({
  canvasApi: { createTask: vi.fn() },
}));
vi.mock('@web/lib/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/lib/toast')>()),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { canvasApi } from '@web/data/api/canvas';
import { toast } from '@web/lib/toast';
import { ApiException } from '@web/data/api/types';
import { canvasSessions } from '@web/stores/canvas-session';
import { resetRunOnceForTests } from '@web/stores/task-actions-in-flight';
import { useUploadMarksStore } from '@web/stores/upload-marks';
import { submitGeneration } from '@web/spaces/canvas/generate/submit-generation';
import { spendCapMessage } from '@web/lib/spend-cap-message';

/**
 * Let pending promise callbacks run.
 * @returns Once they have.
 */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Leave a failed upload's line on node n.
 * @returns Nothing.
 */
function failUpload(): void {
  const marks = useUploadMarksStore.getState();
  const op = marks.begin('s', 'n', 'upload');
  marks.fail('s', 'n', op, { key: 'canvas.upload.tooLarge' });
}

/**
 * Press Generate on node n.
 * @returns Nothing.
 */
function press(): void {
  submitGeneration({
    spaceId: 's',
    nodeId: 'n',
    panelKind: 'generate',
    keyPlan: undefined,
    buildPayload: () => ({}) as TaskCreateInput,
  });
}

afterEach(() => {
  resetRunOnceForTests();
  canvasSessions.clear();
  useUploadMarksStore.setState({ marks: {} });
});

describe('submitGeneration', () => {
  it('closes the panel reopened after the Space tab was closed and opened again', async () => {
    let answer: (value: unknown) => void = () => {};
    vi.mocked(canvasApi.createTask).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }) as never,
    );
    canvasSessions.of('s').getState().openGeneratePanel('n', 'image');
    submitGeneration({
      spaceId: 's',
      nodeId: 'n',
      panelKind: 'generate',
      keyPlan: undefined,
      buildPayload: () => ({}) as TaskCreateInput,
    });
    await flush();

    canvasSessions.drop('s');
    const reopened = canvasSessions.of('s');
    reopened.getState().openGeneratePanel('n', 'image');
    answer({});
    await flush();

    expect(reopened.getState().panelHostId).toBeNull();
  });

  it('opens no store for a Space whose tab is closed when the answer comes back', async () => {
    vi.mocked(canvasApi.createTask).mockResolvedValueOnce({} as never);
    canvasSessions.of('s').getState().openGeneratePanel('n', 'image');
    submitGeneration({
      spaceId: 's',
      nodeId: 'n',
      panelKind: 'generate',
      keyPlan: undefined,
      buildPayload: () => ({}) as TaskCreateInput,
    });
    canvasSessions.drop('s');
    await flush();

    expect(canvasSessions.peek('s')).toBeUndefined();
  });

  it('takes away the node\'s failure line once the server accepts the press', async () => {
    failUpload();
    let whileAsking: ReturnType<ReturnType<typeof useUploadMarksStore.getState>['markOf']>;
    vi.mocked(canvasApi.createTask).mockImplementationOnce(() => {
      whileAsking = useUploadMarksStore.getState().markOf('s', 'n');
      return Promise.resolve({} as never);
    });
    press();
    await flush();

    expect(whileAsking).toMatchObject({ state: 'failed', action: 'upload' });
    expect(useUploadMarksStore.getState().markOf('s', 'n')).toBeUndefined();
  });

  it('leaves an upload waiting on the node its own, so its failure still shows', async () => {
    const marks = useUploadMarksStore.getState();
    const op = marks.begin('s', 'n', 'upload');
    vi.mocked(canvasApi.createTask).mockResolvedValueOnce({} as never);
    press();
    await flush();

    expect(useUploadMarksStore.getState().markOf('s', 'n')).toMatchObject({ op, state: 'waiting', action: 'upload' });
    marks.fail('s', 'n', op, { key: 'canvas.upload.failed' });
    expect(useUploadMarksStore.getState().markOf('s', 'n')).toMatchObject({ op, state: 'failed' });
  });

  it('leaves the node\'s failure line when the server refuses the press', async () => {
    failUpload();
    vi.mocked(canvasApi.createTask).mockRejectedValueOnce(
      new ApiException({ status: 402, message: 'Not enough credits.', fromServer: true }),
    );
    press();
    await flush();

    expect(useUploadMarksStore.getState().markOf('s', 'n')).toMatchObject({ state: 'failed', action: 'upload' });
  });

  // inner#1968 D-22: a press refused at a spend limit says the limit's own sentence.
  it('says the spend limit in the toast when the server refuses the press at it', async () => {
    vi.mocked(toast.error).mockClear();
    const resetsAt = '2026-12-01T00:00:00.000Z';
    vi.mocked(canvasApi.createTask).mockRejectedValueOnce(
      new ApiException({ status: 402, message: 'cap reached', reason: 'spend_cap_reached', fromServer: true, details: { scope: 'member', limit: '10', resetsAt } }),
    );
    press();
    await flush();

    expect(vi.mocked(toast.error).mock.calls.map(([message]) => message)).toEqual([spendCapMessage('member', '10', resetsAt)]);
  });

  it('shows the sentence the server refused the run with, in the user\'s language (#1521)', async () => {
    const sentence = 'Gemini 3.8 Flash TTS takes at most 8,000 characters in the text.';
    vi.mocked(canvasApi.createTask).mockRejectedValueOnce(new ApiException({ status: 422, message: sentence, fromServer: true }));
    press();
    await flush();

    expect(toast.error).toHaveBeenCalledWith(sentence, { duration: 8000 });
  });

  it('keeps the general sentence for a 422 our server did not word', async () => {
    vi.mocked(toast.error).mockClear();
    vi.mocked(canvasApi.createTask).mockRejectedValueOnce(new ApiException({ status: 422, message: 'Unprocessable Entity', fromServer: false }));
    press();
    await flush();

    expect(toast.error).not.toHaveBeenCalledWith('Unprocessable Entity');
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('says the server\'s sentence once and leaves the panel open when new generation is paused (inner#2522)', async () => {
    vi.mocked(toast.error).mockClear();
    vi.mocked(canvasApi.createTask).mockClear();
    const sentence = 'Breatic is about to be updated and is not taking new generations for now.';
    vi.mocked(canvasApi.createTask).mockRejectedValueOnce(new ApiException({
      status: 503,
      message: sentence,
      fromServer: true,
      reason: 'generation_paused',
      details: { code: 503, message: sentence, reason: 'generation_paused' },
      retryAfterSeconds: 30,
      idempotencyStatus: 'done',
    }));
    canvasSessions.of('s').getState().openGeneratePanel('n', 'image');
    press();
    await flush();

    expect(canvasApi.createTask).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.error).mock.calls.map(([message]) => message)).toEqual([sentence]);
    expect(canvasSessions.of('s').getState().panelHostId).toBe('n');
  });
});
