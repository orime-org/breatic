// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SendMailOptions } from "@breatic/core";

interface State {
  user: null | { id: string; email: string; locale: string };
  factory: null | (() => Promise<SendMailOptions | null>);
  ctx: unknown;
}
const state = vi.hoisted((): State => ({ user: null, factory: null, ctx: null }));
vi.mock("@server/modules/auth/user.repo.js", () => ({
  getUserById: async () => state.user,
}));
vi.mock("@server/utils/send-best-effort-mail.js", () => ({
  sendBestEffortMail: async (factory: () => Promise<SendMailOptions | null>, ctx: unknown): Promise<void> => {
    state.factory = factory;
    state.ctx = ctx;
  },
}));

import { loadLocales } from "@breatic/core";
import { sendCreditArrivalMail } from "@server/modules/credit/credit-arrival-mail.js";

loadLocales();

const ARRIVAL = {
  userId: "00000000-0000-4000-8000-000000000001", source: "gift" as const, credits: "10.000000",
  repaidCredits: "0.000000", availableCredits: "10.000000", studioName: "Hold",
};

beforeEach(() => {
  state.user = null;
  state.factory = null;
  state.ctx = null;
});

describe("sendCreditArrivalMail", () => {
  it("goes out on the best-effort path to the recipient's address, in their language", async () => {
    state.user = { id: ARRIVAL.userId, email: "to@example.test", locale: "zh-CN" };
    await sendCreditArrivalMail(ARRIVAL);
    expect(state.ctx).toEqual({ userId: ARRIVAL.userId, subject: "credit_arrival" });
    const mail = await state.factory!();
    expect(mail?.to).toBe("to@example.test");
    expect(mail?.html).toContain('lang="zh-CN"');
  });

  it("builds nothing for an account that no longer exists", async () => {
    await sendCreditArrivalMail(ARRIVAL);
    expect(await state.factory!()).toBeNull();
  });
});
