// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2342: what the Project page does with an annotation a notice asks it to open. The request waits in a store
 * until the page has its Space list; a Space that is gone ends the request with a notice, a live one is opened and the
 * request handed to it.
 */
import { afterEach, describe, expect, it } from 'vitest';

import {
  planAnnotationOpen,
  readAnnotationOpen,
  useAnnotationOpenStore,
} from '@web/features/annotation-mentions/annotation-open';

const SPACE = '33333333-3333-4333-8333-333333333333';
const target = { surface: 'canvas-media', nodeId: 'n1', threadId: 't1' } as const;

afterEach(() => {
  useAnnotationOpenStore.setState({ pending: null });
});

describe('readAnnotationOpen', () => {
  it('reads the request a notice put in the navigation state', () => {
    expect(readAnnotationOpen({ annotationOpen: { spaceId: SPACE, target } })).toEqual({ spaceId: SPACE, target });
  });

  it('reads nothing from a state that is not one', () => {
    for (const odd of [null, undefined, 'x', {}, { annotationOpen: { spaceId: 3 } }, { annotationOpen: { spaceId: SPACE, target: { surface: 'motion' } } }]) {
      expect(readAnnotationOpen(odd)).toBeNull();
    }
  });
});

describe('planAnnotationOpen', () => {
  it('opens the Space when it is still in the Project', () => {
    expect(planAnnotationOpen({ spaceId: SPACE, target }, new Set([SPACE]))).toEqual({ kind: 'open', spaceId: SPACE, target });
  });

  it('says the Space is gone when it is not', () => {
    expect(planAnnotationOpen({ spaceId: SPACE, target }, new Set())).toEqual({ kind: 'space-gone' });
  });
});

describe('useAnnotationOpenStore', () => {
  it('hands the request to the one Space it names, once', () => {
    useAnnotationOpenStore.getState().request({ spaceId: SPACE, target });
    expect(useAnnotationOpenStore.getState().take('other')).toBeNull();
    expect(useAnnotationOpenStore.getState().take(SPACE)).toEqual(target);
    expect(useAnnotationOpenStore.getState().take(SPACE)).toBeNull();
  });
});
