// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { setLocale } from '@breatic/shared';

import { OptionList } from '@web/spaces/canvas/generate/OptionList';
import { BELOW, layOutHeldRow, SHOWN, viewportsKeepAGap } from '@web/spaces/canvas/generate/__tests__/held-row-layout';
import { CASE_NAMES, CASE_SEARCHES } from '@web/test-utils/case-search';
import { ownDirection } from '@web/test-utils/own-direction';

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

describe('OptionList search', () => {
  it.each(CASE_SEARCHES)('ignores case as the interface language %s does: typing %s', (locale, typed, found) => {
    setLocale(locale);
    const options = CASE_NAMES.map((name) => ({ value: name, label: name }));
    render(<OptionList options={options} value={undefined} onPick={() => {}} searchPlaceholder='' testIdPrefix='name' />);
    fireEvent.change(screen.getByTestId('name-search'), { target: { value: typed } });
    expect(screen.queryAllByRole('button').map((row) => row.textContent)).toEqual(found);
  });
});

describe('OptionList names', () => {
  it('cuts a name at the end of its own words (inner#2466)', () => {
    render(<OptionList options={LANGUAGES} value='en' onPick={() => {}} searchPlaceholder='' testIdPrefix='lang' />);
    expect(ownDirection(screen.getByTestId('lang-ja'), 'Japanese')).toEqual({ dir: 'auto', from: 'Japanese' });
  });
});
