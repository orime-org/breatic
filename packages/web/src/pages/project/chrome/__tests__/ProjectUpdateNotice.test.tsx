// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { changelogUrl, OFFICIAL_HOME_URL } from '@web/lib/official-home';
import { setLocale } from '@breatic/shared';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';
import { useSpaceOperationsStore } from '@web/stores/space-operations';
import { ProjectUpdateNotice } from '../ProjectUpdateNotice';

const release = vi.hoisted(() => ({ version: 'next' as string | null, releaseVersion: '0.0.36' as string | null, autoOpen: true, dismiss: vi.fn() }));
vi.mock('@web/data/deployment/use-app-update', () => ({ useAppUpdate: () => release }));
const stale = vi.hoisted(() => ({ value: false }));
vi.mock('@web/data/deployment/stale-release', () => ({ useStaleRelease: () => stale.value }));
const reloadForUpdate = vi.hoisted(() => vi.fn());
// The real pending state, with the reload itself counted: jsdom only reports it.
vi.mock('@web/stores/reload-for-update', async (importOriginal) => {
  const real = await importOriginal<typeof import('@web/stores/reload-for-update')>();
  return {
    ...real,
    reloadForUpdate: (): void => {
      reloadForUpdate();
      real.reloadForUpdate();
    },
  };
});

let consoleError: MockInstance<typeof console.error>;

beforeEach(() => {
  release.version = 'next';
  release.releaseVersion = '0.0.36';
  release.autoOpen = true;
  release.dismiss.mockReset();
  stale.value = false;
  reloadForUpdate.mockReset();
  // Leave no Update pending from the test before; jsdom reports the reload it cannot do.
  window.dispatchEvent(new Event('pointerdown'));
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  useSpaceOperationsStore.setState({ operations: {} });
});

afterEach(() => {
  consoleError.mockRestore();
});
const renderNotice = (status: 'connected' | 'disconnected' | 'authFailed' = 'connected') =>
  render(<TooltipProvider><ProjectUpdateNotice status={status} /></TooltipProvider>);

describe('Project update notice', () => {
  it('opens the dialog by itself when a release appears', () => {
    renderNotice();
    expect(screen.getByRole('alertdialog')).toHaveTextContent('A new version is available');
    expect(screen.getByTestId('project-update-trigger')).toBeVisible();
  });

  it('links the target release without reloading or postponing the current page', async () => {
    const user = userEvent.setup();
    renderNotice();
    const link = screen.getByRole('link', { name: 'Changelog' });
    expect(link).toHaveAttribute('href', `${OFFICIAL_HOME_URL}changelog/v0.0.36/`);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await user.click(link);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(reloadForUpdate).not.toHaveBeenCalled();
    expect(release.dismiss).not.toHaveBeenCalled();
  });
  it('uses the index when the deployed target has no release version', () => {
    release.releaseVersion = null;
    renderNotice();
    expect(screen.getByRole('link', { name: 'Changelog' })).toHaveAttribute('href', `${OFFICIAL_HOME_URL}changelog/`);
  });

  it('updates an open notice link when the language changes without losing the target', () => {
    renderNotice();
    // English last, so every step changes the language.
    for (const [locale, catalog] of LOCALE_CATALOGS.toReversed()) {
      act(() => setLocale(locale));
      const label = String(readPath(catalog, 'project.update.changelog'));
      expect(screen.getByRole('link', { name: label })).toHaveAttribute('href', changelogUrl(locale, '0.0.36'));
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    }
    expect(release.dismiss).not.toHaveBeenCalled();
  });

  it('stays closed for a release postponed earlier, with the top-bar notice still there', () => {
    release.autoOpen = false;
    renderNotice();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('project-update-trigger')).toHaveTextContent('New version');
  });

  it.each([
    ['Later', async (user: ReturnType<typeof userEvent.setup>) => { await user.click(screen.getByRole('button', { name: 'Later' })); }],
    ['Escape', async (user: ReturnType<typeof userEvent.setup>) => { await user.keyboard('{Escape}'); }],
  ])('postpones on %s, closes the dialog and keeps the notice', async (_name, close) => {
    const user = userEvent.setup();
    renderNotice();
    await close(user);
    expect(release.dismiss).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('project-update-trigger')).toBeVisible();
  });

  it('opens the same dialog again from the top-bar notice', async () => {
    release.autoOpen = false;
    const user = userEvent.setup();
    renderNotice();
    await user.click(screen.getByTestId('project-update-trigger'));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('reloads on Update and stays open, so a cancelled leave prompt leaves it in reach', async () => {
    const user = userEvent.setup();
    renderNotice();
    await user.click(screen.getByTestId('project-update-refresh'));
    expect(reloadForUpdate).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(release.dismiss).not.toHaveBeenCalled();
  });

  // inner#1729: the page stays while the next one loads, so Update shows it is working.
  it('spins on Update until a later press shows the page stayed', async () => {
    const user = userEvent.setup();
    renderNotice();
    const update = screen.getByTestId('project-update-refresh');
    await user.click(update);
    expect(update).toHaveAttribute('aria-busy', 'true');
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(update).not.toHaveAttribute('aria-busy');
  });

  it('warns about operations from every Space while keeping Update available', () => {
    renderNotice();
    const normal = screen.getByRole('alertdialog').textContent;
    act(() => useSpaceOperationsStore.getState().register('other-space', 'upload'));
    expect(screen.getByRole('alertdialog').textContent).not.toBe(normal);
    expect(screen.getByTestId('project-update-refresh')).toBeEnabled();
    act(() => useSpaceOperationsStore.getState().unregister('other-space', 'upload'));
    expect(screen.getByRole('alertdialog').textContent).toBe(normal);
  });

  it('puts focus on the dialog itself when it opens by itself, so Later does not look chosen', () => {
    renderNotice();
    expect(screen.getByRole('alertdialog')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Later' })).not.toHaveFocus();
  });

  it('gives the solid look to whichever choice the text recommends', () => {
    renderNotice();
    const later = screen.getByRole('button', { name: 'Later' });
    const update = screen.getByTestId('project-update-refresh');
    expect(update).toHaveClass('bg-primary');
    expect(later).not.toHaveClass('bg-primary');
    act(() => useSpaceOperationsStore.getState().register('other-space', 'upload'));
    expect(later).toHaveClass('bg-primary');
    expect(update).not.toHaveClass('bg-primary');
    expect(update).toHaveClass('border-border');
  });

  it.each(['disconnected', 'authFailed'] as const)('yields to %s', (status) => {
    const view = renderNotice();
    view.rerender(<TooltipProvider><ProjectUpdateNotice status={status} /></TooltipProvider>);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.queryByTestId('project-update-trigger')).not.toBeInTheDocument();
  });

  it('gives way to the forced dialog once the page is found out of date', () => {
    stale.value = true;
    renderNotice();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.queryByTestId('project-update-trigger')).not.toBeInTheDocument();
  });
});
