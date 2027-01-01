// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { act } from '@testing-library/react';

import { INTERRUPTS, keepTypingUnderInterruption } from '@web/lib/overlay-focus';

/**
 * Stand a dialog that came up by itself over the page, holding the focus, as `TierLimitHost` does with the plan prompt.
 * @returns Takes it away again.
 */
export function interrupt(): () => void {
  const stop = keepTypingUnderInterruption();
  const dialog = document.createElement('div');
  dialog.tabIndex = -1;
  Object.entries(INTERRUPTS).forEach(([name, value]) => dialog.setAttribute(name, value));
  document.body.append(dialog);
  act(() => dialog.focus());
  return () => {
    dialog.remove();
    stop();
  };
}
