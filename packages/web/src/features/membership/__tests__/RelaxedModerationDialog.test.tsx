// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The application for relaxed moderation (inner#2376): the email written for the user, copied or opened in their mail app. */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setLocale, t } from '@breatic/shared';

import type { KeyPlan } from '@web/data/api/byok';
import { keyPlanKey } from '@web/features/byok/byok-query';
import { RelaxedModerationDialog } from '@web/features/membership/RelaxedModerationDialog';
import { toast } from '@web/lib/toast';
import { useCurrentUserStore } from '@web/stores/current-user';
import { useRelaxedModerationDialog } from '@web/stores/relaxed-moderation-dialog';
import { expectPartsApart } from '@web/test-utils/__tests__/one-piece';

/**
 * Draw the dialog, open.
 * @param payer - Whose account pays.
 */
function draw(payer: KeyPlan['payer']): void {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(keyPlanKey('p1'), { payer, payerUserId: 'u1', llm: { usesAccountKey: false }, relaxedModeration: false, models: {}, upstreamNames: {} });
  render(
    <QueryClientProvider client={client}>
      <RelaxedModerationDialog projectId='p1' studio='lin-studio' />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  useRelaxedModerationDialog.setState({ open: true });
  useCurrentUserStore.setState({ user: { id: 'u1', name: 'Lin', email: 'lin@example.com', personalStudio: null } as never });
});

describe('the relaxed moderation application', () => {
  it('shows the email it wrote, naming the account and the Studio', () => {
    draw('self');
    const dialog = screen.getByRole('dialog', { name: 'Apply for Relaxed Moderation' });
    expect(dialog).toHaveTextContent('contact@breatic.ai');
    expect(dialog).toHaveTextContent('Applying for Breatic Enterprise (Relaxed Moderation)');
    expect(dialog).toHaveTextContent('Breatic account: lin@example.com');
    expect(dialog).toHaveTextContent('Studio: lin-studio');
    expect(dialog).not.toHaveTextContent('Studio Admin');
    // Set apart in paragraphs a user reads before sending.
    expect(screen.getByText(/^Hello,/)).toHaveClass('leading-6');
  });

  it('says the Studio Admin\'s account needs the plan when theirs pays, and the email asks for it, from the user', () => {
    draw('admin');
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('The Studio Admin pays for this Project');
    expect(dialog).toHaveTextContent('for the Admin account of Studio lin-studio');
    expect(dialog).toHaveTextContent('Requested by: lin@example.com');
    expect(dialog).not.toHaveTextContent('Breatic account: lin@example.com');
    const body = new URL(screen.getByRole('link', { name: 'Write email' }).getAttribute('href') ?? '').searchParams.get('body');
    expect(body).toContain('Requested by: lin@example.com');
  });

  it('copies the whole email and says so', async () => {
    const user = userEvent.setup();
    const written = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const said = vi.spyOn(toast, 'success').mockImplementation(() => '');
    draw('self');
    await user.click(screen.getByRole('button', { name: 'Copy email' }));
    const text = written.mock.calls[0]?.[0] ?? '';
    for (const part of ['contact@breatic.ai', 'Applying for Breatic Enterprise (Relaxed Moderation)', 'lin@example.com', 'without a refund.']) expect(text).toContain(part);
    await waitFor(() => expect(said).toHaveBeenCalledWith('Email copied'));
  });

  it('opens the email in the user\'s mail app, filled in', () => {
    draw('self');
    const link = screen.getByRole('link', { name: 'Write email' });
    // Beside the page: in it, the Project page would ask the user to leave (inner#1040).
    expect(link).toHaveAttribute('target', '_blank');
    const href = link.getAttribute('href') ?? '';
    const mail = new URL(href);
    expect(mail.protocol + mail.pathname).toBe('mailto:contact@breatic.ai');
    expect(mail.searchParams.get('subject')).toBe('Applying for Breatic Enterprise (Relaxed Moderation)');
    expect(mail.searchParams.get('body')).toContain('Breatic account: lin@example.com');
    // A mail app reads + as a plus sign, so spaces travel as %20.
    expect(href).not.toContain('+');
  });

  it.each([['en', 'self'], ['ar', 'self'], ['ar', 'admin']] as const)('sets the address and the Studio apart on screen in %s for a %s payer, and sends plain text (inner#2466)', async (locale, payer) => {
    setLocale(locale);
    const email = '0501234567@gmail.com';
    useCurrentUserStore.setState({ user: { id: 'u1', name: 'Lin', email, personalStudio: null } as never });
    const user = userEvent.setup();
    const written = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    vi.spyOn(toast, 'success').mockImplementation(() => '');
    draw(payer);
    const body = t(`canvas.generatePanel.relaxedModeration.${payer === 'admin' ? 'mailBodyAdmin' : 'mailBody'}`, { email, studio: 'lin-studio' });
    await user.click(screen.getByRole('button', { name: t('canvas.generatePanel.relaxedModeration.copy') }));
    const copied = written.mock.calls[0]![0];
    expect(copied.endsWith(`\n\n${body}`)).toBe(true);
    const mail = new URL(screen.getByRole('link').getAttribute('href')!);
    expect(mail.searchParams.get('body')).toBe(body);
    for (const sent of [copied, mail.href, body]) expect(decodeURIComponent(sent)).not.toMatch(/[\u2066-\u2069]|<bdi/);
    expectPartsApart(screen.getByRole('dialog'), body, [email, 'lin-studio']);
  });

  it('closes', async () => {
    draw('self');
    act(() => useRelaxedModerationDialog.setState({ open: false }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
