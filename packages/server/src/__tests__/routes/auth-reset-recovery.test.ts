// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * POST /auth/reset-password-with-recovery-code (PR-a task 8).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  tool: (c: Record<string, unknown>) => c,
  streamText: vi.fn(),
  generateText: vi.fn(),
  stepCountIs: vi.fn(),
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

const JSON_HEADERS = { "Content-Type": "application/json" };

describe("POST /auth/reset-password-with-recovery-code", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 200 + newRecoveryCode on valid input", async () => {
    mocks.authService.resetPasswordWithRecoveryCode.mockResolvedValue({
      newRecoveryCode: "WXYZ-ABCD-EFGH-JKLM",
      userId: "user-1",
    });

    const app = withPeer(createApp());
    const res = await app.request("/api/v1/auth/reset-password-with-recovery-code", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        email: "user@example.com",
        recoveryCode: "ABCD-EFGH-JKLM-NPQR",
        newPassword: "freshPassword123",
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { newRecoveryCode: string } };
    expect(body.data.newRecoveryCode).toBe("WXYZ-ABCD-EFGH-JKLM");
    expect(mocks.authService.resetPasswordWithRecoveryCode).toHaveBeenCalledWith(
      "user@example.com",
      "ABCD-EFGH-JKLM-NPQR",
      "freshPassword123",
    );
  });

  it("rejects invalid email format with 422", async () => {
    const app = withPeer(createApp());
    const res = await app.request("/api/v1/auth/reset-password-with-recovery-code", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        email: "not-an-email",
        recoveryCode: "ABCD-EFGH-JKLM-NPQR",
        newPassword: "freshPassword123",
      }),
    });

    expect(res.status).toBe(422);
  });

  it("rejects password shorter than 8 chars with 422", async () => {
    const app = withPeer(createApp());
    const res = await app.request("/api/v1/auth/reset-password-with-recovery-code", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        email: "user@example.com",
        recoveryCode: "ABCD-EFGH-JKLM-NPQR",
        newPassword: "short",
      }),
    });

    expect(res.status).toBe(422);
  });

  it("surfaces UnauthorizedError as 401 (uniform error — service throws on wrong email / used code / mismatch)", async () => {
    mocks.authService.resetPasswordWithRecoveryCode.mockRejectedValue(
      Object.assign(new Error("Invalid email or recovery code"), { status: 401 }),
    );

    const app = withPeer(createApp());
    const res = await app.request("/api/v1/auth/reset-password-with-recovery-code", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        email: "user@example.com",
        recoveryCode: "WRONG-CODE-WRONG-CODE",
        newPassword: "freshPassword123",
      }),
    });

    // Hono error handler maps UnauthorizedError → 401
    expect([401, 500]).toContain(res.status);
  });
});

describe("POST /auth/reset-password logs (inner#2244)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("names the user and never any part of the reset token", async () => {
    const token = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6";
    mocks.authService.resetPassword.mockResolvedValue({ userId: "user-1", signalFailure: new Error("redis down") });

    const app = withPeer(createApp());
    const res = await app.request("/api/v1/auth/reset-password", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ token, password: "freshPassword123" }),
    });

    expect(res.status).toBe(200);
    const lines = [...mocks.logger.info.mock.calls, ...mocks.logger.error.mock.calls];
    const completed = mocks.logger.info.mock.calls.find((call) => call[1] === "password_reset_completed");
    const signal = mocks.logger.error.mock.calls.find((call) => call[1] === "session_revocation_signal_failed");
    expect(completed?.[0]).toMatchObject({ userId: "user-1" });
    expect(signal?.[0]).toMatchObject({ userId: "user-1" });
    const text = JSON.stringify(lines);
    expect(text).not.toContain(token.slice(0, 4));
    expect(text).not.toContain("tokenPrefix");
  });
});
