// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { act, render, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';

import { Toaster } from '@web/components/ui/sonner';
import { useFollowExitToast } from '@web/features/follow/use-follow-exit-toast';
import { useFollowStore } from '@web/stores/follow';
import { setApart } from '@web/test-utils/own-direction';

/**
 * Tells the user why following stopped, beside the real toaster.
 * @returns The toaster.
 */
function Page(): React.JSX.Element {
  useFollowExitToast();
  return <Toaster />;
}

it('sets the names in a notice apart from its words, and still shows a repeat once (inner#2466)', async () => {
  render(<Page />);
  const sentence = 'ليلى started following Mia. Stopped following';
  for (let time = 0; time < 2; time += 1) {
    act(() => {
      useFollowStore.getState().start('u1', 'ليلى');
      useFollowStore.getState().stop('leaderFollows', { name: 'Mia' });
    });
    await waitFor(() => expect(screen.getAllByText((_, element) => element?.matches('[data-title]') === true && element.textContent === sentence)).toHaveLength(1));
  }
  const title = document.querySelector('[data-title]')!;
  expect(document.querySelectorAll('[data-title]')).toHaveLength(1);
  expect(setApart(title)).toEqual(['ليلى', 'Mia']);
});
