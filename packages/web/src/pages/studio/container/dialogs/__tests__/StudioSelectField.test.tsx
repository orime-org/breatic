// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { StudioSelectField } from '@web/pages/studio/container/dialogs/StudioSelectField';

const STUDIOS = [
  { id: 'a', name: 'Alpha' },
  { id: 'b', name: 'Beta' },
] as const;

describe('StudioSelectField (spec §7.1 — create-project studio selector)', () => {
  it('renders the label tied to the combobox', () => {
    render(
      <StudioSelectField
        studios={STUDIOS}
        value='a'
        onChange={() => {}}
        label='Studio'
      />,
    );
    expect(screen.getByText('Studio')).toBeInTheDocument();
    expect(screen.getByRole('combobox')).toBeInTheDocument();
  });

  it('displays the selected studio name in the trigger', () => {
    render(
      <StudioSelectField
        studios={STUDIOS}
        value='b'
        onChange={() => {}}
        label='Studio'
      />,
    );
    expect(screen.getByRole('combobox')).toHaveTextContent('Beta');
  });

  it('lists a full studio with why it cannot be chosen, which the trigger never repeats (inner#1040)', async () => {
    const user = userEvent.setup();
    render(<StudioSelectField studios={[{ id: 'a', name: 'Alpha', full: true }, { id: 'b', name: 'Beta' }]} value='a' onChange={() => {}} label='Studio' />);
    expect(screen.getByRole('combobox').textContent).toBe('Alpha');
    await user.click(screen.getByRole('combobox'));
    const [alpha, beta] = within(await screen.findByRole('listbox')).getAllByRole('option');
    expect(alpha).toHaveAttribute('data-disabled');
    expect(alpha!.textContent).not.toBe('Alpha');
    expect(beta).not.toHaveAttribute('data-disabled');
    expect(beta!.textContent).toBe('Beta');
  });
});
