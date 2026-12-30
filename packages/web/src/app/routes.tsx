// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { lazy } from 'react';
import { createBrowserRouter, Navigate, type RouteObject } from 'react-router-dom';

import ProtectedRoute from '@web/app/ProtectedRoute';
import { lazyRoute, preloadMatched } from '@web/app/lazy-route';
import { routeImports } from '@web/app/route-imports';
import { behindLoadingScreen } from '@web/app/LoadingBoundary';
import { hasSeenSession } from '@web/lib/session-seen';

// One chunk per entry: the user downloads the page they asked for and
// nothing else. `lazyRoute` is what carries the recovery a user needs after
// a deploy, so every production entry goes through it. The dev gallery is the
// exception — its import sits inside an `import.meta.env.DEV` branch, which
// the production build folds away entirely.
//
// The `import()` calls themselves live in `route-imports.ts` so that their
// hashed filenames stay out of this file's chunk; that module says why.
const StudioLayout = lazyRoute(routeImports.studioLayout);
const StudioRecentPage = lazyRoute(routeImports.studioRecentPage);
const StudioContainerPage = lazyRoute(routeImports.studioContainerPage);
// The one page the user works in, so it is the one that speaks: a chunk it
// cannot fetch says the page did not load and offers the refresh (user
// 2026-09-18). Every other entry reads like an ordinary web page — it simply
// does not arrive, and the user refreshes if they want to.
const ProjectPage = lazyRoute(routeImports.projectPage, {
  editingSurface: true,
});
const DecisionLandingPage = lazyRoute(routeImports.decisionLandingPage);
const LoginPage = lazyRoute(routeImports.loginPage);
const RegisterPage = lazyRoute(routeImports.registerPage);
const RecoveryCodePage = lazyRoute(routeImports.recoveryCodePage);
const SlugSetupPage = lazyRoute(routeImports.slugSetupPage);
const AgentHostPage = lazyRoute(routeImports.agentHostPage);
const DesktopSignInPage = lazyRoute(routeImports.desktopSignInPage);
const ForgotPasswordPage = lazyRoute(routeImports.forgotPasswordPage);
const ResetPasswordPage = lazyRoute(routeImports.resetPasswordPage);
const NotFoundPage = lazyRoute(routeImports.notFoundPage);

/**
 * Top-level route table.
 *
 * `/`                      → redirect to /studio
 * `/studio`                → StudioPage (cross-studio "Recent" landing) [AUTH]
 * `/studio/:slug`          → StudioContainerPage (one studio, its tabs) [AUTH]
 * `/studio/:slug/:tab`     → the same page opened at one of its tabs    [AUTH]
 * `/project/:projectId`    → ProjectPage (canvas + chat)                [AUTH]
 *
 * `[AUTH]` routes are wrapped in `<ProtectedRoute>` which gates render
 * on `useCurrentUserStore.user` being non-null. While the boot
 * `/auth/me` ping is in flight, a loading shell is shown; once the
 * ping resolves with no valid session, the route bounces to `/login`.
 * Without this gate, authenticated pages mount with `user=null` and
 * any code branching on `userId` no-ops (the original Q3/Q4 bug —
 * tab activation, space creation, BellMenu etc. all silently failed
 * on cold reload because the store had not yet been hydrated).
 *
 * Space is a type / template inside a Project, NOT a route segment
 * (a product decision). Which Spaces
 * are open and which one is showing are runtime state of one browser
 * tab and nothing stores them (task #2144), so there is nothing here for
 * the address to carry: opening a project starts from the newest Space.
 * `/choose-slug`            → SlugSetupPage (step two of registration —  [AUTH,
 *                            pick a slug → personal studio). Authenticated  no studio
 *                            but exempt from the personal-studio gate.      gate]
 * `/login` `/reset-password` → auth flows (public, no guard)
 * `/dev/*`                 → dev-only routes, only mounted when
 *                            `import.meta.env.DEV` is true. Used for token
 *                            verify + visual QA, not part of the production
 *                            user surface.
 *
 * Use `createBrowserRouter` over the legacy `<BrowserRouter><Routes>`
 * pattern: data router lets future PRs add loaders / actions without
 * rewriting the tree.
 */
/**
 * The production entries, exported so tests resolve the real thing rather than
 * a copy that drifts out of step with it. The table the app runs is these put
 * behind the loading boundary — see `router` at the end of this file.
 */
export const baseRoutes: RouteObject[] = [
  { path: '/', element: <Navigate to='/studio' replace /> },
  {
    // The studio layout route (spec §3.1) — the rail + top bar mount ONCE in
    // `StudioLayout` and persist across `/studio` ↔ `/studio/{slug}`; the child
    // renders in the layout's <Outlet/>, so switching studio swaps only the
    // center content and the rail keeps its mount / selection / collapse state
    // (invariant #3 — switching studio keeps the rail state). Wrapped in
    // ProtectedRoute.
    path: '/studio',
    element: (
      <ProtectedRoute>
        <StudioLayout />
      </ProtectedRoute>
    ),
    children: [
      // `/studio` IS the cross-studio "Recent" view itself (URL design §5.7) —
      // there is no `/studio/recent` URL; Recent is per-user / account-bound.
      { index: true, element: <StudioRecentPage /> },
      // `/studio/{slug}` — a specific studio's container (spec §6): member view
      // (tabs) or non-member view, by `myStudioRole`. The slug is the globally-
      // unique studio locator (no id; URL design §5.7).
      { path: ':slug', element: <StudioContainerPage /> },
      // `/studio/{slug}/{tab}` — the same page opened at one of its tabs. A tab
      // holds a different set of things and each set is worth linking to, so it
      // is a path segment and not component state: the address is what a user
      // can send, what a refresh restores, and what Back walks through. The
      // tab list resolves known sections. Unknown suffixes open the default without
      // rewriting the address; existing role-gated sections retain their guards.
      { path: ':slug/:tab/*', element: <StudioContainerPage /> },
    ],
  },
  {
    path: '/project/:projectId/*',
    element: (
      <ProtectedRoute>
        <ProjectPage />
      </ProtectedRoute>
    ),
  },
  {
    // The one landing page every waiting request is answered on —
    // `/decision?token=xxx`. It replaced `/studio-invite` and
    // `/project-invite`, which were the same page twice and only ever served
    // two of the five flows; the other three had no link you could answer from
    // at all. ProtectedRoute because both endpoints are auth-only: the token
    // names a request, it does not stand in for an identity, so an
    // unauthenticated click bounces to /login and returns here after sign-in.
    path: '/decision',
    element: (
      <ProtectedRoute>
        <DecisionLandingPage />
      </ProtectedRoute>
    ),
  },
  {
    // Onboarding step two — pick a slug → server creates the personal
    // studio. Wrapped in ProtectedRoute (the user must be signed in to
    // create their studio) but with `requirePersonalStudio={false}`: this
    // is the one authenticated page exempt from the personal-studio gate,
    // since the user lands here precisely because they have no studio yet.
    // Gating it would redirect it to itself forever.
    path: '/choose-slug',
    element: (
      <ProtectedRoute requirePersonalStudio={false}>
        <SlugSetupPage />
      </ProtectedRoute>
    ),
  },
  {
    // The browser side of the desktop client's sign-in (inner#2041). Behind
    // ProtectedRoute: signing in first and coming back keeps the challenge in
    // `next`, and a new Google account picks its slug before it lands here.
    path: '/desktop/sign-in',
    element: (
      <ProtectedRoute>
        <DesktopSignInPage />
      </ProtectedRoute>
    ),
  },
  {
    // The page the desktop client keeps open, unseen, to run local Agents (inner#2487).
    // A new account picks its slug in the window it sees, so this one does not wait on that.
    path: '/desktop/agent-host',
    element: (
      <ProtectedRoute requirePersonalStudio={false}>
        <AgentHostPage />
      </ProtectedRoute>
    ),
  },
  { path: '/login', element: <LoginPage /> },
  { path: '/register', element: <RegisterPage /> },
  // Recovery-code reveal — a post-register / post-reset auth screen reached
  // only via navigation state (the one-time code is never in the URL); a
  // direct visit bounces to /login.
  { path: '/recovery-code', element: <RecoveryCodePage /> },
  { path: '/forgot-password', element: <ForgotPasswordPage /> },
  { path: '/reset-password', element: <ResetPasswordPage /> },
  { path: '*', element: <NotFoundPage /> },
];

// The gallery is the one page that stays out of `lazyRoute`: its route is
// mounted only under `import.meta.env.DEV`, so it never ships and needs no
// deploy recovery. The import sits inside that branch, which a production
// build folds to `false` — declaring it outside emitted a chunk nothing could
// ever ask for.
const devRoutes: RouteObject[] = import.meta.env.DEV
  ? [
    {
      path: '/dev/primitives',
      Component: lazy(() => import('@web/pages/_dev/PrimitivesGallery')),
    },
  ]
  : [];

export const router = createBrowserRouter(
  behindLoadingScreen([
    ...baseRoutes,
    ...devRoutes,
  ]),
);

// The router matches the address the moment it is built, which is before the
// auth ping answers and before any route renders — so this is the earliest a
// page's module can be asked for, and asking here is what keeps the entry
// bundle, `/auth/me` and the page chunks on one leg instead of three.
preloadMatched(router.state.matches, hasSeenSession());

// And again once each navigation settles. The root address matches
// a redirect, which carries no page, so the call above finds nothing to
// start for the user who types the bare domain — the commonest cold entry
// there is. The subscriber runs when the destination is known, so it can never
// ask for a chunk the user is not going to.
router.subscribe((state) => {
  preloadMatched(state.matches, hasSeenSession());
});
