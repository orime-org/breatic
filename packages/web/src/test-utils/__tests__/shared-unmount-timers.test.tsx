// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A component may finish its unmount on a zero-delay timer, as a text box destroys its editor and `@tiptap/react` its
 * own. The shared cleanup unmounts what a test rendered and lets those timers run before the test is over: one left
 * after a file's last test fires once vitest has taken the document away and fails the run with every test green.
 */

import * as React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it, onTestFinished } from 'vitest';

const ended: string[] = [];

/** Ends itself on timers after it unmounts. */
function EndsLater(): null {
  React.useEffect(() => () => {
    window.setTimeout(() => ended.push('zero delay'), 0);
    setTimeout(() => ended.push('one millisecond'), 1);
  }, []);
  return null;
}

describe('timers an unmount leaves', () => {
  it('runs one cleanup first, whose imports take turns of their own', () => {
    expect(ended).toEqual([]);
  });

  it('has them run by the time the cleanup is over', () => {
    // Called once every `afterEach` is done.
    onTestFinished(() => expect(ended).toEqual(['zero delay', 'one millisecond']));
    render(<EndsLater />);
    expect(ended).toEqual([]);
  });
});
