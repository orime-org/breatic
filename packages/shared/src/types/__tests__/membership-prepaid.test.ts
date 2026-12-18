// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a prepaid membership term offers on the panel and the server alike (inner#2158 §13, §21 Q-prepaid-actions).
 *
 * A prepaid term is bought once and ends on its expiry date: there is nothing to cancel or resume, and no Stripe
 * plan to move. While it runs, the card of the tier held offers to renew it (a checkout for another month or
 * year), a higher tier offers to upgrade it (a change priced as the difference for the time left), and a lower
 * tier offers nothing. Once it has ended, or where there is none, every priced card is a first purchase again.
 *
 * The auto-renewing rows of the same functions must not move at all (acceptance item 10), so they are checked
 * against the readings without a plan kind, cell by cell.
 */

import { describe, expect, it } from "vitest";
import {
  BILLING_PERIODS,
  SUBSCRIPTION_SITUATIONS,
  cardAction,
  daysLeftUntil,
  subscriptionActions,
  type CardActionInput,
  type MembershipCard,
} from "@shared/types/membership.js";

/**
 * An account holding a running prepaid term, as the panel reads it.
 * @param over - The fields a case changes.
 * @returns The card input.
 */
function prepaid(over: Partial<CardActionInput> = {}): CardActionInput {
  const actions = subscriptionActions("active", false, "prepaid");
  return {
    card: "pro",
    selectedPeriod: "month",
    accountTier: "pro",
    sellsSubscriptions: true,
    situation: "active",
    heldPeriod: "month",
    move: actions.move,
    planKind: "prepaid",
    ...over,
  };
}

describe("subscriptionActions for a prepaid term (PD-3)", () => {
  it("offers no cancel, no resume and no plan move while the term runs", () => {
    expect(subscriptionActions("active", false, "prepaid")).toEqual({ move: "withheld", cancel: false, resume: false });
  });

  it.each(SUBSCRIPTION_SITUATIONS)("never offers cancel or resume in %s", (state) => {
    for (const cancelAtPeriodEnd of [false, true]) {
      const actions = subscriptionActions(state, cancelAtPeriodEnd, "prepaid");
      expect(actions.cancel).toBe(false);
      expect(actions.resume).toBe(false);
    }
  });
});

describe("cardAction for a running prepaid term (PD-4)", () => {
  it.each(BILLING_PERIODS)("on the %s switcher: base blank, the held tier renews, a higher tier upgrades, enterprise talks to sales", (selectedPeriod) => {
    const offered: Record<MembershipCard, string> = {
      base: cardAction(prepaid({ card: "base", selectedPeriod })),
      pro: cardAction(prepaid({ card: "pro", selectedPeriod })),
      team: cardAction(prepaid({ card: "team", selectedPeriod })),
      enterprise: cardAction(prepaid({ card: "enterprise", selectedPeriod })),
    };
    expect(offered).toEqual({ base: "blank", pro: "renew", team: "upgrade", enterprise: "contactSales" });
  });

  it("keeps the held tier on renew when the term was bought yearly and the switcher shows the month", () => {
    expect(cardAction(prepaid({ heldPeriod: "year", selectedPeriod: "month" }))).toBe("renew");
    expect(cardAction(prepaid({ heldPeriod: "year", selectedPeriod: "year" }))).toBe("renew");
  });
});

describe("cardAction for a running prepaid team term (PD-5)", () => {
  it.each(BILLING_PERIODS)("offers nothing on the lower pro card on the %s switcher", (selectedPeriod) => {
    expect(cardAction(prepaid({ accountTier: "team", card: "pro", selectedPeriod }))).toBe("blank");
  });

  it("renews the team card itself", () => {
    expect(cardAction(prepaid({ accountTier: "team", card: "team" }))).toBe("renew");
  });
});

describe("cardAction for a prepaid term below a granted tier (inner#2158 §13)", () => {
  it("renews the tier the term was bought on and upgrades only above it, whatever tier a grant put in force", () => {
    const granted = { accountTier: "team", heldTier: "pro" } as const;
    expect(cardAction(prepaid({ ...granted, card: "pro" }))).toBe("renew");
    expect(cardAction(prepaid({ ...granted, card: "team" }))).toBe("upgrade");
  });
});

describe("cardAction with no running prepaid term (PD-6)", () => {
  it.each(["pro", "team"] as const)("offers a first purchase of %s after the term ended", (card) => {
    // An ended term reads as `none` on base, like every ended membership.
    const ended = prepaid({ card, accountTier: "base", situation: "none", heldPeriod: null, move: subscriptionActions("none", false, "prepaid").move });
    expect(cardAction(ended)).toBe("choose");
  });

  it.each(["pro", "team"] as const)("offers a first purchase of %s where there was never a term", (card) => {
    const never = prepaid({ card, accountTier: "base", situation: "none", heldPeriod: null, move: "offered", planKind: undefined });
    expect(cardAction(never)).toBe("choose");
  });
});

describe("the auto-renewing readings are unchanged (CP-25)", () => {
  it.each(SUBSCRIPTION_SITUATIONS)("subscriptionActions(%s) reads the same with the auto_renewing kind", (state) => {
    for (const cancelAtPeriodEnd of [false, true]) {
      expect(subscriptionActions(state, cancelAtPeriodEnd, "auto_renewing")).toEqual(subscriptionActions(state, cancelAtPeriodEnd));
    }
  });

  it("cardAction reads the same with the auto_renewing kind in every cell of the nine rules", () => {
    const cards: MembershipCard[] = ["base", "pro", "team", "enterprise"];
    let cells = 0;
    for (const situation of SUBSCRIPTION_SITUATIONS) {
      for (const accountTier of ["base", "pro", "team"] as const) {
        for (const heldPeriod of [null, "month", "year"] as const) {
          for (const move of ["offered", "pending", "withheld"] as const) {
            for (const sellsSubscriptions of [true, false]) {
              for (const card of cards) {
                for (const selectedPeriod of BILLING_PERIODS) {
                  const input: CardActionInput = { card, selectedPeriod, accountTier, sellsSubscriptions, situation, heldPeriod, move };
                  const plain = cardAction(input);
                  expect(cardAction({ ...input, planKind: "auto_renewing" })).toBe(plain);
                  expect(["renew", "upgrade"]).not.toContain(plain);
                  cells += 1;
                }
              }
            }
          }
        }
      }
    }
    expect(cells).toBe(7 * 3 * 3 * 3 * 2 * 4 * 2);
  });
});

describe("daysLeftUntil (inner#2158 §13)", () => {
  const NOW = new Date("2027-01-10T04:00:00.000Z");
  it.each([
    ["exactly five days", "2027-01-15T04:00:00.000Z", 5],
    ["two and a half days, a part day counting as one", "2027-01-12T16:00:00.000Z", 3],
    ["one second", "2027-01-10T04:00:01.000Z", 1],
    ["an end that has passed", "2027-01-09T04:00:00.000Z", -1],
  ])("counts %s", (_name, end, days) => {
    expect(daysLeftUntil(end, NOW)).toBe(days);
  });
});

describe("cardAction on a card with no price for the period shown (inner#2158 §13)", () => {
  it.each([
    ["a first purchase", { situation: "none", heldPeriod: null, planKind: "prepaid", accountTier: "base", move: "offered" }],
    ["a prepaid renewal", {}],
    ["a prepaid upgrade", { card: "team" }],
    ["a plan move", { card: "team", planKind: "auto_renewing", move: "offered" }],
  ] as const)("offers no %s", (_name, over) => {
    const input = prepaid(over as Partial<CardActionInput>);
    expect(cardAction(input)).not.toBe("blank");
    expect(cardAction({ ...input, priced: false })).toBe("blank");
  });

  it("still marks the card held as current", () => {
    const input = prepaid({ planKind: "auto_renewing", move: "offered" });
    expect(cardAction({ ...input, priced: false })).toBe("current");
  });
});
