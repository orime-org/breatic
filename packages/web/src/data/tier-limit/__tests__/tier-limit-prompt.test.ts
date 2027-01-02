// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** A refusal at a plan's ceiling opens the one prompt from the request layer, once per press (inner#1040 §4.3). */

import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TierLimitReached } from '@breatic/shared';

import { assetsApi } from '@web/data/api/assets';
import { canvasApi } from '@web/data/api/canvas';
import { projectInvitationsApi } from '@web/data/api/project-invitations';
import { apiPost, request } from '@web/data/api/request';
import { ApiException } from '@web/data/api/types';
import { isTierLimitRefusal, thisPress, tellTierLimit, useTierLimitPrompt } from '@web/data/tier-limit/tier-limit-prompt';
import { readTierLimits, withTierRoom } from '@web/data/tier-limit/tier-room';

const original = request.defaults.adapter;
const STORAGE: TierLimitReached = { limit: 'storage', max: 100, remedy: 'upgrade' };
let sent: InternalAxiosRequestConfig[];

/**
 * Answer every request with one status and body.
 * @param status - The HTTP status.
 * @param data - The body.
 */
function answer(status: number, data: unknown): void {
  const adapter: AxiosAdapter = (config) => {
    sent.push(config);
    const response = { data, status, statusText: '', headers: {}, config };
    return status < 400 ? Promise.resolve(response) : Promise.reject(new AxiosError('refused', undefined, config, null, response));
  };
  request.defaults.adapter = adapter;
}

/**
 * The body of a refusal at a ceiling.
 * @param reached - The ceiling.
 * @returns The error envelope.
 */
const refusal = (reached: TierLimitReached): object => ({ error: { code: 'CONFLICT', message: 'full', reason: 'tier_limit_reached', ...reached } });

const prompt = (): unknown => useTierLimitPrompt.getState().prompt;

beforeEach(() => {
  sent = [];
  useTierLimitPrompt.setState({ prompt: null });
});
afterEach(() => {
  request.defaults.adapter = original;
  vi.useRealTimers();
});

describe('a refused request', () => {
  it('opens the prompt and still rejects, so the caller keeps its form', async () => {
    answer(409, refusal({ limit: 'projects', max: 20, remedy: 'ask_admin' }));
    const err = await apiPost('/projects', {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiException);
    expect(isTierLimitRefusal(err)).toBe(true);
    expect(prompt()).toEqual({ reached: { limit: 'projects', max: 20, remedy: 'ask_admin' }, doing: 'upload', everyStudio: false });
  });

  it('leaves every other refusal to its caller', async () => {
    answer(409, { error: { code: 'CONFLICT', message: 'taken', reason: 'slug_taken' } });
    const err = await apiPost('/projects', {}).catch((e: unknown) => e);
    expect(isTierLimitRefusal(err)).toBe(false);
    expect(prompt()).toBeNull();
  });

  it('says a generation could not run, not an upload', async () => {
    answer(507, refusal(STORAGE));
    await canvasApi.createTask({} as never, 'key').catch(() => undefined);
    expect(prompt()).toEqual({ reached: STORAGE, doing: 'generate', everyStudio: false });
  });
});

describe('the Run of a mini-tool', () => {
  const file = { projectId: 'p', filename: 'a.png', contentType: 'image/png', size: 1, hash: 'h' } as const;
  it.each([
    ['its result', () => assetsApi.requestUploadTicket({ ...file, source: 'mini_tool', toolName: 't' })],
    ['a picture it needs first', () => assetsApi.requestUploadTicket({ ...file, derived: true, generating: true })],
  ])('says a generation could not run when %s finds the storage full', async (_what, send) => {
    answer(507, refusal(STORAGE));
    await send().catch(() => undefined);
    expect(prompt()).toEqual({ reached: STORAGE, doing: 'generate', everyStudio: false });
    expect(JSON.stringify(sent.map((c) => c.data as unknown))).not.toContain('generating');
  });
});

describe('one press', () => {
  it('is told once however many of its requests are refused, even after the prompt was closed', async () => {
    answer(507, refusal(STORAGE));
    const press = thisPress();
    const ticket = { projectId: 'p', filename: 'a.png', contentType: 'image/png', size: 1, hash: 'h', press } as const;
    await assetsApi.requestUploadTicket(ticket).catch(() => undefined);
    expect(prompt()).not.toBeNull();
    useTierLimitPrompt.setState({ prompt: null });
    await assetsApi.requestUploadTicket(ticket).catch(() => undefined);
    expect(prompt()).toBeNull();
    await assetsApi.requestUploadTicket({ ...ticket, press: thisPress() }).catch(() => undefined);
    expect(prompt()).not.toBeNull();
    expect(JSON.stringify(sent.map((c) => c.data as unknown))).not.toContain(press);
  });

  it('shares one mark among what its handler starts before it waits, and nothing after that', async () => {
    const press = thisPress();
    expect(thisPress()).toBe(press);
    await Promise.resolve();
    expect(thisPress()).not.toBe(press);
  });

  it('tells a paste of several addresses once', async () => {
    answer(507, refusal(STORAGE));
    const told = vi.fn();
    const stop = useTierLimitPrompt.subscribe(told);
    const body = { project_id: 'p', space_id: 's', node_id: 'n', url: 'https://a.test/1.png' };
    await Promise.allSettled([canvasApi.ingestUrl(body), canvasApi.ingestUrl(body)]);
    expect(told).toHaveBeenCalledTimes(1);
    await canvasApi.ingestUrl(body).catch(() => undefined);
    expect(told).toHaveBeenCalledTimes(2);
    stop();
  });

  it('that invites several people into a full Project is told once', async () => {
    answer(409, refusal({ limit: 'project_members', max: 20, remedy: 'upgrade' }));
    const told = vi.fn();
    const stop = useTierLimitPrompt.subscribe(told);
    await Promise.allSettled(['a@b.test', 'c@d.test'].map((email) => projectInvitationsApi.inviteMember('p', { email, role: 'viewer' })));
    expect(sent).toHaveLength(2);
    expect(told).toHaveBeenCalledTimes(1);
    stop();
  });

  it('that marked nothing is told every time', () => {
    tellTierLimit(STORAGE);
    useTierLimitPrompt.setState({ prompt: null });
    tellTierLimit(STORAGE);
    expect(prompt()).not.toBeNull();
  });
});

describe('an answer that carries a refusal', () => {
  it('opens the prompt when a run holds a step refused for storage, and not otherwise', async () => {
    answer(201, { data: { steps: [] } });
    await canvasApi.createRun({} as never, 'key');
    expect(prompt()).toBeNull();
    answer(201, { data: { steps: [], full: STORAGE } });
    await expect(canvasApi.createRun({} as never, 'key')).resolves.toMatchObject({ steps: [] });
    expect(prompt()).toEqual({ reached: STORAGE, doing: 'generate', everyStudio: false });
  });

  it('opens the prompt when a batch holds a file refused for storage', async () => {
    answer(200, { data: { items: [{ refused: { reason: 'too_large' } }] } });
    const batch = { projectId: 'p', spaceId: 's', source: 'mini_tool', toolName: 't', items: [] } as const;
    await assetsApi.requestUploadTicketBatch({ ...batch, items: [] });
    expect(prompt()).toBeNull();
    answer(200, { data: { items: [{ refused: { reason: 'storage', full: STORAGE } }, { refused: { reason: 'storage', full: STORAGE } }] } });
    await assetsApi.requestUploadTicketBatch({ ...batch, items: [] });
    expect(prompt()).toEqual({ reached: STORAGE, doing: 'generate', everyStudio: false });
  });
});

describe('withTierRoom', () => {
  const question = { limit: 'studio_members', studioId: 's1' } as const;

  it('opens what was asked for while there is room, reading again on every press', async () => {
    answer(200, { data: { full: [] } });
    const open = vi.fn();
    await withTierRoom(question, open);
    await withTierRoom(question, open);
    expect(open).toHaveBeenCalledTimes(2);
    expect(sent).toHaveLength(2);
    expect(sent[0]?.params).toEqual(question);
    expect(prompt()).toBeNull();
  });

  it('opens the prompt instead when the ceiling is reached', async () => {
    answer(200, { data: { full: [{ limit: 'studio_members', max: 10, remedy: 'contact' }] } });
    const open = vi.fn();
    await withTierRoom(question, open);
    expect(open).not.toHaveBeenCalled();
    expect(prompt()).toEqual({ reached: { limit: 'studio_members', max: 10, remedy: 'contact' }, doing: 'upload', everyStudio: false });
  });

  it('opens what was asked for when the read fails', async () => {
    answer(500, {});
    const open = vi.fn();
    await withTierRoom(question, open);
    expect(open).toHaveBeenCalledTimes(1);
    expect(prompt()).toBeNull();
  });

  it('opens what was asked for once the read has taken two seconds, and drops the late answer', async () => {
    vi.useFakeTimers();
    let land!: () => void;
    request.defaults.adapter = (config) => new Promise((resolve) => {
      land = () => resolve({ data: { data: { full: [STORAGE] } }, status: 200, statusText: '', headers: {}, config });
    });
    const open = vi.fn();
    const done = withTierRoom(question, open);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(open).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(open).toHaveBeenCalledTimes(1);
    land();
    await vi.advanceTimersByTimeAsync(10);
    expect(prompt()).toBeNull();
  });

  it.each([
    ['the prompt', [{ limit: 'studio_members', max: 5, remedy: 'upgrade' }]],
    ['the form', []],
  ])('opens nothing over a page the user went to while the read was out: not %s', async (_what, full) => {
    const open = vi.fn();
    const here = window.location.pathname;
    try {
      answer(200, { data: { full } });
      const press = withTierRoom({ limit: 'studio_members', studioId: 's' }, open);
      window.history.pushState(null, '', '/studio/another');
      await press;
      expect(prompt()).toBeNull();
      expect(open).not.toHaveBeenCalled();
    } finally {
      window.history.pushState(null, '', here);
    }
  });

  it('leaves the entry to the later press when it is pressed again while the read is out', async () => {
    answer(200, { data: { full: [] } });
    const first = vi.fn();
    const second = vi.fn();
    await Promise.all([withTierRoom(question, first), withTierRoom(question, second)]);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('answers nothing full when a read fails, so nothing is greyed on a guess', async () => {
    answer(403, { error: { code: 'FORBIDDEN', message: 'no' } });
    await expect(readTierLimits({ limit: 'projects' })).resolves.toEqual([]);
  });
});
