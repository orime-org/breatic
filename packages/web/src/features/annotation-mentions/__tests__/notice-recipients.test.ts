// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2342: who an annotation write tells. A new annotation tells the people it mentions; a reply tells the people
 * it mentions, and everyone already in the thread -- its author, whoever replied, whoever was mentioned -- that it was
 * replied to; a rewrite tells only the people it newly mentions.
 */
import { describe, expect, it } from 'vitest';

import { mentionMarkdown } from '@breatic/shared';
import { annotationParticipants, noticeRecipients } from '@web/features/annotation-mentions/notice-recipients';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const D = '44444444-4444-4444-8444-444444444444';

describe('annotationParticipants', () => {
  it('is everyone who wrote in the thread and everyone it mentions, once each', () => {
    expect(annotationParticipants([
      { authorId: A, body: `look ${mentionMarkdown(B, 'Bo')}` },
      { authorId: C, body: 'ok' },
      { authorId: A, body: mentionMarkdown(B, 'Bo') },
    ])).toEqual([A, B, C]);
  });

  it('leaves out an author with no user id, which a request would refuse along with everyone else in it', () => {
    expect(annotationParticipants([{ authorId: '', body: 'old' }, { authorId: A, body: 'ok' }])).toEqual([A]);
  });
});

describe('noticeRecipients', () => {
  it('tells the people a new annotation mentions, and no one of a reply', () => {
    expect(noticeRecipients({ action: 'post', body: `hi ${mentionMarkdown(B, 'Bo')}` })).toEqual({ mentions: [B], replies: [] });
  });

  it('tells the people a reply mentions, and everyone already in the thread of the reply', () => {
    const thread = [{ authorId: A, body: `look ${mentionMarkdown(B, 'Bo')}` }, { authorId: C, body: 'ok' }];
    expect(noticeRecipients({ action: 'reply', body: `cc ${mentionMarkdown(D, 'Di')}`, thread })).toEqual({ mentions: [D], replies: [A, B, C] });
  });

  it('tells only the people a rewrite newly mentions', () => {
    expect(noticeRecipients({ action: 'edit', before: mentionMarkdown(B, 'Bo'), body: `${mentionMarkdown(B, 'Bo')} ${mentionMarkdown(C, 'Cy')}` })).toEqual({ mentions: [C], replies: [] });
  });
});
