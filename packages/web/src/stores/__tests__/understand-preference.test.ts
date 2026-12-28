// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it } from 'vitest';

import { useUnderstandPreference } from '@web/stores/understand-preference';

beforeEach(() => useUnderstandPreference.setState({ prompts: {} }));

// inner#2234 U6: one prompt per kind of media, kept for the whole page.
describe('the understanding prompts', () => {
  it('starts untouched for every kind', () => {
    expect(useUnderstandPreference.getInitialState().prompts).toEqual({});
  });

  it('keeps each kind apart and tells a cleared box from an untouched one', () => {
    const { setPrompt } = useUnderstandPreference.getState();
    setPrompt('image', 'What brand is this?');
    setPrompt('video', '');
    expect(useUnderstandPreference.getState().prompts).toEqual({ image: 'What brand is this?', video: '' });
    setPrompt('image', 'Count the people');
    expect(useUnderstandPreference.getState().prompts).toEqual({ image: 'Count the people', video: '' });
  });
});
