// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Collaboration while this page's account is in doubt (inner#2399 design
 * §5.1, §6.5).
 *
 * The pins:
 *
 *   1. Collab ending this page's session (4401) is told to whoever listens,
 *      and stays readable, so the page can recheck its account.
 *   2. Once the page no longer runs as its own account, the connection is
 *      closed and never redialled, while the documents and what they show
 *      stay on screen.
 *   3. After that, no new connection dials out under the other account.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { wsInstances } = vi.hoisted(() => ({
  wsInstances: [] as Array<{
    destroy: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    emit: (event: string, data?: unknown) => void;
    config: Record<string, unknown>;
  }>,
}));

vi.mock('@hocuspocus/provider', () => ({
  HocuspocusProviderWebsocket: class {
    destroy = vi.fn();
    disconnect = vi.fn();
    receivedOnOpenPayload?: Event = undefined;
    listeners: Record<string, Array<(data?: unknown) => void>> = {};
    on(event: string, cb: (data?: unknown) => void): void {
      (this.listeners[event] ??= []).push(cb);
    }
    emit(event: string, data?: unknown): void {
      for (const cb of [...(this.listeners[event] ?? [])]) cb(data);
    }
    config: Record<string, unknown>;
    constructor(config: Record<string, unknown>) {
      this.config = config;
      wsInstances.push(this);
    }
  },
  HocuspocusProvider: class {
    destroy = vi.fn();
    attach = vi.fn();
    onOpen = vi.fn();
    listeners: Record<string, Array<(data?: unknown) => void>> = {};
    on = vi.fn((event: string, cb: (data?: unknown) => void) => {
      (this.listeners[event] ??= []).push(cb);
    });
    off = vi.fn();
    emit(event: string, data?: unknown): void {
      for (const cb of [...(this.listeners[event] ?? [])]) cb(data);
    }
    config: Record<string, unknown>;
    constructor(config: Record<string, unknown>) {
      this.config = config;
    }
  },
}));

const reportCollabFailure = vi.hoisted(() => vi.fn());
vi.mock('@web/data/yjs/collab-failure-report', () => ({ reportCollabFailure }));
vi.mock('@web/lib/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/lib/toast')>()),
  muteToasts: () => undefined,
}));

import {
  _resetCollabSocketForTests,
  acquireDocProvider,
  createCollabSocket,
  readDocProvider,
} from '@web/data/yjs/collab-socket';
import { onSessionEnded, readSessionEnded } from '@web/data/session/session-ended';
import { getDoc, _resetForTests as _resetDocsForTests } from '@web/data/yjs/manager';
import { _resetAccountSwitchForTests, applyAccountEvent } from '@web/data/session/account-switch';

const META = 'project-p1/meta';
const CANVAS = 'project-p1/space-s1';

beforeEach(() => {
  reportCollabFailure.mockReset();
  _resetAccountSwitchForTests();
  _resetCollabSocketForTests();
  _resetDocsForTests();
  wsInstances.length = 0;
});

afterEach(() => {
  _resetCollabSocketForTests();
  _resetAccountSwitchForTests();
});

describe('collab ending this page\'s session', () => {
  it('is told to listeners and stays readable', () => {
    acquireDocProvider(META, getDoc(META));
    const listener = vi.fn();
    const stop = onSessionEnded(listener);
    expect(readSessionEnded()).toBe(false);

    wsInstances[0]!.emit('close', { event: { code: 4401, reason: 'session-ended' } });

    expect(readSessionEnded()).toBe(true);
    expect(listener).toHaveBeenCalledOnce();
    stop();
  });

  it('a refusal for another reason does not count as the session ending', () => {
    acquireDocProvider(META, getDoc(META));
    const listener = vi.fn();
    onSessionEnded(listener);
    wsInstances[0]!.emit('close', { event: { code: 4403, reason: 'forbidden' } });
    expect(readSessionEnded()).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('once the page no longer runs as its own account', () => {
  it('closes the connection for good and keeps the documents on screen', () => {
    const doc = getDoc(META);
    doc.getMap('m').set('k', 'v');
    const provider = acquireDocProvider(META, doc);

    applyAccountEvent({ kind: 'other-signed-in', email: 'b@example.test' });

    expect(wsInstances[0]!.disconnect).toHaveBeenCalledOnce();
    expect(wsInstances[0]!.destroy).not.toHaveBeenCalled();
    expect(readDocProvider(META)).toBe(provider);
    expect(getDoc(META)).toBe(doc);
    expect(doc.getMap('m').get('k')).toBe('v');
  });

  it('dials no new connection for a document opened afterwards', () => {
    acquireDocProvider(META, getDoc(META));
    applyAccountEvent({ kind: 'signed-out' });

    acquireDocProvider(CANVAS, getDoc(CANVAS));

    expect(wsInstances).toHaveLength(1);
  });

  it('builds any other collaboration socket without connecting it', () => {
    applyAccountEvent({ kind: 'same-signed-in' });
    createCollabSocket('/collab');
    expect(wsInstances.at(-1)!.config.autoConnect).toBe(false);
  });

  it('leaves the connection alone while the page stays on its own account', () => {
    acquireDocProvider(META, getDoc(META));
    applyAccountEvent({ kind: 'answered-same' });
    expect(wsInstances[0]!.disconnect).not.toHaveBeenCalled();
  });
});

describe('closing on purpose', () => {
  it('is not reported as a lost connection', () => {
    acquireDocProvider(META, getDoc(META));
    wsInstances[0]!.emit('open');
    applyAccountEvent({ kind: 'signed-out' });
    wsInstances[0]!.emit('close', { event: { code: 1005, reason: '' } });
    expect(reportCollabFailure).not.toHaveBeenCalled();
  });

  it('a drop while the page runs as its own account is still reported', () => {
    acquireDocProvider(META, getDoc(META));
    wsInstances[0]!.emit('open');
    wsInstances[0]!.emit('close', { event: { code: 1006, reason: '' } });
    expect(reportCollabFailure).toHaveBeenCalledOnce();
  });

  it('closes a socket a Space read opened before the page left its account', () => {
    const read = createCollabSocket('/collab');
    applyAccountEvent({ kind: 'other-signed-in', email: 'b@example.test' });
    expect(wsInstances.at(-1)).toBe(read);
    expect(wsInstances.at(-1)!.disconnect).toHaveBeenCalledOnce();
  });
});
