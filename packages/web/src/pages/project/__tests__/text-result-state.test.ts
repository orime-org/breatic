// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from 'vitest';
import type { TextToolRunDetail } from '@breatic/shared';
import { INITIAL_TEXT_READING, INITIAL_TEXT_LISTING, reduceTextResultReading, reduceTextResultListing } from '../text-result-state';

const completed: TextToolRunDetail = { id: 'run-one', spaceId: 'source-document', tool: 'polish', status: 'completed', createdAt: '2026-11-30T00:00:00.000001Z', finishedAt: '2026-11-30T00:01:00.000Z', options: {}, result: 'Saved result', knownUsage: { tokens: 5 } };
const page = { runs: [completed], hasMore: false, nextCursor: null };

describe('Project-owned text result observations', () => {
  it('opens an explicit read without a producer action', () => {
    expect(reduceTextResultReading(INITIAL_TEXT_READING, { type: 'read', runId: completed.id })).toEqual({ phase: 'reading', seq: 1, runId: completed.id, known: null });
  });
  it.each(['completed', 'failed', 'aborted', 'running'] as const)('observes %s independently from transport errors', (status) => {
    const reading = reduceTextResultReading(INITIAL_TEXT_READING, { type: 'read', runId: completed.id });
    const run = { ...completed, status };
    expect(reduceTextResultReading(reading, { type: 'received', seq: 1, run })).toEqual({ ...reading, phase: status === 'running' ? 'waiting' : 'terminal', known: run });
  });
  it('keeps the last known terminal result when a later read fails', () => {
    let state = reduceTextResultReading(INITIAL_TEXT_READING, { type: 'read', runId: completed.id });
    state = reduceTextResultReading(state, { type: 'received', seq: 1, run: completed });
    state = reduceTextResultReading(state, { type: 'read', runId: completed.id });
    expect(reduceTextResultReading(state, { type: 'error', seq: 2 })).toEqual({ phase: 'read_error', seq: 2, runId: completed.id, known: completed });
  });
  it.each([
    { ...completed, status: 'running' as const },
    { ...completed, status: 'failed' as const },
    { ...completed, result: 'Changed supposedly immutable result' },
  ])('never overwrites a known terminal with a regressed or changed result', (run) => {
    const state = { phase: 'reading' as const, seq: 2, runId: completed.id, known: completed };
    expect(reduceTextResultReading(state, { type: 'received', seq: 2, run })).toEqual({ ...state, phase: 'read_error' });
  });
  it('ignores old responses, closed reads and a different selected run', () => {
    const reading = { phase: 'reading' as const, seq: 2, runId: 'run-two', known: null };
    expect(reduceTextResultReading(reading, { type: 'received', seq: 1, run: completed })).toBe(reading);
    expect(reduceTextResultReading(reading, { type: 'received', seq: 2, run: completed })).toBe(reading);
    expect(reduceTextResultReading(INITIAL_TEXT_READING, { type: 'received', seq: 0, run: completed })).toBe(INITIAL_TEXT_READING);
  });
  it.each(['reading', 'waiting', 'terminal', 'read_error'] as const)('clears protected result from %s on identity or permission loss', (phase) => {
    const state = { phase, seq: 2, runId: completed.id, known: completed };
    expect(reduceTextResultReading(state, { type: 'unavailable' })).toEqual({ phase: 'unavailable', seq: 3, runId: completed.id, known: null });
  });
  it('clears old private content when selecting another run or closing', () => {
    const state = { phase: 'terminal' as const, seq: 2, runId: completed.id, known: completed };
    expect(reduceTextResultReading(state, { type: 'read', runId: 'run-two' })).toEqual({ phase: 'reading', seq: 3, runId: 'run-two', known: null });
    expect(reduceTextResultReading(state, { type: 'close' })).toEqual({ phase: 'closed', seq: 3, runId: null, known: null });
  });
  it('opens the Project list independently of any Document', () => {
    expect(reduceTextResultListing(INITIAL_TEXT_LISTING, { type: 'load', scope: { kind: 'project' } })).toEqual({ ...INITIAL_TEXT_LISTING, seq: 1, phase: 'loading' });
  });
  it('switches Document scope on the same list and clears the old page', () => {
    const state = { ...INITIAL_TEXT_LISTING, seq: 2, phase: 'ready' as const, page };
    expect(reduceTextResultListing(state, { type: 'load', scope: { kind: 'document', spaceId: 'doc-two' } })).toEqual({ phase: 'loading', seq: 3, scope: { kind: 'document', spaceId: 'doc-two' }, page: null });
  });
  it('keeps a page during refresh and its error while rejecting late responses', () => {
    const state = { ...INITIAL_TEXT_LISTING, seq: 2, phase: 'ready' as const, page };
    const loading = reduceTextResultListing(state, { type: 'load', scope: { kind: 'project' } });
    expect(loading).toEqual({ ...state, seq: 3, phase: 'loading' });
    expect(reduceTextResultListing(loading, { type: 'received', seq: 2, page })).toBe(loading);
    expect(reduceTextResultListing(loading, { type: 'error', seq: 3 })).toEqual({ ...loading, phase: 'error' });
  });
  it.each([page, { runs: [], hasMore: false, nextCursor: null }])('shows ready or empty only after an owning list read', (received) => {
    const loading = { ...INITIAL_TEXT_LISTING, phase: 'loading' as const, seq: 1 };
    expect(reduceTextResultListing(loading, { type: 'received', seq: 1, page: received })).toEqual({ ...loading, phase: received.runs.length ? 'ready' : 'empty', page: received });
  });
  it('clears list contents and prevents an in-flight answer from restoring them after sign-out', () => {
    const state = { ...INITIAL_TEXT_LISTING, seq: 2, phase: 'ready' as const, page };
    const unavailable = reduceTextResultListing(state, { type: 'unavailable' });
    expect(unavailable).toEqual({ ...state, seq: 3, phase: 'unavailable', page: null });
    expect(reduceTextResultListing(unavailable, { type: 'received', seq: 2, page })).toBe(unavailable);
  });
});
