// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Credits that arrive outside an online purchase announce themselves by mail
 * once their transaction has committed (inner#2318): the registration trial,
 * an operator compensation or gift, and an enterprise offline purchase.
 * A refused request, a replay of a committed key and a rolled-back
 * transaction send nothing.
 */

import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("@server/modules/credit/credit-arrival-mail.js", () => ({
  sendCreditArrivalMail: async (arrival: unknown): Promise<void> => { sent.calls.push(arrival); },
}));

import { ConflictError } from "@breatic/core";
import * as studioService from "@server/modules/studio/studio.service.js";
import { getTrialGrantCredits } from "@server/config/credits.js";
import { initInternalCore, useInternalApp } from "./internal-api-harness.js";
import { applied, grantBody, grantKey, postGrant, seedDebt, seedPersonal } from "./operator-credit-grant-fixtures.js";
import { enterpriseFixture, postPurchase, purchaseKey } from "./enterprise-credit-purchase.fixture.js";

const suite = useInternalApp("credit-arrival-mail");
beforeEach(() => {
  initInternalCore();
  sent.calls.length = 0;
});

/**
 * One account with no personal Studio yet.
 * @returns Its id.
 */
async function seedUser(): Promise<string> {
  const [row] = await suite.sql<{ id: string }[]>`
    insert into users (email, email_verified) values (${`arrival-${randomUUID()}@example.test`}, true) returning id`;
  return row!.id;
}

/**
 * A slug that satisfies the onboarding format rule.
 * @returns The slug.
 */
function freshSlug(): string {
  return `arrival-${randomUUID().slice(0, 8)}`;
}

describe("credit arrival mail", () => {
  it("announces the registration trial in the personal Studio it was given to", async () => {
    const userId = await seedUser();
    const slug = freshSlug();
    await studioService.createPersonalStudio(userId, slug);
    const credits = getTrialGrantCredits();
    expect(sent.calls).toHaveLength(1);
    expect(sent.calls[0]).toMatchObject({ userId, source: "trial", studioName: slug, repaidCredits: "0.000000" });
    expect(Number((sent.calls[0] as { credits: string }).credits)).toBe(credits);
    expect(Number((sent.calls[0] as { availableCredits: string }).availableCredits)).toBe(credits);
  });

  it("sends nothing when the personal Studio transaction rolls back", async () => {
    const taken = freshSlug();
    await studioService.createPersonalStudio(await seedUser(), taken);
    sent.calls.length = 0;
    await expect(studioService.createPersonalStudio(await seedUser(), taken)).rejects.toBeInstanceOf(ConflictError);
    expect(sent.calls).toEqual([]);
  });

  it.each(["compensation", "gift"] as const)("announces a %s with what repaid the debt and what is left", async (kind) => {
    const fx = await seedPersonal(suite.sql);
    await seedDebt(suite.sql, fx, "20.000000");
    applied(await postGrant(suite, fx, grantKey(), grantBody(fx, { kind })));
    expect(sent.calls).toEqual([{
      userId: fx.userId, source: kind, credits: "100.000000", repaidCredits: "20.000000",
      availableCredits: "80.000000", studioName: "Hold",
    }]);
  });

  it("sends once for an operator grant replayed under its original key", async () => {
    const fx = await seedPersonal(suite.sql);
    const key = grantKey();
    applied(await postGrant(suite, fx, key));
    applied(await postGrant(suite, fx, key));
    expect(sent.calls).toHaveLength(1);
  });

  it("sends nothing for a refused operator grant", async () => {
    const fx = await seedPersonal(suite.sql);
    const response = await postGrant(suite, fx, grantKey(), grantBody(fx, { expectedPersonalStudioId: randomUUID() }));
    expect(response.json.status).toBe("refused");
    expect(sent.calls).toEqual([]);
  });

  it("announces an enterprise purchase as not yet assigned to a Studio, once per key", async () => {
    const fx = await enterpriseFixture(suite);
    const key = purchaseKey();
    expect((await postPurchase(suite, fx.userId, key)).json.status).toBe("applied");
    expect((await postPurchase(suite, fx.userId, key)).json.status).toBe("applied");
    expect(sent.calls).toEqual([{
      userId: fx.userId, source: "enterprise", credits: "100.050000", repaidCredits: "0.000000",
      availableCredits: "100.050000", studioName: null,
    }]);
  });

  it("sends nothing for a refused enterprise purchase", async () => {
    const fx = await seedPersonal(suite.sql);
    expect((await postPurchase(suite, fx.userId, purchaseKey())).json.status).toBe("refused");
    expect(sent.calls).toEqual([]);
  });
});
