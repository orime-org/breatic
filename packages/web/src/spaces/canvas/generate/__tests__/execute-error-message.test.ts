// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * 生成失败时用户读到哪一句（#89 补 507 这一支）。
 *
 * 存储满了必须说存储满了。落进 `default` 的话用户读到的是「生成失败」——
 * 一句放之四海而皆准、因而什么都没告诉他的话：他不知道该重试、该等一等、
 * 还是该去升级会员，而这三件事只有第三件有用。
 *
 * 顺带钉住 409 仍然归节点占用。它是本次选 507 而不是 409 的原因：409 早就
 * 有主了，两个含义共用一个状态码，前端这个 switch 分不出来。
 */

import { describe, it, expect } from 'vitest';
import { ApiException } from '@web/data/api/types';
import { executeErrorMessage, executeFailureMessage } from '@web/spaces/canvas/generate/execute-error-message';

/** 把键原样返回，断言的就是「挑中了哪个键」。 */
const echo = (key: string): string => key;

describe('executeErrorMessage', () => {
  it('says storage is full on 507', async () => {
    expect(await executeErrorMessage(new ApiException({ status: 507, message: 'full' }), echo)).toBe(
      'canvas.generatePanel.errorStorageFull',
    );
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
  const message = 'The system is getting ready for an upgrade and is not taking new generations for now.';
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
