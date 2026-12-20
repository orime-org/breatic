// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';

import { OptionList } from '@web/spaces/canvas/generate/OptionList';
import { BELOW, layOutHeldRow, SHOWN, viewportsKeepAGap } from '@web/spaces/canvas/generate/__tests__/held-row-layout';

const LANGUAGES = [
  { value: 'en', label: 'English' },
  { value: 'zh', label: 'Chinese' },
  { value: 'ja', label: 'Japanese' },
];

describe('OptionList opens with the held option in view', () => {
  let layout: ReturnType<typeof layOutHeldRow> | undefined;
  afterEach(() => layout?.restore());

  it('scrolls the list to a held option below its first screen', () => {
    layout = layOutHeldRow(BELOW);
    render(<OptionList options={LANGUAGES} value='ja' onPick={() => {}} searchPlaceholder='' testIdPrefix='lang' />);
    expect(viewportsKeepAGap()).toBe(true);
    expect(layout.scrollTo).toHaveBeenCalledWith({ top: 340, behavior: 'instant' });
  });

  it('leaves the list at its top when the held option already shows', () => {
    layout = layOutHeldRow(SHOWN);
    render(<OptionList options={LANGUAGES} value='ja' onPick={() => {}} searchPlaceholder='' testIdPrefix='lang' />);
    expect(layout.scrollTo).not.toHaveBeenCalled();
  });
});
