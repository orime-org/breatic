// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from 'vitest';
import { IMAGE_GENERATION_MODES } from '@breatic/shared';

import {
  IMAGE_MODE_OPTIONS,
  resolveMode,
} from '@web/spaces/canvas/generate/image-mode-selection';

/** A deployment serving every mode, unless a case narrows it. */
const ALL = IMAGE_MODE_OPTIONS;
const ONLY_I2I = IMAGE_MODE_OPTIONS.filter((o) => o.value === 'i2i');

describe('IMAGE_MODE_OPTIONS', () => {
  it('lists the modes the panel offers, text-to-image first', () => {
    // Against the shared list rather than two literals, because the backend
    // answers the agent "which modes can this node be set to" out of that
    // list (#261): a mode added to one and not the other has the agent
    // naming a mode this picker does not offer, or missing one it does.
    expect(IMAGE_MODE_OPTIONS.map((o) => o.value)).toEqual([...IMAGE_GENERATION_MODES]);
  });

  it('gives every option a test id', () => {
    for (const option of IMAGE_MODE_OPTIONS) {
      expect(option.testId.length, `testId of ${option.value}`).toBeGreaterThan(0);
    }
  });
});

describe('resolveMode (#1951: a mode counts when the deployment serves it)', () => {
  it('keeps a stored mode the deployment serves', () => {
    expect(resolveMode('i2i', ALL)).toBe('i2i');
    expect(resolveMode('t2i', ALL)).toBe('t2i');
    expect(resolveMode('panorama', ALL)).toBe('panorama');
  });

  it('leaves the panorama mode on a deployment without a model for it', () => {
    expect(resolveMode('panorama', ONLY_I2I)).toBe('i2i');
  });

  it('takes the first served mode when none is stored', () => {
    expect(resolveMode(undefined, ALL)).toBe('t2i');
    expect(resolveMode('', ALL)).toBe('t2i');
  });

  it('takes the first served mode for a stored value it does not know', () => {
    expect(resolveMode('bogus', ALL)).toBe('t2i');
  });

  it('lands on image-to-image when text-to-image is stored but no model serves it', () => {
    expect(resolveMode('t2i', ONLY_I2I)).toBe('i2i');
  });

  it('lands on image-to-image when nothing is stored and it is all there is', () => {
    expect(resolveMode(undefined, ONLY_I2I)).toBe('i2i');
  });
});
