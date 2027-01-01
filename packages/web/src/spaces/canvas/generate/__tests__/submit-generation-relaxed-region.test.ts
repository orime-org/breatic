// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A Generate press with relaxed moderation on, made where the key plan says the user is in mainland China, is stopped
 * before it is sent (inner#2429 design 3.5): a warning says relaxed moderation is not available there, nothing is
 * sent and the panel stays open. Anywhere else, or without relaxed moderation, the press goes out as before.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '@breatic/shared';

vi.mock('@web/data/api/canvas', () => ({
  canvasApi: { createTask: vi.fn() },
}));
vi.mock('@web/lib/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/lib/toast')>()),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import type { KeyPlan } from '@web/data/api/byok';
import { canvasApi } from '@web/data/api/canvas';
import { toast } from '@web/lib/toast';
import { canvasSessions } from '@web/stores/canvas-session';
import { resetRunOnceForTests } from '@web/stores/task-actions-in-flight';
import { submitGeneration } from '@web/spaces/canvas/generate/submit-generation';

const PID = 'p1';
const REFUSED = 'canvas.task.failure.relaxed_moderation_region';

/**
 * Let pending promise callbacks run.
 * @returns Once they have.
 */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * The Project's key plan, as the panel read it.
 * @param over - What it says besides.
 */
function readPlan(over: Partial<KeyPlan> & { inMainlandChina: boolean }): void {
  plan = { payer: 'self', payerUserId: 'u1', llm: { usesAccountKey: false }, relaxedModeration: true, models: {}, upstreamNames: {}, ...over };
}

/** The key plan the panel hands the press. */
let plan: KeyPlan | undefined;

/**
 * Press Generate on node n with these params.
 * @param params - What the panel built.
 */
function press(params: Record<string, unknown>): void {
  submitGeneration({
    spaceId: 's',
    nodeId: 'n',
    panelKind: 'generate',
    keyPlan: plan,
    buildPayload: () => ({ project_id: PID, space_id: 's', task_type: 'image', mode: 'overwrite', target_node_id: 'n', model: 'm', source: 'task', params }),
  });
}

afterEach(() => {
  resetRunOnceForTests();
  canvasSessions.clear();
  plan = undefined;
  vi.mocked(canvasApi.createTask).mockReset();
  vi.mocked(toast.warning).mockClear();
  vi.mocked(toast.error).mockClear();
});

describe('a Generate press with relaxed moderation on', () => {
  it('is stopped in mainland China with a warning, sending nothing and leaving the panel open', async () => {
    readPlan({ inMainlandChina: true });
    canvasSessions.of('s').getState().openGeneratePanel('n', 'image');
    press({ prompt: 'a fox', relaxed_moderation: true });
    await flush();

    expect(toast.warning).toHaveBeenCalledWith(t(REFUSED));
    expect(canvasApi.createTask).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(canvasSessions.peek('s')?.getState().panelHostId).toBe('n');
  });

  it('goes out elsewhere', async () => {
    readPlan({ inMainlandChina: false });
    vi.mocked(canvasApi.createTask).mockResolvedValueOnce({} as never);
    press({ prompt: 'a fox', relaxed_moderation: true });
    await flush();

    expect(canvasApi.createTask).toHaveBeenCalledTimes(1);
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('goes out from mainland China with relaxed moderation off', async () => {
    readPlan({ inMainlandChina: true });
    vi.mocked(canvasApi.createTask).mockResolvedValueOnce({} as never);
    press({ prompt: 'a fox', relaxed_moderation: false });
    await flush();

    expect(canvasApi.createTask).toHaveBeenCalledTimes(1);
    expect(toast.warning).not.toHaveBeenCalled();
  });
});
