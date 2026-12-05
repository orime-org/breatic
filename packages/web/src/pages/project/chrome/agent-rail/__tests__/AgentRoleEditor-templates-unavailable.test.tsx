// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The role part of the Agent dialogs when the role templates are not there
 * (inner#2250 design 9): a template catalog is a chunk of its own, downloaded
 * when a dialog opens, so it can still be on its way, or have failed (a
 * release replaced it, the network dropped).
 *
 * While it loads, the templates cannot be picked. When it failed, the box
 * says so in place of the text, and a template whose text the page does not
 * have is never sent as something else: creating or saving with it says so in
 * a toast and the dialog stays. General, left as it was, is still created:
 * the server copies General in the interface language.
 *
 * English's catalog fails to load in this file and Japanese's never arrives.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const toastSpy = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock('@web/lib/toast', () => ({ toast: toastSpy }));

vi.mock('@locales/agent-roles/en.json', () => {
  throw new Error('Failed to fetch dynamically imported module');
});
vi.mock('@locales/agent-roles/ja.json', () => new Promise(() => undefined));

import { setLocale, t } from '@breatic/shared';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { AgentDialog } from '@web/pages/project/chrome/agent-rail/AgentDialog';
import { AgentRoleDialog } from '@web/pages/project/chrome/agent-rail/AgentRoleDialog';
import { conversationRuntime } from '@web/stores/conversation-runtime';

const PROJECT = 'p-1';
const OWN_ROLE = { template: 'general' as const, prompt: 'Make a few takes.' };

beforeEach(() => {
  vi.clearAllMocks();
  setLocale('en');
});

afterEach(() => {
  vi.restoreAllMocks();
  setLocale('en');
});

describe('when the templates could not be loaded', () => {
  it('says so in the box in place of the text', async () => {
    render(<TooltipProvider><AgentDialog projectId={PROJECT} color='teal' onClose={vi.fn()} /></TooltipProvider>);

    expect(await screen.findByTestId('role-load-failed')).toHaveTextContent(t('chat.agent.roleEditor.loadFailed'));
    expect(screen.queryByTestId('role-prompt')).toBeNull();
  });

  it('does not create an Agent with a template other than General, and says so with the dialog still open', async () => {
    const user = userEvent.setup();
    const startNew = vi.spyOn(conversationRuntime, 'startNew').mockResolvedValue(true);
    const onClose = vi.fn();
    render(<TooltipProvider><AgentDialog projectId={PROJECT} color='teal' onClose={onClose} /></TooltipProvider>);
    await screen.findByTestId('role-load-failed');

    await user.click(screen.getByTestId('role-director'));
    await user.click(screen.getByTestId('dialog-submit'));

    await waitFor(() => {
      expect(toastSpy.error).toHaveBeenCalledWith(t('chat.agent.roleEditor.loadFailed'));
    });
    expect(startNew).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('creates an Agent left on General without a role, for the server to copy General', async () => {
    const user = userEvent.setup();
    const startNew = vi.spyOn(conversationRuntime, 'startNew').mockResolvedValue(true);
    render(<TooltipProvider><AgentDialog projectId={PROJECT} color='teal' onClose={vi.fn()} /></TooltipProvider>);
    await screen.findByTestId('role-load-failed');

    await user.click(screen.getByTestId('dialog-submit'));

    await waitFor(() => {
      expect(startNew).toHaveBeenCalledTimes(1);
    });
    expect(startNew.mock.calls[0]![1]).not.toHaveProperty('role');
    expect(toastSpy.error).not.toHaveBeenCalled();
  });

  it('does not save a template whose text the page does not have in the role dialog, and says so with the dialog still open', async () => {
    const user = userEvent.setup();
    const updateProfile = vi.spyOn(conversationRuntime, 'updateProfile').mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(<AgentRoleDialog projectId={PROJECT} conversationId='c-1' role={OWN_ROLE} onClose={onClose} />);
    // The Agent's own copy is there whatever happened to the templates.
    expect(screen.getByTestId('role-prompt')).toHaveValue(OWN_ROLE.prompt);

    await user.click(screen.getByTestId('role-director'));
    expect(await screen.findByTestId('role-load-failed')).toBeInTheDocument();
    await user.click(screen.getByTestId('role-save'));

    await waitFor(() => {
      expect(toastSpy.error).toHaveBeenCalledWith(t('chat.agent.roleEditor.loadFailed'));
    });
    expect(updateProfile).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('does not save a template whose text the page does not have in the edit dialog, and says so with the dialog still open', async () => {
    const user = userEvent.setup();
    const updateProfile = vi.spyOn(conversationRuntime, 'updateProfile').mockResolvedValue(undefined);
    const onClose = vi.fn();
    const editing = {
      id: 'c-1', title: 'Lan', role: OWN_ROLE, avatar: { kind: 'default' }, avatarColor: 'teal', uploadingAvatar: false,
    } as never;
    render(<TooltipProvider><AgentDialog projectId={PROJECT} editing={editing} color='teal' onClose={onClose} /></TooltipProvider>);

    await user.click(screen.getByTestId('role-director'));
    await screen.findByTestId('role-load-failed');
    await user.click(screen.getByTestId('dialog-submit'));

    await waitFor(() => {
      expect(toastSpy.error).toHaveBeenCalledWith(t('chat.agent.roleEditor.loadFailed'));
    });
    expect(updateProfile).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('while the templates load', () => {
  it('keeps every template from being picked', async () => {
    setLocale('ja');
    render(<TooltipProvider><AgentDialog projectId={PROJECT} color='teal' onClose={vi.fn()} /></TooltipProvider>);

    const radios = within(screen.getByTestId('agent-dialog')).getAllByRole('radio');
    expect(radios).toHaveLength(5);
    for (const radio of radios) expect(radio).toBeDisabled();
  });
});
