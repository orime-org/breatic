// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The one page five flows are answered on.
 *
 * It replaces two invite pages that each had their own suite, so the cases they
 * covered have to survive here: the dead ends must each say their own thing,
 * the person who is not being asked must not get buttons, and a failed answer
 * must leave the card where it was.
 *
 * Two properties are specific to the merge and are the reason this file exists:
 *
 *   1. The copy is one ICU select on `kind`. A missing arm renders the
 *      fallback, which reads plausibly enough to ship unnoticed — so every kind
 *      is asserted against the words only its own arm produces.
 *   2. The bell used to do the refreshing after a decision, and its mutations
 *      were deleted with it. If this page forgets, the answered row sits in the
 *      inbox until a reload. Both query keys are asserted.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLocale, type DecisionKind, type DecisionView } from '@breatic/shared';

import DecisionLandingPage from '@web/pages/decision/DecisionLandingPage';
import { ApiException } from '@web/data/api/types';
import { expectOnNeighboursSide } from '@web/test-utils/__tests__/one-piece';
import { expectNoA11yViolations } from '@web/test-utils/a11y';

vi.mock('@web/data/api/decisions', () => ({
  decisionsApi: { view: vi.fn(), respond: vi.fn() },
}));

// Assert on the app's toast wrapper (public API), not sonner: the wrapper adds
// the de-dup id internally, so its methods still take just the message.
vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

import { decisionsApi } from '@web/data/api/decisions';
import { toast } from '@web/lib/toast';

const TOKEN = 'tok-abc';

/** A studio invite waiting for an answer; override per test. */
function makeView(o: Partial<DecisionView> = {}): DecisionView {
  return {
    kind: 'studio_invite',
    state: 'answerable',
    entityName: 'Q1 Sprint',
    actorName: 'Ana',
    actorHandle: 'ana',
    role: 'guest',
    message: null,
    expiresAt: null,
    isRecipient: true,
    windowDays: 7,
    destination: null,
    ...o,
  };
}

/**
 * Renders the page at a decision URL, with stub routes for the two places a
 * settled decision can send you and for the footer links.
 * @param initial - The entry URL to render at.
 * @returns The rendered page and the query client it was given.
 */
function setup(initial = `/decision?token=${TOKEN}`): {
  rendered: ReturnType<typeof render>;
  client: QueryClient;
} {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const rendered = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initial]}>
        <Routes>
          <Route path='/decision' element={<DecisionLandingPage />} />
          <Route path='/project/:projectId' element={<div>ProjectStub</div>} />
          <Route path='/studio/:slug' element={<div>StudioStub</div>} />
          <Route path='/studio' element={<div>RecentStub</div>} />
          <Route path='/login' element={<div>LoginStub</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { rendered, client };
}

beforeEach(() => {
  vi.clearAllMocks();
  // clearAllMocks does NOT drain mockResolvedValueOnce queues — a test that
  // queues more responses than it consumes would poison its neighbours.
  vi.mocked(decisionsApi.view).mockReset();
  vi.mocked(decisionsApi.respond).mockReset();
});

describe('every kind gets its own words', () => {
  // The words each arm alone produces. A dropped arm falls through to the
  // `other` fallback, which is grammatical and would otherwise pass unnoticed.
  const KINDS: ReadonlyArray<readonly [DecisionKind, RegExp, Partial<DecisionView>]> = [
    ['studio_invite', /invited you to join Q1 Sprint as a Guest/i, { role: 'guest' }],
    ['project_invite', /invited you to work on Q1 Sprint as an Editor/i, { role: 'editor' }],
    ['role_upgrade', /asked to become Editor on Q1 Sprint/i, { role: 'editor' }],
    ['project_transfer', /wants to make you the Owner of Q1 Sprint/i, { role: null }],
    ['studio_transfer', /wants to make you the Admin of Q1 Sprint/i, { role: null }],
  ];

  it.each(KINDS)('%s says what it is', async (kind, sentence, extra) => {
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(
      makeView({ kind, ...extra }),
    );
    setup();
    // The names in it stand in elements of their own, so the sentence is read whole.
    await waitFor(() => expect(document.body).toHaveTextContent(sentence));
  });

  it('names the role in Title Case, not the raw column value', async () => {
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(
      makeView({ kind: 'role_upgrade', role: 'editor' }),
    );
    setup();
    await screen.findByRole('button', { name: 'Approve' });
    // `editor` is what the database calls it; `Editor` is what the product
    // calls it everywhere else (the frozen product-term catalog).
    expect(screen.queryByText(/become editor on/)).toBeNull();
  });

  it('a role upgrade shows the words the requester typed', async () => {
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(
      makeView({ kind: 'role_upgrade', message: 'I keep needing edit access' }),
    );
    setup();
    expect(
      await screen.findByText(/I keep needing edit access/i),
    ).toBeInTheDocument();
  });

  it('a role upgrade is approved, not accepted', async () => {
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(
      makeView({ kind: 'role_upgrade' }),
    );
    setup();
    expect(
      await screen.findByRole('button', { name: 'Approve' }),
    ).toBeInTheDocument();
  });
});

describe('the dead ends each say their own thing', () => {
  // Before this page they all read "invalid link", which was true of exactly
  // one of them.
  const ENDS: ReadonlyArray<readonly [DecisionView['state'], RegExp]> = [
    ['accepted', /already accepted/i],
    ['declined', /already declined/i],
    ['expired', /request has ended/i],
    ['invalidated', /no longer valid/i],
    ['revoked', /was withdrawn/i],
    ['gone', /no longer here/i],
    ['already_member', /already in/i],
  ];

  it.each(ENDS)('%s does not read as an invalid link', async (state, words) => {
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(makeView({ state }));
    setup();
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
  });

  it('the expired card says how long the window was', async () => {
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(
      makeView({ state: 'expired', windowDays: 7 }),
    );
    setup();
    // No date — the reaper does not run on the instant, so printing one lies.
    // How long you HAD is what answers "why can't I answer this any more".
    //
    // Past tense, and about THIS request: the number is now read off the row,
    // so a card that says "requests can be answered within N days" would be
    // stating today's rule in the present tense on a request that has ended,
    // using a number that may no longer be the rule.
    expect(
      await screen.findByText(/this request could be answered within 7 days/i),
    ).toBeInTheDocument();
  });

  it('the invalidated card says the request is no longer valid and states no window', async () => {
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(
      makeView({ state: 'invalidated', windowDays: 7 }),
    );
    setup();
    expect(
      await screen.findByRole('heading', { name: /no longer valid/i }),
    ).toBeInTheDocument();
    // The window did not run out, so how long it was answers nothing here.
    expect(screen.queryByText(/could be answered within/i)).toBeNull();
  });

  it('already-a-member offers the way in, since there is one', async () => {
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(
      makeView({ state: 'already_member', destination: '/studio/q1-sprint' }),
    );
    setup();
    const link = await screen.findByRole('link', { name: 'Go there' });
    expect(link).toHaveAttribute('href', '/studio/q1-sprint');
  });

  it('offers no way in when the server named nowhere', async () => {
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(
      makeView({ state: 'already_member', destination: null }),
    );
    setup();
    await screen.findByText(/already in/i);
    expect(screen.queryByRole('link', { name: 'Go there' })).toBeNull();
  });

  it('a token nobody issued is the one case that IS an invalid link', async () => {
    vi.mocked(decisionsApi.view).mockRejectedValueOnce(
      new ApiException({ status: 404, code: 'NOT_FOUND', message: 'gone' }),
    );
    setup();
    expect(await screen.findByText(/link is not valid/i)).toBeInTheDocument();
  });

  it('a URL with no token never asks the server', () => {
    setup('/decision');
    expect(screen.getByText(/link is not valid/i)).toBeInTheDocument();
    expect(decisionsApi.view).not.toHaveBeenCalled();
  });

  it('a read that failed is not the same as a link that is wrong', async () => {
    // A 500, a restart, a dropped connection. The request is untouched and
    // still answerable, but the page said the link was not valid and told
    // them to re-copy it from the email — advice that cannot help, for a
    // problem they do not have. The one thing that can help is asking again.
    const user = userEvent.setup();
    vi.mocked(decisionsApi.view)
      .mockRejectedValueOnce(
        new ApiException({ status: 500, code: 'INTERNAL', message: 'boom' }),
      )
      .mockResolvedValueOnce(makeView());
    setup();

    expect(await screen.findByText(/could not load/i)).toBeInTheDocument();
    expect(screen.queryByText(/link is not valid/i)).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('button', { name: 'Accept' }),
    ).toBeInTheDocument();
  });
});

describe('a join request lets the owner pick the role', () => {
  it('approves as Viewer unless the owner picks otherwise', async () => {
    const user = userEvent.setup();
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(makeView({ kind: 'project_join', role: null }));
    vi.mocked(decisionsApi.respond).mockResolvedValueOnce({ state: 'accepted', redirectTo: null });
    setup();
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(decisionsApi.respond).toHaveBeenCalledWith(TOKEN, 'confirm', 'viewer'));
  });

  it('approves as Editor when the owner picks it', async () => {
    const user = userEvent.setup();
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(makeView({ kind: 'project_join', role: null }));
    vi.mocked(decisionsApi.respond).mockResolvedValueOnce({ state: 'accepted', redirectTo: null });
    setup();
    await user.click(await screen.findByRole('combobox', { name: 'Role' }));
    await user.click(await screen.findByRole('option', { name: 'Editor' }));
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(decisionsApi.respond).toHaveBeenCalledWith(TOKEN, 'confirm', 'editor'));
  });

  it('offers Editor, Commenter, Viewer in that order', async () => {
    const user = userEvent.setup();
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(makeView({ kind: 'project_join', role: null }));
    setup();
    await user.click(await screen.findByRole('combobox', { name: 'Role' }));
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['Editor', 'Commenter', 'Viewer']);
  });

  it('approves as Commenter when the owner picks it', async () => {
    const user = userEvent.setup();
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(makeView({ kind: 'project_join', role: null }));
    vi.mocked(decisionsApi.respond).mockResolvedValueOnce({ state: 'accepted', redirectTo: null });
    setup();
    await user.click(await screen.findByRole('combobox', { name: 'Role' }));
    await user.click(await screen.findByRole('option', { name: 'Commenter' }));
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(decisionsApi.respond).toHaveBeenCalledWith(TOKEN, 'confirm', 'commenter'));
  });

  it('declines without a role', async () => {
    const user = userEvent.setup();
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(makeView({ kind: 'project_join', role: null }));
    vi.mocked(decisionsApi.respond).mockResolvedValueOnce({ state: 'declined', redirectTo: null });
    setup();
    await user.click(await screen.findByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(decisionsApi.respond).toHaveBeenCalledWith(TOKEN, 'decline'));
  });

  it('lists who asked, the project, their message and the deadline', async () => {
    const deadline = new Date(2026, 9, 5, 10, 0, 0);
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(
      makeView({
        kind: 'project_join',
        role: null,
        message: 'I cut the trailer',
        expiresAt: deadline.toISOString(),
      }),
    );
    setup();
    expect(await screen.findByRole('heading', { name: 'Join request' })).toBeInTheDocument();
    const value = (term: string): string | null =>
      screen.getByText(term, { selector: 'dt' }).nextElementSibling?.textContent ?? null;
    expect(value('Requester')).toBe('Ana (@ana)');
    expect(value('Project')).toBe('Q1 Sprint');
    expect(value('Message')).toBe('I cut the trailer');
    expect(value('Expires')).toBe('Until 2026-10-05');
  });

  it('offers no role choice on any other kind', async () => {
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(makeView({ kind: 'role_upgrade', role: 'editor' }));
    setup();
    await screen.findByRole('button', { name: 'Approve' });
    expect(screen.queryByRole('combobox')).toBeNull();
  });
});

describe('the two buttons', () => {
  it.each(['studio_invite', 'project_join'] as const)('%s puts decline first and the main action last', async (kind) => {
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(makeView({ kind, role: kind === 'project_join' ? null : 'guest' }));
    setup();
    const decline = await screen.findByRole('button', { name: 'Decline' });
    const confirm = screen.getByRole('button', { name: kind === 'project_join' ? 'Approve' : 'Accept' });
    expect(decline.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('answering', () => {
  it('confirm follows the server to where the decision landed', async () => {
    const user = userEvent.setup();
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(makeView());
    vi.mocked(decisionsApi.respond).mockResolvedValueOnce({
      state: 'accepted',
      redirectTo: '/studio/q1-sprint',
    });
    setup();
    await user.click(await screen.findByRole('button', { name: 'Accept' }));

    await waitFor(() => {
      expect(decisionsApi.respond).toHaveBeenCalledWith(TOKEN, 'confirm');
    });
    expect(await screen.findByText('StudioStub')).toBeInTheDocument();
  });

  it('decline stays put and says what happened', async () => {
    const user = userEvent.setup();
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(makeView());
    vi.mocked(decisionsApi.respond).mockResolvedValueOnce({
      state: 'declined',
      redirectTo: null,
    });
    setup();
    await user.click(await screen.findByRole('button', { name: 'Decline' }));

    await waitFor(() => {
      expect(decisionsApi.respond).toHaveBeenCalledWith(TOKEN, 'decline');
    });
    expect(await screen.findByText(/already declined/i)).toBeInTheDocument();
    expect(screen.queryByText('StudioStub')).not.toBeInTheDocument();
  });

  it('refreshes the inbox and the rail, which the deleted bell used to do', async () => {
    const user = userEvent.setup();
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(makeView());
    vi.mocked(decisionsApi.respond).mockResolvedValueOnce({
      state: 'declined',
      redirectTo: null,
    });
    const { client } = setup();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    await user.click(await screen.findByRole('button', { name: 'Decline' }));

    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: ['notifications', 'unread'],
      });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['studios', 'user'] });
  });

  it('a refused answer converges the card to what the server now says', async () => {
    // The page's view can go stale while it sits open — the deadline passes,
    // somebody else answers. A refusal is the server saying so; the card must
    // follow it instead of keeping live buttons under an 'expired' label.
    const user = userEvent.setup();
    vi.mocked(decisionsApi.view)
      .mockResolvedValueOnce(makeView())
      .mockResolvedValueOnce(makeView({ state: 'expired' }));
    vi.mocked(decisionsApi.respond).mockRejectedValueOnce(
      new ApiException({ status: 409, code: 'CONFLICT', message: 'Too late', fromServer: true }),
    );
    setup();
    await user.click(await screen.findByRole('button', { name: 'Accept' }));

    expect(await screen.findByText(/request has ended/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(toast.error).toHaveBeenCalledWith('Too late');
  });

  it('leaves a full Project to the plan prompt, and keeps the card', async () => {
    const user = userEvent.setup();
    vi.mocked(decisionsApi.view).mockResolvedValue(makeView());
    vi.mocked(decisionsApi.respond).mockRejectedValueOnce(new ApiException({ status: 409, message: 'Project is full', reason: 'tier_limit_reached' }));
    setup();
    await user.click(await screen.findByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(decisionsApi.view).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('button', { name: 'Accept' })).toBeEnabled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('marks only the pressed button busy, holds the other one and the role, then settles on the answer', async () => {
    const user = userEvent.setup();
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(makeView({ kind: 'project_join', role: null }));
    let answer!: (value: Awaited<ReturnType<typeof decisionsApi.respond>>) => void;
    vi.mocked(decisionsApi.respond).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    setup();
    await user.click(await screen.findByRole('button', { name: 'Approve' }));

    const pressed = screen.getByRole('button', { name: 'Approve' });
    expect(pressed).toHaveAttribute('aria-busy', 'true');
    expect(pressed).toHaveAttribute('aria-disabled', 'true');
    const other = screen.getByRole('button', { name: 'Decline' });
    expect(other).not.toHaveAttribute('aria-busy');
    expect(other).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Role' })).toBeDisabled();

    answer({ state: 'accepted', redirectTo: null });
    expect(await screen.findByText(/already accepted/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { busy: true })).toBeNull();
  });

  it('clears the busy mark on the pressed button after an answer that failed on the way', async () => {
    const user = userEvent.setup();
    vi.mocked(decisionsApi.view)
      .mockResolvedValueOnce(makeView())
      .mockResolvedValueOnce(makeView());
    let fail!: (reason: unknown) => void;
    vi.mocked(decisionsApi.respond).mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    setup();
    await user.click(await screen.findByRole('button', { name: 'Decline' }));

    expect(screen.getByRole('button', { name: 'Decline' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: 'Accept' })).toBeDisabled();

    fail(new ApiException({ status: 503, code: 'SERVICE_UNAVAILABLE', message: 'Try again', fromServer: true }));
    await waitFor(() => expect(decisionsApi.view).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Decline' })).not.toHaveAttribute('aria-busy'),
    );
    expect(screen.getByRole('button', { name: 'Decline' })).not.toHaveAttribute('aria-disabled');
    expect(screen.getByRole('button', { name: 'Accept' })).toBeEnabled();
  });

  it('an answer that failed on the way keeps the buttons, because it can be retried', async () => {
    // The other half of the pair above: the answer did not land, but the
    // request itself is untouched. Re-reading says so, and a request that can
    // still be answered must keep the buttons that answer it.
    const user = userEvent.setup();
    vi.mocked(decisionsApi.view)
      .mockResolvedValueOnce(makeView())
      .mockResolvedValueOnce(makeView());
    vi.mocked(decisionsApi.respond).mockRejectedValueOnce(
      new ApiException({
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Try again',
        fromServer: true,
      }),
    );
    setup();
    await user.click(await screen.findByRole('button', { name: 'Accept' }));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Try again');
    });
    // Both calls, or the assertion below would pass on a page that never
    // re-read and simply never changed.
    await waitFor(() => {
      expect(decisionsApi.view).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByRole('button', { name: 'Accept' })).toBeInTheDocument();
  });
});

describe('the person who is not being asked', () => {
  it('is told so, and gets no buttons and no request details', async () => {
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(
      makeView({ isRecipient: false }),
    );
    setup();
    expect(await screen.findByText(/not yours to answer/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull();
    // The body sentence is written to the recipient ("Ana invited YOU...").
    // Said to anyone else it is false, so this card carries no details at all.
    expect(screen.queryByText(/invited you to join/i)).toBeNull();
  });

  it.each([
    ['accepted', /already accepted/i],
    ['declined', /already declined/i],
    ['expired', /request has ended/i],
  ] as const)(
    'sees the not-yours card on a %s request, not a false statement about themselves',
    async (state, falseClaim) => {
      // The sender opening their own copied link after the recipient answered
      // used to read "You already accepted this" — a statement about the
      // viewer that is true only of somebody else.
      vi.mocked(decisionsApi.view).mockResolvedValueOnce(
        makeView({ state, isRecipient: false }),
      );
      setup();
      expect(
        await screen.findByText(/not yours to answer/i),
      ).toBeInTheDocument();
      expect(screen.queryByText(falseClaim)).toBeNull();
    },
  );

  it('still gets the gone card, because a deleted container has no recipient', async () => {
    // `gone` is the one state where "are you the recipient" has no answer to
    // give: the container it was about is deleted, and for a role upgrade the
    // recipient IS the project's current owner — unresolvable the moment the
    // project dies, which lands the real owner here with isRecipient false.
    //
    // Telling them "this link was sent to somebody else" is false about the
    // one person it was sent to. The gone card makes no claim about the
    // viewer at all, so it is the truthful answer for anyone holding the link.
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(
      makeView({ state: 'gone', isRecipient: false }),
    );
    setup();
    expect(await screen.findByText(/no longer here/i)).toBeInTheDocument();
    expect(screen.queryByText(/not yours to answer/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
  });
});

describe('the clock on an answerable card', () => {
  it('is the same countdown the bell shows, not a static policy line', async () => {
    const threeDays = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString();
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(
      makeView({ expiresAt: threeDays }),
    );
    setup();
    await screen.findByRole('button', { name: 'Accept' });
    // One formatter with the bell (`expiresInLabel`), so the two surfaces can
    // never disagree about how long is left on the same request.
    expect(screen.getByText(/expires in 3d/i)).toBeInTheDocument();
    // "Within 7 days" belongs on the expired card, where it answers WHY the
    // request cannot be answered any more; here it contradicted the bell.
    expect(screen.queryByText(/within 7 days/i)).toBeNull();
  });
});

describe('the requester on an Arabic card (inner#2466)', () => {
  it('keeps the @ before the handle, beside a name written in Arabic', async () => {
    setLocale('ar');
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(makeView({ kind: 'project_join', role: null, actorName: 'ليلى', actorHandle: 'layla' }));
    const { rendered } = setup();
    const requester = (await screen.findByText(/layla/)).closest('dd')!;
    expect(requester).toHaveTextContent('ليلى');
    // Either the handle runs left to right by itself, or a mark before the @ says so.
    const apart = [...rendered.container.querySelectorAll('bdi, [dir="ltr"]')].some((one) => one.textContent === '@layla');
    expect(apart || /[\u200E\u2066\u2068]@layla/.test(requester.textContent ?? '')).toBe(true);
  });
});

describe('the project on the card (inner#2466)', () => {
  it('stands under the requester, on the side the other answers start at', async () => {
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(makeView({ kind: 'project_join', role: null, entityName: 'فيلم الميناء' }));
    setup();
    expectOnNeighboursSide((await screen.findByText(/@ana/)).closest('dl')!, 'فيلم الميناء');
  });
});

describe('accessibility', () => {
  it('has no axe violations on the answerable card', async () => {
    vi.mocked(decisionsApi.view).mockResolvedValueOnce(makeView());
    const { rendered } = setup();
    await screen.findByRole('button', { name: 'Accept' });
    await expectNoA11yViolations(rendered.container);
  });
});
