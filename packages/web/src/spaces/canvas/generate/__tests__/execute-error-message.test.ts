// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which sentence a refused generation shows. 409 stays with the node being busy, and a full storage, told apart by
 * its own reason, is left to the plan prompt (inner#1040).
 */

import { describe, it, expect, vi } from 'vitest';
import { ApiException } from '@web/data/api/types';
import { executeErrorMessage, executeFailureMessage, sayExecuteFailure } from '@web/spaces/canvas/generate/execute-error-message';

const toastError = vi.hoisted(() => vi.fn());
vi.mock('@web/lib/toast', () => ({ toast: { error: toastError } }));

/** 把键原样返回，断言的就是「挑中了哪个键」。 */
const echo = (key: string): string => key;

describe('executeErrorMessage', () => {
  it('leaves a full storage to the plan prompt and says any other refusal', async () => {
    await sayExecuteFailure(new ApiException({ status: 507, message: 'full', reason: 'tier_limit_reached' }), echo);
    expect(toastError).not.toHaveBeenCalled();
    await sayExecuteFailure(new ApiException({ status: 500, message: 'broke' }), echo);
    expect(toastError).toHaveBeenCalledExactlyOnceWith('canvas.generatePanel.errorFailed', undefined);
  });

  it('has the words of a full storage for a local Agent, which no prompt reaches', async () => {
    const full = new ApiException({ status: 507, message: 'Studio storage is full.', fromServer: true, reason: 'tier_limit_reached' });
    expect(await executeFailureMessage(full, echo)).toBe('Studio storage is full.');
  });

  it('still falls back for a status it has no sentence for', async () => {
    expect(await executeErrorMessage(new ApiException({ status: 500, message: 'broke' }), echo)).toBe(
      'canvas.generatePanel.errorFailed',
    );
    expect(await executeErrorMessage(undefined, echo)).toBe(
      'canvas.generatePanel.errorFailed',
    );
  });

  it('says what our server refused a run with, a forbidden one included', async () => {
    for (const status of [403, 422]) {
      expect(await executeFailureMessage(new ApiException({ status, message: 'Only enterprise.', fromServer: true }), echo)).toBe('Only enterprise.');
    }
    expect(await executeFailureMessage(new ApiException({ status: 403, message: 'Request failed with status code 403' }), echo)).toBe(
      'canvas.generatePanel.errorFailed',
    );
  });
});

/** A refusal while new generation is paused before a deploy, as `request.ts` builds it from the server's answer (inner#2522). */
function paused(fromServer = true): ApiException {
  const message = 'Breatic is about to be updated and is not taking new generations for now.';
  return new ApiException({
    status: 503,
    message,
    fromServer,
    reason: 'generation_paused',
    details: { code: 503, message, reason: 'generation_paused' },
    retryAfterSeconds: 30,
    idempotencyStatus: 'done',
  });
}

describe('a refusal while new generation is paused (inner#2522)', () => {
  it('says the sentence the server wrote, through both mappers', async () => {
    const err = paused();
    expect(await executeErrorMessage(err, echo)).toBe(err.message);
    expect(await executeFailureMessage(err, echo)).toBe(err.message);
  });

  it('keeps the outage sentence for a 503 with any other reason, or one our server did not word', async () => {
    const shuttingDown = new ApiException({ status: 503, message: 'Restarting.', fromServer: true, reason: 'shutting_down', details: { code: 503, reason: 'shutting_down' } });
    const bare = new ApiException({ status: 503, message: 'Request failed with status code 503' });
    for (const err of [shuttingDown, bare, paused(false)]) {
      expect(await executeErrorMessage(err, echo)).toBe('canvas.generatePanel.errorUnavailable');
      expect(await executeFailureMessage(err, echo)).toBe('canvas.generatePanel.errorUnavailable');
    }
  });
});
