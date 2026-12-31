// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type * as UsageApiModule from '@web/data/api/usage';
import type * as ProjectsApiModule from '@web/data/api/projects';

import * as React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import StudioContainerPage from '@web/pages/studio/container/StudioContainerPage';
import { expectNoA11yViolations } from '@web/test-utils/a11y';
import { renderWithTooltips as render } from '@web/test-utils/render-with-tooltips';
import type { CreditDecimal, ProjectSummary, StudioProjectPage, StudioDetail, StudioSummary } from '@breatic/shared';

vi.mock('@web/data/api/studios', () => ({
  studiosApi: {
    get: vi.fn(),
    listUserStudios: vi.fn(),
    listProjects: vi.fn(),
  },
}));
vi.mock('@web/data/api/credits', () => ({
  fetchStudioCredits: vi.fn().mockResolvedValue({
    spendable: '4910.000000',
    lots: [],
    ledger: { items: [], nextCursor: null },
  }),
  fetchStudioLedger: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
  fetchLedgerFilters: vi.fn().mockResolvedValue({ projects: [], members: [] }),
}));

vi.mock('@web/data/api/usage', async (importOriginal) => ({
  ...(await importOriginal<typeof UsageApiModule>()),
  fetchStudioStorage: vi.fn().mockResolvedValue({ studioBytes: 1024, accountBytes: 1024, limitBytes: null, projects: [], unassignedBytes: 0 }),
  fetchStudioCreditUsage: vi.fn().mockResolvedValue({ consumed: '0.000000', bars: [], projects: [], unassigned: '0.000000', members: [] }),
}));

vi.mock('@web/data/api/projects', async (importOriginal) => ({
  ...(await importOriginal<typeof ProjectsApiModule>()),
  projectsApi: { create: vi.fn() },
}));
import { fetchStudioLedger } from '@web/data/api/credits';
import { studiosApi } from '@web/data/api/studios';
import { ApiException } from '@web/data/api/types';
import { projectsApi } from '@web/data/api/projects';

const TEAM: StudioDetail = {
  id: 's-acme',
  slug: 'acme-studio',
  name: 'Acme Studio',
  type: 'team',
  memberCount: 4,
  avatarUrl: null,
  bio: null,
  myStudioRole: 'admin',
};
const PERSONAL: StudioDetail = {
  id: 's-alex',
  slug: 'alex',
  name: 'Alex',
  type: 'personal',
  memberCount: 1,
  avatarUrl: null,
  bio: null,
  myStudioRole: 'admin',
};
// A studio the viewer is NOT a member of (decision A: 200 + null role). The
// container renders the non-member view (no tabs) for this case (spec §6.3).
const STRANGER: StudioDetail = {
  id: 's-stranger',
  slug: 'stranger-studio',
  name: 'Stranger Studio',
  type: 'team',
  memberCount: 9,
  avatarUrl: null,
  bio: null,
  myStudioRole: null,
};
// A team studio the viewer is in, but not as its admin. Archived, Credits and
// Usage are the admin's, so this viewer's strip is three shorter.
const MAINTAINED: StudioDetail = {
  id: 's-maintained',
  slug: 'maintained-studio',
  name: 'Maintained Studio',
  type: 'team',
  memberCount: 3,
  avatarUrl: null,
  bio: null,
  myStudioRole: 'maintainer',
};
const STUDIOS: readonly StudioSummary[] = [
  {
    id: 's-alex',
    slug: 'alex',
    name: 'Alex',
    type: 'personal',
    memberCount: 1,
    avatarUrl: null,
    bio: null,
    myStudioRole: 'admin',
  },
  {
    id: 's-acme',
    slug: 'acme-studio',
    name: 'Acme Studio',
    type: 'team',
    memberCount: 4,
    // Admin of acme (consistent with the studio detail above) so the create
    // selector defaults to the current studio (spec §7.1) → studioId = s-acme.
    avatarUrl: null,
    bio: null,
    myStudioRole: 'admin',
  },
];
const PROJECTS: readonly ProjectSummary[] = [
  {
    id: 'p-real-1',
    studioId: 's-acme',
    name: 'Real Studio Project',
    slug: 'real-studio-project',
    thumbnailUrl: null,
    myRole: 'owner',
    createdAt: new Date('2026-06-07T00:00:00.000Z'),
    updatedAt: new Date('2026-06-07T00:00:00.000Z'),
    archivedAt: null,
    lastOpenedAt: null,
    lastEditedAt: new Date('2026-06-07T00:00:00.000Z'),
    canManageMeta: true,
    canDuplicate: true,
    canArchive: true,
    canRestore: false,
    canLeave: false,
    canViewUsage: false,
    copying: false,
  },
];

/**
 * One page holding these projects, the whole list.
 * @param items - The projects.
 * @returns The page.
 */
function pageOf(items: readonly ProjectSummary[]): StudioProjectPage {
  return { items: [...items], nextCursor: null, total: items.length };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(studiosApi.get).mockImplementation(async (slug: string) => {
    if (slug === 'alex') return PERSONAL;
    if (slug === 'stranger-studio') return STRANGER;
    if (slug === 'maintained-studio') return MAINTAINED;
    return TEAM;
  });
  vi.mocked(studiosApi.listUserStudios).mockResolvedValue([...STUDIOS]);
  vi.mocked(studiosApi.listProjects).mockResolvedValue(pageOf(PROJECTS));
  vi.mocked(projectsApi.create).mockResolvedValue({
    id: 'p-new',
    studioId: 's-acme',
    createdByUserId: 'u-1',
    name: 'Fresh',
    description: null,
    thumbnailUrl: null,
    myRole: 'owner',
    createdAt: '2026-06-07T00:00:00.000Z',
    updatedAt: '2026-06-07T00:00:00.000Z',
    deletedAt: null, archivedAt: null, canManageMeta: true, canRestore: false, canLeave: false, canViewUsage: false, copying: false,
  });
});

/** Goes to another address, as a link in the rail would. */
let navigate: NavigateFunction;

/**
 * Report the current path, so a test can assert that a redirect happened and
 * where it went — the address itself is part of what the page promises.
 * @returns An element carrying the current pathname.
 */
function LocationProbe(): React.JSX.Element {
  const location = useLocation();
  navigate = useNavigate();
  return <div data-testid='location'>{location.pathname}</div>;
}

function setup(slug = 'acme-studio', strict = false, tab?: string) {
  // A non-zero gcTime so StrictMode's transient unmount/remount reuses the
  // cached query (proving the shell fetches once, not twice).
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const ui = (
    <QueryClientProvider client={client}>
      <MemoryRouter
        initialEntries={[
          tab === undefined ? `/studio/${slug}` : `/studio/${slug}/${tab}`,
        ]}
      >
        <Routes>
          <Route path='/studio/:slug' element={<StudioContainerPage />} />
          <Route path='/studio/:slug/:tab' element={<StudioContainerPage />} />
        </Routes>
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>
  );
  return render(strict ? <React.StrictMode>{ui}</React.StrictMode> : ui);
}

describe('StudioContainerPage', () => {
  it('shows 404 at the original address when the studio API returns 404', async () => {
    vi.mocked(studiosApi.get).mockRejectedValue(new ApiException({ status: 404, message: 'missing' }));
    setup('missing-studio');
    expect(await screen.findByText('404')).toBeVisible();
    expect(screen.getByTestId('location')).toHaveTextContent('/studio/missing-studio');
    expect(studiosApi.listProjects).not.toHaveBeenCalled();
  });

  it('does not turn a server failure into 404', async () => {
    vi.mocked(studiosApi.get).mockRejectedValue(new ApiException({ status: 500, message: 'failed' }));
    setup('broken-studio');
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByText('404')).toBeNull();
  });

  it('renders the studio header and all 7 section links an admin gets (shell from the real query)', async () => {
    setup('acme-studio');
    // The top bar moved to the layout route, so the container renders the
    // studio header (name + type badge) + the section strip, not a banner.
    // The strip carries 7 sections (projects / archived / works / members /
    // credits / usage / settings).
    expect(await screen.findByText('Acme Studio')).toBeInTheDocument();
    expect(screen.getByText('Team')).toBeInTheDocument();
    // Scoped to the section nav: the project cards below are links too, and
    // counting every link on the page would count them.
    const nav = screen.getByRole('navigation', { name: 'Studio sections' });
    expect(within(nav).getAllByRole('link')).toHaveLength(7);
  });

  it('reads the next page of the credits ledger when the page itself is scrolled to its end', async () => {
    const watchers: { root: unknown; fire: () => void }[] = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void, options?: { root?: unknown }) {
        watchers.push({ root: options?.root, fire: () => callback([{ isIntersecting: true }]) });
      }
      observe(): void {}
      disconnect(): void {}
    });
    vi.mocked(fetchStudioLedger).mockResolvedValueOnce({ items: [], nextCursor: 'next' });
    setup('acme-studio', false, 'credits');
    await waitFor(() => expect(watchers.at(-1)?.root).toBeInstanceOf(Element));
    act(() => watchers.at(-1)!.fire());
    await waitFor(() => expect(fetchStudioLedger).toHaveBeenLastCalledWith('acme-studio', expect.objectContaining({ cursor: 'next' })));
  });

  it('shows the Studio\'s usage in its Usage section (inner#1045)', async () => {
    setup('acme-studio', false, 'usage');
    expect(await screen.findByTestId('usage-storage')).toBeInTheDocument();
  });

  it('keeps none of one Studio\'s ledger when another Studio\'s is opened in its place', async () => {
    // Already known when it is opened again, so the page does not go through its loading state in between.
    setup('alex');
    await screen.findByRole('link', { name: 'Credits' });
    vi.mocked(fetchStudioLedger).mockResolvedValueOnce({ items: [{
      id: 'e1', kind: 'generation', actorUserId: 'u-1', actorName: 'Mara', actorAvatarUrl: null, activity: 'video_generation', projectId: 'p1', projectName: 'Lantern street',
      model: 'seedance', modelName: 'Seedance', provider: null, charged: '-3.000000' as CreditDecimal, consumed: '-3.000000' as CreditDecimal, owed: '0.000000' as CreditDecimal, createdAt: '2026-12-01T00:00:00.000Z',
    }], nextCursor: null }).mockReturnValueOnce(new Promise(() => {}));
    act(() => void navigate('/studio/acme-studio/credits'));
    expect(await screen.findByTestId('studio-ledger-e1')).toBeInTheDocument();
    act(() => void navigate('/studio/alex/credits'));
    await waitFor(() => expect(fetchStudioLedger).toHaveBeenLastCalledWith('alex', expect.anything()));
    expect(screen.queryByTestId('studio-ledger-e1')).toBeNull();
  });

  it('defaults to the Projects section', async () => {
    setup('acme-studio');
    // The tab's accessible name now includes its count chip ("Projects 1"),
    // so match by substring.
    expect(await screen.findByRole('link', { name: /Projects/ })).toHaveAttribute('aria-current', 'page');
  });

  it('shows another section when its link is clicked', async () => {
    const user = userEvent.setup();
    setup('acme-studio');
    await user.click(await screen.findByRole('link', { name: 'Credits' }));
    expect(screen.getByRole('link', { name: 'Credits' })).toHaveAttribute('aria-current', 'page');
  });

  it('renders all 7 sections for a personal studio admin (Members read-only there)', async () => {
    setup('alex');
    // Personal studios show the same 7 sections; their Members section is
    // read-only rather than absent: projects / archived / works / members /
    // credits / usage / settings.
    await screen.findByRole('navigation', { name: 'Studio sections' });
    const nav = screen.getByRole('navigation', { name: 'Studio sections' });
    expect(within(nav).getAllByRole('link')).toHaveLength(7);
    expect(screen.getByRole('link', { name: /Members/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Works' })).toBeInTheDocument();
  });

  it('shows the error state when the studio cannot be loaded', async () => {
    vi.mocked(studiosApi.get).mockRejectedValueOnce(new Error('not found'));
    setup('ghost');
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be loaded/i);
  });

  it('fetches the studio once under StrictMode (no double request — invariant 5)', async () => {
    setup('acme-studio', true);
    await screen.findByText('Team');
    expect(vi.mocked(studiosApi.get)).toHaveBeenCalledTimes(1);
  });

  it('renders the studio projects from the real API (slice 2)', async () => {
    setup('acme-studio');
    expect(
      await screen.findByText('Real Studio Project'),
    ).toBeInTheDocument();
  });

  it('creates a project via the real API with the current studio id and space type', async () => {
    const user = userEvent.setup();
    setup('acme-studio');
    await screen.findByText('Real Studio Project');
    await user.click(screen.getByRole('button', { name: 'New project' }));
    await user.type(await screen.findByLabelText('Name'), 'Fresh');
    // The slug follows the name until the user writes their own.
    await user.clear(screen.getByLabelText(/^Slug/));
    await user.type(screen.getByLabelText(/^Slug/), 'fresh-proj');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    // studioId is the current studio (s-acme), and the first space defaults to
    // canvas (the only selectable type today). The studio selector that would
    // let the user target a different studio is a later slice (§7). An exact
    // match, so a visibility field creeping back into the request fails here.
    expect(vi.mocked(projectsApi.create)).toHaveBeenCalledWith({
      studioId: 's-acme',
      name: 'Fresh',
      slug: 'fresh-proj',
      spaceType: 'canvas',
    }, expect.any(String));
  });

  it('has no a11y violations', async () => {
    const { container } = setup('acme-studio');
    await screen.findByText('Team');
    await expectNoA11yViolations(container);
  });

  // ── fork by myStudioRole (spec §6, invariant 5) ──────────────────────────
  it('renders the non-member view (no tabs) when myStudioRole is null', async () => {
    setup('stranger-studio');
    // The header still renders (the studio is a public façade, decision A),
    // but a non-member sees the works empty state and NO tabs.
    expect(await screen.findByText('Stranger Studio')).toBeInTheDocument();
    expect(
      screen.getByText('This Studio has no published works.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Studio sections' })).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('renders tabs (member view) when myStudioRole is non-null', async () => {
    setup('acme-studio');
    expect(await screen.findByRole('navigation', { name: 'Studio sections' })).toBeInTheDocument();
    // No non-member empty state leaks into the member view.
    expect(
      screen.queryByText('This studio has no published works.'),
    ).toBeNull();
  });

  it('shows the Works tab empty state when the Works tab is selected', async () => {
    const user = userEvent.setup();
    setup('acme-studio');
    await user.click(await screen.findByRole('link', { name: 'Works' }));
    expect(screen.getByText('No works yet')).toBeInTheDocument();
  });

  // ── the tab is in the address (task #82) ────────────────────────────────
  // A tab is a place, not a mood: it holds a different set of things, and
  // each set is worth sending someone a link to. Keeping it in component
  // state made every one of them the same address, so a link could only ever
  // say "that studio", a refresh dropped you back to Projects, and Back did
  // nothing.

  it('opens the tab the address names', async () => {
    setup('acme-studio', false, 'settings');
    // The strip is the visible proof, and it says so with `aria-current`, not
    // with `aria-selected` — a link is not one of the roles allowed to carry a
    // selected state. The one place `aria-selected` does appear in this product
    // is the project's Space tabs, which is a different control.
    const settings = await screen.findByRole('link', { name: 'Settings' });
    expect(settings).toHaveAttribute('aria-current', 'page');
  });

  it('opens Projects when the address names no tab', async () => {
    setup('acme-studio');
    // Projects / Members carry a count chip, so the accessible
    // name is the label plus the number — matched loosely on the label.
    const projects = await screen.findByRole('link', { name: /Projects/ });
    expect(projects).toHaveAttribute('aria-current', 'page');
    // The bare studio address is not rewritten to spell out its default —
    // /studio/{slug} stays what a user typed and what we hand out.
    // Exact, not substring: `/studio/acme-studio` is a prefix of every tab
    // address under it, so a substring assertion here would hold whatever the
    // page did.
    expect(screen.getByTestId('location').textContent).toBe(
      '/studio/acme-studio',
    );
  });

  it.each(['nonsense', 'projects', 'collections'])('ignores the extra segment %s without changing the address', async (suffix) => {
    setup('acme-studio', false, suffix);
    expect(await screen.findByRole('link', { name: /Projects/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('location').textContent).toBe(`/studio/acme-studio/${suffix}`);
    expect(studiosApi.get).toHaveBeenCalledWith('acme-studio');
  });

  it('sends a non-member back to the studio even when the tab name is real', async () => {
    // A non-member gets the public façade, which renders no tabs at all — so
    // `settings` is a perfectly spelled address for something not on the
    // page. Somebody pasting their own settings link to a stranger is the
    // ordinary way to arrive here.
    setup('stranger-studio', false, 'settings');
    await waitFor(() =>
      // Exact, for the same reason as the test above.
      expect(screen.getByTestId('location').textContent).toBe(
        '/studio/stranger-studio',
      ),
    );
    expect(screen.queryByRole('navigation', { name: 'Studio sections' })).toBeNull();
  });

  it('sends a member who is not the admin away from Credits', async () => {
    // The strip a maintainer sees has no Credits link, so the address names a
    // section that is not on their page — the same situation as the
    // non-member's `settings` above, and it gets the same answer. They arrive
    // here by typing it or by following the admin's link.
    setup('maintained-studio', false, 'credits');
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe(
        '/studio/maintained-studio',
      ),
    );
    expect(
      await screen.findByRole('link', { name: /Projects/ }),
    ).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByTestId('studio-spendable')).toBeNull();
  });

  it('leaves Credits out of a maintainer’s strip', async () => {
    setup('maintained-studio');
    const strip = await screen.findByRole('navigation', {
      name: 'Studio sections',
    });
    expect(within(strip).queryByRole('link', { name: /Credits/ })).toBeNull();
    expect(within(strip).getAllByRole('link')).toHaveLength(4);
  });

  it('puts the section the address names ON the page, not just in the strip', async () => {
    // The strip and the panel are two halves and only the second one is what
    // the user came for. Asserting the strip alone let the whole Settings
    // panel be deleted with every test still green — /studio/{slug}/settings
    // and the account menu would both land on a page with no avatar editor and
    // no slug editor, and nothing would have said so.
    setup('acme-studio', false, 'settings');
    expect(
      await screen.findByRole('button', { name: /Change slug/i }),
    ).toBeInTheDocument();
  });

  it('puts the Credits section on the page too, so the pairing is the rule', async () => {
    // A second section, so the assertion above reads as "the address decides
    // what is rendered" rather than as one special case for Settings.
    setup('acme-studio', false, 'credits');
    expect(await screen.findByTestId('studio-spendable')).toBeInTheDocument();
  });

  it('takes the list back to its top when the sort changes', async () => {
    setup('acme-studio');
    await screen.findByText('Real Studio Project');
    const viewport = screen.getByTestId('container-toolbar').closest('[data-radix-scroll-area-viewport]') as HTMLElement;
    viewport.scrollTop = 600;

    await userEvent.click(within(screen.getByTestId('container-toolbar')).getByRole('button', { name: /Sort/ }));
    await userEvent.click(await screen.findByTestId('container-sort-option-name'));

    expect(viewport.scrollTop).toBe(0);
  });

  it('opens each section at its top, however far down the last one was read', async () => {
    setup('acme-studio');
    await screen.findByText('Real Studio Project');
    (screen.getByTestId('container-toolbar').closest('[data-radix-scroll-area-viewport]') as HTMLElement).scrollTop = 600;
    await userEvent.click(screen.getByRole('link', { name: 'Credits' }));
    const viewport = (await screen.findByTestId('studio-spendable')).closest('[data-radix-scroll-area-viewport]') as HTMLElement;
    expect(viewport.scrollTop).toBe(0);
  });

  it('lists the archived projects on the admin\'s Archived tab', async () => {
    vi.mocked(studiosApi.listProjects).mockImplementation(async (_slug, { archived }) =>
      archived
        ? pageOf([{ ...PROJECTS[0]!, id: 'p-old', name: 'Old Logo', archivedAt: new Date('2026-09-01T00:00:00.000Z'), canManageMeta: false, canDuplicate: false, canArchive: false, canRestore: true }])
        : pageOf(PROJECTS),
    );
    setup('acme-studio', false, 'archived');
    expect(await screen.findByText('Old Logo')).toBeInTheDocument();
    expect(within(screen.getByTestId('project-card-p-old')).getByText('Archived')).toBeInTheDocument();
    expect(screen.queryByText('Real Studio Project')).toBeNull();
    expect(studiosApi.listProjects).toHaveBeenCalledWith('acme-studio', expect.objectContaining({ archived: true }));
  });

  it('does not ask for the archived list on behalf of a member who is not the admin', async () => {
    setup('maintained-studio');
    await screen.findByRole('navigation', { name: 'Studio sections' });
    await waitFor(() => expect(studiosApi.listProjects).toHaveBeenCalled());
    expect(studiosApi.listProjects).not.toHaveBeenCalledWith('maintained-studio', expect.objectContaining({ archived: true }));
  });

  it('sends a member who is not the admin away from Archived', async () => {
    setup('maintained-studio', false, 'archived');
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('/studio/maintained-studio'),
    );
  });

  it('keeps the address in step when the user switches tab by clicking', async () => {
    // The address is the state, so it has to be what changes — otherwise the
    // page and the bar disagree and Back goes somewhere nobody asked for.
    const user = userEvent.setup();
    setup('acme-studio');
    await user.click(await screen.findByRole('link', { name: /Members/ }));
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe(
        '/studio/acme-studio/members',
      ),
    );
  });
});
