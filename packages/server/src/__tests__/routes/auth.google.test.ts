// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Google OAuth endpoint regression tests.
 *
 * Pins: forged JWT → 401, wrong iss → 401, email_verified=false → 401,
 * valid token → 200, missing GOOGLE_CLIENT_ID → 503.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
vi.mock("ai", () => ({
  tool: (c: Record<string, unknown>) => c,
  streamText: vi.fn(), generateText: vi.fn(), stepCountIs: vi.fn(),
}));

const verifyIdTokenMock = vi.fn();
vi.mock("google-auth-library", () => ({
  OAuth2Client: vi.fn().mockImplementation(function () { return { verifyIdToken: verifyIdTokenMock }; }),
}));

vi.mock("@breatic/core", async (importOriginal) => {
  const { coreMock } = await import("../helpers/mock-core.js");
  return coreMock(importOriginal);
});

vi.mock("@breatic/domain", async () => {
  const { domainMock } = await import("../helpers/mock-core.js");
  return domainMock();
});

vi.mock("@server/modules", async (importOriginal) => {
  const { serverModulesMock } = await import("../helpers/mock-core.js");
  return serverModulesMock(importOriginal);
});

import { createApp } from "../../app.js";
import { mocks } from "../helpers/mock-core.js";
import { withPeer } from "../helpers/peer.js";

describe("POST /auth/google", () => {
  beforeEach(() => {
    verifyIdTokenMock.mockReset();
    mocks.authService.loginOrCreateGoogle.mockResolvedValue({
      user: { id: "user-1", email: "a@x.com" },
      token: "sess-token",
    });
  });

  it("rejects a forged unsigned JWT", async () => {
    verifyIdTokenMock.mockRejectedValue(new Error("Invalid token"));
    const app = withPeer(createApp());
    const payload = Buffer.from(JSON.stringify({ sub: "x", email: "v@g.com" })).toString("base64url");
    const res = await app.request("/api/v1/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: `eyJhbGciOiJub25lIn0.${payload}.x` }),
    });
    expect(res.status).toBe(401);
  });

  it("rejects wrong iss", async () => {
    verifyIdTokenMock.mockResolvedValue({
      getPayload: () => ({ iss: "https://evil.com", sub: "x", email: "a@x.com", email_verified: true }),
    });
    const app = withPeer(createApp());
    const res = await app.request("/api/v1/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: "v.p.s" }),
    });
    expect(res.status).toBe(401);
  });

  it("rejects email_verified=false", async () => {
    verifyIdTokenMock.mockResolvedValue({
      getPayload: () => ({ iss: "https://accounts.google.com", sub: "x", email: "a@x.com", email_verified: false }),
    });
    const app = withPeer(createApp());
    const res = await app.request("/api/v1/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: "v.p.s" }),
    });
    expect(res.status).toBe(401);
  });

  it("accepts a valid token; sets session cookie + body has user (no token)", async () => {
    verifyIdTokenMock.mockResolvedValue({
      getPayload: () => ({ iss: "https://accounts.google.com", sub: "g-123", email: "a@x.com", email_verified: true, name: "A", picture: "https://x/a.png" }),
    });
    const app = withPeer(createApp());
    const res = await app.request("/api/v1/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: "v.p.s" }),
    });
    expect(res.status).toBe(200);
    // Cookie carries the session token; body never does (mirrors the
    // email/password login path — see auth.test.ts for the full
    // attribute matcher).
    expect(res.headers.get("set-cookie")).toMatch(
      /^breatic_session=sess-token;.*HttpOnly/i,
    );
    const body = await res.json() as {
      data: { user: { id: string }; token?: string };
    };
    expect(body.data.token).toBeUndefined();
    expect(body.data.user.id).toBe("user-1");
  });


  it.each([
    ['owner@gmail.com', undefined, true],
    ['owner@company.example', 'company.example', true],
    ['owner@third-party.example', undefined, false],
    ['owner@gmail.com.evil.example', undefined, false],
  ])('passes Google email authority for %s', async (email, hd, authority) => {
    verifyIdTokenMock.mockResolvedValue({ getPayload: () => ({ iss: 'accounts.google.com', sub: 'subject', email, hd, email_verified: true }) });
    const response = await withPeer(createApp()).request('/api/v1/auth/google', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: 'signed-token' }),
    });
    expect(response.status).toBe(200);
    expect(verifyIdTokenMock).toHaveBeenCalledWith({ idToken: 'signed-token', audience: 'test-client.apps.googleusercontent.com' });
    expect(mocks.authService.loginOrCreateGoogle).toHaveBeenLastCalledWith('subject', email, authority, null, undefined);
  });

  it('hands the browser\'s campaign source to the sign-in, reduced as the sign-up stores it', async () => {
    verifyIdTokenMock.mockResolvedValue({ getPayload: () => ({ iss: 'accounts.google.com', sub: 'subject', email: 'owner@gmail.com', email_verified: true }) });
    const at = new Date().toISOString();
    const response = await withPeer(createApp()).request('/api/v1/auth/google', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: 'signed-token', attribution: { first: { utm_source: 'google', landing_page: '/pricing?x=1', at }, last: { utm_source: 'google', at } } }),
    });
    expect(response.status).toBe(200);
    expect(mocks.authService.loginOrCreateGoogle).toHaveBeenLastCalledWith('subject', 'owner@gmail.com', true, {
      first: { utm_source: 'google', landing_page: '/pricing', at },
      last: { utm_source: 'google', at },
    }, undefined);
  });

  it('normalizes the token email before judging Gmail authority', async () => {
    verifyIdTokenMock.mockResolvedValue({ getPayload: () => ({ iss: 'accounts.google.com', sub: 'subject', email: ' Owner@GMAIL.COM', email_verified: true }) });
    const response = await withPeer(createApp()).request('/api/v1/auth/google', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: 'signed-token' }),
    });
    expect(response.status).toBe(200);
    expect(mocks.authService.loginOrCreateGoogle).toHaveBeenLastCalledWith('subject', 'owner@gmail.com', true, null, undefined);
  });

  /** Sign in successfully and return the parsed user object. */
  async function signIn(): Promise<{ personalStudio: unknown }> {
    verifyIdTokenMock.mockResolvedValue({
      getPayload: () => ({ iss: "https://accounts.google.com", sub: "g-123", email: "a@x.com", email_verified: true }),
    });
    const res = await withPeer(createApp()).request("/api/v1/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: "v.p.s" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { data: { user: { personalStudio: unknown } } };
    return body.data.user;
  }

  // #1882: every /auth/* exit carries `personalStudio` in one shape. Google was
  // the exit that had no test for it, and this is the endpoint where the field
  // matters most — a Google sign-in is often somebody's first visit, so the
  // client decides between the app and the slug-setup gate on what lands here.
  it("carries the personal studio, projected field by field", async () => {
    // Sentinel values: an assertion against the default mock would pass just as
    // well if the route hard-coded a studio instead of reading the one it was
    // handed.
    mocks.studioService.getPersonalStudio.mockResolvedValueOnce({
      id: "studio-9",
      createdByUserId: "user-1",
      type: "personal",
      slug: "sentinel-slug",
      name: "Sentinel Name",
      avatarUrl: "https://cdn.example/sentinel.png",
    });

    expect((await signIn()).personalStudio).toEqual({
      name: "Sentinel Name",
      slug: "sentinel-slug",
      avatarUrl: "https://cdn.example/sentinel.png",
    });
  });

  it("carries an explicit null for a first-time Google user", async () => {
    // Signing in with Google creates the account but not the studio — the slug
    // is picked in step two. The key still has to be present: the client reads
    // `personalStudio?.name`, and an absent key and a null one are the same to
    // it, but only the null one says "asked, and there is none" out loud.
    mocks.studioService.getPersonalStudio.mockResolvedValueOnce(null);

    const user = await signIn();
    expect(user).toHaveProperty("personalStudio");
    expect(user.personalStudio).toBeNull();
  });
});
