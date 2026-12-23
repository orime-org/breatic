// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The BYOK settings dialog (inner#1953): the account's own upstream keys, and which keyed upstream each non-language
 * model runs on.
 *
 * The dialog talks to the server only through the request helpers in `@web/data/api/request`, which this file
 * replaces, so what it pins is the HTTP contract (paths relative to the API base, methods, bodies) and what the user
 * sees, not the name of the api module in between.
 *
 * Contract this file assumes. The view's `enabled`, `keys`, `models` and `choices` follow the server's route tests
 * (`packages/server/src/__tests__/integration/byok-account-routes.integration.test.ts`), `upstreams` (the deployment's
 * list, from `config/provider/upstreams.yaml`, one key each and side by side, inner#2160) among them. Model names, modalities and every upstream a model is bound to come from the catalog the panels already
 * read (`GET /models`).
 *
 *   GET    /account/byok                                       -> ByokView
 *   PUT    /account/byok/keys/:upstream   {key}                -> the saved key (422 with a localized message when it does not connect)
 *   POST   /account/byok/keys/:upstream/check                  -> the checked key
 *   DELETE /account/byok/keys/:upstream
 *   PUT    /account/byok/models/:model    {upstream: string | null}
 *
 * The dialog shows what a write did by reading the view again.
 *
 * Never a full key in any answer: a saved key is only ever shown by its `displayHint`.
 */

import type * as requestModule from '@web/data/api/request';
import type * as toastModule from '@web/lib/toast';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setLocale } from '@breatic/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { api, toasts } = vi.hoisted(() => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  toasts: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

vi.mock('@web/data/api/request', async (importOriginal) => ({
  ...(await importOriginal<typeof requestModule>()),
  apiGet: api.get,
  apiPost: api.post,
  apiPut: api.put,
  apiDelete: api.delete,
}));
vi.mock('@web/lib/toast', async (importOriginal) => {
  const actual = await importOriginal<typeof toastModule>();
  return { ...actual, toast: { ...actual.toast, ...toasts } };
});

import { ByokDialog } from '@web/features/byok/ByokDialog';
import { ApiException } from '@web/data/api/types';
import { CASE_NAMES, CASE_SEARCHES } from '@web/test-utils/case-search';
import { ownDirection } from '@web/test-utils/own-direction';

/** One upstream the deployment lists. */
interface Upstream {
  upstream: string;
  name: string;
  /** Whether its key also runs every language model call. */
  languageModels: boolean;
  keyUrl: string | null;
}

/** One saved key, as the server answers it: never the key itself. */
interface SavedKey {
  upstream: string;
  displayHint: string;
  lastConnected: boolean;
  lastCheckedAt: string;
  lastBalanceState: 'known' | 'forbidden' | 'no_cap' | 'unsupported' | null;
  lastBalanceAmount: string | null;
  lastBalanceCurrency: string | null;
  lastFailure: string | null;
  lastUsageTotal: string | null;
  lastUsageMonth: string | null;
}

/** What `GET /account/byok` answers. */
interface ByokView {
  enabled: boolean;
  upstreams: Upstream[];
  keys: SavedKey[];
  /** The upstream each model is pointed at; a model left out runs on the platform key. */
  models: { model: string; upstream: string }[];
  /** For each media model, the upstreams holding a key of this account that can run it. */
  choices: Record<string, string[]>;
}

const UPSTREAMS: Upstream[] = [
  { upstream: 'openrouter', name: 'OpenRouter', languageModels: true, keyUrl: 'https://openrouter.ai/settings/keys' },
  { upstream: 'wavespeed', name: 'WaveSpeed', languageModels: false, keyUrl: 'https://wavespeed.ai/accesskey' },
  { upstream: 'reseller', name: 'reseller', languageModels: false, keyUrl: 'https://reseller.example/keys' },
  { upstream: 'broker', name: 'Broker', languageModels: false, keyUrl: 'https://broker.example/keys' },
];

const WAVESPEED_KEY: SavedKey = {
  upstream: 'wavespeed',
  displayHint: '…9d0e',
  lastConnected: true,
  lastCheckedAt: '2026-11-17T02:00:00.000Z',
  lastBalanceState: 'known',
  lastBalanceAmount: '50.25',
  lastBalanceCurrency: 'USD',
  lastFailure: null,
  lastUsageTotal: null,
  lastUsageMonth: null,
};

/** An OpenRouter key with no limit of its own, and what it has spent. */
const OPENROUTER_KEY: SavedKey = {
  upstream: 'openrouter',
  displayHint: '…a1B2',
  lastConnected: true,
  lastCheckedAt: '2026-11-17T01:00:00.000Z',
  lastBalanceState: 'no_cap',
  lastBalanceAmount: null,
  lastBalanceCurrency: null,
  lastFailure: null,
  lastUsageTotal: '31.6',
  lastUsageMonth: '6.2',
};

const RESELLER_KEY: SavedKey = {
  upstream: 'reseller',
  displayHint: '…7f3b',
  lastConnected: false,
  lastCheckedAt: '2026-11-17T03:00:00.000Z',
  lastBalanceState: null,
  lastBalanceAmount: null,
  lastBalanceCurrency: null,
  lastFailure: 'invalid',
  lastUsageTotal: null,
  lastUsageMonth: null,
};

/** What each media model's choices are with the WaveSpeed and reseller keys saved. */
const CHOICES: Record<string, string[]> = {
  'seedream-5': ['wavespeed', 'reseller'],
  'nano-banana-pro': ['wavespeed'],
  // Only upstreams without a key run it: it has no choice to make, so it is not listed.
  'imagen-4-ultra': [],
  'veo-3-1': ['reseller'],
};

/**
 * One catalog entry, as `GET /models` carries it on a deployment whose own calls all go to its gateway (inner#2339):
 * the upstreams it is bound to, apart from where the deployment's keys run it.
 * @param name - The model's id.
 * @param displayName - Its name on screen.
 * @param modality - Its catalog bucket.
 * @param upstreams - Every upstream it is bound to.
 * @returns The entry.
 */
function entry(name: string, displayName: string, modality: string, upstreams: string[]): Record<string, unknown> {
  return {
    name,
    display_name: displayName,
    modality,
    mode: 'generate',
    takes_prompt: true,
    params: {},
    availability: { upstreams: [{ upstream: 'orime', weight: 0, configured: true, envVar: 'ORIME_API_KEY' }], exclusive: 'orime' },
    bound_upstreams: upstreams,
  };
}

const CATALOG = {
  image: [
    { ...entry('seedream-5', 'Seedream 5.0', 'image', ['wavespeed', 'reseller']), icon: 'seedream' },
    entry('nano-banana-pro', 'Nano Banana Pro', 'image', ['openrouter', 'wavespeed']),
    entry('imagen-4-ultra', 'Imagen 4 Ultra', 'image', ['broker']),
  ],
  video: [entry('veo-3-1', 'Veo 3.1', 'video', ['openrouter', 'reseller'])],
  audio: [],
  tts: [],
  three_d: [],
  total: 4,
  credit_multiplier: 1,
};

/** Two versions of one model under the same vendor name, told apart by their variant, both on WaveSpeed. */
const TWIN_CATALOG = {
  ...CATALOG,
  image: [
    { ...entry('gemini-pro-text', 'Gemini 3 Pro', 'image', ['wavespeed']), variant: 'Text' },
    { ...entry('gemini-pro-reference', 'Gemini 3 Pro', 'image', ['wavespeed']), variant: 'Reference' },
  ],
  video: [],
  total: 2,
};

/** The account's view over the twin catalog: a WaveSpeed key, both twins set to it. */
const TWIN_VIEW: Partial<ByokView> = {
  keys: [WAVESPEED_KEY],
  models: [{ model: 'gemini-pro-text', upstream: 'wavespeed' }, { model: 'gemini-pro-reference', upstream: 'wavespeed' }],
  choices: { 'gemini-pro-text': ['wavespeed'], 'gemini-pro-reference': ['wavespeed'] },
};

/**
 * The account's view.
 * @param over - Fields to override.
 * @returns The view.
 */
function view(over: Partial<ByokView> = {}): ByokView {
  return {
    enabled: true,
    upstreams: UPSTREAMS,
    keys: [WAVESPEED_KEY, RESELLER_KEY],
    models: [{ model: 'seedream-5', upstream: 'wavespeed' }, { model: 'veo-3-1', upstream: 'reseller' }],
    choices: CHOICES,
    ...over,
  };
}

/** An account with no key at all. */
const EMPTY: Partial<ByokView> = { keys: [], models: [], choices: {} };

/**
 * Make the reads answer one view, now and on every re-read, beside the model catalog.
 * @param answer - The view.
 * @param catalog - The model catalog.
 */
function serve(answer: ByokView, catalog: object = CATALOG): void {
  api.get.mockImplementation((url: string) => {
    if (url === '/account/byok') return Promise.resolve(answer);
    if (url === '/models') return Promise.resolve(catalog);
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
}

/**
 * A key the server refused because it does not connect.
 * @param message - The server's localized reason.
 * @returns The exception.
 */
function refused(message: string, reason = 'key_check_failed'): ApiException {
  return new ApiException({ status: 422, message, fromServer: true, reason });
}

/**
 * Each call's leading arguments: the path and, for a write, the body. Axios options after them are the
 * implementation's business.
 * @param fn - The replaced request helper.
 * @param count - How many leading arguments to keep.
 * @returns One array per call.
 */
function leading(fn: { mock: { calls: unknown[][] } }, count: number): unknown[][] {
  return fn.mock.calls.map((call) => call.slice(0, count));
}

/**
 * Render the open dialog.
 * @returns The dialog element.
 */
async function mount(): Promise<HTMLElement> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ByokDialog open onOpenChange={() => undefined} />
    </QueryClientProvider>,
  );
  return screen.findByRole('dialog', { name: 'BYOK settings' });
}

/**
 * The upstream rows of the left list, top to bottom, by upstream id.
 * @param dialog - The BYOK dialog.
 * @returns The ids.
 */
function rowOrder(dialog: HTMLElement): string[] {
  return [...dialog.querySelectorAll('[data-testid^="byok-upstream-"]')].map((row) =>
    (row.getAttribute('data-testid') ?? '').replace('byok-upstream-', ''),
  );
}

/**
 * Whether an upstream's row carries the dot an added key gets.
 * @param dialog - The BYOK dialog.
 * @param upstream - The upstream id.
 * @returns True when its row shows a status dot.
 */
function added(dialog: HTMLElement, upstream: string): boolean {
  return within(within(dialog).getByTestId(`byok-upstream-${upstream}`)).queryByTestId('byok-status-dot') !== null;
}

/**
 * Switch to the models tab.
 * @param user - The userEvent session.
 * @param dialog - The BYOK dialog.
 */
async function openModels(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement): Promise<void> {
  await user.click(within(dialog).getByRole('tab', { name: 'Models' }));
}

/**
 * The options a model row's select offers, in order.
 * @param user - The userEvent session.
 * @param model - The model's name.
 * @returns The option labels.
 */
async function optionsOf(user: ReturnType<typeof userEvent.setup>, model: string): Promise<string[]> {
  await user.click(within(screen.getByTestId(`byok-model-${model}`)).getByRole('combobox'));
  const listbox = await screen.findByRole('listbox');
  return within(listbox).getAllByRole('option').map((option) => (option.textContent ?? '').trim());
}

describe('ByokDialog', () => {
  beforeEach(() => {
    for (const fn of [...Object.values(api), ...Object.values(toasts)]) fn.mockReset();
    serve(view());
  });

  it('is titled BYOK settings and has an upstream keys tab and a models tab', async () => {
    const dialog = await mount();
    const tabs = within(dialog).getAllByRole('tab').map((tab) => tab.textContent?.trim());
    expect(tabs.slice(0, 2)).toEqual(['Upstream keys', 'Models']);
    expect(within(dialog).getByRole('tab', { name: 'Upstream keys' })).toHaveAttribute('aria-selected', 'true');
    expect(leading(api.get, 1)).toContainEqual(['/account/byok']);
  });

  it('says so, and offers nothing, where the deployment has no master key', async () => {
    serve(view({ enabled: false, ...EMPTY }));
    const dialog = await mount();
    expect(await within(dialog).findByText('Bring your own key is not turned on for this deployment.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('tab')).toBeNull();
  });

  it('says the settings did not load, and offers a retry, when the model list fails to load', async () => {
    const user = userEvent.setup();
    let fail = true;
    api.get.mockImplementation((url: string) => {
      if (url === '/account/byok') return Promise.resolve(view());
      if (url === '/models') return fail ? Promise.reject(new Error('network')) : Promise.resolve(CATALOG);
      return Promise.reject(new Error(`unexpected GET ${url}`));
    });
    const dialog = await mount();

    expect(await within(dialog).findByText('Couldn\'t load BYOK settings.')).toBeInTheDocument();
    expect(within(dialog).queryByText('No model here runs on it.')).toBeNull();
    fail = false;
    await user.click(within(dialog).getByRole('button', { name: 'Retry' }));
    expect(await within(dialog).findByTestId('byok-upstream-wavespeed')).toBeInTheDocument();
  });

  describe('upstream keys tab', () => {
    it('lists the deployment\'s upstreams side by side in its order, with no groups or search, each saying what its key runs', async () => {
      const dialog = await mount();
      await waitFor(() => expect(rowOrder(dialog)).toEqual(['openrouter', 'wavespeed', 'reseller', 'broker']));

      const summary = (upstream: string): string => within(within(dialog).getByTestId(`byok-upstream-${upstream}`)).getByTestId('byok-runs-summary').textContent ?? '';
      expect(summary('openrouter')).toBe('Language models and 2 media models');
      expect(summary('wavespeed')).toBe('2 media models');
      expect(summary('broker')).toBe('1 media model');
      expect(within(dialog).queryByPlaceholderText('Search upstreams')).toBeNull();
      expect(dialog.textContent).not.toMatch(/Reseller|Official API|Added/);
    });

    it('marks each added upstream with a status dot, green when connected and red when not', async () => {
      const dialog = await mount();
      const wavespeed = await within(dialog).findByTestId('byok-upstream-wavespeed');
      const reseller = within(dialog).getByTestId('byok-upstream-reseller');
      expect(within(wavespeed).getByTestId('byok-status-dot')).toHaveAttribute('data-state', 'connected');
      expect(within(reseller).getByTestId('byok-status-dot')).toHaveAttribute('data-state', 'failed');
      expect(added(dialog, 'broker')).toBe(false);
    });

    it('reads a row\'s summary in the row token when chosen or hovered, so it keeps 4.5:1 on the row fill (inner#2160)', async () => {
      const user = userEvent.setup();
      const dialog = await mount();
      await user.click(await within(dialog).findByTestId('byok-upstream-openrouter'));
      const chosen = within(dialog).getByTestId('byok-upstream-openrouter');
      const other = within(dialog).getByTestId('byok-upstream-wavespeed');
      expect(chosen).toHaveClass('group/row');
      expect(within(chosen).getByTestId('byok-runs-summary')).toHaveClass('text-row-foreground-muted');
      expect(within(other).getByTestId('byok-runs-summary')).toHaveClass('text-muted-foreground', 'group-hover/row:text-row-foreground-muted');
    });

    it('centres each row\'s status dot on the row, as the approved demo does (inner#2160)', async () => {
      const dialog = await mount();
      const row = await within(dialog).findByTestId('byok-upstream-wavespeed');
      expect(row).toHaveClass('items-center');
      expect(within(row).getByTestId('byok-status-dot').parentElement).toBe(row);
    });

    it('says on the row that a saved key is not connected, beside its red dot (inner#2160)', async () => {
      const dialog = await mount();
      const reseller = await within(dialog).findByTestId('byok-upstream-reseller');
      const summary = within(reseller).getByTestId('byok-runs-summary');
      expect(summary).toHaveTextContent('Not connected');
      expect(summary).toHaveClass('text-status-error-foreground');
      expect(within(within(dialog).getByTestId('byok-upstream-wavespeed')).getByTestId('byok-runs-summary')).toHaveTextContent('2 media models');
    });

    it('sets the model groups apart and reads the language-model note as that group\'s content (inner#2160)', async () => {
      const user = userEvent.setup();
      const dialog = await mount();
      await user.click(await within(dialog).findByTestId('byok-upstream-openrouter'));
      const detail = within(dialog).getByTestId('byok-detail-openrouter');
      const llm = within(detail).getByTestId('byok-runs-llm');
      expect(llm.parentElement).toHaveClass('gap-4');
      expect(within(llm).getByText(/every language model/i)).toHaveClass('text-foreground-secondary');
    });

    it('opens on the first upstream when the account has no key', async () => {
      serve(view(EMPTY));
      const dialog = await mount();
      expect(await within(dialog).findByTestId('byok-detail-openrouter')).toBeInTheDocument();
    });

    it('lists what an OpenRouter key runs: every language model, then its media models by modality', async () => {
      const user = userEvent.setup();
      const dialog = await mount();
      await user.click(await within(dialog).findByTestId('byok-upstream-openrouter'));
      const detail = within(dialog).getByTestId('byok-detail-openrouter');

      expect(within(detail).getByTestId('byok-tag')).toHaveTextContent('Language model · Image · Video');
      expect(within(detail).getByTestId('byok-runs-llm')).toHaveTextContent(/every language model/i);
      expect(within(detail).getByText('Nano Banana Pro')).toBeInTheDocument();
      expect(within(detail).getByText('Veo 3.1')).toBeInTheDocument();
      expect(within(detail).queryByText('Seedream 5.0')).toBeNull();
    });

    it('shows what is left on an OpenRouter key and what it has spent, in all and this month', async () => {
      serve(view({ keys: [OPENROUTER_KEY], models: [], choices: {} }));
      const dialog = await mount();
      const detail = await within(dialog).findByTestId('byok-detail-openrouter');

      expect(detail).toHaveTextContent('This key has no spending limit.');
      expect(detail).toHaveTextContent('Used on this key: $31.60, $6.20 this month');
    });

    it('shows the limit left on an OpenRouter key that has one, and no spending line where the check read none', async () => {
      serve(view({ keys: [{ ...OPENROUTER_KEY, lastBalanceState: 'known', lastBalanceAmount: '18.4', lastBalanceCurrency: 'USD', lastUsageTotal: null, lastUsageMonth: null }], models: [], choices: {} }));
      const dialog = await mount();
      const detail = await within(dialog).findByTestId('byok-detail-openrouter');

      expect(detail).toHaveTextContent('Left on this key: $18.40');
      expect(detail).not.toHaveTextContent(/Used on this key/);
    });

    it('says an OpenRouter key covers every language model, web animation included', async () => {
      const user = userEvent.setup();
      const dialog = await mount();
      await user.click(await within(dialog).findByTestId('byok-upstream-openrouter'));

      expect(within(dialog).getByTestId('byok-detail-openrouter')).toHaveTextContent(/every language model.*web animation/i);
    });

    it('says a web animation on an OpenRouter key still takes credits for its rendering', async () => {
      const user = userEvent.setup();
      const dialog = await mount();
      await user.click(await within(dialog).findByTestId('byok-upstream-openrouter'));

      expect(within(dialog).getByTestId('byok-detail-openrouter')).toHaveTextContent(/rendering still uses credits/i);
    });

    it('names the models an upstream runs the way the generation panel does, a shared name joined by its variant', async () => {
      serve(view(TWIN_VIEW), TWIN_CATALOG);
      const dialog = await mount();
      const detail = await within(dialog).findByTestId('byok-detail-wavespeed');

      expect(within(detail).getByText('Gemini 3 Pro Text')).toBeInTheDocument();
      expect(within(detail).getByText('Gemini 3 Pro Reference')).toBeInTheDocument();
    });

    it('opens on the first added upstream, showing its hint, status, balance and where to get a key', async () => {
      const dialog = await mount();
      const detail = await within(dialog).findByTestId('byok-detail-wavespeed');
      expect(detail).toHaveTextContent('…9d0e');
      expect(detail).toHaveTextContent('Connected');
      expect(detail).toHaveTextContent('50.25');
      expect(within(detail).getByRole('link', { name: 'Get a key from WaveSpeed' })).toHaveAttribute(
        'href',
        'https://wavespeed.ai/accesskey',
      );
    });

    it('shows why a key that did not connect failed', async () => {
      const user = userEvent.setup();
      const dialog = await mount();
      await user.click(await within(dialog).findByTestId('byok-upstream-reseller'));

      const detail = within(dialog).getByTestId('byok-detail-reseller');
      expect(detail).toHaveTextContent('…7f3b');
      expect(detail).toHaveTextContent('Not connected');
      expect(detail).toHaveTextContent('The key is invalid or has been revoked.');
    });

    it.each([
      ['unavailable', 'Couldn\'t reach the upstream. Try again later.'],
      ['rate_limited', 'The upstream is limiting this key right now. Try again later.'],
      ['refused', 'The upstream refused the check.'],
    ])('says a check that failed as %s in its own words, not as a bad key', async (failure, sentence) => {
      const user = userEvent.setup();
      serve(view({ keys: [WAVESPEED_KEY, { ...RESELLER_KEY, lastFailure: failure }] }));
      const dialog = await mount();
      await user.click(await within(dialog).findByTestId('byok-upstream-reseller'));

      expect(within(dialog).getByTestId('byok-detail-reseller')).toHaveTextContent(sentence);
    });

    it('shows a balance as money in its own currency', async () => {
      serve(view({ keys: [{ ...WAVESPEED_KEY, lastBalanceAmount: '12', lastBalanceCurrency: 'EUR' }, RESELLER_KEY] }));
      const dialog = await mount();

      expect(await within(dialog).findByTestId('byok-detail-wavespeed')).toHaveTextContent('€12.00');
    });

    it.each([
      ['unsupported', 'This upstream does not report a balance.'],
      ['forbidden', 'This key can\'t read the balance. Use a key with billing access to see it.'],
      ['no_cap', 'This key has no spending limit.'],
    ] as const)('says a %s balance in its own sentence, and neither of the others', async (state, sentence) => {
      serve(view({ keys: [{ ...WAVESPEED_KEY, lastBalanceState: state, lastBalanceAmount: null }] }));
      const dialog = await mount();
      const detail = await within(dialog).findByTestId('byok-detail-wavespeed');

      expect(detail).toHaveTextContent(sentence);
      for (const other of ['This upstream does not report a balance.', 'This key can\'t read the balance. Use a key with billing access to see it.', 'This key has no spending limit.']) {
        if (other !== sentence) expect(detail).not.toHaveTextContent(other);
      }
    });

    it('says a check made today as today, without the date, and an older one this year without the year', async () => {
      const today = new Date();
      today.setHours(9, 5, 0, 0);
      // Another day of this year, whatever today is.
      const older = new Date(today.getFullYear(), today.getMonth() === 0 && today.getDate() === 15 ? 1 : 0, 15, 9, 5);
      serve(view({ keys: [{ ...WAVESPEED_KEY, lastCheckedAt: today.toISOString() }, { ...RESELLER_KEY, lastCheckedAt: older.toISOString() }] }));
      const user = userEvent.setup();
      const dialog = await mount();
      const wavespeed = await within(dialog).findByTestId('byok-detail-wavespeed');

      expect(wavespeed).toHaveTextContent(/Checked today 9:05/);
      await user.click(within(dialog).getByTestId('byok-upstream-reseller'));
      const reseller = within(dialog).getByTestId('byok-detail-reseller');
      expect(reseller).toHaveTextContent('Checked ');
      expect(reseller).not.toHaveTextContent(String(older.getFullYear()));
    });

    it('says the year of a check made in an earlier year', async () => {
      const lastYear = new Date(new Date().getFullYear() - 1, 10, 10, 15, 0);
      serve(view({ keys: [WAVESPEED_KEY, { ...RESELLER_KEY, lastCheckedAt: lastYear.toISOString() }] }));
      const user = userEvent.setup();
      const dialog = await mount();
      await within(dialog).findByTestId('byok-detail-wavespeed');
      await user.click(within(dialog).getByTestId('byok-upstream-reseller'));

      expect(within(dialog).getByTestId('byok-detail-reseller')).toHaveTextContent(String(lastYear.getFullYear()));
    });

    it('links to the upstream\'s key page in neutral ink, marked as opening another site', async () => {
      const dialog = await mount();
      const link = within(await within(dialog).findByTestId('byok-detail-wavespeed')).getByRole('link', { name: /Get a key from WaveSpeed/ });

      expect(link.className).not.toContain('content-link');
      expect(link.querySelector('svg')).not.toBeNull();
    });

    it('says nothing failed when the key checked was already deleted in another tab, and the key leaves the list', async () => {
      const user = userEvent.setup();
      api.post.mockImplementation(() => {
        serve(view({ keys: [RESELLER_KEY], models: [], choices: {} }));
        return Promise.reject(new ApiException({ status: 404, message: 'Not found', fromServer: true }));
      });
      const dialog = await mount();
      const detail = await within(dialog).findByTestId('byok-detail-wavespeed');

      await user.click(within(detail).getByRole('button', { name: 'Refresh' }));

      await waitFor(() => expect(added(dialog, 'wavespeed')).toBe(false));
      expect(toasts.error).not.toHaveBeenCalled();
    });

    it('checks the saved key again on refresh, with the button waiting on the request', async () => {
      let answer: (next: SavedKey) => void = () => undefined;
      api.post.mockReturnValue(new Promise<SavedKey>((resolve) => { answer = resolve; }));
      const user = userEvent.setup();
      const dialog = await mount();
      const detail = await within(dialog).findByTestId('byok-detail-wavespeed');

      await user.click(within(detail).getByRole('button', { name: 'Refresh' }));

      expect(leading(api.post, 1)).toEqual([['/account/byok/keys/wavespeed/check']]);
      expect(within(detail).getByRole('button', { name: 'Refresh' })).toHaveAttribute('aria-busy', 'true');

      const fresh: SavedKey = { ...WAVESPEED_KEY, lastBalanceAmount: '12.00', lastCheckedAt: '2026-11-17T05:00:00.000Z' };
      const checked = view({ keys: [fresh, RESELLER_KEY] });
      serve(checked);
      answer(fresh);
      await waitFor(() => expect(within(dialog).getByTestId('byok-detail-wavespeed')).toHaveTextContent('12.00'));
      expect(within(dialog).getByRole('button', { name: 'Refresh' })).not.toHaveAttribute('aria-busy', 'true');
    });

    it('adds a key for an upstream not yet added, which keeps its place and gets its dot', async () => {
      const user = userEvent.setup();
      const broker: SavedKey = { ...WAVESPEED_KEY, upstream: 'broker', displayHint: '…3456', lastBalanceAmount: '42.13' };
      api.put.mockImplementation(() => {
        serve(view({ keys: [WAVESPEED_KEY, RESELLER_KEY, broker] }));
        return Promise.resolve(broker);
      });
      const dialog = await mount();
      await user.click(await within(dialog).findByTestId('byok-upstream-broker'));
      const detail = within(dialog).getByTestId('byok-detail-broker');

      await user.type(within(detail).getByLabelText('API key'), 'bk-secret-123456');
      await user.click(within(detail).getByRole('button', { name: 'Save' }));

      expect(leading(api.put, 2)).toEqual([['/account/byok/keys/broker', { key: 'bk-secret-123456' }]]);
      await waitFor(() => expect(added(dialog, 'broker')).toBe(true));
      expect(rowOrder(dialog)).toEqual(['openrouter', 'wavespeed', 'reseller', 'broker']);
      const after = within(dialog).getByTestId('byok-detail-broker');
      expect(after).toHaveTextContent('…3456');
      expect(dialog.textContent).not.toContain('bk-secret-123456');
    });

    it('says why the upstream refused a key it could not check, in the words a saved key gets', async () => {
      const user = userEvent.setup();
      api.put.mockRejectedValue(refused('This key could not connect. Check it and try again.', 'unavailable'));
      const dialog = await mount();
      await user.click(await within(dialog).findByTestId('byok-upstream-broker'));
      const detail = within(dialog).getByTestId('byok-detail-broker');

      await user.type(within(detail).getByLabelText('API key'), 'bk-maybe');
      await user.click(within(detail).getByRole('button', { name: 'Save' }));

      expect(await within(detail).findByText('Couldn\'t reach the upstream. Try again later.')).toBeInTheDocument();
    });

    it('keeps a save waiting, and its refusal, across switching to another upstream and back', async () => {
      let reject: (err: unknown) => void = () => undefined;
      api.put.mockReturnValue(new Promise((_resolve, fail) => { reject = fail; }));
      const user = userEvent.setup();
      const dialog = await mount();
      await user.click(await within(dialog).findByTestId('byok-upstream-broker'));
      await user.type(within(within(dialog).getByTestId('byok-detail-broker')).getByLabelText('API key'), 'bk-wrong');
      await user.click(within(within(dialog).getByTestId('byok-detail-broker')).getByRole('button', { name: 'Save' }));

      await user.click(within(dialog).getByTestId('byok-upstream-wavespeed'));
      await user.click(within(dialog).getByTestId('byok-upstream-broker'));
      expect(within(within(dialog).getByTestId('byok-detail-broker')).getByRole('button', { name: 'Save' })).toHaveAttribute('aria-busy', 'true');

      await user.click(within(dialog).getByTestId('byok-upstream-wavespeed'));
      reject(refused('Could not connect: the key is invalid.'));
      await user.click(within(dialog).getByTestId('byok-upstream-broker'));
      expect(await within(within(dialog).getByTestId('byok-detail-broker')).findByText('Could not connect: the key is invalid.')).toBeInTheDocument();
    });

    it('keeps a key that does not connect unsaved, with the reason under the input', async () => {
      const user = userEvent.setup();
      api.put.mockRejectedValue(refused('Could not connect: the key is invalid.'));
      const dialog = await mount();
      await user.click(await within(dialog).findByTestId('byok-upstream-broker'));
      const detail = within(dialog).getByTestId('byok-detail-broker');

      await user.type(within(detail).getByLabelText('API key'), 'bk-wrong');
      await user.click(within(detail).getByRole('button', { name: 'Save' }));

      expect(await within(detail).findByText('Could not connect: the key is invalid.')).toBeInTheDocument();
      expect(within(detail).getByLabelText('API key')).toHaveAttribute('aria-invalid', 'true');
      expect(added(dialog, 'broker')).toBe(false);
    });

    describe('replacing a key', () => {
      /**
       * Open the replace dialog for WaveSpeed.
       * @param user - The userEvent session.
       * @returns The replace dialog.
       */
      async function openReplace(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
        const dialog = await mount();
        const detail = await within(dialog).findByTestId('byok-detail-wavespeed');
        await user.click(within(detail).getByRole('button', { name: 'Replace' }));
        return screen.findByRole('dialog', { name: 'Replace the WaveSpeed key' });
      }

      it('says tasks using the old key may be interrupted or fail, and to revoke a leaked key at the upstream', async () => {
        const user = userEvent.setup();
        const replace = await openReplace(user);
        expect(replace).toHaveTextContent(/tasks using the old key may be interrupted or fail/i);
        expect(replace).toHaveTextContent(/if the old key has leaked, also revoke it at WaveSpeed/i);
      });

      it('saves the new key and closes', async () => {
        const user = userEvent.setup();
        const replaced: SavedKey = { ...WAVESPEED_KEY, displayHint: '…beef' };
        api.put.mockImplementation(() => {
          serve(view({ keys: [replaced, RESELLER_KEY] }));
          return Promise.resolve(replaced);
        });
        const replace = await openReplace(user);

        await user.type(within(replace).getByLabelText('API key'), 'wsk_new_key_beef');
        await user.click(within(replace).getByRole('button', { name: 'Save' }));

        expect(leading(api.put, 2)).toEqual([['/account/byok/keys/wavespeed', { key: 'wsk_new_key_beef' }]]);
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Replace the WaveSpeed key' })).toBeNull());
        expect(await screen.findByTestId('byok-detail-wavespeed')).toHaveTextContent('…beef');
      });

      it('keeps the old key and the dialog open, with the reason inline, when the new key does not connect', async () => {
        const user = userEvent.setup();
        api.put.mockRejectedValue(refused('Could not connect: the key is invalid.'));
        const replace = await openReplace(user);

        await user.type(within(replace).getByLabelText('API key'), 'wsk_bad');
        await user.click(within(replace).getByRole('button', { name: 'Save' }));

        expect(await within(replace).findByText('Could not connect: the key is invalid.')).toBeInTheDocument();
        expect(screen.getByRole('dialog', { name: 'Replace the WaveSpeed key' })).toBeInTheDocument();
        expect(screen.getByTestId('byok-detail-wavespeed')).toHaveTextContent('…9d0e');
      });

      it('keeps the replace dialog open, waiting, until the settings are read again after a save', async () => {
        const user = userEvent.setup();
        const replaced: SavedKey = { ...WAVESPEED_KEY, displayHint: '…beef' };
        let release: () => void = () => undefined;
        api.put.mockImplementation(() => {
          api.get.mockImplementation((url: string) => {
            if (url === '/models') return Promise.resolve(CATALOG);
            return new Promise((done) => {
              release = () => done(view({ keys: [replaced, RESELLER_KEY] }));
            });
          });
          return Promise.resolve(replaced);
        });
        const replace = await openReplace(user);
        await user.type(within(replace).getByLabelText('API key'), 'wsk_new_key_beef');
        await user.click(within(replace).getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(api.put).toHaveBeenCalled());
        expect(screen.getByRole('dialog', { name: 'Replace the WaveSpeed key' })).toBeInTheDocument();
        expect(toasts.success).not.toHaveBeenCalled();
        release();
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Replace the WaveSpeed key' })).toBeNull());
        expect(screen.getByTestId('byok-detail-wavespeed')).toHaveTextContent('…beef');
      });

      it('opens again with an empty field and no refusal under it', async () => {
        const user = userEvent.setup();
        api.put.mockRejectedValue(refused('Could not connect: the key is invalid.'));
        const replace = await openReplace(user);
        await user.type(within(replace).getByLabelText('API key'), 'wsk_bad');
        await user.click(within(replace).getByRole('button', { name: 'Save' }));
        await within(replace).findByText('Could not connect: the key is invalid.');
        await user.click(within(replace).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Replace the WaveSpeed key' })).toBeNull());

        await user.click(within(screen.getByTestId('byok-detail-wavespeed')).getByRole('button', { name: 'Replace' }));
        const again = await screen.findByRole('dialog', { name: 'Replace the WaveSpeed key' });

        expect(within(again).queryByText('Could not connect: the key is invalid.')).toBeNull();
      });
    });

    it('opens the settings again with no refusal left from before they were closed', async () => {
      const user = userEvent.setup();
      api.put.mockRejectedValue(refused('Could not connect: the key is invalid.'));
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const shown = (open: boolean): React.JSX.Element => (
        <QueryClientProvider client={client}>
          <ByokDialog open={open} onOpenChange={() => undefined} />
        </QueryClientProvider>
      );
      const { rerender } = render(shown(true));
      const dialog = await screen.findByRole('dialog', { name: 'BYOK settings' });
      await user.click(await within(dialog).findByTestId('byok-upstream-broker'));
      const detail = within(dialog).getByTestId('byok-detail-broker');
      await user.type(within(detail).getByPlaceholderText('Paste a key'), 'bk_bad');
      await user.click(within(detail).getByRole('button', { name: 'Save' }));
      await within(detail).findByText('Could not connect: the key is invalid.');

      rerender(shown(false));
      rerender(shown(true));
      const again = await screen.findByRole('dialog', { name: 'BYOK settings' });
      await user.click(await within(again).findByTestId('byok-upstream-broker'));

      expect(within(within(again).getByTestId('byok-detail-broker')).queryByText('Could not connect: the key is invalid.')).toBeNull();
    });

    describe('deleting a key', () => {
      it('reads the keys again after a delete that failed, so a key gone meanwhile leaves the list', async () => {
        const user = userEvent.setup();
        api.delete.mockImplementation(() => {
          serve(view({ keys: [WAVESPEED_KEY], models: [], choices: {} }));
          return Promise.reject(new Error('network'));
        });
        const dialog = await mount();
        await user.click(await within(dialog).findByTestId('byok-upstream-reseller'));
        await user.click(within(within(dialog).getByTestId('byok-detail-reseller')).getByRole('button', { name: 'Delete' }));
        await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));

        await waitFor(() => expect(added(dialog, 'reseller')).toBe(false));
      });

      it('asks with a destructive confirm button, as other removals do', async () => {
        const user = userEvent.setup();
        const dialog = await mount();
        await user.click(await within(dialog).findByTestId('byok-upstream-reseller'));
        await user.click(within(within(dialog).getByTestId('byok-detail-reseller')).getByRole('button', { name: 'Delete' }));

        expect(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }).className).toContain('status-error');
      });

      it('warns that tasks using it will be interrupted and lists the models that go back to the platform key', async () => {
        const user = userEvent.setup();
        const dialog = await mount();
        await user.click(await within(dialog).findByTestId('byok-upstream-reseller'));
        await user.click(within(within(dialog).getByTestId('byok-detail-reseller')).getByRole('button', { name: 'Delete' }));

        const confirm = await screen.findByRole('alertdialog');
        expect(confirm).toHaveTextContent(/tasks using this key may be interrupted or fail/i);
        expect(confirm).toHaveTextContent(/if the key has leaked, also revoke it at reseller/i);
        expect(confirm).toHaveTextContent('Veo 3.1');
        expect(confirm).not.toHaveTextContent('Seedream 5.0');
        expect(api.delete).not.toHaveBeenCalled();
      });

      it('says deleting the OpenRouter key sends language model calls and the models set to it back to the platform key', async () => {
        const user = userEvent.setup();
        serve(view({ keys: [OPENROUTER_KEY], models: [{ model: 'veo-3-1', upstream: 'openrouter' }], choices: { 'nano-banana-pro': ['openrouter'], 'veo-3-1': ['openrouter'] } }));
        const dialog = await mount();
        const detail = await within(dialog).findByTestId('byok-detail-openrouter');
        await user.click(within(detail).getByRole('button', { name: 'Delete' }));

        const confirm = await screen.findByRole('alertdialog');
        expect(confirm).toHaveTextContent(/language model calls and models set to it go back to the platform key/i);
        expect(confirm).toHaveTextContent(/also revoke it at OpenRouter/);
        expect(within(confirm).getByText('Veo 3.1')).toBeInTheDocument();
      });

      it('lists the models going back to the platform key by the names the generation panel gives them', async () => {
        const user = userEvent.setup();
        serve(view(TWIN_VIEW), TWIN_CATALOG);
        const dialog = await mount();
        const detail = await within(dialog).findByTestId('byok-detail-wavespeed');
        await user.click(within(detail).getByRole('button', { name: 'Delete' }));

        const confirm = await screen.findByRole('alertdialog');
        expect(within(confirm).getByText('Gemini 3 Pro Text')).toBeInTheDocument();
        expect(within(confirm).getByText('Gemini 3 Pro Reference')).toBeInTheDocument();
      });

      it('reads a key already gone as deleted, and the add form shows no refusal from an earlier replace', async () => {
        const user = userEvent.setup();
        api.put.mockRejectedValue(refused('Could not connect: the key is invalid.'));
        const dialog = await mount();
        const detail = await within(dialog).findByTestId('byok-detail-wavespeed');
        await user.click(within(detail).getByRole('button', { name: 'Replace' }));
        const replace = await screen.findByRole('dialog', { name: 'Replace the WaveSpeed key' });
        await user.type(within(replace).getByLabelText('API key'), 'wsk_bad');
        await user.click(within(replace).getByRole('button', { name: 'Save' }));
        await within(replace).findByText('Could not connect: the key is invalid.');
        await user.click(within(replace).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Replace the WaveSpeed key' })).toBeNull());
        // Another tab deleted the key meanwhile: this delete is answered 404.
        api.delete.mockImplementation(() => {
          serve(view({ keys: [RESELLER_KEY], models: [], choices: {} }));
          return Promise.reject(new ApiException({ status: 404, message: 'Not found', fromServer: true }));
        });

        await user.click(within(within(dialog).getByTestId('byok-detail-wavespeed')).getByRole('button', { name: 'Delete' }));
        await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));

        await waitFor(() => expect(toasts.success).toHaveBeenCalled());
        expect(toasts.error).not.toHaveBeenCalled();
        await user.click(await within(dialog).findByTestId('byok-upstream-wavespeed'));
        const add = await within(dialog).findByTestId('byok-detail-wavespeed');
        await waitFor(() => expect(within(add).getByPlaceholderText('Paste a key')).toBeInTheDocument());
        expect(within(add).queryByText('Could not connect: the key is invalid.')).toBeNull();
      });

      it('deletes on confirm', async () => {
        const user = userEvent.setup();
        const deleted = view({
          keys: [WAVESPEED_KEY],
          models: [{ model: 'seedream-5', upstream: 'wavespeed' }],
          choices: { 'seedream-5': ['wavespeed'], 'nano-banana-pro': ['wavespeed'] },
        });
        api.delete.mockImplementation(() => {
          serve(deleted);
          return Promise.resolve(undefined);
        });
        const dialog = await mount();
        await user.click(await within(dialog).findByTestId('byok-upstream-reseller'));
        await user.click(within(within(dialog).getByTestId('byok-detail-reseller')).getByRole('button', { name: 'Delete' }));
        const confirm = await screen.findByRole('alertdialog');

        await user.click(within(confirm).getByRole('button', { name: 'Delete' }));

        expect(leading(api.delete, 1)).toEqual([['/account/byok/keys/reseller']]);
        await waitFor(() => expect(added(dialog, 'reseller')).toBe(false));
        expect(added(dialog, 'wavespeed')).toBe(true);
      });
    });
  });

  describe('models tab', () => {
    it('shows each model\'s brand mark beside its name, as the generation panel\'s picker does', async () => {
      const user = userEvent.setup();
      const dialog = await mount();
      await openModels(user, dialog);

      expect(within(within(dialog).getByTestId('byok-model-seedream-5')).getByTestId('model-icon-seedream')).toBeInTheDocument();
    });

    it('cuts a model\'s name at the end of its own words (inner#2466)', async () => {
      const dialog = await mount();
      await openModels(userEvent.setup(), dialog);
      expect(ownDirection(within(dialog).getByTestId('byok-model-seedream-5'), 'Seedream 5.0')).toEqual({ dir: 'auto', from: 'Seedream 5.0' });
    });

    it('shows the platform key in muted ink and a chosen upstream in normal ink', async () => {
      const user = userEvent.setup();
      serve(view({ models: [{ model: 'seedream-5', upstream: 'reseller' }] }));
      const dialog = await mount();
      await openModels(user, dialog);

      const chosen = within(within(dialog).getByTestId('byok-model-seedream-5')).getByRole('combobox');
      const platform = within(within(dialog).getByTestId('byok-model-nano-banana-pro')).getByRole('combobox');
      expect(chosen.classList.contains('text-muted-foreground')).toBe(false);
      expect(platform.classList.contains('text-muted-foreground')).toBe(true);
    });

    it('lists only models a keyed upstream can run, under modality tabs', async () => {
      const user = userEvent.setup();
      const dialog = await mount();
      await openModels(user, dialog);

      const image = await within(dialog).findByRole('tab', { name: /^Image/ });
      expect(image).toHaveAttribute('aria-selected', 'true');
      expect(image).toHaveTextContent('2');
      expect(within(dialog).getByTestId('byok-model-seedream-5')).toBeInTheDocument();
      expect(within(dialog).getByTestId('byok-model-nano-banana-pro')).toBeInTheDocument();
      expect(within(dialog).queryByTestId('byok-model-imagen-4-ultra')).toBeNull();
      expect(within(dialog).queryByTestId('byok-model-veo-3-1')).toBeNull();

      await user.click(within(dialog).getByRole('tab', { name: /^Video/ }));
      expect(await within(dialog).findByTestId('byok-model-veo-3-1')).toBeInTheDocument();
      expect(within(dialog).queryByTestId('byok-model-seedream-5')).toBeNull();
    });

    it('filters the models as the user types in the search box', async () => {
      const user = userEvent.setup();
      const dialog = await mount();
      await openModels(user, dialog);
      await within(dialog).findByTestId('byok-model-seedream-5');

      await user.type(within(dialog).getByPlaceholderText('Search models'), 'nano');

      expect(within(dialog).getByTestId('byok-model-nano-banana-pro')).toBeInTheDocument();
      expect(within(dialog).queryByTestId('byok-model-seedream-5')).toBeNull();
    });

    // The box takes its direction from what is typed in it, so a margin by the line's start or end on it would change
    // sides with the first letter: the row holds it at its end instead.
    it('keeps the search box at the end of its row whatever is typed in it (inner#2466)', async () => {
      const user = userEvent.setup();
      const dialog = await mount();
      await openModels(user, dialog);
      const search = await within(dialog).findByPlaceholderText('Search models');
      expect([...search.classList].filter((name) => /^-?m[sexlr]?-/.test(name))).toEqual([]);
      expect(search.parentElement).toHaveClass('flex', 'justify-between');
      expect(search.parentElement!.children).toHaveLength(2);
    });

    it.each(CASE_SEARCHES)('ignores case as the interface language %s does: typing %s', async (locale, typed, found) => {
      const user = userEvent.setup();
      const choices = Object.fromEntries(CASE_NAMES.map((name) => [name, ['wavespeed']]));
      const image = CASE_NAMES.map((name) => entry(name, name, 'image', ['wavespeed']));
      serve(view({ keys: [WAVESPEED_KEY], models: [], choices }), { ...CATALOG, image, video: [], total: image.length });
      const dialog = await mount();
      await openModels(user, dialog);
      const shown = (): (string | undefined)[] => within(dialog).queryAllByTestId(/^byok-model-/).map((row) => row.dataset.testid?.replace('byok-model-', ''));
      await waitFor(() => expect(shown()).toEqual(CASE_NAMES));
      const search = within(dialog).getByPlaceholderText('Search models');

      act(() => setLocale(locale));
      fireEvent.change(search, { target: { value: typed } });

      expect(shown()).toEqual(found);
    });

    it('names each model the way the generation panel does, searches that name and says it when saved', async () => {
      const user = userEvent.setup();
      api.put.mockResolvedValue(undefined);
      serve(view(TWIN_VIEW), TWIN_CATALOG);
      const dialog = await mount();
      await openModels(user, dialog);
      expect(await within(dialog).findByTestId('byok-model-gemini-pro-text')).toHaveTextContent('Gemini 3 Pro Text');
      expect(within(dialog).getByTestId('byok-model-gemini-pro-reference')).toHaveTextContent('Gemini 3 Pro Reference');

      await user.type(within(dialog).getByPlaceholderText('Search models'), 'pro ref');
      expect(within(dialog).queryByTestId('byok-model-gemini-pro-text')).toBeNull();

      await optionsOf(user, 'gemini-pro-reference');
      await user.click(screen.getByRole('option', { name: 'Platform key (uses credits)' }));
      await waitFor(() => expect(toasts.success).toHaveBeenCalledWith('Gemini 3 Pro Reference now uses Platform key (uses credits)'));
    });

    it('defaults each model to the platform key and offers only keyed upstreams that run it', async () => {
      const user = userEvent.setup();
      const dialog = await mount();
      await openModels(user, dialog);
      const nano = await within(dialog).findByTestId('byok-model-nano-banana-pro');
      expect(within(nano).getByRole('combobox')).toHaveTextContent('Platform key (uses credits)');

      expect(await optionsOf(user, 'nano-banana-pro')).toEqual(['Platform key (uses credits)', 'WaveSpeed']);
    });

    it('shows the upstream a model is set to, among every keyed upstream that runs it', async () => {
      const user = userEvent.setup();
      const dialog = await mount();
      await openModels(user, dialog);
      const seedream = await within(dialog).findByTestId('byok-model-seedream-5');
      expect(within(seedream).getByRole('combobox')).toHaveTextContent('WaveSpeed');

      expect(await optionsOf(user, 'seedream-5')).toEqual(['Platform key (uses credits)', 'WaveSpeed', 'reseller']);
    });

    it('saves the upstream the user picks for a model', async () => {
      const user = userEvent.setup();
      api.put.mockResolvedValue(undefined);
      const dialog = await mount();
      await openModels(user, dialog);
      await within(dialog).findByTestId('byok-model-nano-banana-pro');

      await optionsOf(user, 'nano-banana-pro');
      await user.click(screen.getByRole('option', { name: 'WaveSpeed' }));

      await waitFor(() =>
        expect(leading(api.put, 2)).toEqual([['/account/byok/models/nano-banana-pro', { upstream: 'wavespeed' }]]),
      );
    });

    it('says why the server refused a choice, in its own words', async () => {
      const user = userEvent.setup();
      api.put.mockRejectedValue(new ApiException({ status: 422, message: 'This provider cannot run this model with your saved keys.', fromServer: true, reason: 'model_choice_refused' }));
      const dialog = await mount();
      await openModels(user, dialog);
      await within(dialog).findByTestId('byok-model-seedream-5');

      await optionsOf(user, 'seedream-5');
      await user.click(screen.getByRole('option', { name: 'Platform key (uses credits)' }));

      await waitFor(() => expect(toasts.error).toHaveBeenCalledWith('This provider cannot run this model with your saved keys.'));
    });

    it('clears the choice when the user picks the platform key back', async () => {
      const user = userEvent.setup();
      api.put.mockResolvedValue(undefined);
      const dialog = await mount();
      await openModels(user, dialog);
      await within(dialog).findByTestId('byok-model-seedream-5');

      await optionsOf(user, 'seedream-5');
      await user.click(screen.getByRole('option', { name: 'Platform key (uses credits)' }));

      await waitFor(() =>
        expect(leading(api.put, 2)).toEqual([['/account/byok/models/seedream-5', { upstream: null }]]),
      );
    });

    it('offers the account\'s OpenRouter key for a model OpenRouter runs, and lists the models tab with that key alone', async () => {
      const user = userEvent.setup();
      serve(view({ keys: [OPENROUTER_KEY], models: [], choices: { 'nano-banana-pro': ['openrouter'], 'veo-3-1': ['openrouter'] } }));
      const dialog = await mount();
      await openModels(user, dialog);

      expect(await within(dialog).findByTestId('byok-model-nano-banana-pro')).toBeInTheDocument();
      expect(within(dialog).queryByTestId('byok-model-seedream-5')).toBeNull();
      expect(await optionsOf(user, 'nano-banana-pro')).toEqual(['Platform key (uses credits)', 'OpenRouter']);
    });

    it('points an account with no key back to the upstream keys tab', async () => {
      const user = userEvent.setup();
      serve(view(EMPTY));
      const dialog = await mount();
      await openModels(user, dialog);

      await user.click(await within(dialog).findByRole('button', { name: 'Add a key' }));

      expect(within(dialog).getByRole('tab', { name: 'Upstream keys' })).toHaveAttribute('aria-selected', 'true');
    });
  });
});
