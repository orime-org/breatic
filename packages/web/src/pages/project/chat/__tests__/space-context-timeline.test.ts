// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Where the user is on the current Timeline, read at the press (inner#1451
 * design 5.5): the playhead and the selected clip, from the Timeline's edit
 * session, so "this clip" and "from here" mean something to the Agent.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import type { ProjectSpace } from '@web/data/yjs/project-meta';
import { MAIN, clip, seededDoc, timeline, track } from '@web/data/yjs/__tests__/timeline-document-fixtures';

const synced = vi.hoisted(() => new Set<string>());

vi.mock('@web/data/yjs/collab-socket', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readDocFacts: (name: string) => ({ hasEverSynced: synced.has(name), authFailure: null }),
}));

const { _resetForTests, docName, getDoc } = await import('@web/data/yjs/manager');
const { evictTimelineEditSession, getTimelineEditSession } = await import('@web/data/yjs/timeline-edit-session');
const { clipSpaceContext, readSpaceContext } = await import('@web/pages/project/chat/space-context');

const PID = 'p1';
const cut: ProjectSpace = { id: 't1', name: 'Cut', type: 'timeline', createdAt: 1 };
const KEPT = '20000000-0000-4000-8000-000000000001';
const LIMITS = { spaceListMaxItems: 200, selectedNodesMaxItems: 100 };

/**
 * Open the Timeline in this tab with one clip from 1 s to 3 s, as its body would.
 * @returns Its document name.
 */
function openTimeline(): string {
  const name = docName.timelineSpace(PID, cut.id);
  Y.applyUpdate(getDoc(name), Y.encodeStateAsUpdate(seededDoc(timeline([clip(KEPT, MAIN, 24, 48)], [track(MAIN, 0)]))));
  synced.add(name);
  return name;
}

/**
 * What a message carries with the Timeline current.
 * @returns The Space fields.
 */
function sent(): Record<string, unknown> {
  return clipSpaceContext(readSpaceContext({ projectId: PID, activeSpace: cut, spaces: [cut] }), LIMITS) as Record<string, unknown>;
}

beforeEach(() => {
  _resetForTests();
  synced.clear();
});

afterEach(() => {
  evictTimelineEditSession(docName.timelineSpace(PID, cut.id));
  _resetForTests();
});

describe('a message with a Timeline current', () => {
  it('names the playhead in seconds and the selected clip by id, name, kind and span', () => {
    const name = openTimeline();
    const session = getTimelineEditSession(getDoc(name), name);
    session.setPlayhead(36);
    session.select(KEPT);

    const view = sent().timeline_view as { playhead_seconds: number; selected_clip: Record<string, unknown> };
    expect(view.playhead_seconds).toBe(1.5);
    expect(view.selected_clip).toMatchObject({ id: KEPT, kind: 'video', seconds: [1, 3] });
    expect(typeof view.selected_clip.name).toBe('string');
  });

  it('names the playhead alone when no clip is selected', () => {
    const name = openTimeline();
    getTimelineEditSession(getDoc(name), name).setPlayhead(0);

    expect(sent().timeline_view).toEqual({ playhead_seconds: 0 });
  });

  it('says nothing of a Timeline this tab has not opened, and opens nothing to say it', () => {
    const view = sent();

    expect(view).not.toHaveProperty('timeline_view');
    expect(view.current_space_id).toBe('t1');
  });
});

describe('a message with a web copy selected (implementation adversary round 1)', () => {
  it('names the copy and times it as its track shows it, from the resolution the Timeline holds', () => {
    const name = docName.timelineSpace(PID, cut.id);
    const copyId = '20000000-0000-4000-8000-0000000000cc';
    const copy = {
      id: copyId, trackId: MAIN, kind: 'web-animation', startFrame: 24, sourceInFrame: 0, durationFrames: 96,
      rate: { num: 1, den: 1 }, gain: 1, mute: false, transform: { frameX: 0, frameY: 0, scaleX: 1, scaleY: 1, rotation: 0 },
      contentBinding: { baseSourceResultId: '40000000-0000-4000-8000-0000000000cc', operationId: null },
    };
    Y.applyUpdate(getDoc(name), Y.encodeStateAsUpdate(seededDoc(timeline([copy as never], [track(MAIN, 0)]))));
    synced.add(name);
    const session = getTimelineEditSession(getDoc(name), name);
    session.setWebResolution({
      sources: { '40000000-0000-4000-8000-0000000000cc': { executionId: 'e1', spaceId: 'm1', origin: 'web_animation_space', kind: 'web_animation_create', request: 'Logo slides in', durationFrames: 48, fps: { num: 24, den: 1 }, viewport: { width: 1920, height: 1080 } } },
      executions: {},
    } as never);
    session.select(copyId);

    const view = sent().timeline_view as { selected_clip: Record<string, unknown> };
    expect(view.selected_clip).toMatchObject({ id: copyId, kind: 'web-animation', name: 'Logo slides in', seconds: [1, 3] });
  });
});

describe('a message with a Timeline whose content or selection is not on screen (audit)', () => {
  it('says nothing of the playhead when the open Timeline holds no content this page can read', () => {
    const name = docName.timelineSpace(PID, cut.id);
    synced.add(name);
    getTimelineEditSession(getDoc(name), name).setPlayhead(24);

    const view = sent();
    expect(view).not.toHaveProperty('timeline_view');
    expect(view.current_space_id).toBe('t1');
  });

  it('names a selected clip the screen does not lay out by its stored place and length', () => {
    const name = docName.timelineSpace(PID, cut.id);
    const hidden = '20000000-0000-4000-8000-0000000000dd';
    Y.applyUpdate(getDoc(name), Y.encodeStateAsUpdate(seededDoc(timeline([clip(hidden, 'gone-track', 24, 48)], [track(MAIN, 0)]))));
    synced.add(name);
    getTimelineEditSession(getDoc(name), name).select(hidden);

    const view = sent().timeline_view as { selected_clip: Record<string, unknown> };
    expect(view.selected_clip).toMatchObject({ id: hidden, seconds: [1, 3] });
  });
});
