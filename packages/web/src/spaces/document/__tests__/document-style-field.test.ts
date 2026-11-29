// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One input box of the style settings dialog (inner#2142 design 9.3, 13.6),
 * one case per cell of its table. The box shows the stored value until the
 * user types; a commit sends only a changed value; a failed save puts the
 * stored value back; a style a collaborator deleted keeps what the user typed.
 */

import { describe, expect, it } from 'vitest';
import {
  reduceStyleField,
  type StyleField,
  type StyleFieldEvent,
  type StyleFieldStep,
} from '@web/spaces/document/document-style-field';

/**
 * Run events from a state and return the last step.
 * @param start - The state before.
 * @param events - The events in order.
 * @returns The last step.
 */
function run(start: StyleField, ...events: StyleFieldEvent[]): StyleFieldStep {
  let step: StyleFieldStep = { field: start, effects: [] };
  for (const event of events) step = reduceStyleField(step.field, event);
  return step;
}

const SHOWN: StyleField = { state: 'shown' };
const NAME_COMMIT = { type: 'commit', stored: 'Noir', empty: 'restore' } as const;
const TEXT_COMMIT = { type: 'commit', stored: 'ink', empty: 'null' } as const;

describe('shown', () => {
  it('typing starts an edit', () => {
    expect(run(SHOWN, { type: 'type', draft: 'N' }).field).toEqual({ state: 'typing', draft: 'N' });
  });

  it('a commit, a remote change and closing leave it showing the stored value', () => {
    for (const event of [NAME_COMMIT, { type: 'remoteChanged' }, { type: 'close' }] as StyleFieldEvent[]) {
      expect(run(SHOWN, event)).toEqual({ field: SHOWN, effects: [] });
    }
  });

  it('a remote delete takes the row away', () => {
    expect(run(SHOWN, { type: 'remoteDeleted' }).field).toEqual({ state: 'gone' });
  });
});

describe('typing', () => {
  const typing: StyleField = { state: 'typing', draft: 'Neon' };

  it('a commit with the stored value sends nothing and shows it', () => {
    expect(run({ state: 'typing', draft: 'Noir' }, NAME_COMMIT)).toEqual({ field: SHOWN, effects: [] });
  });

  it('a commit with a changed value saves it', () => {
    expect(run(typing, NAME_COMMIT)).toEqual({ field: { state: 'saving', draft: 'Neon' }, effects: [{ kind: 'send', value: 'Neon' }] });
  });

  it('an emptied name goes back to the stored one; an emptied preset text is saved as null', () => {
    expect(run({ state: 'typing', draft: '  ' }, NAME_COMMIT)).toEqual({ field: SHOWN, effects: [] });
    expect(run({ state: 'typing', draft: '' }, TEXT_COMMIT)).toEqual({ field: { state: 'saving', draft: '' }, effects: [{ kind: 'send', value: null }] });
  });

  it('a remote change keeps what the user typed', () => {
    expect(run(typing, { type: 'remoteChanged' }).field).toEqual(typing);
  });

  it('a remote delete keeps what the user typed, marked deleted', () => {
    expect(run(typing, { type: 'remoteDeleted' }).field).toEqual({ state: 'deleted', draft: 'Neon' });
  });

  it('closing commits first', () => {
    expect(run(typing, { type: 'close', stored: 'Noir', empty: 'restore' })).toEqual({
      field: { state: 'saving', draft: 'Neon' },
      effects: [{ kind: 'send', value: 'Neon' }],
    });
  });
});

describe('saving', () => {
  const saving: StyleField = { state: 'saving', draft: 'Neon' };

  it('typing goes on, a second commit sends nothing', () => {
    expect(run(saving, { type: 'type', draft: 'Neon!' }).field).toEqual({ state: 'saving', draft: 'Neon!' });
    expect(run(saving, NAME_COMMIT)).toEqual({ field: saving, effects: [] });
  });

  it('a success shows the stored value', () => {
    expect(run(saving, { type: 'reply', ok: true })).toEqual({ field: SHOWN, effects: [] });
  });

  it('a failure shows the stored value again; the page that sent it has said so', () => {
    expect(run(saving, { type: 'reply', ok: false })).toEqual({ field: SHOWN, effects: [] });
  });

  it('a remote change waits for the reply; a remote delete marks it deleted', () => {
    expect(run(saving, { type: 'remoteChanged' }).field).toEqual(saving);
    expect(run(saving, { type: 'remoteDeleted' }).field).toEqual({ state: 'deleted', draft: 'Neon' });
  });

  it('closing lets the request finish', () => {
    expect(run(saving, { type: 'close', stored: 'Noir', empty: 'restore' })).toEqual({ field: saving, effects: [] });
  });
});

describe('deleted', () => {
  const deleted: StyleField = { state: 'deleted', draft: 'Neon' };

  it('keeps taking input and never sends', () => {
    expect(run(deleted, { type: 'type', draft: 'Neon!' }).field).toEqual({ state: 'deleted', draft: 'Neon!' });
    expect(run(deleted, NAME_COMMIT)).toEqual({ field: deleted, effects: [] });
  });

  it('ignores a late reply, either way', () => {
    expect(run(deleted, { type: 'reply', ok: true })).toEqual({ field: deleted, effects: [] });
    expect(run(deleted, { type: 'reply', ok: false })).toEqual({ field: deleted, effects: [] });
  });

  it('closing takes the row away', () => {
    expect(run(deleted, { type: 'close', stored: 'Noir', empty: 'restore' }).field).toEqual({ state: 'gone' });
  });
});
